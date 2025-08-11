import { Config } from '../types';
import { ConfigurationError } from './errors';
import dotenv from 'dotenv';

dotenv.config();

interface ConfigOptions extends Config {
  validateConfig(): void;
}

// Discord UI limitation: 4 rows × 5 buttons = 20 max source channels
const MAX_SUB_BOTS = 20;

export function loadConfig(): ConfigOptions {
  const mainToken = process.env.DISCORD_TOKEN_MAIN;

  const subTokens: string[] = [];
  let index = 1;
  let subToken = process.env[`DISCORD_TOKEN_SUB_${index}`];
  while (subToken && subTokens.length < MAX_SUB_BOTS) {
    subTokens.push(subToken);
    index++;
    subToken = process.env[`DISCORD_TOKEN_SUB_${index}`];
  }

  const botTokens = mainToken && subTokens.length > 0 ? [mainToken, ...subTokens] : [];
  const maxSourceChannels = subTokens.length;

  const guildId = process.env.GUILD_ID;
  const language = process.env.LANGUAGE || 'ja';

  const config: ConfigOptions = {
    botTokens,
    maxSourceChannels,
    guildId,
    language,
    validateConfig() {
      const errors: string[] = [];

      if (!this.botTokens || this.botTokens.length === 0) {
        errors.push(
          'No bot tokens provided. Set DISCORD_TOKEN_MAIN and DISCORD_TOKEN_SUB_1, DISCORD_TOKEN_SUB_2, etc.'
        );
      }

      if (this.botTokens.length < 2) {
        errors.push('At least 2 bot tokens are required (1 main + 1 sub bot minimum)');
      }

      if (this.maxSourceChannels < 1) {
        errors.push(
          `Insufficient sub bots: Need at least 1 sub bot, but only ${this.maxSourceChannels} available`
        );
      }

      this.botTokens.forEach((token, index) => {
        if (!isValidDiscordToken(token)) {
          errors.push(`Bot token ${index + 1} appears to be invalid`);
        }
      });

      if (errors.length > 0) {
        throw new ConfigurationError('Configuration validation failed', errors);
      }
    },
  };

  config.validateConfig();
  return config;
}

function isValidDiscordToken(token: string): boolean {
  if (!token || token.length < 50) {
    return false;
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return false;
  }

  try {
    const userId = Buffer.from(parts[0], 'base64').toString();
    return /^\d+$/.test(userId);
  } catch {
    return false;
  }
}
