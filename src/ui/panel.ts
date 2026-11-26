import { setTimeout as delay } from 'node:timers/promises';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  DiscordAPIError,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Interaction,
  type Message,
  type MessageActionRowComponentBuilder,
  type MessageComponentInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import {
  BUSY,
  EMPTY_TIMEOUT,
  joinFailedMessage,
  type Bridge,
  type EndReason,
} from '../bridge/Bridge.js';
import { inUseMessage, type BridgeManager } from '../bridge/BridgeManager.js';
import { UserError } from '../errors.js';
import { logger } from '../logger.js';

export const COMMAND_NAME = 'vc-bridge';

const ID = {
  open: 'vcb:open',
  sources: 'vcb:sources',
  toggle: 'vcb:toggle:',
  disconnect: 'vcb:disconnect',
  help: 'vcb:help',
} as const;

/** How long shutdown waits for the panels to show that the bridges have ended. */
const REDRAW_TIMEOUT = 5_000;

const COLOR_IDLE = 0x5865f2;
const COLOR_ACTIVE = 0x57f287;

const CONNECTING = '接続中…';
const NOT_IN_VOICE = 'VCに参加してから使用してください。';

/** Errors meaning the panel message can no longer be edited. */
const GONE_CODES: ReadonlySet<unknown> = new Set([
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
]);

/** Endings that nobody asked for, shown on the panel so that everyone learns of them. */
const END_NOTICES: Partial<Record<EndReason, string>> = {
  empty: '使用されていないため、切断しました',
  'output-lost': '音声を流していたVCとの接続が切れました',
  'sources-lost': '聴いていたVCとの接続がすべて切れました',
  'player-stopped': 'エラーが発生したため、切断しました',
  shutdown: 'Botが停止しました',
};

const HELP_TEXT = [
  'ほかのVCの音声を、今いるVCで聴けるBotです。',
  '',
  '**始め方**',
  '1. VCに参加する',
  '2. パネルで、聴きたいVCを選ぶ',
  '',
  '**中継中の操作**',
  '- 聴くVCを選び直す：聴くVCを足したり外したりする',
  '- ON/OFF：VCごとに、聴くかどうかを切り替える',
  '- 切断：中継を終える',
  '',
  '**補足**',
  '- 中継中は、同じVCにいる人だけが操作できる',
  '- 選べるのは、自分が参加できるVCだけ',
  `- 全員がVCから抜けて${EMPTY_TIMEOUT / 1000}秒たつと、自動で切断する`,
].join('\n');

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

interface PanelView {
  components: ContainerBuilder[];
  flags: MessageFlags.IsComponentsV2;
}

export function buildCommand(): RESTPostAPIChatInputApplicationCommandsJSONBody {
  return new SlashCommandBuilder()
    .setName(COMMAND_NAME)
    .setDescription('ほかのVCの音声を聴くパネルを出す')
    .setContexts(InteractionContextType.Guild)
    .toJSON();
}

/**
 * The panel is a public reply to /vc-bridge, so that everyone in that channel can see what is
 * being listened to. Each guild has one panel at most. Interactions answer with the new
 * panel themselves; the bot edits it on its own only for changes that nobody made.
 */
export class Panel {
  private readonly manager: BridgeManager;
  private readonly panels = new Map<string, Message<true>>();
  /** Why a guild's last bridge ended, if nobody ended it; shown on the idle panel. */
  private readonly endNotices = new Map<string, string>();

  constructor(manager: BridgeManager) {
    this.manager = manager;
    manager.on('lose', (guildId) => void this.refresh(guildId));
    manager.on('end', (guildId, reason) => {
      const notice = END_NOTICES[reason];
      if (!notice) {
        this.endNotices.delete(guildId);
        return;
      }
      this.endNotices.set(guildId, notice);
      // Shutdown waits for the edits in redrawAll.
      if (reason !== 'shutdown') void this.refresh(guildId);
    });
  }

