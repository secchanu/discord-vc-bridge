import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ChannelType,
  ComponentType,
  MessageFlags,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Interaction,
} from 'discord.js';
import { BridgeManager } from '../bridge/BridgeManager.js';
import { MAX_SUB_BOTS } from '../config.js';
import { UserError } from '../errors.js';
import { fakeBridgeDeps, GUILD, OUTPUT } from '../testing/bridge.js';
import { COMMAND_NAME, filterSources, Panel } from './panel.js';

const member = {} as unknown as GuildMember;

/**
 * A guild whose voice channels grant the member exactly the listed permissions. The channels
 * are outside any category in the listed order, unless `layout` gives their category's
 * position (null for none) and their own position.
 */
function guildWith(
  channels: Record<string, bigint[]>,
  layout: Record<string, [category: number | null, position: number]> = {}
): Guild {
  const cache = new Map(
    Object.entries(channels).map(([id, granted], index) => {
      const [category, position] = layout[id] ?? [null, index];
      return [
        id,
        {
          type: ChannelType.GuildVoice,
          parent: category === null ? null : { rawPosition: category },
          rawPosition: position,
          permissionsFor: () => ({
            has: (required: bigint[]) => required.every((flag) => granted.includes(flag)),
          }),
        },
      ];
    })
  );
  return { channels: { cache } } as unknown as Guild;
}

const { ViewChannel, Connect } = PermissionFlagsBits;

describe('filterSources', () => {
  test('自分が閲覧・接続できないVCや存在しないVCはソースにできない', () => {
    const guild = guildWith({ open: [ViewChannel, Connect], viewOnly: [ViewChannel], hidden: [] });

    assert.deepEqual(
      filterSources(guild, member, 'output', ['open', 'viewOnly', 'hidden', 'gone']),
      {
        allowed: ['open'],
        rejected: ['viewOnly', 'hidden', 'gone'],
      }
    );
  });

  test('出力先のVCは選ばれていてもソースから外す', () => {
    const guild = guildWith({ output: [ViewChannel, Connect], other: [ViewChannel, Connect] });

    assert.deepEqual(filterSources(guild, member, 'output', ['output', 'other']), {
      allowed: ['other'],
      rejected: [],
    });
  });

  test('既に聴いているVCは、選び直した人が参加できなくてもソースに残す', () => {
    const guild = guildWith({ secret: [], added: [] });

    assert.deepEqual(
      filterSources(guild, member, 'output', ['secret', 'added'], new Set(['secret'])),
      { allowed: ['secret'], rejected: ['added'] }
    );
  });

  test('ソースは選んだ順ではなく、サーバーでVCが並ぶ順（カテゴリ外、カテゴリの順、カテゴリ内の順）にする', () => {
    const all = [ViewChannel, Connect];
    const guild = guildWith(
      { lobby: all, teamA: all, teamB: all, watch: all },
      { lobby: [null, 9], teamA: [0, 1], teamB: [0, 2], watch: [1, 0] }
    );

    assert.deepEqual(
      filterSources(guild, member, 'output', ['watch', 'teamB', 'lobby', 'teamA']).allowed,
      ['lobby', 'teamA', 'teamB', 'watch']
    );
  });

  test('ソースにできるVCが1つも残らなければ、その旨をユーザーに伝えるエラーにする', () => {
    const guild = guildWith({ hidden: [] });

    assert.throws(() => filterSources(guild, member, 'output', ['hidden']), UserError);
  });
});

interface View {
  components: { toJSON(): unknown }[];
}

interface ComponentJSON {
  custom_id?: string;
  disabled?: boolean;
  content?: string;
  components?: ComponentJSON[];
  accessory?: ComponentJSON;
  type?: number;
  style?: number;
}

/** Every component in the view, outermost first. */
function flatten(view: View): ComponentJSON[] {
  const all: ComponentJSON[] = [];
  const visit = (component: ComponentJSON) => {
    all.push(component);
    component.components?.forEach(visit);
    if (component.accessory) visit(component.accessory);
  };
  for (const component of view.components) visit(component.toJSON() as ComponentJSON);
  return all;
}

function customIds(view: View): string[] {
  return flatten(view).flatMap((component) => component.custom_id ?? []);
}

const LISTEN = 'vcb:listen:';

