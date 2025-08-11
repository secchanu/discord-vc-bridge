import {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  VoiceConnection,
  VoiceConnectionStatus,
  entersState,
  AudioPlayer,
  AudioPlayerStatus,
  StreamType,
  EndBehaviorType,
  DiscordGatewayAdapterCreator,
} from '@discordjs/voice';
import { VoiceChannel } from 'discord.js';
import { PassThrough, Readable } from 'stream';
import { BotInstance } from '../types';
import { logger } from './logger';
import OpusScript from 'opusscript';

export class AudioStreamManager {
  private mixer: AudioMixer;
  private activeStreams: Map<string, Map<string, Readable>> = new Map();
  private subBotConnections: Map<
    string,
    { connection: VoiceConnection; bot: BotInstance; guildId: string }
  > = new Map();
  private mainBotInstance: BotInstance | null = null;
  private mainBotConnection: VoiceConnection | null = null;

  constructor() {
    this.mixer = new AudioMixer();
  }

  async connectToChannel(
    bot: BotInstance,
    channel: VoiceChannel,
    isMainBot: boolean = false
  ): Promise<VoiceConnection> {
    const guild = bot.client.guilds.cache.get(channel.guild.id);
    if (!guild) {
      throw new Error(`Bot ${bot.client.user?.tag} is not in guild ${channel.guild.id}`);
    }

    if (!bot.client.user) {
      throw new Error(`Bot client user not available`);
    }

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
      group: `${bot.client.user.id}-${channel.id}`,
      selfDeaf: isMainBot, // Main bot: output only
      selfMute: !isMainBot, // Sub bots: input only
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        connection.destroy();
      }
    });

    connection.on('error', (_error) => {
      logger.error('Voice connection error', {
        error: _error instanceof Error ? _error.message : String(_error),
      });
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
      bot.connection = connection;
      bot.isConnected = true;
    } catch (error) {
      connection.destroy();
      throw error;
    }

    if (isMainBot) {
      this.mainBotInstance = bot;
      this.mainBotConnection = connection;
    } else {
      this.subBotConnections.set(channel.id, { connection, bot, guildId: channel.guild.id });
    }

    return connection;
  }

  startListeningToChannel(sourceConnection: VoiceConnection, channelId: string): void {
    const receiver = sourceConnection.receiver;

    if (!this.activeStreams.has(channelId)) {
      this.activeStreams.set(channelId, new Map());
    }

    receiver.speaking.on('start', (userId: string) => {
      this.cleanupUserStream(channelId, userId);

      const audioStream = receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 200,
        },
      });

      audioStream.on('error', (error) => {
        if (error.message.includes('stream.push() after EOF')) {
          this.cleanupUserStream(channelId, userId);
        } else {
          logger.error('Audio stream error', { channelId, userId, error: error.message });
          this.cleanupUserStream(channelId, userId);
        }
      });

      audioStream.on('end', () => {
        this.cleanupUserStream(channelId, userId);
      });

      audioStream.on('close', () => {
        this.cleanupUserStream(channelId, userId);
      });

      const streams = this.activeStreams.get(channelId);
      if (streams) {
        streams.set(userId, audioStream);
      }
    });

    receiver.speaking.on('end', (userId: string) => {
      this.cleanupUserStream(channelId, userId);
    });
  }

  private cleanupUserStream(channelId: string, userId: string): void {
    const streams = this.activeStreams.get(channelId);
    if (streams) {
      const stream = streams.get(userId);
      if (stream) {
        try {
          if (!stream.destroyed) {
            stream.destroy();
          }
        } catch {
          // Ignore cleanup errors
        }
        streams.delete(userId);
      }
    }
  }

  stopListeningToChannel(channelId: string): void {
    const streams = this.activeStreams.get(channelId);
    if (streams) {
      for (const stream of streams.values()) {
        if (stream && typeof stream.destroy === 'function') {
          stream.destroy();
        }
      }
      this.activeStreams.delete(channelId);
    }

    this.subBotConnections.delete(channelId);
  }

  async updateBotMuteStates(audioEnabled: Map<string, boolean>): Promise<void> {
    try {
      await this.updateMainBotMuteState(audioEnabled);
      await this.updateSubBotMuteStates(audioEnabled);
    } catch (error) {
      logger.error('Error updating bot mute states', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async updateMainBotMuteState(audioEnabled: Map<string, boolean>): Promise<void> {
    if (!this.mainBotConnection) {
      return;
    }

    try {
      const hasEnabledChannel = Array.from(audioEnabled.values()).some((enabled) => enabled);
      const shouldSelfMute = !hasEnabledChannel;

      const currentSelfMute =
        (this.mainBotConnection as { joinConfig?: { selfMute?: boolean } }).joinConfig?.selfMute ??
        false;

      if (currentSelfMute !== shouldSelfMute) {
        const guildId = (
          this.mainBotConnection as { joinConfig?: { guildId?: string; channelId?: string } }
        ).joinConfig?.guildId;
        const channelId = (
          this.mainBotConnection as { joinConfig?: { guildId?: string; channelId?: string } }
        ).joinConfig?.channelId;

        if (guildId && channelId && this.mainBotInstance) {
          const guild = this.mainBotInstance.client.guilds.cache.get(guildId);
          if (guild) {
            try {
              if (
                this.mainBotConnection &&
                this.mainBotConnection.state.status !== VoiceConnectionStatus.Destroyed
              ) {
                this.mainBotConnection.destroy();
              }

              if (!this.mainBotInstance.client.user) {
                throw new Error('Main bot user not available for reconnection');
              }

              const newConnection = joinVoiceChannel({
                channelId: channelId,
                guildId: guildId,
                adapterCreator: guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
                group: `${this.mainBotInstance.client.user.id}-${channelId}`,
                selfDeaf: true, // Main bot should always be speaker-muted (output only)
                selfMute: shouldSelfMute,
              });

              await entersState(newConnection, VoiceConnectionStatus.Ready, 10_000);

              if (this.mainBotInstance.audioPlayer) {
                newConnection.subscribe(this.mainBotInstance.audioPlayer);
              }

              this.mainBotConnection = newConnection;
              this.mainBotInstance.connection = newConnection;

              logger.muteStateUpdate(
                'main',
                shouldSelfMute ? 'self-muted' : 'self-unmuted',
                'audio state change'
              );
            } catch (error) {
              logger.error('Failed to recreate main bot connection', {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      }
    } catch (error) {
      logger.error('Failed to update main bot self-mute state', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async updateSubBotMuteStates(audioEnabled: Map<string, boolean>): Promise<void> {
    for (const [channelId, { connection, bot, guildId }] of this.subBotConnections) {
      try {
        const isChannelEnabled = audioEnabled.get(channelId) ?? false;
        const shouldSelfDeaf = !isChannelEnabled;

        const currentSelfDeaf =
          (connection as { joinConfig?: { selfDeaf?: boolean } }).joinConfig?.selfDeaf ?? false;

        if (currentSelfDeaf !== shouldSelfDeaf) {
          const guild = bot.client.guilds.cache.get(guildId);
          if (guild) {
            try {
              if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
                connection.destroy();
              }

              if (!bot.client.user) {
                throw new Error(`Sub bot user not available for reconnection: ${bot.id}`);
              }

              const targetChannelId =
                (connection as { joinConfig?: { channelId?: string } }).joinConfig?.channelId ||
                channelId;
              const newConnection = joinVoiceChannel({
                channelId: targetChannelId,
                guildId: guildId,
                adapterCreator: guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
                group: `${bot.client.user.id}-${targetChannelId}`,
                selfDeaf: shouldSelfDeaf,
                selfMute: true,
              });

              await entersState(newConnection, VoiceConnectionStatus.Ready, 10_000);
              this.subBotConnections.set(channelId, {
                connection: newConnection,
                bot,
                guildId,
              });
              bot.connection = newConnection;
              this.startListeningToChannel(newConnection, channelId);

              logger.muteStateUpdate(
                bot.id,
                shouldSelfDeaf ? 'self-deafened' : 'self-listening',
                'audio state change'
              );
            } catch (error) {
              logger.error('Failed to update sub bot self-deaf state', {
                botId: bot.id,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      } catch (error) {
        logger.error('Failed to update sub bot state', {
          botId: bot.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  getChannelAudioStream(channelId: string, isEnabled: boolean): Readable | null {
    if (!isEnabled) return null;

    const streams = this.activeStreams.get(channelId);
    if (!streams || streams.size === 0) return null;

    const validStreams = this.filterValidStreams(streams);
    if (validStreams.size === 0) return null;

    return this.mixer.mixChannelStreams(validStreams);
  }

  createAudioPlayer(): AudioPlayer {
    const player = createAudioPlayer();

    player.on('error', (error) => {
      logger.error('Audio player error', { error: error.message });
    });

    return player;
  }

  createMixedAudioResource(channelStreams: Map<string, Readable | null>): Readable {
    const validStreams = new Map<string, Readable>();

    for (const [id, stream] of channelStreams) {
      if (stream && !stream.destroyed && stream.readable) {
        validStreams.set(id, stream);
      }
    }

    return this.mixer.mix(validStreams);
  }

  private filterValidStreams(streams: Map<string, Readable>): Map<string, Readable> {
    const validStreams = new Map<string, Readable>();
    for (const [userId, stream] of streams) {
      if (stream && !stream.destroyed && stream.readable) {
        validStreams.set(userId, stream);
      }
    }
    return validStreams;
  }

  playMixedAudioSafe(player: AudioPlayer, mixedStream: Readable): void {
    if (player.state.status === AudioPlayerStatus.Idle && mixedStream?.readable) {
      try {
        const resource = createAudioResource(mixedStream, {
          inputType: StreamType.Opus,
        });

        resource.playStream.on('error', (error) => {
          logger.error('Audio resource stream error', { error: error.message });
        });

        player.play(resource);
      } catch (error) {
        logger.error('Error playing audio resource', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

class AudioMixer {
  private encoder: InstanceType<typeof OpusScript>;
  private volumeNormalization: boolean;
  private targetVolume: number;

  constructor(volumeNormalization: boolean = true, targetVolume: number = 0.7) {
    this.encoder = new OpusScript(48000, 2);
    this.volumeNormalization = volumeNormalization;
    this.targetVolume = targetVolume;
  }

  mix(streams: Map<string, Readable>): Readable {
    if (streams.size === 0) {
      return new PassThrough();
    }

    if (streams.size === 1) {
      const singleStream = streams.values().next().value;
      return singleStream || new PassThrough();
    }

    const output = new PassThrough();
    const buffers = new Map<string, Buffer[]>();

    for (const [id, stream] of streams) {
      buffers.set(id, []);

      stream.on('data', (chunk: Buffer) => {
        const streamBuffers = buffers.get(id)!;
        streamBuffers.push(chunk);

        this.processMixing(buffers, output);
      });

      stream.on('error', (_error) => {
        logger.error('Audio mixer stream error', {
          streamId: id,
          error: _error instanceof Error ? _error.message : String(_error),
        });
        buffers.delete(id);
      });

      stream.on('end', () => {
        buffers.delete(id);
      });

      stream.on('close', () => {
        buffers.delete(id);
      });
    }

    return output;
  }

  mixChannelStreams(streams: Map<string, Readable>): Readable {
    return this.mix(streams);
  }

  private processMixing(buffers: Map<string, Buffer[]>, output: PassThrough): void {
    const minLength = Math.min(...Array.from(buffers.values()).map((b) => b.length));

    if (minLength === 0) return;

    for (let i = 0; i < minLength; i++) {
      const mixedPCM = this.mixPCMData(
        Array.from(buffers.values()).map((b) => {
          const chunk = b.shift()!;
          return this.encoder.decode(chunk);
        })
      );

      const mixedOpus = this.encoder.encode(mixedPCM, 960);
      output.write(mixedOpus);
    }
  }

  private mixPCMData(pcmDataArray: Buffer[]): Buffer {
    if (pcmDataArray.length === 0) return Buffer.alloc(0);
    if (pcmDataArray.length === 1) {
      return this.volumeNormalization ? this.normalizeVolume(pcmDataArray[0]) : pcmDataArray[0];
    }

    const length = Math.min(...pcmDataArray.map((d) => d.length));
    const mixed = Buffer.alloc(length);
    const numStreams = pcmDataArray.length;

    if (this.volumeNormalization) {
      pcmDataArray = pcmDataArray.map((data) => this.normalizeVolume(data));
    }

    for (let i = 0; i < length; i += 2) {
      let sum = 0;
      for (const data of pcmDataArray) {
        sum += data.readInt16LE(i);
      }

      const avg = Math.round(sum / numStreams);
      const clamped = Math.max(-32768, Math.min(32767, avg));
      mixed.writeInt16LE(clamped, i);
    }

    return this.volumeNormalization ? this.compressAudio(mixed) : mixed;
  }

  private normalizeVolume(buffer: Buffer): Buffer {
    const normalized = Buffer.alloc(buffer.length);
    const rms = this.calculateRMS(buffer);

    if (rms === 0) return buffer;

    const targetRMS = 32768 * this.targetVolume;
    const scaleFactor = Math.min(targetRMS / rms, 3.0);

    for (let i = 0; i < buffer.length; i += 2) {
      const sample = buffer.readInt16LE(i);
      const scaled = Math.round(sample * scaleFactor);
      const clamped = Math.max(-32768, Math.min(32767, scaled));
      normalized.writeInt16LE(clamped, i);
    }

    return normalized;
  }

  private calculateRMS(buffer: Buffer): number {
    let sum = 0;
    const sampleCount = buffer.length / 2;

    for (let i = 0; i < buffer.length; i += 2) {
      const sample = buffer.readInt16LE(i);
      sum += sample * sample;
    }

    return Math.sqrt(sum / sampleCount) || 0;
  }

  private compressAudio(buffer: Buffer): Buffer {
    const compressed = Buffer.alloc(buffer.length);
    const threshold = 32768 * 0.8;
    const ratio = 4;

    for (let i = 0; i < buffer.length; i += 2) {
      const sample = buffer.readInt16LE(i);
      const absSample = Math.abs(sample);

      let outputSample = sample;
      if (absSample > threshold) {
        const excess = absSample - threshold;
        const compressedExcess = excess / ratio;
        const sign = sample < 0 ? -1 : 1;
        outputSample = sign * (threshold + compressedExcess);
      }

      compressed.writeInt16LE(Math.round(outputSample), i);
    }

    return compressed;
  }
}
