import {
  entersState,
  joinVoiceChannel,
  VoiceConnectionStatus,
  type VoiceConnection,
} from '@discordjs/voice';
import type { Bot } from '../bots/Bot.js';
import { errorMessage, logger } from '../logger.js';

/** How long a dropped connection may take to start reconnecting, and then to finish. */
const RECONNECT_START_TIMEOUT = 5_000;
const RECONNECT_READY_TIMEOUT = 20_000;

export interface JoinOptions {
  guildId: string;
  channelId: string;
  selfMute: boolean;
  selfDeaf: boolean;
  timeout: number;
  /**
   * Called once when a joined connection ends: it could not recover from a drop, or it was
   * destroyed, including by the caller.
   */
  onLost: () => void;
}

export async function joinVoice(bot: Bot, options: JoinOptions): Promise<VoiceConnection> {
  const guild = bot.client.guilds.cache.get(options.guildId);
  if (!guild) throw new Error(`${bot.label} is not a member of guild ${options.guildId}`);

  const connection = joinVoiceChannel({
    guildId: guild.id,
    channelId: options.channelId,
    adapterCreator: guild.voiceAdapterCreator,
    // Connections are registered per group and guild; one group per bot keeps the
    // clients in this process from taking over each other's connections.
    group: bot.client.user.id,
    selfMute: options.selfMute,
    selfDeaf: options.selfDeaf,
  });

  const context = { bot: bot.label, guildId: guild.id, channelId: options.channelId };
  let lost = false;
  const markLost = (): void => {
    if (lost) return;
    lost = true;
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
    options.onLost();
  };

  // An 'error' event without a listener would crash the process.
  connection.on('error', (error) => {
    logger.warn('Voice connection error', { ...context, error: error.message });
  });
  connection.on(VoiceConnectionStatus.Destroyed, markLost);
  connection.on(VoiceConnectionStatus.Disconnected, () => {
    void (async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, RECONNECT_START_TIMEOUT),
          entersState(connection, VoiceConnectionStatus.Connecting, RECONNECT_START_TIMEOUT),
        ]);
        await entersState(connection, VoiceConnectionStatus.Ready, RECONNECT_READY_TIMEOUT);
      } catch (error) {
        if (lost) return;
        logger.warn('Voice connection lost', { ...context, error: errorMessage(error) });
        markLost();
      }
    })();
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, options.timeout);
  } catch (error) {
    // The caller never receives this connection, so its end is not reported as lost.
    lost = true;
    connection.destroy();
    throw new Error(`${bot.label} could not join channel ${options.channelId}`, { cause: error });
  }
  return connection;
}
