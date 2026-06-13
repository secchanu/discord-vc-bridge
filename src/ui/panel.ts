import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  Guild,
  MessageActionRowComponentBuilder,
  MessageComponentInteraction,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  VoiceChannel,
} from 'discord.js';
import { BridgeEndReason } from '../bridge/Bridge';
import { BridgeManager } from '../bridge/BridgeManager';
import { Config } from '../config';
import { UserFacingError } from '../errors';
import { i18n } from '../i18n';
import { logger, errorMessage } from '../logger';
import { replyError } from './respond';

export interface PanelContext {
  bridgeManager: BridgeManager;
  config: Config;
}

const SELECT_PAGE_SIZE = 25; // Discord select menu option limit
const BUTTONS_PER_ROW = 5; // Discord action row button limit
const BUTTON_LABEL_MAX = 20;

interface PanelState {
  page: number;
}

interface PanelSession {
  stop: (reason: string) => void;
  state: PanelState;
}

interface PanelView {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

const panelSessions = new Map<string, PanelSession>();

export function getPanelCommandData(): SlashCommandBuilder {
  return new SlashCommandBuilder().setName('panel').setDescription(i18n.t('panel.description'));
}

export async function executePanelCommand(
  interaction: ChatInputCommandInteraction,
  ctx: PanelContext
): Promise<void> {
  const userId = interaction.user.id;
  const guild = interaction.guild;
  if (!guild) {
    throw new UserFacingError('Panel used outside a guild', i18n.t('errors.guildOnly'));
  }

  panelSessions.get(userId)?.stop('replaced');

  const view = renderHome(guild, userId, ctx);
  await interaction.reply({
    embeds: view.embeds,
    components: view.components,
    flags: MessageFlags.Ephemeral,
  });
  const message = await interaction.fetchReply();

  const state: PanelState = { page: 0 };
  const collector = message.createMessageComponentCollector({
    filter: (component: MessageComponentInteraction) => component.user.id === userId,
    time: ctx.config.panelTimeout,
  });
  const session: PanelSession = { stop: (reason) => collector.stop(reason), state };
  panelSessions.set(userId, session);

  collector.on('collect', (component) => {
    void handleComponent(component, ctx, state);
  });
  collector.on('end', (_collected, reason) => {
    if (panelSessions.get(userId) === session) {
      panelSessions.delete(userId);
    }
    if (reason === 'time') {
      // Best effort: the interaction token may be about to expire.
      void interaction
        .editReply({ content: i18n.t('panel.expired'), embeds: [], components: [] })
        .catch(() => undefined);
    }
  });
}

async function handleComponent(
  component: MessageComponentInteraction,
  ctx: PanelContext,
  state: PanelState
): Promise<void> {
  try {
    if (component.isButton()) {
      await handleButton(component, ctx, state);
    } else if (component.isStringSelectMenu()) {
      await handleSelect(component, ctx);
    }
  } catch (error) {
    await replyError(component, error);
  }
}

async function handleButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
  state: PanelState
): Promise<void> {
  const userId = interaction.user.id;
  const guild = interaction.guild;
  if (!guild) return;

  const id = interaction.customId;

  if (id === 'connect') {
    const outputChannel = requireUserVoiceChannel(guild, userId);
    state.page = 0;
    await interaction.update(renderChannelSelect(guild, outputChannel.id, state, ctx));
    return;
  }

  if (id === 'page_prev' || id === 'page_next') {
    const outputChannel = requireUserVoiceChannel(guild, userId);
    state.page += id === 'page_next' ? 1 : -1;
    await interaction.update(renderChannelSelect(guild, outputChannel.id, state, ctx));
    return;
  }

  if (id === 'back' || id === 'refresh') {
    await interaction.update({ content: null, ...renderHome(guild, userId, ctx) });
    return;
  }

  if (id === 'disconnect') {
    ctx.bridgeManager.destroy(userId);
    await interaction.update({ content: null, ...renderHome(guild, userId, ctx) });
    return;
  }

  if (id === 'help') {
    await interaction.reply({ content: i18n.t('panel.helpText'), flags: MessageFlags.Ephemeral });
    return;
  }

  if (id === 'close') {
    await interaction.update({ content: i18n.t('panel.closed'), embeds: [], components: [] });
    panelSessions.get(userId)?.stop('closed');
    return;
  }

  if (id.startsWith('toggle:')) {
    const channelId = id.slice('toggle:'.length);
    ctx.bridgeManager.getBridge(userId)?.toggleSource(channelId);
    await interaction.update({ content: null, ...renderHome(guild, userId, ctx) });
  }
}

