import { EventEmitter } from 'events';
import { VoiceChannel } from 'discord.js';
import {
  AudioPlayer,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { BotPool, ManagedBot } from '../bots/BotPool';
import { ChannelReceiver } from '../audio/ChannelReceiver';
import { Mixer } from '../audio/Mixer';
import { joinBotToChannel } from './voice';
import { ConnectionError, UserFacingError } from '../errors';
import { i18n } from '../i18n';
import { logger, errorMessage } from '../logger';

export type BridgeEndReason =
  | 'user-disconnect'
  | 'output-disconnected'
  | 'source-disconnected'
  | 'setup-failed'
  | 'shutdown';

export interface BridgeOptions {
  userId: string;
  outputBot: ManagedBot;
  outputChannel: VoiceChannel;
  sourceChannels: VoiceChannel[];
  pool: BotPool;
  connectionTimeout: number;
}

interface SourceSlot {
  bot: ManagedBot;
  receiver: ChannelReceiver;
  enabled: boolean;
}

/**
 * One audio bridge: an output bot playing into the user's channel, plus one
 * sub bot per source channel feeding a shared 20ms mixer.
 *
 * The player plays a single long-lived AudioResource backed by the mixer's
 * continuous output stream for the whole lifetime of the bridge.
 * Emits 'ended' (with a BridgeEndReason) exactly once when destroyed.
 */
export class Bridge extends EventEmitter {
  readonly userId: string;
  readonly guildId: string;
  readonly outputChannelId: string;

  private readonly pool: BotPool;
  private readonly mixer = new Mixer();
  private readonly sources = new Map<string, SourceSlot>();
  private player: AudioPlayer | null = null;
  private outputConnection: VoiceConnection | null = null;
  private destroyed = false;

  private constructor(options: BridgeOptions) {
    super();
    this.userId = options.userId;
    this.guildId = options.outputChannel.guild.id;
    this.outputChannelId = options.outputChannel.id;
    this.pool = options.pool;
  }

  static async create(options: BridgeOptions): Promise<Bridge> {
    const bridge = new Bridge(options);
    try {
      await bridge.connect(options);
      logger.info('Bridge created', {
        userId: options.userId,
        outputChannelId: options.outputChannel.id,
        sourceChannelIds: options.sourceChannels.map((c) => c.id),
      });
      return bridge;
    } catch (error) {
      bridge.destroy('setup-failed');
      throw error;
    }
  }

  private async connect(options: BridgeOptions): Promise<void> {
    const { outputBot, outputChannel, sourceChannels, pool, connectionTimeout } = options;

    this.outputConnection = await joinBotToChannel(outputBot, outputChannel, {
      selfMute: false,
      selfDeaf: true, // output only
      timeout: connectionTimeout,
      onFatalDisconnect: () => this.destroy('output-disconnected'),
    });

    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
        // The mixer always supplies frames (silence included); this is only a
        // safety margin against timer hiccups under load.
        maxMissedFrames: 250,
      },
    });
    this.player.on('error', (error) => {
      logger.error('Audio player error', { userId: this.userId, error: error.message });
    });
    this.player.play(createAudioResource(this.mixer.stream, { inputType: StreamType.Opus }));
    this.outputConnection.subscribe(this.player);

    for (const channel of sourceChannels) {
      if (this.destroyed) {
        throw new ConnectionError('Bridge was destroyed during setup', channel.id);
      }

      const bot = pool.acquire();
      if (!bot) {
        throw new UserFacingError(
          'No sub bots available',
          i18n.t('connect.botShortage', { available: pool.availableCount })
        );
      }

      let connection: VoiceConnection;
      try {
        connection = await joinBotToChannel(bot, channel, {
          selfMute: true, // input only
          selfDeaf: false,
          timeout: connectionTimeout,
          onFatalDisconnect: () => this.destroy('source-disconnected'),
        });
      } catch (error) {
        pool.release(bot);
        throw error;
      }

      const receiver = new ChannelReceiver(channel.id, connection);
      this.sources.set(channel.id, { bot, receiver, enabled: true });
      this.mixer.addSource(channel.id, receiver);
      logger.info('Source channel connected', {
        botId: bot.id,
        channelId: channel.id,
        channelName: channel.name,
      });
    }

    this.mixer.start();
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  get sourceChannelIds(): string[] {
    return [...this.sources.keys()];
  }

  isSourceEnabled(channelId: string): boolean {
    return this.sources.get(channelId)?.enabled ?? false;
  }

  /**
   * Toggles a source channel's audio. The mixer mute applies instantly;
   * self-deafening the sub bot (to stop receiving packets at all) is applied
   * via rejoin without tearing the connection down.
   */
  toggleSource(channelId: string): boolean | null {
    const slot = this.sources.get(channelId);
    if (!slot || this.destroyed) return null;

    slot.enabled = !slot.enabled;
    slot.receiver.setMuted(!slot.enabled);
    slot.receiver.setDeafened(!slot.enabled);
    logger.info('Source audio toggled', {
      userId: this.userId,
      channelId,
      enabled: slot.enabled,
    });
    return slot.enabled;
  }

  destroy(reason: BridgeEndReason = 'user-disconnect'): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.mixer.stop();
    try {
      this.player?.stop(true);
    } catch (error) {
      logger.debug('Error stopping audio player', { error: errorMessage(error) });
    }

    for (const slot of this.sources.values()) {
      try {
        slot.receiver.destroy();
      } catch (error) {
        logger.error('Error destroying channel receiver', {
          botId: slot.bot.id,
          error: errorMessage(error),
        });
      }
      this.pool.release(slot.bot);
    }
    this.sources.clear();

    if (
      this.outputConnection &&
      this.outputConnection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      this.outputConnection.destroy();
    }
    this.outputConnection = null;

    logger.info('Bridge destroyed', { userId: this.userId, reason });
    this.emit('ended', reason);
  }
}
