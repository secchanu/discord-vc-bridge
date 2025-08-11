import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  VoiceChannel,
  ButtonInteraction,
  StringSelectMenuInteraction,
  Message,
  MessageFlags,
  MessageComponentInteraction,
} from 'discord.js';
import { SlashCommand, SlashCommandContext } from './index';
import { BridgeConnection } from '../types';
import { i18n } from '../utils/i18n';
import { ErrorHandler, ErrorType } from '../utils/errorHandler';
import { logger } from '../utils/logger';

interface PanelState {
  message?: Message;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  collector?: any;
}

const panelStates = new Map<string, PanelState>();

export const panelCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('panel')
    .setDescription(i18n.t('commands.panel.description')),

  async execute(interaction: ChatInputCommandInteraction, context: SlashCommandContext) {
    const { connectionManager } = context;
    const userId = interaction.user.id;

    try {
      // Clean up existing panel if any
      const existingPanel = panelStates.get(userId);
      if (existingPanel?.collector) {
        existingPanel.collector.stop();
      }

      const connection = connectionManager.getConnection(userId);
      await interaction.reply({
        embeds: [createPanelEmbed(connection)],
        components: createPanelComponents(connection),
        flags: MessageFlags.Ephemeral,
      });

      const message = await interaction.fetchReply();

      const collector = message.createMessageComponentCollector({
        filter: (i: MessageComponentInteraction) => i.user.id === userId,
        time: 900000, // 15 minutes
      });

      panelStates.set(userId, { message, collector });

      collector.on('collect', async (i: MessageComponentInteraction) => {
        try {
          if (i.isButton()) {
            await handleButtonInteraction(i, context);
          } else if (i.isStringSelectMenu()) {
            await handleSelectMenuInteraction(i, context);
          }
        } catch (error) {
          await ErrorHandler.handleInteractionError(i as ButtonInteraction, error);
        }
      });

      collector.on('end', () => {
        panelStates.delete(userId);
      });
    } catch (error) {
      await ErrorHandler.handleInteractionError(interaction, error);
    }
  },
};

function createPanelEmbed(connection?: BridgeConnection): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(i18n.t('commands.panel.title'))
    .setColor(connection ? 0x00ff00 : 0xff0000)
    .setTimestamp();

  if (connection) {
    embed.addFields({
      name: i18n.t('commands.status.outputChannel'),
      value: `<#${connection.outputChannelId}>`,
      inline: true,
    });

    if (connection.sourceChannelIds.length > 0) {
      const channelStatuses = connection.sourceChannelIds
        .map((channelId, index) => {
          const isEnabled = connection.audioEnabled.get(channelId) ?? true;
          const status = isEnabled ? '🔊' : '🔇';
          return `${index + 1}. <#${channelId}> ${status}`;
        })
        .join('\n');

      embed.addFields({
        name: i18n.t('commands.status.sourceChannels'),
        value: channelStatuses,
        inline: false,
      });
    }
  } else {
    embed.setDescription(i18n.t('commands.panel.notConnected'));
  }

  return embed;
}

function createPanelComponents(
  connection?: BridgeConnection
): ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];

  if (connection) {
    // Audio toggle buttons for each connected channel (multiple rows support)
    if (connection.sourceChannelIds.length > 0) {
      // Discord UI limit: 5 buttons per row, reserve last row for controls
      const BUTTONS_PER_ROW = 5;
      for (let i = 0; i < connection.sourceChannelIds.length; i += BUTTONS_PER_ROW) {
        const toggleRow = new ActionRowBuilder<ButtonBuilder>();
        const channelsInRow = connection.sourceChannelIds.slice(i, i + BUTTONS_PER_ROW);

        channelsInRow.forEach((channelId, index) => {
          const globalIndex = i + index; // Overall index for numbering
          const isEnabled = connection.audioEnabled.get(channelId) ?? true;
          toggleRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`toggle_${channelId}`)
              .setLabel(`Ch ${globalIndex + 1}`)
              .setStyle(isEnabled ? ButtonStyle.Success : ButtonStyle.Danger)
              .setEmoji(isEnabled ? '🔊' : '🔇')
          );
        });

        rows.push(toggleRow);
      }
    }

    // Control buttons
    const controlRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('disconnect')
        .setLabel(i18n.t('commands.panel.disconnect'))
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🔌'),
      new ButtonBuilder()
        .setCustomId('refresh')
        .setLabel(i18n.t('commands.panel.refresh'))
        .setStyle(ButtonStyle.Primary)
        .setEmoji('🔄'),
      new ButtonBuilder()
        .setCustomId('close')
        .setLabel(i18n.t('commands.panel.close'))
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('❌')
    );

    rows.push(controlRow);
  } else {
    // Not connected - show connect button
    const connectRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('connect')
        .setLabel(i18n.t('commands.panel.connect'))
        .setStyle(ButtonStyle.Success)
        .setEmoji('🔗'),
      new ButtonBuilder()
        .setCustomId('help')
        .setLabel(i18n.t('commands.panel.help'))
        .setStyle(ButtonStyle.Primary)
        .setEmoji('❓'),
      new ButtonBuilder()
        .setCustomId('close')
        .setLabel(i18n.t('commands.panel.close'))
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('❌')
    );

    rows.push(connectRow);
  }

  return rows;
}

