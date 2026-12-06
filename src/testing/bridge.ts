import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { VoiceConnectionStatus, type VoiceConnection } from '@discordjs/voice';
import { ChannelType, Collection, type VoiceChannel } from 'discord.js';
import type { Bot } from '../bots/Bot.js';
import { BotPool } from '../bots/BotPool.js';
import type { BridgeDeps } from '../bridge/Bridge.js';
import type { JoinOptions } from '../bridge/voice.js';

export const GUILD = 'guild';
export const OUTPUT = 'output';

export class FakeConnection {
  state: { status: VoiceConnectionStatus } = { status: VoiceConnectionStatus.Ready };
  selfDeaf: boolean;
  readonly rejoins: { selfDeaf: boolean }[] = [];
  /** The users whose audio has been asked for, in order. */
  readonly subscriptions: string[] = [];
  readonly receiver = {
    speaking: Object.assign(new EventEmitter(), { users: new Map<string, number>() }),
    ssrcMap: new EventEmitter(),
    subscribe: (userId: string) => {
      this.subscriptions.push(userId);
      return new PassThrough({ objectMode: true });
    },
  };

  constructor(selfDeaf: boolean) {
    this.selfDeaf = selfDeaf;
  }

  subscribe(): undefined {
    return undefined;
  }

  rejoin(config: { selfDeaf: boolean }): boolean {
    this.selfDeaf = config.selfDeaf;
    this.rejoins.push(config);
    return true;
  }

  destroy(): void {
    this.state = { status: VoiceConnectionStatus.Destroyed };
  }
}

/**
 * Bridge dependencies backed by fakes: `subBots` sub bots (three by default) in `guilds`,
 * and joins that succeed at once except for the channels in `failing`. Every output channel
 * has one listener.
 */
export function fakeBridgeDeps(
  options: { failing?: string[]; guilds?: string[]; subBots?: number } = {}
) {
  const { failing = [], guilds = [GUILD], subBots: subBotCount = 3 } = options;
  const connections = new Map<string, FakeConnection>();
  const onLost = new Map<string, () => void>();
  /** The label of the bot connected to each channel. */
  const joined = new Map<string, string>();
  const join = (bot: Bot, joinOptions: JoinOptions): Promise<VoiceConnection> => {
    if (failing.includes(joinOptions.channelId)) return Promise.reject(new Error('join failed'));
    const connection = new FakeConnection(joinOptions.selfDeaf);
    connections.set(joinOptions.channelId, connection);
    joined.set(joinOptions.channelId, bot.label);
    onLost.set(joinOptions.channelId, joinOptions.onLost);
    return Promise.resolve(connection as unknown as VoiceConnection);
  };

  const listeners = new Collection<string, { user: { bot: boolean } }>([
    ['listener', { user: { bot: false } }],
  ]);
  const main = {
    label: 'main',
    client: {
      user: { id: 'main' },
      channels: { cache: { get: () => ({ members: listeners }) } },
      on: () => undefined,
    },
  } as unknown as Bot;
  const subBots = Array.from({ length: subBotCount }, (_, index) => `sub-${index + 1}`).map(
    (id) =>
      ({
        label: id,
        client: {
          user: { id },
          guilds: { cache: new Set(guilds) },
          channels: { cache: { get: () => ({ type: ChannelType.GuildVoice, joinable: true }) } },
        },
      }) as unknown as Bot
  );
  const pool = new BotPool(subBots);
  const deps: BridgeDeps = { main, pool, voiceConnectionTimeout: 1_000, join };

  const outputChannel = (guildId = GUILD, id = OUTPUT): VoiceChannel =>
    ({ id, guildId, bitrate: 64_000 }) as unknown as VoiceChannel;
  const freeBots = (guildId = GUILD) => pool.available(guildId).length;
  return { deps, connections, onLost, joined, listeners, outputChannel, freeBots };
}
