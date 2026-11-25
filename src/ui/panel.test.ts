import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Interaction,
} from 'discord.js';
import type { Bridge } from '../bridge/Bridge.js';
import { BridgeManager } from '../bridge/BridgeManager.js';
import { MAX_SUB_BOTS } from '../config.js';
import { UserError } from '../errors.js';
import { fakeBridgeDeps, GUILD, OUTPUT } from '../testing/bridge.js';
import { COMMAND_NAME, filterSources, Panel, requireControl } from './panel.js';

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
  content?: string;
  components?: ComponentJSON[];
  accessory?: ComponentJSON;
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
 * A panel whose /vc-bridge replies land in a text channel where the bot may post. The member
 * 'listener' is in the output channel, 'outsider' is in another voice channel, and 'absent'
 * is in none.
 */
function panelSetup(subBots?: number) {
  const fakes = fakeBridgeDeps({ subBots });
  const manager = new BridgeManager(fakes.deps);
  const panel = new Panel(manager);
  const messages: FakeMessage[] = [];
  const guild = {
    id: GUILD,
    channels: {
      cache: new Map([
        ['a', { type: ChannelType.GuildVoice, parent: null, rawPosition: 0 }],
        ['b', { type: ChannelType.GuildVoice, parent: null, rawPosition: 1 }],
      ]),
    },
    voiceStates: {
      cache: new Map([
        ['listener', { channelId: OUTPUT }],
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

  /** Presses a button on the message, resolving with what only the presser was told. */
  const press = async (message: FakeMessage, customId: string, userId: string) => {
    const replies: Reply[] = [];
    await panel.handle({
      isChatInputCommand: () => false,
      isMessageComponent: () => true,
      isChannelSelectMenu: () => false,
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
    manager.open({ ownerId: 'listener', outputChannel: fakes.outputChannel(), sourceChannelIds });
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

  test('パネルには、聴いているVCをサーバーでVCが並ぶ順に出す', async () => {
    const { messages, runCommand, press, open } = panelSetup();
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const { bridge } = await open(['b', 'a']);
    try {
      await press(message, 'vcb:toggle:a', 'listener');

      const latest = message.views.at(-1);
      assert.ok(latest);
      const toggles = customIds(latest).filter((id) => id.startsWith('vcb:toggle:'));
      assert.deepEqual(toggles, ['vcb:toggle:a', 'vcb:toggle:b']);
    } finally {
      bridge.end('requested');
    }
  });

  test(`聴いているVCが${MAX_SUB_BOTS}個でも、パネルの部品はメッセージの上限の40個に収まる`, async () => {
    const { messages, runCommand, press, open } = panelSetup(MAX_SUB_BOTS);
    await runCommand();
    const [message] = messages;
    assert.ok(message);
    const channelIds = Array.from({ length: MAX_SUB_BOTS }, (_, index) => `vc-${index}`);
    const { bridge } = await open(channelIds);
    try {
      await press(message, 'vcb:toggle:vc-0', 'listener');

      const latest = message.views.at(-1);
      assert.ok(latest);
      assert.equal(
        customIds(latest).filter((id) => id.startsWith('vcb:toggle:')).length,
        MAX_SUB_BOTS
      );
      assert.ok(flatten(latest).length <= 40);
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
          const ids = customIds(view);
          return ids.includes('vcb:toggle:b') && !ids.includes('vcb:toggle:a');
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

        await previous.viewMatching(1, (view) => customIds(view).includes('vcb:toggle:b'));
      } finally {
        bridge.end('requested');
      }
    }
  );
});

describe('requireControl', () => {
  test('操作できるのは、音声を流しているVCに参加している人だけ', () => {
    const guild = {
      voiceStates: {
        cache: new Map([
          ['inside', { channelId: 'output' }],
          ['outside', { channelId: 'other' }],
        ]),
      },
    } as unknown as Guild;
    const bridge = { outputChannelId: 'output' } as unknown as Bridge;

    assert.equal(requireControl(guild, bridge, 'inside'), bridge);
    assert.throws(() => requireControl(guild, bridge, 'outside'), UserError);
    assert.throws(() => requireControl(guild, undefined, 'inside'), UserError);
  });
});
