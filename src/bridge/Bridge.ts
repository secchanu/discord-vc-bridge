import { EventEmitter } from 'node:events';
import opus from '@discordjs/opus';
import { AudioPlayerStatus, VoiceConnectionStatus, type VoiceConnection } from '@discordjs/voice';
import {
  ChannelType,
  type VoiceBasedChannel,
  type VoiceChannel,
  type VoiceState,
} from 'discord.js';
import { CHANNELS, SAMPLE_RATE } from '../audio/constants.js';
import { Mixer } from '../audio/Mixer.js';
import { SourceReceiver } from '../audio/SourceReceiver.js';
import type { Bot } from '../bots/Bot.js';
import type { BotPool } from '../bots/BotPool.js';
import { UserError } from '../errors.js';
import { logger } from '../logger.js';
import type { joinVoice } from './voice.js';

const { OpusEncoder } = opus;

/** How long the output channel may stay without listeners before the bridge closes itself. */
export const EMPTY_TIMEOUT = 30_000;

export const BUSY = 'ほかの操作の途中です。少し待ってからやり直してください。';

export type EndReason =
  | 'requested'
  | 'setup-failed'
  | 'empty'
  | 'output-lost'
  | 'sources-lost'
  | 'player-stopped'
  | 'shutdown';

/** Ends that nobody asked for and that the bot did not decide on. */
const UNEXPECTED_ENDS: ReadonlySet<EndReason> = new Set([
  'output-lost',
  'sources-lost',
  'player-stopped',
]);

export interface BridgeDeps {
  main: Bot;
  pool: BotPool;
  voiceConnectionTimeout: number;
  join: typeof joinVoice;
}

export interface OpenRequest {
  outputChannel: VoiceChannel;
  sourceChannelIds: readonly string[];
}

/** Which sources are heard: all of them, none of them, or only the one in the given channel. */
export type Listening = 'all' | 'none' | { only: string };

export function isHeard(listening: Listening, channelId: string): boolean {
  return listening === 'all' || (listening !== 'none' && listening.only === channelId);
}

export function isSameListening(a: Listening, b: Listening): boolean {
  return typeof a === 'object' && typeof b === 'object' ? a.only === b.only : a === b;
}

interface Source {
  readonly channelId: string;
  readonly bot: Bot;
  readonly connection: VoiceConnection;
  readonly receiver: SourceReceiver;
}

/**
 * Plays the mixed audio of one or more source channels into an output channel.
 *
 * The main bot speaks in the output channel and one sub bot listens in each source
 * channel. Emits 'lose' when a source drops out on its own, and 'end' exactly once, after
 * every connection has been closed and every sub bot has gone back to the pool.
 */
export class Bridge extends EventEmitter<{ lose: []; end: [reason: EndReason] }> {
  readonly guildId: string;
  readonly outputChannelId: string;

  private readonly deps: BridgeDeps;
  private readonly mixer: Mixer;
  private readonly sources = new Map<string, Source>();
  private output: VoiceConnection | undefined;
  private emptyTimer: NodeJS.Timeout | undefined;
  /** Starts muted, since every source at once is a jumble when many people talk. */
  private listeningTo: Listening = 'none';
  private updating = false;
  private ended = false;

  private constructor(deps: BridgeDeps, request: OpenRequest) {
    super();
    this.deps = deps;
    this.guildId = request.outputChannel.guildId;
    this.outputChannelId = request.outputChannel.id;

    const encoder = new OpusEncoder(SAMPLE_RATE, CHANNELS);
    encoder.setBitrate(request.outputChannel.bitrate);
    this.mixer = new Mixer(encoder, { guildId: this.guildId });
    this.mixer.player.on('error', (error) => {
      logger.error('Audio player error', { guildId: this.guildId, error });
    });
    this.mixer.player.on('stateChange', (_old, state) => {
      if (state.status === AudioPlayerStatus.Idle) this.end('player-stopped');
    });
  }

