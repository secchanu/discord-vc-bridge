import { Client, GatewayIntentBits } from 'discord.js';
import { BotInstance } from '../types';
import { BotInitializationError } from './errors';
import { ExponentialBackoff, CircuitBreaker } from './retryStrategy';
import { logger } from './logger';

export class BotManager {
  private availableBots: BotInstance[] = [];
  private usedBots: Map<string, BotInstance> = new Map();
  private retryStrategies: Map<string, ExponentialBackoff> = new Map();
  private circuitBreakers: Map<string, CircuitBreaker> = new Map();

  constructor(private _tokens: string[]) {}

  async initialize(): Promise<void> {
    logger.info('Initializing sub bot instances', { count: this._tokens.length });

    for (let i = 0; i < this._tokens.length; i++) {
      const token = this._tokens[i];
      const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });

      const botInstance: BotInstance = {
        id: `bot-${i}`,
        client,
        token,
        isConnected: false,
      };

      try {
        await this.loginBot(botInstance);
        this.availableBots.push(botInstance);
      } catch {
        logger.error('Skipping bot due to initialization failure', { botId: botInstance.id });
        await botInstance.client.destroy();
      }
    }

    if (this.availableBots.length < 1) {
      throw new BotInitializationError(
        `Not enough sub bots initialized. Need at least 1, but only ${this.availableBots.length} are available`,
        'multiple',
        { requiredBots: 1, availableBots: this.availableBots.length }
      );
    }

    logger.info('Successfully initialized sub bots', { availableCount: this.availableBots.length });
  }

  private async loginBot(bot: BotInstance): Promise<void> {
    let retryStrategy = this.retryStrategies.get(bot.id);
    if (!retryStrategy) {
      retryStrategy = new ExponentialBackoff(1000, 30000, 2, 3);
      this.retryStrategies.set(bot.id, retryStrategy);
    }

    let circuitBreaker = this.circuitBreakers.get(bot.id);
    if (!circuitBreaker) {
      circuitBreaker = new CircuitBreaker(3, 60000);
      this.circuitBreakers.set(bot.id, circuitBreaker);
    }

    try {
      await circuitBreaker.execute(async () => {
        await retryStrategy.execute(
          async () => {
            await bot.client.login(bot.token);
            if (!bot.client.user) {
              throw new Error('Bot login succeeded but user is null');
            }
          },
          (error, attempt) => {
            logger.warn('Bot login attempt failed', {
              botId: bot.id,
              attempt,
              error: error.message,
            });
          }
        );
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Failed to login bot after retries', { botId: bot.id, error: errorMessage });
      throw new BotInitializationError(
        `Failed to initialize bot ${bot.id}: ${errorMessage}`,
        bot.id,
        error
      );
    }
  }

  getAvailableBot(): BotInstance | null {
    return this.availableBots.shift() || null;
  }

  releaseBot(botId: string): void {
    const bot = this.usedBots.get(botId);
    if (bot) {
      this.usedBots.delete(botId);
      bot.isConnected = false;
      bot.connection = undefined;
      bot.audioPlayer = undefined;
      this.availableBots.push(bot);
    }
  }

  markBotAsUsed(bot: BotInstance): void {
    this.usedBots.set(bot.id, bot);
  }

  getUsedBot(botId: string): BotInstance | undefined {
    return this.usedBots.get(botId);
  }

  async destroyAll(): Promise<void> {
    const allBots = [...this.availableBots, ...this.usedBots.values()];
    for (const bot of allBots) {
      if (bot.connection) {
        bot.connection.destroy();
      }
      await bot.client.destroy();
    }
    this.availableBots = [];
    this.usedBots.clear();
    this.retryStrategies.clear();
    this.circuitBreakers.clear();
  }
}
