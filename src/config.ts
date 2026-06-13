import dotenv from 'dotenv';
import { ConfigurationError } from './errors';
import { Language } from './i18n';

dotenv.config();

// Discord component limits: 5 rows per message, 5 buttons per row.
// One row is reserved for control buttons, leaving 4 rows x 5 = 20 toggle buttons.
const MAX_SUB_BOTS = 20;

const DEFAULT_VOICE_CONNECTION_TIMEOUT = 30_000;
const DEFAULT_PANEL_TIMEOUT = 840_000; // interaction tokens expire after 15 minutes

export interface Config {
  mainToken: string;
  subTokens: string[];
  guildId?: string;
  language: Language;
  /** Timeout for a voice connection to become ready (ms). */
  voiceConnectionTimeout: number;
  /** Lifetime of an interactive panel (ms, capped below Discord's 15 min token limit). */
  panelTimeout: number;
  /** Maximum number of source channels (= number of sub bots). */
  maxSourceChannels: number;
}

export function loadConfig(): Config {
  const problems: string[] = [];

  const mainToken = process.env.DISCORD_TOKEN_MAIN ?? '';
  if (!mainToken) {
    problems.push('DISCORD_TOKEN_MAIN is not set');
  } else if (!isValidDiscordToken(mainToken)) {
    problems.push('DISCORD_TOKEN_MAIN appears to be invalid');
  }

  const subTokens: string[] = [];
  for (let index = 1; index <= MAX_SUB_BOTS; index++) {
    const token = process.env[`DISCORD_TOKEN_SUB_${index}`];
    if (!token) break;
    if (!isValidDiscordToken(token)) {
      problems.push(`DISCORD_TOKEN_SUB_${index} appears to be invalid`);
    }
    subTokens.push(token);
  }
  if (subTokens.length === 0) {
    problems.push('At least one sub bot token is required (DISCORD_TOKEN_SUB_1)');
  }

  const language = process.env.LANGUAGE === 'en' ? 'en' : 'ja';

  const voiceConnectionTimeout = parsePositiveInt(
    'VOICE_CONNECTION_TIMEOUT',
    DEFAULT_VOICE_CONNECTION_TIMEOUT,
    problems
  );
  // Ephemeral panels cannot be edited after the interaction token expires (15 min),
  // so the effective panel lifetime is capped slightly below that.
  const panelTimeout = Math.min(
    parsePositiveInt('PANEL_TIMEOUT', DEFAULT_PANEL_TIMEOUT, problems),
    DEFAULT_PANEL_TIMEOUT
  );

  if (problems.length > 0) {
    throw new ConfigurationError('Configuration validation failed', problems);
  }

  return {
    mainToken,
    subTokens,
    guildId: process.env.GUILD_ID || undefined,
    language,
    voiceConnectionTimeout,
    panelTimeout,
    maxSourceChannels: subTokens.length,
  };
}

function parsePositiveInt(name: string, defaultValue: number, problems: string[]): number {
  const raw = process.env[name];
  if (!raw) return defaultValue;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    problems.push(`${name} must be a positive integer (got "${raw}")`);
    return defaultValue;
  }
  return value;
}

function isValidDiscordToken(token: string): boolean {
  if (token.length < 50) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const userId = Buffer.from(parts[0], 'base64').toString('utf8');
    return /^\d+$/.test(userId);
  } catch {
    return false;
  }
}