  /**
   * Connects the output channel and every source that can be joined.
   * Resolves with the sources that could not be joined; fails if none could.
   */
  static async open(
    deps: BridgeDeps,
    request: OpenRequest
  ): Promise<{ bridge: Bridge; failed: string[] }> {
    const bridge = new Bridge(deps, request);
    try {
      bridge.output = await deps.join(deps.main, {
        guildId: bridge.guildId,
        channelId: bridge.outputChannelId,
        selfMute: false,
        selfDeaf: true,
        timeout: deps.voiceConnectionTimeout,
        onLost: () => {
          bridge.end('output-lost');
        },
      });
      bridge.output.subscribe(bridge.mixer.player);

      const failed = await bridge.connectSources(request.sourceChannelIds);
      if (bridge.sources.size === 0) {
        throw new UserError(joinFailedMessage(failed));
      }
      bridge.checkListeners();
      logger.info('Bridge opened', {
        guildId: bridge.guildId,
        outputChannelId: bridge.outputChannelId,
        sourceChannelIds: [...bridge.sources.keys()],
      });
      return { bridge, failed };
    } catch (error) {
      bridge.end('setup-failed');
      throw error;
    }
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** True while setSources is connecting the newly selected channels. */
  get isUpdating(): boolean {
    return this.updating;
  }

  get sourceChannelIds(): string[] {
    return [...this.sources.keys()];
  }

  get listening(): Listening {
    return this.listeningTo;
  }

  /**
   * Replaces the set of source channels. The channels get the sub bots in pool order, in the
   * given order, as when opening; a channel that stays selected keeps its connection unless
   * its sub bot is out of that order. Resolves with the channels that could not be joined.
   */
  async setSources(channelIds: readonly string[]): Promise<string[]> {
    if (this.ended) return [];
    if (this.updating) throw new UserError(BUSY);
    this.updating = true;
    try {
      const { pool } = this.deps;
      const held = new Set([...this.sources.values()].map((source) => source.bot));
      const free = new Set(pool.available(this.guildId));
      const usable = pool.all.filter((bot) => held.has(bot) || free.has(bot));
      const placed = new Map(channelIds.map((channelId, index) => [channelId, usable[index]]));
      for (const source of [...this.sources.values()]) {
        if (placed.get(source.channelId) === source.bot) continue;
        this.removeSource(source);
        logger.info('Source removed', {
          bot: source.bot.label,
          guildId: this.guildId,
          channelId: source.channelId,
        });
      }
      const failed = await this.connectSources(channelIds.filter((id) => !this.sources.has(id)));
      this.forgetMissingOnly();
      if (this.sources.size === 0) this.end('sources-lost');
      return failed;
    } finally {
      this.updating = false;
    }
  }

  /**
   * Chooses which sources are heard, and sources joined later follow the choice too. The
   * audio of the others stops at once, and their sub bots deafen themselves so that Discord
   * stops sending them audio and the people in those channels can see that nobody is listening.
   */
  setListening(listening: Listening): void {
    if (this.ended || isSameListening(listening, this.listeningTo)) return;
    if (typeof listening === 'object' && !this.sources.has(listening.only)) return;
    const before = this.listeningTo;
    this.listeningTo = listening;
    for (const source of this.sources.values()) {
      const heard = isHeard(listening, source.channelId);
      if (heard !== isHeard(before, source.channelId)) this.setHeard(source, heard);
    }
    logger.info('Listening changed', { guildId: this.guildId, listening });
  }

  /** Reacts to voice state changes in this bridge's guild, as seen by the main bot. */
  handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): void {
    if (this.ended) return;
    const userId = newState.id;

    if (userId === this.deps.main.client.user.id) {
      // Kicked or moved by someone else.
      if (newState.channelId !== this.outputChannelId) this.end('output-lost');
      return;
    }

    for (const source of this.sources.values()) {
      if (source.bot.client.user.id !== userId) continue;
      if (newState.channelId !== source.channelId) this.loseSource(source);
      return;
    }

    if (
      oldState.channelId === this.outputChannelId ||
      newState.channelId === this.outputChannelId
    ) {
      this.checkListeners();
    }
  }