/** The choices of what to hear, in the order of their buttons. */
function listenChoices(view: View): string[] {
  return customIds(view).flatMap((id) => (id.startsWith(LISTEN) ? id.slice(LISTEN.length) : []));
}

/** The choices of what to hear whose buttons can be pressed. */
function enabledChoices(view: View): string[] {
  return flatten(view).flatMap((component) =>
    !component.disabled && component.custom_id?.startsWith(LISTEN)
      ? component.custom_id.slice(LISTEN.length)
      : []
  );
}

/** Each section's text, with the choice of what to hear and the style of the button beside it. */
function sections(view: View) {
  return flatten(view)
    .filter((component) => component.type === ComponentType.Section)
    .map((section) => ({
      text: (section.components ?? []).map((component) => component.content ?? '').join('\n'),
      choice: section.accessory?.custom_id?.slice(LISTEN.length),
      style: section.accessory?.style,
    }));
}

/** The sections of the sources, each with its channel. */
function sourceRows(view: View) {
  return sections(view).flatMap((section) =>
    section.choice?.startsWith('only:')
      ? [{ ...section, channelId: section.choice.slice('only:'.length) }]
      : []
  );
}

function texts(view: View): string {
  return flatten(view)
    .flatMap((component) => component.content ?? [])
    .join('\n');
}

class FakeMessage {
  readonly id: string;
  readonly guild: Guild;
  readonly channelId: string;
  /** What the message has shown, latest last. */
  readonly views: View[];
  deleted = false;
  private waiters: (() => void)[] = [];

  constructor(id: string, guild: Guild, channelId: string, view: View) {
    this.id = id;
    this.guild = guild;
    this.channelId = channelId;
    this.views = [view];
  }

  get guildId(): string {
    return this.guild.id;
  }

  get url(): string {
    return `https://discord.com/channels/${this.guildId}/${this.channelId}/${this.id}`;
  }

  edit(view: View): Promise<this> {
    this.views.push(view);
    for (const wake of this.waiters.splice(0)) wake();
    return Promise.resolve(this);
  }

  delete(): Promise<this> {
    this.deleted = true;
    return Promise.resolve(this);
  }

