import {
  ActivityType,
  Client,
  GatewayIntentBits,
  Interaction,
  MessageFlags,
  REST,
  Routes,
} from 'discord.js';
import { loadConfig } from './config';
import { BotPool, ManagedBot } from './bots/BotPool';
import { BridgeManager } from './bridge/BridgeManager';
import { i18n } from './i18n';
import { logger, errorMessage } from './logger';
import { executePanelCommand, getPanelCommandData, PanelContext } from './ui/panel';
import { replyError } from './ui/respond';

async function main(): Promise<void> {
  const config = loadConfig();
  i18n.setLanguage(config.language);

  const pool = new BotPool(config.subTokens);
  await pool.initialize();

  const mainClient = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  let panelContext: PanelContext | null = null;

  mainClient.once('ready', async () => {
    const user = mainClient.user;
    if (!user) {
      logger.error('Main client ready without a user');
      process.exit(1);
    }
    logger.info('Main bot logged in', { tag: user.tag });
    user.setActivity('VC Bridge', { type: ActivityType.Listening });

    const mainBot: ManagedBot = { id: 'main', client: mainClient, token: config.mainToken };
    panelContext = { bridgeManager: new BridgeManager(mainBot, pool, config), config };

    try {
      const rest = new REST({ version: '10' }).setToken(config.mainToken);
      const body = [getPanelCommandData().toJSON()];
      if (config.guildId) {
        await rest.put(Routes.applicationGuildCommands(user.id, config.guildId), { body });
      } else {
        await rest.put(Routes.applicationCommands(user.id), { body });
      }
      logger.info('Slash commands registered');
    } catch (error) {
      logger.error('Failed to register slash commands', { error: errorMessage(error) });
    }
  });

  mainClient.on('interactionCreate', async (interaction: Interaction) => {
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName !== 'panel') return;

    if (!panelContext) {
      await interaction.reply({
        content: i18n.t('errors.notReady'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      await executePanelCommand(interaction, panelContext);
    } catch (error) {
      await replyError(interaction, error);
    }
  });

  await mainClient.login(config.mainToken);

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('Shutting down', { signal });
    panelContext?.bridgeManager.destroyAll();
    await pool.destroyAll();
    await mainClient.destroy();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason: errorMessage(reason) });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { error: error.message, stack: error.stack });
  process.exit(1);
});

main().catch((error: unknown) => {
  logger.error('Application startup failed', { error: errorMessage(error) });
  process.exit(1);
});