  async handle(interaction: Interaction): Promise<void> {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === COMMAND_NAME) await this.onCommand(interaction);
    } else if (interaction.isMessageComponent()) {
      if (interaction.customId.startsWith('vcb:')) await this.onComponent(interaction);
    }
  }

  /**
   * Redraws every panel once the bridges have been closed for shutdown. A panel is left
   * usable, so that the bot takes it over when it starts again and someone uses it.
   */
  async redrawAll(): Promise<void> {
    const edits = [...this.panels.keys()].map((guildId) => this.refresh(guildId));
    await Promise.race([
      Promise.allSettled(edits),
      delay(REDRAW_TIMEOUT, undefined, { ref: false }),
    ]);
  }

  private async onCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({
        content: 'サーバー内で使用してください。',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const refusal = this.commandRefusal(interaction);
    if (refusal) {
      await interaction.reply({ content: refusal, flags: MessageFlags.Ephemeral });
      return;
    }

    const { guild } = interaction;
    this.endNotices.delete(guild.id);
    await interaction.deferReply();
    const message = await interaction.editReply(this.render(guild));
    const previous = this.panels.get(guild.id);
    this.panels.set(guild.id, message);
    if (previous) await deleteQuietly(previous);
  }

  /**
   * Only people in a voice channel may post the panel, and while a bridge is in use only the
   * people listening to it, since posting moves the panel away from where it was.
   */
  private commandRefusal(interaction: ChatInputCommandInteraction<'cached'>): string | undefined {
    const { guild, user } = interaction;
    const channelId = guild.voiceStates.cache.get(user.id)?.channelId;
    if (!channelId) return NOT_IN_VOICE;
    const bridge = this.manager.get(guild.id);
    if (bridge && bridge.outputChannelId !== channelId) return inUseMessage(bridge.outputChannelId);
    if (this.manager.isOpening(guild.id)) return BUSY;

    // The reply needs no permission, but the bot edits the panel on its own as itself.
    if (!interaction.appPermissions.has(PermissionFlagsBits.ViewChannel)) {
      return 'Botがこのチャンネルを見られないので、ここにはパネルを出せません。';
    }
    return undefined;
  }

  private async onComponent(interaction: MessageComponentInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) return;
    const { guild, message } = interaction;

    const current = this.panels.get(guild.id);
    if (current && current.id !== message.id) {
      await interaction.reply({
        content: `古いパネルなので消しました。今のパネルはこちら: ${current.url}`,
        flags: MessageFlags.Ephemeral,
      });
      await deleteQuietly(message);
      return;
    }
    // A panel posted before the bot restarted.
    if (!current) this.panels.set(guild.id, message);

    if (interaction.customId === ID.help) {
      await interaction.reply({ content: HELP_TEXT, flags: MessageFlags.Ephemeral });
      return;
    }

    let notice: string | undefined;
    try {
      notice = await this.operate(interaction);
    } catch (error) {
      if (error instanceof UserError) {
        notice = error.message;
      } else {
        logger.error('Could not carry out a panel operation', {
          guildId: guild.id,
          customId: interaction.customId,
          error,
        });
        notice = 'エラーが発生しました。';
      }
    }

    // Answering with the whole panel also puts back a menu that still shows a rejected choice.
    const view = this.render(guild);
    try {
      if (interaction.replied || interaction.deferred) await interaction.editReply(view);
      else await interaction.update(view);
      if (notice) await interaction.followUp({ content: notice, flags: MessageFlags.Ephemeral });
    } catch (error) {
      logger.warn('Could not answer a panel operation', { guildId: guild.id, error });
      await this.refresh(guild.id);
    }
  }

  /** Carries out a component interaction, resolving with a notice for the user, if any. */
  private async operate(
    interaction: MessageComponentInteraction<'cached'>
  ): Promise<string | undefined> {
    const { guild, member, customId } = interaction;
    if (interaction.isChannelSelectMenu() && customId === ID.open) return this.open(interaction);

    const bridge = this.manager.get(guild.id);
    // The panel can still show a bridge that has just ended. Answering redraws it.
    if (!bridge) return undefined;
    requireControl(guild, bridge, member.id);
    if (interaction.isChannelSelectMenu()) {
      if (interaction.values.length === 0) {
        bridge.end('requested');
        return undefined;
      }
      const { allowed, rejected } = filterSources(
        guild,
        member,
        bridge.outputChannelId,
        interaction.values,
        new Set(bridge.sourceStates.map((source) => source.channelId))
      );
      const failed = await this.withProgress(interaction, bridge.setSources(allowed));
      return joinFailedNotice([...rejected, ...failed]);
    }
    if (customId === ID.disconnect) bridge.end('requested');
    else if (customId.startsWith(ID.toggle)) bridge.toggleSource(customId.slice(ID.toggle.length));
    return undefined;
  }

  /** Opens a bridge into the voice channel of the member who picked the sources. */
  private async open(
    interaction: ChannelSelectMenuInteraction<'cached'>
  ): Promise<string | undefined> {
    const { guild, member } = interaction;
    const output = guild.voiceStates.cache.get(member.id)?.channel;
    if (!output) throw new UserError(NOT_IN_VOICE);
    if (output.type !== ChannelType.GuildVoice) {
      throw new UserError('ステージチャンネルでは使用できません。');
    }
    const me = guild.members.me;
    if (!me || !output.joinable || !output.permissionsFor(me).has(PermissionFlagsBits.Speak)) {
      throw new UserError(`Botに <#${output.id}> へ参加して発言する権限がありません。`);
    }
    const { allowed, rejected } = filterSources(guild, member, output.id, interaction.values);
    const { failed } = await this.withProgress(
      interaction,
      this.manager.open({ outputChannel: output, sourceChannelIds: allowed })
    );
    return joinFailedNotice([...rejected, ...failed]);
  }

  /** Shows the panel as connecting while the operation runs, and resolves with its result. */
  private async withProgress<T>(
    interaction: MessageComponentInteraction<'cached'>,
    operation: Promise<T>
  ): Promise<T> {
    // A failure that arrives while the progress is shown is still reported by the await below.
    operation.catch(() => undefined);
    try {
      await interaction.update(this.render(interaction.guild));
    } catch (error) {
      logger.warn('Could not show the progress', { guildId: interaction.guildId, error });
    }
    return operation;
  }

  /**
   * Redraws the guild's panel with no interaction to answer. Discord.js sends the edits of
   * one message in order, so the last edit shows the latest state.
   */
  private async refresh(guildId: string): Promise<void> {
    const message = this.panels.get(guildId);
    if (!message) return;
    // The interaction in progress answers with the state it settles in.
    const busy = this.manager.isOpening(guildId) || this.manager.get(guildId)?.isUpdating;
    if (busy) return;
    try {
      await message.edit(this.render(message.guild));
    } catch (error) {
      if (isGone(error)) {
        if (this.panels.get(guildId) === message) this.panels.delete(guildId);
      } else {
        logger.warn('Could not update the panel', { guildId, error });
      }
    }
  }

  /** While connecting, the panel keeps its layout with every control but the help disabled. */
  private render(guild: Guild): PanelView {
    const bridge = this.manager.get(guild.id);
    if (bridge) return this.renderActive(guild, bridge, bridge.isUpdating);
    return this.renderIdle(guild, this.manager.isOpening(guild.id));
  }

  private renderIdle(guild: Guild, connecting: boolean): PanelView {
    const max = this.manager.availableSubBots(guild.id);
    const guide =
      max === 0
        ? '使えるサブBotがいません。管理者に知らせてください。'
        : '選んだVCの音声を中継します';
    const notice = this.endNotices.get(guild.id);

    const select = new ChannelSelectMenuBuilder()
      .setCustomId(ID.open)
      .setChannelTypes(ChannelType.GuildVoice)
      .setPlaceholder(`聴きたいVCを選ぶ（${Math.max(max, 1)}個まで）`)
      .setMinValues(1)
      .setMaxValues(Math.max(max, 1))
      .setDisabled(max === 0 || connecting);

    const lines = notice && !connecting ? [`⚠️ ${notice}`, '', guide] : [guide];
    return panelView(
      card(
        COLOR_IDLE,
        heading(connecting ? CONNECTING : undefined),
        ...lines
      ).addActionRowComponents(row(select), row(helpButton()))
    );
  }

  private renderActive(guild: Guild, bridge: Bridge, connecting: boolean): PanelView {
    const order = guildOrder(guild);
    const sources = bridge.sourceStates.sort((a, b) => order(a.channelId, b.channelId));
    const current = sources.map((source) => source.channelId);
    const max = current.length + this.manager.availableSubBots(guild.id);

    const select = new ChannelSelectMenuBuilder()
      .setCustomId(ID.sources)
      .setChannelTypes(ChannelType.GuildVoice)
      .setPlaceholder(`聴くVCを選び直す（${max}個まで）`)
      .setDefaultChannels(current)
      .setMinValues(0)
      .setMaxValues(max)
      .setDisabled(connecting);
    const disconnect = new ButtonBuilder()
      .setCustomId(ID.disconnect)
      .setLabel('切断')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(connecting);

    const container = card(
      COLOR_ACTIVE,
      heading(connecting ? CONNECTING : '中継中'),
      `<#${bridge.outputChannelId}> へ中継しています`
    )
      .addSeparatorComponents(new SeparatorBuilder())
      .addSectionComponents(
        sources.map(({ channelId, enabled }) =>
          new SectionBuilder()
            .addTextDisplayComponents(text(`${enabled ? '🔊' : '🔇'} <#${channelId}>`))
            .setButtonAccessory(
              new ButtonBuilder()
                .setCustomId(`${ID.toggle}${channelId}`)
                .setLabel(enabled ? 'ON' : 'OFF')
                .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary)
                .setDisabled(connecting)
            )
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addActionRowComponents(row(select), row(disconnect, helpButton()));
    return panelView(container);
  }
}

