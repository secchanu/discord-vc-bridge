import { Client, GatewayIntentBits } from 'discord.js';
import { BotInitializationError } from '../errors';
import { logger, errorMessage } from '../logger';

export interface ManagedBot {
  id: string;
  client: Client;
  token: string;
}

const LOGIN_ATTEMPTS = 3;
const LOGIN_RETRY_BASE_DELAY = 1_000;

/**
 * Owns the sub bot clients and lends them out to bridges.
 * A bot is marked as used the moment it is acquired, so no failure path
 * can leak it; release() is idempotent.
 */
export class BotPool {
  private readonly available: ManagedBot[] = [];
  private readonly used = new Map<string, ManagedBot>();

  constructor(private readonly tokens: string[]) {}

  async initialize(): Promise<void> {
    logger.info('Initializing sub bots', { count: this.tokens.length });

    for (let i = 0; i < this.tokens.length; i++) {
      const bot: ManagedBot = {
        id: `sub-${i + 1}`,
        client: new Client({
          intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
        }),
        token: this.tokens[i],
      };

      try {
        await loginWithRetry(bot);
        this.available.push(bot);
        logger.info('Sub bot ready', { botId: bot.id, tag: bot.client.user?.tag });
      } catch (error) {
        logger.error('Skipping sub bot due to login failure', {
          botId: bot.id,
          error: errorMessage(error),
        });
        await bot.client.destroy();
      }
    }

    if (this.available.length === 0) {
      throw new BotInitializationError('No sub bots could be initialized', 'pool');
    }
  }

  get availableCount(): number {
    return this.available.length;
  }

  acquire(): ManagedBot | null {
    const bot = this.available.shift();
    if (!bot) return null;
    this.used.set(bot.id, bot);
    return bot;
  }

  release(bot: ManagedBot): void {
    if (!this.used.delete(bot.id)) return;
    this.available.push(bot);
  }

  async destroyAll(): Promise<void> {
    const all = [...this.available, ...this.used.values()];
    this.available.length = 0;
    this.used.clear();
    for (const bot of all) {
      await bot.client.destroy();
    }
  }
}

async function loginWithRetry(bot: ManagedBot): Promise<void> {
  for (let attempt = 1; attempt <= LOGIN_ATTEMPTS; attempt++) {
    try {
      await bot.client.login(bot.token);
      return;
    } catch (error) {
      if (attempt === LOGIN_ATTEMPTS) throw error;
      const delay = LOGIN_RETRY_BASE_DELAY * 2 ** (attempt - 1);
      logger.warn('Bot login failed, retrying', {
        botId: bot.id,
        attempt,
        error: errorMessage(error),
      });
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