async function handleSelect(
  interaction: StringSelectMenuInteraction,
  ctx: PanelContext
): Promise<void> {
  if (interaction.customId !== 'channel_select') return;
  const guild = interaction.guild;
  if (!guild) return;
  const userId = interaction.user.id;

  const outputChannel = requireUserVoiceChannel(guild, userId);

  const selected: VoiceChannel[] = [];
  for (const channelId of interaction.values) {
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildVoice) {
      throw new UserFacingError(
        `Selected channel ${channelId} is unavailable`,
        i18n.t('connect.channelGone')
      );
    }
    // The user may have moved into one of the selected channels meanwhile.
    if (channel.id === outputChannel.id) continue;
    selected.push(channel);
  }
  if (selected.length === 0) {
    throw new UserFacingError('No valid source channels selected', i18n.t('connect.channelGone'));
  }

  await interaction.update({ content: i18n.t('panel.connecting'), embeds: [], components: [] });

  try {
    const bridge = await ctx.bridgeManager.create(userId, outputChannel, selected);

    bridge.once('ended', (reason: BridgeEndReason) => {
      if (reason === 'output-disconnected' || reason === 'source-disconnected') {
        void interaction
          .editReply({ content: i18n.t('panel.bridgeEnded'), embeds: [], components: [] })
          .catch(() => undefined);
      }
    });

    await interaction.editReply({ content: null, ...renderHome(guild, userId, ctx) });
  } catch (error) {
    logger.error('Bridge creation failed', { userId, error: errorMessage(error) });
    const content = error instanceof UserFacingError ? error.userMessage : i18n.t('connect.error');
    await interaction.editReply({ content, embeds: [], components: [] }).catch(() => undefined);
  }
}

function renderHome(guild: Guild, userId: string, ctx: PanelContext): PanelView {
  const bridge = ctx.bridgeManager.getBridge(userId);
  const embed = new EmbedBuilder().setTitle(i18n.t('panel.title')).setTimestamp();
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];

  if (bridge && !bridge.isDestroyed) {
    embed.setColor(0x00ff00);
    embed.addFields({
      name: i18n.t('panel.outputChannel'),
      value: `<#${bridge.outputChannelId}>`,
      inline: true,
    });

    const sourceIds = bridge.sourceChannelIds;
    embed.addFields({
      name: i18n.t('panel.sourceChannels'),
      value: sourceIds
        .map((channelId, index) => {
          const status = bridge.isSourceEnabled(channelId) ? '🔊' : '🔇';
          return `${index + 1}. <#${channelId}> ${status}`;
        })
        .join('\n'),
      inline: false,
    });

    for (let i = 0; i < sourceIds.length; i += BUTTONS_PER_ROW) {
      const row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
      for (const channelId of sourceIds.slice(i, i + BUTTONS_PER_ROW)) {
        const enabled = bridge.isSourceEnabled(channelId);
        const name = guild.channels.cache.get(channelId)?.name ?? channelId;
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`toggle:${channelId}`)
            .setLabel(truncate(name, BUTTON_LABEL_MAX))
            .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Danger)
            .setEmoji(enabled ? '🔊' : '🔇')
        );
      }
      rows.push(row);
    }

    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('disconnect')
          .setLabel(i18n.t('panel.disconnect'))
          .setStyle(ButtonStyle.Danger)
          .setEmoji('🔌'),
        new ButtonBuilder()
          .setCustomId('refresh')
          .setLabel(i18n.t('panel.refresh'))
          .setStyle(ButtonStyle.Primary)
          .setEmoji('🔄'),
        new ButtonBuilder()
          .setCustomId('close')
          .setLabel(i18n.t('panel.close'))
          .setStyle(ButtonStyle.Secondary)
          .setEmoji('❌')
      )
    );
  } else {
    embed.setColor(0xff0000);
    const active = ctx.bridgeManager.getActiveBridge();
    embed.setDescription(
      active
        ? i18n.t('panel.busy', { user: `<@${active.userId}>`, channel: active.outputChannelId })
        : i18n.t('panel.notConnected')
    );

    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('connect')
          .setLabel(i18n.t('panel.connect'))
          .setStyle(ButtonStyle.Success)
          .setEmoji('🔗')
          .setDisabled(Boolean(active)),
        new ButtonBuilder()
          .setCustomId('help')
          .setLabel(i18n.t('panel.help'))
          .setStyle(ButtonStyle.Primary)
          .setEmoji('❓'),
        new ButtonBuilder()
          .setCustomId('close')
          .setLabel(i18n.t('panel.close'))
          .setStyle(ButtonStyle.Secondary)
          .setEmoji('❌')
      )
    );
  }

  return { embeds: [embed], components: rows };
}