/** Only the people in the output channel, who hear the bridge, may change it. */
function requireControl(guild: Guild, bridge: Bridge, userId: string): void {
  if (guild.voiceStates.cache.get(userId)?.channelId !== bridge.outputChannelId) {
    throw new UserError(`操作できるのは <#${bridge.outputChannelId}> にいる人だけです。`);
  }
}

/**
 * Keeps the selected channels the member may join themselves, so that nobody can add a
 * channel they could not enter. Channels already being listened to were vetted when they
 * were added and stay. The output channel is skipped. The channels come back in the guild's
 * order, so that the sub bots, lent in order, line up with the channels.
 */
export function filterSources(
  guild: Guild,
  member: GuildMember,
  outputChannelId: string,
  channelIds: readonly string[],
  current: ReadonlySet<string> = new Set()
): { allowed: string[]; rejected: string[] } {
  const allowed: string[] = [];
  const rejected: string[] = [];
  for (const channelId of [...channelIds].sort(guildOrder(guild))) {
    if (channelId === outputChannelId) continue;
    if (current.has(channelId)) {
      allowed.push(channelId);
      continue;
    }
    const channel = guild.channels.cache.get(channelId);
    const permitted =
      channel?.type === ChannelType.GuildVoice &&
      channel
        .permissionsFor(member)
        .has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]);
    (permitted ? allowed : rejected).push(channelId);
  }
  if (allowed.length === 0) throw new UserError('選んだVCはどれも聴けません。');
  return { allowed, rejected };
}

