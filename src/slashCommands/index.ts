import { SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import { BotManager } from '../utils/botManager';
import { ConnectionManager } from '../utils/connectionManager';
import { BridgeConnection, Config, BotInstance } from '../types';
import { logger } from '../utils/logger';

export interface SlashCommandContext {
  botManager: BotManager;
  connections: Map<string, BridgeConnection>;
  config: Config;
  mainBot: BotInstance;
  connectionManager: ConnectionManager;
}

export interface SlashCommand {
  data: SlashCommandBuilder | Omit<SlashCommandBuilder, 'addSubcommand' | 'addSubcommandGroup'>;
  execute: (
    interaction: ChatInputCommandInteraction,
    context: SlashCommandContext
  ) => Promise<void>;
}

export async function registerSlashCommands(
  commands: SlashCommand[],
  clientId: string,
  guildId?: string,
  _token?: string
): Promise<void> {
  const { REST, Routes } = await import('discord.js');
  const rest = new REST({ version: '10' });

  if (_token) {
    rest.setToken(_token);
  }

  const commandData = commands.map((command) => command.data.toJSON());

  try {
    logger.info(`Started refreshing ${commandData.length} application (/) commands`);

    if (guildId) {
      await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commandData });
    } else {
      await rest.put(Routes.applicationCommands(clientId), { body: commandData });
    }

    logger.info(`Successfully reloaded ${commandData.length} application (/) commands`);
  } catch (error) {
    logger.error('Error registering slash commands', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