  /** Resolves with the first view from the given index on that matches. */
  async viewMatching(from: number, matches: (view: View) => boolean): Promise<View> {
    for (;;) {
      const found = this.views.slice(from).find(matches);
      if (found) return found;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

interface Reply {
  content: string;
  flags?: number;
}

/**
 * A panel whose /vc-bridge replies land in a text channel where the bot has every permission.
 * The member 'listener' is in the output channel, 'outsider' is in another voice channel, and
 * 'absent' is in none. Everyone may join the voice channels 'a' and 'b', and nobody 'locked'.
 */
function panelSetup(subBots?: number) {
  const fakes = fakeBridgeDeps({ subBots });
  const manager = new BridgeManager(fakes.deps);
  const panel = new Panel(manager);
  const messages: FakeMessage[] = [];
  const voiceChannel = (rawPosition: number, joinable: boolean) => ({
    type: ChannelType.GuildVoice,
    parent: null,
    rawPosition,
    joinable,
    permissionsFor: () => ({ has: () => joinable }),
  });
  const output = Object.assign(fakes.outputChannel(), voiceChannel(9, true));
  const guild = {
    id: GUILD,
    members: { me: {} },
    channels: {
      cache: new Map([
        ['a', voiceChannel(0, true)],
        ['b', voiceChannel(1, true)],
        ['locked', voiceChannel(2, false)],
      ]),
    },
    voiceStates: {
      cache: new Map([
        ['listener', { channelId: OUTPUT, channel: output }],
        ['outsider', { channelId: 'elsewhere' }],
      ]),
    },
  } as unknown as Guild;
  const post = (view: View) => {
    const message = new FakeMessage(`message-${messages.length + 1}`, guild, 'text', view);
    messages.push(message);
    return message;
  };

  /** Runs /vc-bridge, resolving with what only the user was told. */
  const runCommand = async (userId = 'listener') => {
    const replies: Reply[] = [];
    await panel.handle({
      isChatInputCommand: () => true,
      commandName: COMMAND_NAME,
      inCachedGuild: () => true,
      guild,
      user: { id: userId },
      appPermissions: { has: () => true },
      reply: (reply: Reply) => {
        replies.push(reply);
        return Promise.resolve();
      },
      deferReply: () => Promise.resolve(),
      editReply: (view: View) => Promise.resolve(post(view)),
    } as unknown as Interaction);
    return replies;
  };

  /**
   * Presses a button on the message, or picks `values` in its channel menu, resolving with
   * what only the presser was told.
   */
  const press = async (
    message: FakeMessage,
    customId: string,
    userId: string,
    values?: string[]
  ) => {
    const replies: Reply[] = [];
    await panel.handle({
      isChatInputCommand: () => false,
      isMessageComponent: () => true,
      isChannelSelectMenu: () => values !== undefined,
      values,
      inCachedGuild: () => true,
      customId,
      guild,
      message,
      member: { id: userId },
      replied: false,
      deferred: false,
      reply: (reply: Reply) => {
        replies.push(reply);
        return Promise.resolve();
      },
      update: (view: View) => message.edit(view),
      followUp: (reply: Reply) => {
        replies.push(reply);
        return Promise.resolve();
      },
    } as unknown as Interaction);
    return replies;
  };

  const open = (sourceChannelIds = ['a', 'b']) =>
    manager.open({ outputChannel: fakes.outputChannel(), sourceChannelIds });
  return { panel, manager, messages, post, runCommand, press, open, onLost: fakes.onLost };
}

/** A missing edit leaves the test waiting, so it fails by timing out. */
const WAITS_FOR_EDIT = { timeout: 5_000 };

describe('Panel', () => {
  test('/vc-bridge を実行し直すと、前のパネルを消して新しいパネルを出す', async () => {
    const { messages, runCommand } = panelSetup();

    await runCommand();
    await runCommand();

    assert.deepEqual(
      messages.map((message) => message.deleted),
      [true, false]
    );
  });

  test('VCにいない人は /vc-bridge でパネルを出せない', async () => {
    const { messages, runCommand } = panelSetup();

    const replies = await runCommand('absent');

    assert.equal(messages.length, 0);
    assert.equal(replies[0]?.flags, MessageFlags.Ephemeral);
  });

  test('ブリッジを使っている間は、音声を流しているVCにいない人は /vc-bridge でパネルを動かせない', async () => {
    const { messages, runCommand, open } = panelSetup();
    await runCommand();
    const { bridge } = await open();
    try {
      const replies = await runCommand('outsider');

      assert.deepEqual(
        messages.map((message) => message.deleted),
        [false]
      );
      assert.equal(replies[0]?.flags, MessageFlags.Ephemeral);
    } finally {
      bridge.end('requested');
    }
  });

  test('パネルで聴きたいVCを選ぶと、選んだ人のいるVCへの中継を始める', async () => {
    const { manager, messages, runCommand, press } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);

    await press(message, 'vcb:open', 'listener', ['a', 'b']);
    const bridge = manager.get(GUILD);
    try {
      assert.equal(bridge?.outputChannelId, OUTPUT);
      assert.deepEqual(bridge.sourceChannelIds, ['a', 'b']);
    } finally {
      bridge?.end('requested');
    }
  });

  test('選んだVCの一部を聴けなくても残りで中継を始め、聴けなかったVCを押した人にだけ伝える', async () => {
    const { manager, messages, runCommand, press } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);

    const replies = await press(message, 'vcb:open', 'listener', ['a', 'locked']);
    const bridge = manager.get(GUILD);
    try {
      assert.deepEqual(bridge?.sourceChannelIds, ['a']);
      assert.equal(replies.length, 1);
      const [reply] = replies;
      assert.equal(reply?.flags, MessageFlags.Ephemeral);
      assert.ok(reply.content.includes('<#locked>'));
    } finally {
      bridge?.end('requested');
    }
  });

  test('古いパネルを操作すると、今のパネルを押した人にだけ案内して、古いパネルを消す', async () => {
    const { messages, post, runCommand, press } = panelSetup();
    const old = post({ components: [] });
    await runCommand();
    const current = messages.at(-1);
    assert.ok(current);

    const replies = await press(old, 'vcb:disconnect', 'listener');

    assert.equal(old.deleted, true);
    assert.equal(replies.length, 1);
    const [reply] = replies;
    assert.equal(reply?.flags, MessageFlags.Ephemeral);
    assert.ok(reply.content.includes(current.url));
  });

  test('音声を流しているVCにいない人の操作は断り、断りはその人にだけ伝える', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    try {
      const replies = await press(message, 'vcb:disconnect', 'outsider');

      assert.equal(bridge.isEnded, false);
      assert.equal(replies.length, 1);
      assert.equal(replies[0]?.flags, MessageFlags.Ephemeral);
    } finally {
      bridge.end('requested');
    }
  });

  test('聴くVCを全部外すと切断する', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    try {
      const replies = await press(message, 'vcb:sources', 'listener', []);

      assert.equal(bridge.isEnded, true);
      assert.equal(replies.length, 0);
    } finally {
      bridge.end('requested');
    }
  });

