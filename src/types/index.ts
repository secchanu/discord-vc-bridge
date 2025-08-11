import { AudioPlayer, VoiceConnection } from '@discordjs/voice';
import { Client } from 'discord.js';
import { AudioStreamManager } from '../utils/audioStream';

export interface BotInstance {
  id: string;
  client: Client;
  token: string;
  connection?: VoiceConnection;
  audioPlayer?: AudioPlayer;
  isConnected: boolean;
}

export interface BridgeConnection {
  userId: string;
  guildId: string;
  outputChannelId: string;
  sourceChannelIds: string[];
  botInstances: Map<string, BotInstance>;
  isActive: boolean;
  audioEnabled: Map<string, boolean>;
  updateInterval?: NodeJS.Timeout;
  audioStreamManager?: AudioStreamManager;
}

export interface Config {
  botTokens: string[];
  maxSourceChannels: number;
  guildId?: string;
  language: string;
}
