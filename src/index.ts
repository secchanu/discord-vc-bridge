import { Client, GatewayIntentBits, Interaction, ActivityType } from 'discord.js';
import { loadConfig } from './utils/config';
import { BotManager } from './utils/botManager';
import { ConnectionManager } from './utils/connectionManager';
import { ErrorHandler } from './utils/errorHandler';
import { BridgeConnection, BotInstance } from './types';
import { i18n, Language } from './utils/i18n';
import { logger } from './utils/logger';
import { registerSlashCommands, SlashCommand, SlashCommandContext } from './slashCommands';
import { panelCommand } from './slashCommands/panel';

const config = loadConfig();
const subBotTokens = config.botTokens.slice(1);
const botManager = new BotManager(subBotTokens);
const connections = new Map<string, BridgeConnection>();
const slashCommands = new Map<string, SlashCommand>();
let mainBotInstance: BotInstance | null = null;
let connectionManager: ConnectionManager;

const mainClient = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

mainClient.once('ready', async () => {
  logger.info('Main bot logged in', { tag: mainClient.user?.tag });

  mainBotInstance = {
    id: 'main',
    client: mainClient,
    token: config.botTokens[0],
    isConnected: false,
  };

  connectionManager = new ConnectionManager(botManager, mainBotInstance);

  mainClient.user?.setActivity('VC Bridge', { type: ActivityType.Listening });
  i18n.setLanguage(config.language as Language);

  if (mainClient.user) {
    try {
      const commandList = Array.from(slashCommands.values());
      await registerSlashCommands(
        commandList,
        mainClient.user.id,
        config.guildId,
        config.botTokens[0]
      );
      logger.info('Slash commands registered successfully');
    } catch (error) {
      logger.error('Failed to register slash commands', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    logger.error('Main client user not available for command registration');
  }
});

mainClient.on('interactionCreate', async (interaction: Interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const command = slashCommands.get(interaction.commandName);
  if (!command) {
    logger.debug('Unknown command received', {
      commandName: interaction.commandName,
      userId: interaction.user.id,
    });
    return;
  }

  const context: SlashCommandContext = {
    botManager,
    connections,
    config,
    mainBot: mainBotInstance!,
    connectionManager,
  };

  try {
    await command.execute(interaction, context);
  } catch (error) {
    logger.error('Command execution failed', {
      commandName: interaction.commandName,
      userId: interaction.user.id,
      error: error instanceof Error ? error.message : String(error),
    });
    await ErrorHandler.handleInteractionError(interaction, error);
  }
});

async function start() {
  try {
    const commands: SlashCommand[] = [panelCommand];

    commands.forEach((cmd) => {
      slashCommands.set(cmd.data.name, cmd);
    });

    await botManager.initialize();

    if (config.botTokens.length === 0) {
      throw new Error('No bot tokens provided');
    }

    await mainClient.login(config.botTokens[0]);
  } catch (error) {
    logger.error('Application startup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
}

process.on('SIGINT', async () => {
  logger.info('Shutting down application');
  await botManager.destroyAll();
  await mainClient.destroy();
  process.exit(0);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at Promise', { reason, promise });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', { error: error.message, stack: error.stack });
  process.exit(1);
});

void start();