  test('聴き方のボタンを押すと、その聴き方に切り替える', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    try {
      await press(message, `${LISTEN}only:b`, 'listener');
      assert.deepEqual(bridge.listening, { only: 'b' });

      await press(message, `${LISTEN}all`, 'listener');
      assert.equal(bridge.listening, 'all');

      await press(message, `${LISTEN}none`, 'listener');
      assert.equal(bridge.listening, 'none');
    } finally {
      bridge.end('requested');
    }
  });

  test('今と同じ聴き方を選ぶボタンは押せなくする', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    const latest = () => {
      const view = message.views.at(-1);
      assert.ok(view);
      return view;
    };
    try {
      await press(message, `${LISTEN}only:b`, 'listener');
      assert.deepEqual(enabledChoices(latest()), ['none', 'only:a']);

      await press(message, `${LISTEN}all`, 'listener');
      assert.deepEqual(enabledChoices(latest()), ['none', 'only:a', 'only:b']);
    } finally {
      bridge.end('requested');
    }
  });

  test('今のパネルにないボタンを押しても何も変えず、今のパネルに描き直す', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    try {
      // A control the panel no longer has, left on a panel posted before the bot restarted.
      const replies = await press(message, 'vcb:toggle:a', 'listener');

      assert.equal(replies.length, 0);
      assert.equal(bridge.listening, 'none');
      const latest = message.views.at(-1);
      assert.ok(latest);
      assert.ok(customIds(latest).includes(`${LISTEN}only:a`));
    } finally {
      bridge.end('requested');
    }
  });

  test('終了したブリッジの表示が残ったパネルを操作すると、断らずにパネルを開く前の表示にする', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    bridge.end('requested');

    const replies = await press(message, 'vcb:disconnect', 'listener');

    assert.equal(replies.length, 0);
    const latest = message.views.at(-1);
    assert.ok(latest);
    assert.deepEqual(customIds(latest), ['vcb:open', 'vcb:help']);
  });

  test('パネルには、聴くVCをサーバーでVCが並ぶ順に1つずつ出し、横にそのVCだけを再生するボタンを置く', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open(['b', 'a']);
    try {
      await press(message, `${LISTEN}all`, 'listener');

      const latest = message.views.at(-1);
      assert.ok(latest);
      const rows = sourceRows(latest);
      assert.deepEqual(
        rows.map((row) => row.channelId),
        ['a', 'b']
      );
      assert.ok(rows.every((row) => row.text.includes(`<#${row.channelId}>`)));
    } finally {
      bridge.end('requested');
    }
  });

  test('再生しているVCとミュートしているVCは、文でも見分けられる', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    const marks = () => {
      const latest = message.views.at(-1);
      assert.ok(latest);
      const [a, b] = sourceRows(latest).map((row) => row.text.replace(`<#${row.channelId}>`, ''));
      return { a, b };
    };
    try {
      await press(message, `${LISTEN}only:b`, 'listener');
      const { a, b } = marks();
      assert.notEqual(a, b);

      await press(message, `${LISTEN}all`, 'listener');
      assert.deepEqual(marks(), { a: b, b });
    } finally {
      bridge.end('requested');
    }
  });

  test('再生しているVCとミュートしているVCは、ボタンの色でも見分けられる', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    const styles = () => {
      const latest = message.views.at(-1);
      assert.ok(latest);
      const [a, b] = sourceRows(latest).map((row) => row.style);
      return { a, b };
    };
    try {
      await press(message, `${LISTEN}only:b`, 'listener');
      const { a, b } = styles();
      assert.notEqual(a, b);

      await press(message, `${LISTEN}all`, 'listener');
      assert.deepEqual(styles(), { a: b, b });
    } finally {
      bridge.end('requested');
    }
  });

  test('パネルの上には、すべてミュートしているときはすべて再生するボタンを、ほかのときはすべてミュートにするボタンを置く', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    const statusChoice = () => {
      const latest = message.views.at(-1);
      assert.ok(latest);
      return sections(latest)[0]?.choice;
    };
    try {
      await press(message, `${LISTEN}all`, 'listener');
      assert.equal(statusChoice(), 'none');

      await press(message, `${LISTEN}only:b`, 'listener');
      assert.equal(statusChoice(), 'none');

      await press(message, `${LISTEN}none`, 'listener');
      assert.equal(statusChoice(), 'all');
    } finally {
      bridge.end('requested');
    }
  });

  test(`聴くVCが${MAX_SUB_BOTS}個でも、すべてをパネルに出し、部品はメッセージの上限の40個に収まる`, async () => {
    const { messages, runCommand, press, open } = panelSetup(MAX_SUB_BOTS);
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const channelIds = Array.from({ length: MAX_SUB_BOTS }, (_, index) => `vc-${index}`);
    const { bridge } = await open(channelIds);
    try {
      await press(message, `${LISTEN}none`, 'listener');

      const latest = message.views.at(-1);
      assert.ok(latest);
      assert.equal(
        listenChoices(latest).filter((choice) => choice.startsWith('only:')).length,
        MAX_SUB_BOTS
      );
      assert.ok(flatten(latest).length <= 40);
    } finally {
      bridge.end('requested');
    }
  });

  test('接続している間も、パネルは同じ形のままヘルプ以外を操作できなくする', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open();
    try {
      const from = message.views.length;
      await press(message, 'vcb:sources', 'listener', ['a', 'b']);

      const [connecting, settled] = message.views.slice(from);
      assert.ok(connecting && settled);
      assert.deepEqual(customIds(connecting), customIds(settled));
      const disabled = flatten(connecting).filter((component) => component.disabled);
      assert.deepEqual(
        disabled.map((component) => component.custom_id),
        customIds(connecting).filter((id) => id !== 'vcb:help')
      );
    } finally {
      bridge.end('requested');
    }
  });

  test(
    '操作なしで聴いているVCの1つとの接続が切れたら、パネルからそのVCを外す',
    WAITS_FOR_EDIT,
    async () => {
      const { messages, runCommand, open, onLost } = panelSetup();
      await runCommand();
      const [message] = messages;
      assert.ok(message);
      const { bridge } = await open();
      try {
        onLost.get('a')?.();

        await message.viewMatching(1, (view) => {
          const options = listenChoices(view);
          return options.includes('only:b') && !options.includes('only:a');
        });
      } finally {
        bridge.end('requested');
      }
    }
  );

  test(
    '操作なしでブリッジが終了したら、パネルを開く前の表示に戻し、終了の理由を出す',
    WAITS_FOR_EDIT,
    async () => {
      const { messages, runCommand, open, onLost } = panelSetup();
      await runCommand();
      const [message] = messages;
      assert.ok(message);
      const [before] = message.views;
      assert.ok(before);
      await open();

      onLost.get('a')?.();
      onLost.get('b')?.();

      const after = await message.viewMatching(1, (view) => customIds(view).includes('vcb:open'));
      assert.notEqual(texts(after), texts(before));
    }
  );

  test('Botが停止するときは、パネルを開く前の表示に戻し、終了の理由を出す', async () => {
    const { panel, manager, messages, runCommand, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const [before] = message.views;
    assert.ok(before);
    await open();

    manager.closeAll();
    await panel.redrawAll();

    const latest = message.views.at(-1);
    assert.ok(latest);
    assert.ok(customIds(latest).includes('vcb:open'));
    assert.notEqual(texts(latest), texts(before));
  });

  test(
    'Botが起動し直したあとに前のパネルを操作すると、そのパネルを今のパネルとして使い続ける',
    WAITS_FOR_EDIT,
    async () => {
      const { post, press, open, onLost } = panelSetup();
      const previous = post({ components: [] });

      await press(previous, 'vcb:help', 'listener');
      const { bridge } = await open();
      try {
        onLost.get('a')?.();

        await previous.viewMatching(1, (view) => listenChoices(view).includes('only:b'));
      } finally {
        bridge.end('requested');
      }
    }
  );
});