  end(reason: EndReason): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.emptyTimer);

    for (const source of [...this.sources.values()]) this.removeSource(source);
    this.mixer.destroy();
    if (this.output && this.output.state.status !== VoiceConnectionStatus.Destroyed) {
      this.output.destroy();
    }

    const level = UNEXPECTED_ENDS.has(reason) ? 'warn' : 'info';
    logger[level]('Bridge ended', { guildId: this.guildId, reason });
    this.emit('end', reason);
  }

  /**
   * Each join takes its sub bot before its first await, so the sub bots are lent in pool
   * order to the channels in the given order.
   */
  private async connectSources(channelIds: readonly string[]): Promise<string[]> {
    const results = await Promise.all(
      channelIds.map(async (channelId) =>
        (await this.connectSource(channelId)) ? null : channelId
      )
    );
    return results.filter((channelId) => channelId !== null);
  }

  private async connectSource(channelId: string): Promise<boolean> {
    const { pool, voiceConnectionTimeout, join } = this.deps;
    const bot = pool.acquire(this.guildId, (candidate) => canJoin(candidate, channelId));
    if (!bot) {
      logger.warn('No sub bot can join the channel', { guildId: this.guildId, channelId });
      return false;
    }

    let source: Source | undefined;
    const heard = isHeard(this.listeningTo, channelId);
    try {
      const connection = await join(bot, {
        guildId: this.guildId,
        channelId,
        selfMute: true,
        selfDeaf: !heard,
        timeout: voiceConnectionTimeout,
        onLost: () => {
          if (source) this.loseSource(source);
        },
      });
      if (this.ended) {
        connection.destroy();
        pool.release(this.guildId, bot);
        return false;
      }

      const receiver = new SourceReceiver(connection.receiver, {
        createDecoder: () => new OpusEncoder(SAMPLE_RATE, CHANNELS),
        onAudio: () => {
          this.mixer.wake();
        },
        logContext: { guildId: this.guildId, channelId },
        enabled: heard,
      });
      source = { channelId, bot, connection, receiver };
      this.sources.set(channelId, source);
      this.mixer.add(receiver);
      // The choice may have changed while joining.
      const heardNow = isHeard(this.listeningTo, channelId);
      if (heardNow !== heard) this.setHeard(source, heardNow);
      logger.info('Source connected', { bot: bot.label, guildId: this.guildId, channelId });
      return true;
    } catch (error) {
      pool.release(this.guildId, bot);
      logger.warn('Could not connect a source', {
        bot: bot.label,
        guildId: this.guildId,
        channelId,
        error,
      });
      return false;
    }
  }

  private loseSource(source: Source): void {
    if (this.sources.get(source.channelId) !== source) return;
    logger.warn('Source lost', {
      bot: source.bot.label,
      guildId: this.guildId,
      channelId: source.channelId,
    });
    this.removeSource(source);
    // While the sources are being replaced, setSources decides once the new ones are joined.
    if (!this.updating) this.forgetMissingOnly();
    if (this.sources.size === 0 && !this.updating) this.end('sources-lost');
    else this.emit('lose');
  }

  /**
   * Once the one source heard is gone, none is heard rather than sources nobody chose. The
   * others are deafened already, so they need no change.
   */
  private forgetMissingOnly(): void {
    const listening = this.listeningTo;
    if (typeof listening === 'object' && !this.sources.has(listening.only)) {
      this.listeningTo = 'none';
    }
  }

  private setHeard(source: Source, heard: boolean): void {
    source.receiver.setEnabled(heard);
    const sent = source.connection.rejoin({
      channelId: source.channelId,
      selfMute: true,
      selfDeaf: !heard,
    });
    if (!sent) {
      logger.warn('Could not update self-deafen', {
        bot: source.bot.label,
        guildId: this.guildId,
        channelId: source.channelId,
        heard,
      });
    }
  }

  private removeSource(source: Source): void {
    if (this.sources.get(source.channelId) !== source) return;
    this.sources.delete(source.channelId);
    this.mixer.remove(source.receiver);
    source.receiver.destroy();
    if (source.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      source.connection.destroy();
    }
    this.deps.pool.release(this.guildId, source.bot);
  }

  /** Closes the bridge once nobody but bots is left in the output channel for a while. */
  private checkListeners(): void {
    const channel = this.deps.main.client.channels.cache.get(this.outputChannelId) as
      VoiceBasedChannel | undefined;
    const listeners = channel?.members.filter((member) => !member.user.bot).size ?? 0;
    if (listeners > 0) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = undefined;
    } else {
      this.emptyTimer ??= setTimeout(() => {
        this.end('empty');
      }, EMPTY_TIMEOUT);
    }
  }
}

/** Checks from the bot's own view that it may join (and fits into) the channel. */
function canJoin(bot: Bot, channelId: string): boolean {
  const channel = bot.client.channels.cache.get(channelId);
  return channel?.type === ChannelType.GuildVoice && channel.joinable;
}

export function joinFailedMessage(channelIds: readonly string[]): string {
  return `接続できなかったVC: ${channelIds.map((id) => `<#${id}>`).join(', ')}`;
}