async function handleButtonInteraction(
  interaction: ButtonInteraction,
  context: SlashCommandContext
): Promise<void> {
  const { connectionManager } = context;
  const userId = interaction.user.id;
  const connection = connectionManager.getConnection(userId);

  try {
    switch (interaction.customId) {
      case 'connect':
        await handleConnect(interaction, context);
        break;

      case 'disconnect':
        await handleDisconnect(interaction, context);
        break;

      case 'refresh':
        await interaction.update({
          embeds: [createPanelEmbed(connection)],
          components: createPanelComponents(connection),
        });
        break;

      case 'help':
        await interaction.reply({
          content: i18n.t('commands.panel.helpText'),
          flags: MessageFlags.Ephemeral,
        });
        break;

      case 'close': {
        const panel = panelStates.get(userId);
        if (panel?.collector) {
          panel.collector.stop();
        }
        await interaction.update({
          content: i18n.t('commands.panel.closed'),
          embeds: [],
          components: [],
        });
        break;
      }

      default: {
        // Handle toggle buttons
        if (interaction.customId.startsWith('toggle_')) {
          const channelId = interaction.customId.replace('toggle_', '');
          await connectionManager.toggleChannelAudio(userId, channelId);

          const updatedConnection = connectionManager.getConnection(userId);
          await interaction.update({
            embeds: [createPanelEmbed(updatedConnection)],
            components: createPanelComponents(updatedConnection),
          });
        }
      }
    }
  } catch (error) {
    await ErrorHandler.handleInteractionError(interaction, error);
  }
}

async function handleConnect(
  interaction: ButtonInteraction,
  context: SlashCommandContext
): Promise<void> {
  const { config, connectionManager } = context;

  try {
    if (!interaction.member || typeof interaction.member === 'string') {
      throw ErrorHandler.createError(
        ErrorType.VALIDATION,
        'Invalid member object',
        i18n.t('errors.invalidMember')
      );
    }

    const member = interaction.guild!.members.cache.get(interaction.member.user.id);
    if (!member?.voice.channel) {
      throw ErrorHandler.createError(
        ErrorType.VALIDATION,
        'User not in voice channel',
        i18n.t('commands.connect.notInVoice')
      );
    }

    const outputChannel = member.voice.channel as VoiceChannel;
    const availableChannels = connectionManager.getAvailableChannels(
      interaction.guild!,
      outputChannel.id
    );

    if (availableChannels.length === 0) {
      throw ErrorHandler.createError(
        ErrorType.RESOURCE,
        'No available voice channels',
        i18n.t('commands.connect.noAvailableChannels')
      );
    }

    // Create select menu for channel selection
    const options = availableChannels.slice(0, 25).map((channel) => ({
      label: channel.name,
      description: `${channel.members.size} ${i18n.t('commands.connect.membersCount')}`,
      value: channel.id,
    }));

    const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('channel_select')
        .setPlaceholder(
          i18n.t('commands.connect.selectChannels', { max: config.maxSourceChannels })
        )
        .setMinValues(1)
        .setMaxValues(Math.min(config.maxSourceChannels, options.length))
        .addOptions(options)
    );

    await interaction.update({
      embeds: [createPanelEmbed()],
      components: [selectRow],
    });
  } catch (error) {
    await ErrorHandler.handleInteractionError(interaction, error);
  }
}

async function handleSelectMenuInteraction(
  interaction: StringSelectMenuInteraction,
  context: SlashCommandContext
): Promise<void> {
  if (interaction.customId !== 'channel_select') return;

  const { connectionManager } = context;
  const userId = interaction.user.id;

  try {
    const member = interaction.guild!.members.cache.get(userId);
    if (!member?.voice.channel) {
      throw ErrorHandler.createError(
        ErrorType.VALIDATION,
        'User not in voice channel during connection',
        i18n.t('commands.connect.notInVoice')
      );
    }

    const outputChannel = member.voice.channel as VoiceChannel;
    const selectedChannelIds = interaction.values;

    await interaction.update({
      content: i18n.t('commands.panel.connecting'),
      embeds: [],
      components: [],
    });

    const connection = await connectionManager.createConnection(
      userId,
      interaction.guild!.id,
      outputChannel,
      selectedChannelIds
    );

    await interaction.editReply({
      content: null,
      embeds: [createPanelEmbed(connection)],
      components: createPanelComponents(connection),
    });
  } catch (error) {
    logger.error('Connection error occurred', {
      error: error instanceof Error ? error.message : String(error),
    });

    await interaction.editReply({
      content: i18n.t('commands.connect.error'),
      embeds: [],
      components: [],
    });
  }
}

async function handleDisconnect(
  interaction: ButtonInteraction,
  context: SlashCommandContext
): Promise<void> {
  const { connectionManager } = context;
  const userId = interaction.user.id;

  try {
    connectionManager.disconnectConnection(userId);

    await interaction.update({
      embeds: [createPanelEmbed()],
      components: createPanelComponents(),
    });
  } catch (error) {
    await ErrorHandler.handleInteractionError(interaction, error);
  }
}
