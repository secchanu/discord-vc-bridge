import { generateDependencyReport } from '@discordjs/voice';
import { Events, Routes } from 'discord.js';
import { loginBot, type Bot } from './bots/Bot.js';
import { BotPool } from './bots/BotPool.js';
import { BridgeManager } from './bridge/BridgeManager.js';
import { joinVoice } from './bridge/voice.js';
import { parseConfig } from './config.js';
import { ConfigurationError } from './errors.js';
import { errorMessage, logger } from './logger.js';
import { buildCommand, Panel } from './ui/panel.js';

async function main(): Promise<void> {
  loadEnvFile();
  const config = parseConfig(process.env);
  logger.setLevel(config.logLevel);
  logger.debug('Voice dependencies', { report: generateDependencyReport() });

  const [mainBot, subBots] = await Promise.all([
    loginBot('main', config.mainToken),
    loginSubBots(config.subTokens),
  ]);
  const pool = new BotPool(subBots);
  reportGuildCoverage(mainBot, pool);
  await registerCommand(mainBot);

  const manager = new BridgeManager({
    main: mainBot,
    pool,
    voiceConnectionTimeout: config.voiceConnectionTimeout,
    join: joinVoice,
  });
  const panel = new Panel(manager);
  mainBot.client.on(Events.InteractionCreate, (interaction) => {
    panel.handle(interaction).catch((error: unknown) => {
      logger.error('Interaction handling failed', { error: errorMessage(error) });
    });
  });
  logger.info('VC Bridge is ready', { subBots: subBots.length });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down', { signal });
    manager.closeAll();
    await panel.redrawAll();
    await Promise.allSettled([mainBot, ...subBots].map((bot) => bot.client.destroy()));
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

/** Loads `.env` into process.env when present; variables already set take precedence. */
function loadEnvFile(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Logs in every sub bot, carrying on without the ones that fail. */
async function loginSubBots(tokens: readonly string[]): Promise<Bot[]> {
  const results = await Promise.allSettled(
    tokens.map((token, index) => loginBot(`sub-${index + 1}`, token))
  );
  const bots: Bot[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') bots.push(result.value);
    else {
      logger.error('Sub bot is unavailable', {
        bot: `sub-${index + 1}`,
        error: errorMessage(result.reason),
      });
    }
  });
  if (bots.length === 0) throw new Error('No sub bot could log in');
  return bots;
}

/** Warns about guilds where the main bot cannot do anything for lack of sub bots. */
function reportGuildCoverage(mainBot: Bot, pool: BotPool): void {
  for (const guild of mainBot.client.guilds.cache.values()) {
    const subBots = pool.all.filter((bot) => bot.client.guilds.cache.has(guild.id)).length;
    if (subBots === 0) {
      logger.warn('No sub bot is a member of this guild', { guildId: guild.id, name: guild.name });
    } else {
      logger.info('Guild ready', { guildId: guild.id, name: guild.name, subBots });
    }
  }
}

async function registerCommand(mainBot: Bot): Promise<void> {
  const { client } = mainBot;
  await client.rest.put(Routes.applicationCommands(client.user.id), { body: [buildCommand()] });
  logger.info('Slash command registered');
}

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason: errorMessage(reason) });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { error: error.message, stack: error.stack });
  process.exit(1);
});

main().catch((error: unknown) => {
  if (error instanceof ConfigurationError) logger.error(error.message);
  else logger.error('Startup failed', { error: errorMessage(error) });
  process.exit(1);
});
