import {
  DiscordGatewayAdapterCreator,
  entersState,
  joinVoiceChannel,
  VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { VoiceBasedChannel } from 'discord.js';
import { ManagedBot } from '../bots/BotPool';
import { ConnectionError, UserFacingError } from '../errors';
import { i18n } from '../i18n';
import { logger } from '../logger';

export interface JoinOptions {
  selfMute: boolean;
  selfDeaf: boolean;
  timeout: number;
  /** Called when the connection drops and cannot recover. */
  onFatalDisconnect: () => void;
}

/**
 * Joins a bot to a voice channel and waits until the connection is ready.
 *
 * Every connection gets an error listener (a listener-less 'error' event would
 * crash the process) and a Disconnected handler that waits briefly for an
 * automatic recovery before giving up.
 */
export async function joinBotToChannel(
  bot: ManagedBot,
  channel: VoiceBasedChannel,
  options: JoinOptions
): Promise<VoiceConnection> {
  // The channel object comes from the main client; each bot needs the guild
  // from its own cache (and must therefore be a member of the guild).
  const guild = bot.client.guilds.cache.get(channel.guild.id);
  if (!guild) {
    throw new UserFacingError(
      `Bot ${bot.id} is not a member of guild ${channel.guild.id}`,
      i18n.t('connect.botNotInGuild')
    );
  }
  const botUser = bot.client.user;
  if (!botUser) {
    throw new ConnectionError(`Bot ${bot.id} has no client user`, channel.id);
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
    // Multiple clients in one process must use distinct groups; the bot's own
    // user id gives exactly one connection registry entry per bot per guild.
    group: botUser.id,
    selfMute: options.selfMute,
    selfDeaf: options.selfDeaf,
  });

  connection.on('error', (error) => {
    logger.error('Voice connection error', {
      botId: bot.id,
      channelId: channel.id,
      error: error.message,
    });
  });

  connection.on(VoiceConnectionStatus.Disconnected, () => {
    void (async () => {
      try {
        // Reconnecting to a new channel or recovering from a brief drop moves
        // the connection through Signalling/Connecting; give it a moment.
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        logger.warn('Voice connection lost', { botId: bot.id, channelId: channel.id });
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
        options.onFatalDisconnect();
      }
    })();
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, options.timeout);
  } catch (error) {
    connection.destroy();
    throw new ConnectionError(
      `Bot ${bot.id} failed to become ready in channel ${channel.id}`,
      channel.id,
      error
    );
  }

  return connection;
}
