import { ConfigurationError } from './errors.js';
import { LOG_LEVELS, type LogLevel } from './logger.js';

/**
 * Each source channel takes three components on the panel. A message holds forty
 * components and the rest of the panel takes nine, which leaves room for ten.
 */
export const MAX_SUB_BOTS = 10;

const DEFAULT_VOICE_CONNECTION_TIMEOUT = 30_000;

export interface Config {
  mainToken: string;
  subTokens: string[];
  logLevel: LogLevel;
  /** Time allowed for a bot to finish joining a voice channel (ms). */
  voiceConnectionTimeout: number;
}

/** Reads the configuration from environment variables, reporting every problem at once. */
export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];

  const mainToken = read(env, 'DISCORD_TOKEN_MAIN') ?? '';
  if (!mainToken) problems.push('DISCORD_TOKEN_MAIN is not set');
  else if (!looksLikeToken(mainToken)) problems.push('DISCORD_TOKEN_MAIN is not a valid bot token');

  const subEntries = Object.entries(env)
    .map(([name]) => ({
      index: /^DISCORD_TOKEN_SUB_(\d+)$/.exec(name)?.[1],
      name,
      value: read(env, name),
    }))
    .filter((entry): entry is { index: string; name: string; value: string } =>
      Boolean(entry.index && entry.value)
    )
    .sort((a, b) => Number(a.index) - Number(b.index));

  if (subEntries.length === 0) {
    problems.push('At least one sub bot token is required (DISCORD_TOKEN_SUB_1)');
  } else if (subEntries.length > MAX_SUB_BOTS) {
    problems.push(
      `At most ${MAX_SUB_BOTS} sub bot tokens are supported (got ${subEntries.length})`
    );
  }
  for (const entry of subEntries) {
    if (!looksLikeToken(entry.value)) problems.push(`${entry.name} is not a valid bot token`);
  }

  const seen = new Set<string>();
  for (const [name, token] of [
    ['DISCORD_TOKEN_MAIN', mainToken],
    ...subEntries.map((entry) => [entry.name, entry.value] as const),
  ] as const) {
    if (!token) continue;
    if (seen.has(token)) {
      problems.push(`${name} duplicates another token; every bot must be distinct`);
    }
    seen.add(token);
  }

  const logLevel = (read(env, 'LOG_LEVEL') ?? 'info').toLowerCase();
  if (!isLogLevel(logLevel)) {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')} (got "${env.LOG_LEVEL}")`);
  }

  const voiceConnectionTimeout = parsePositiveInteger(
    env,
    'VOICE_CONNECTION_TIMEOUT',
    DEFAULT_VOICE_CONNECTION_TIMEOUT,
    problems
  );

  if (problems.length > 0 || !isLogLevel(logLevel)) throw new ConfigurationError(problems);

  return {
    mainToken,
    subTokens: subEntries.map((entry) => entry.value),
    logLevel,
    voiceConnectionTimeout,
  };
}

function parsePositiveInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  problems: string[]
): number {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    problems.push(`${name} must be a positive integer (got "${raw}")`);
    return fallback;
  }
  return value;
}

/** Treats blank variables, such as the ones `.env.example` leaves empty, as unset. */
function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === '' ? undefined : value;
}

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

/** A bot token starts with the bot's user ID in base64, followed by two more segments. */
function looksLikeToken(token: string): boolean {
  const [id, timestamp, hmac, ...rest] = token.split('.');
  if (!id || !timestamp || !hmac || rest.length > 0) return false;
  return /^\d{17,20}$/.test(Buffer.from(id, 'base64').toString('utf8'));
}