function renderChannelSelect(
  guild: Guild,
  excludeChannelId: string,
  state: PanelState,
  ctx: PanelContext
): PanelView {
  const channels = [
    ...guild.channels.cache
      .filter(
        (channel): channel is VoiceChannel =>
          channel.type === ChannelType.GuildVoice && channel.id !== excludeChannelId
      )
      .values(),
  ].sort((a, b) => a.rawPosition - b.rawPosition || a.name.localeCompare(b.name));

  if (channels.length === 0) {
    throw new UserFacingError(
      'No selectable voice channels',
      i18n.t('connect.noAvailableChannels')
    );
  }

  const totalPages = Math.ceil(channels.length / SELECT_PAGE_SIZE);
  state.page = Math.min(Math.max(state.page, 0), totalPages - 1);
  const pageChannels = channels.slice(
    state.page * SELECT_PAGE_SIZE,
    (state.page + 1) * SELECT_PAGE_SIZE
  );

  const maxSelectable = Math.max(
    1,
    Math.min(ctx.config.maxSourceChannels, ctx.bridgeManager.availableSubBots, pageChannels.length)
  );

  const select = new StringSelectMenuBuilder()
    .setCustomId('channel_select')
    .setPlaceholder(truncate(i18n.t('panel.selectPlaceholder', { max: maxSelectable }), 150))
    .setMinValues(1)
    .setMaxValues(maxSelectable)
    .addOptions(
      pageChannels.map((channel) => ({
        label: truncate(channel.name, 100),
        description: `${channel.members.size} ${i18n.t('connect.membersCount')}`,
        value: channel.id,
      }))
    );

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(select),
  ];

  const navRow = new ActionRowBuilder<MessageActionRowComponentBuilder>();
  if (totalPages > 1) {
    navRow.addComponents(
      new ButtonBuilder()
        .setCustomId('page_prev')
        .setLabel(i18n.t('panel.prev'))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(state.page === 0),
      new ButtonBuilder()
        .setCustomId('page_indicator')
        .setLabel(`${state.page + 1}/${totalPages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId('page_next')
        .setLabel(i18n.t('panel.next'))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(state.page === totalPages - 1)
    );
  }
  navRow.addComponents(
    new ButtonBuilder()
      .setCustomId('back')
      .setLabel(i18n.t('panel.back'))
      .setStyle(ButtonStyle.Secondary)
  );
  rows.push(navRow);

  const embed = new EmbedBuilder()
    .setTitle(i18n.t('panel.title'))
    .setColor(0xffaa00)
    .setDescription(i18n.t('panel.selectPlaceholder', { max: maxSelectable }));

  return { embeds: [embed], components: rows };
}

function requireUserVoiceChannel(guild: Guild, userId: string): VoiceChannel {
  const channel = guild.voiceStates.cache.get(userId)?.channel;
  if (!channel) {
    throw new UserFacingError('User is not in a voice channel', i18n.t('connect.notInVoice'));
  }
  if (channel.type !== ChannelType.GuildVoice) {
    throw new UserFacingError(
      'User is in an unsupported channel type',
      i18n.t('connect.unsupportedChannel')
    );
  }
  return channel;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
