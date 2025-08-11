import { VoiceChannel, Guild } from 'discord.js';
import { VoiceConnectionStatus } from '@discordjs/voice';
import { AudioStreamManager } from './audioStream';
import { BotManager } from './botManager';
import { BridgeConnection, BotInstance } from '../types';
import { i18n } from './i18n';
import { logger } from './logger';

export class ConnectionManager {
  private connections = new Map<string, BridgeConnection>();

  constructor(
    private _botManager: BotManager,
    private _mainBot: BotInstance
  ) {}

  getConnection(userId: string): BridgeConnection | undefined {
    return this.connections.get(userId);
  }

  getAllConnections(): Map<string, BridgeConnection> {
    return this.connections;
  }

  async createConnection(
    userId: string,
    guildId: string,
    outputChannel: VoiceChannel,
    selectedChannelIds: string[]
  ): Promise<BridgeConnection> {
    const botInstances = new Map<string, BotInstance>();
    const audioEnabled = new Map<string, boolean>();
    const audioStreamManager = new AudioStreamManager();
    let updateInterval: NodeJS.Timeout | null = null;

    try {
      logger.connectionStart(userId, guildId, selectedChannelIds);

      await audioStreamManager.connectToChannel(this._mainBot, outputChannel, true);
      this._mainBot.audioPlayer = audioStreamManager.createAudioPlayer();
      this._mainBot.connection!.subscribe(this._mainBot.audioPlayer);
      botInstances.set('main', this._mainBot);
      logger.botConnected('main', outputChannel.id, outputChannel.name);

      for (const channelId of selectedChannelIds) {
        const guild = outputChannel.guild;
        const sourceChannel = guild.channels.cache.get(channelId) as VoiceChannel;

        const subBot = this._botManager.getAvailableBot();
        if (!subBot) {
          throw new Error(
            i18n.t('commands.connect.botShortage', {
              index: selectedChannelIds.indexOf(channelId) + 1,
            })
          );
        }

        await audioStreamManager.connectToChannel(subBot, sourceChannel);
        audioStreamManager.startListeningToChannel(subBot.connection!, channelId);
        this._botManager.markBotAsUsed(subBot);
        botInstances.set(channelId, subBot);
        audioEnabled.set(channelId, true);
        logger.botConnected(subBot.id, channelId, sourceChannel.name);
      }

      const connection: BridgeConnection = {
        userId,
        guildId,
        outputChannelId: outputChannel.id,
        sourceChannelIds: selectedChannelIds,
        botInstances,
        isActive: true,
        audioEnabled,
        audioStreamManager,
      };

      await audioStreamManager.updateBotMuteStates(audioEnabled);

      // Audio mixing loop (100ms interval for low latency)
      updateInterval = setInterval(() => {
        try {
          const channelStreams = new Map();

          for (const channelId of connection.sourceChannelIds) {
            const isEnabled = connection.audioEnabled.get(channelId) ?? true;
            if (isEnabled) {
              const stream = audioStreamManager.getChannelAudioStream(channelId, isEnabled);
              if (stream) {
                channelStreams.set(channelId, stream);
              }
            }
          }

          if (channelStreams.size > 0 && this._mainBot.audioPlayer) {
            const mixedStream = audioStreamManager.createMixedAudioResource(
              channelStreams as Map<string, import('stream').Readable | null>
            );
            audioStreamManager.playMixedAudioSafe(this._mainBot.audioPlayer, mixedStream);
          }
        } catch (error) {
          logger.error('Audio mixing error', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }, 100);

      connection.updateInterval = updateInterval;
      this.connections.set(userId, connection);

      return connection;
    } catch (error) {
      logger.error('Connection error occurred', {
        userId,
        guildId,
        error: error instanceof Error ? error.message : String(error),
      });

      // Cleanup on error
      if (updateInterval) {
        clearInterval(updateInterval);
      }

      for (const [channelId, bot] of botInstances.entries()) {
        try {
          if (channelId !== 'main') {
            audioStreamManager.stopListeningToChannel(channelId);
          }
          if (bot.connection && bot.connection.state.status !== VoiceConnectionStatus.Destroyed) {
            bot.connection.destroy();
          }
          if (channelId !== 'main') {
            this._botManager.releaseBot(bot.id);
          }
        } catch (cleanupError) {
          logger.error('Error cleaning up bot during connection error', {
            botId: channelId,
            error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          });
        }
      }

      throw error;
    }
  }

  disconnectConnection(userId: string): void {
    const connection = this.connections.get(userId);
    if (!connection) {
      return;
    }

    logger.connectionEnd(userId, connection.guildId);

    if (connection.updateInterval) {
      clearInterval(connection.updateInterval);
    }

    for (const [id, bot] of connection.botInstances) {
      try {
        if (bot.connection && bot.connection.state.status !== VoiceConnectionStatus.Destroyed) {
          bot.connection.destroy();
        }
        if (bot.audioPlayer) {
          bot.audioPlayer.stop(true);
        }
        if (id !== 'main') {
          this._botManager.releaseBot(bot.id);
        }
      } catch (error) {
        logger.error('Error cleaning up bot', {
          botId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.connections.delete(userId);
  }

  async toggleChannelAudio(userId: string, channelId: string): Promise<boolean> {
    const connection = this.connections.get(userId);
    if (!connection) {
      return false;
    }

    const currentState = connection.audioEnabled.get(channelId) ?? true;
    const newState = !currentState;
    connection.audioEnabled.set(channelId, newState);

    logger.audioToggle(userId, channelId, newState);

    // Update bot mute states based on enabled channels
    if (connection.audioStreamManager) {
      await connection.audioStreamManager.updateBotMuteStates(connection.audioEnabled);
    }

    return newState;
  }

  getAvailableChannels(guild: Guild, excludeChannelId: string): VoiceChannel[] {
    return Array.from(guild.channels.cache.values()).filter(
      (channel) => channel.isVoiceBased() && channel.id !== excludeChannelId
    ) as VoiceChannel[];
  }
}