/**
 * Compares voice channels as Discord lists them: channels outside a category first, then by
 * category, then by position. Channels that are gone come last.
 */
function guildOrder(guild: Guild): (a: string, b: string) => number {
  const key = (channelId: string): [number, number] => {
    const channel = guild.channels.cache.get(channelId);
    if (channel?.type !== ChannelType.GuildVoice) {
      return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    }
    return [channel.parent?.rawPosition ?? -1, channel.rawPosition];
  };
  return (a, b) => {
    const [categoryA, positionA] = key(a);
    const [categoryB, positionB] = key(b);
    return categoryA - categoryB || positionA - positionB;
  };
}

function joinFailedNotice(channelIds: readonly string[]): string | undefined {
  return channelIds.length > 0 ? joinFailedMessage(channelIds) : undefined;
}

async function deleteQuietly(message: Message<true>): Promise<void> {
  try {
    await message.delete();
  } catch (error) {
    if (!isGone(error)) {
      logger.warn('Could not delete an old panel', { guildId: message.guildId, error });
    }
  }
}

function isGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && GONE_CODES.has(error.code);
}

function panelView(container: ContainerBuilder): PanelView {
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  };
}

function heading(status?: string): string {
  return status ? `### 🎧 VC Bridge ・ ${status}` : '### 🎧 VC Bridge';
}

/** A container with an accent color whose first block is the given lines. */
function card(color: number, ...lines: string[]): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(text(lines.join('\n')));
}

function text(content: string): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(content);
}

function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}

function helpButton(): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(ID.help)
    .setLabel('ヘルプ')
    .setStyle(ButtonStyle.Secondary);
}
