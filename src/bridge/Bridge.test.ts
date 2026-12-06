import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { VoiceConnectionStatus } from '@discordjs/voice';
import type { VoiceState } from 'discord.js';
import { UserError } from '../errors.js';
import { fakeBridgeDeps, OUTPUT } from '../testing/bridge.js';
import { Bridge, type EndReason } from './Bridge.js';

function setup(failing: string[] = []) {
  const fakes = fakeBridgeDeps({ failing });
  const open = async (sourceChannelIds: string[]) => {
    const result = await Bridge.open(fakes.deps, {
      outputChannel: fakes.outputChannel(),
      sourceChannelIds,
    });
    const ends: EndReason[] = [];
    result.bridge.on('end', (reason) => ends.push(reason));
    return { ...result, ends };
  };
  const sources = (bridge: Bridge) => bridge.sourceChannelIds;
  /** The sources whose sub bots are not deafened, so that their audio is heard. */
  const heard = (bridge: Bridge) =>
    bridge.sourceChannelIds.filter((id) => fakes.connections.get(id)?.selfDeaf === false);
  return { ...fakes, open, sources, heard };
}

function voiceState(id: string, channelId: string | null): VoiceState {
  return { id, channelId } as unknown as VoiceState;
}

describe('Bridge', () => {
  test('一部のVCに接続できなくても、接続できたVCだけで開き、接続できなかったVCを返す', async () => {
    const { open, freeBots, sources } = setup(['b']);
    const { bridge, failed } = await open(['a', 'b']);
    try {
      assert.deepEqual(failed, ['b']);
      assert.deepEqual(sources(bridge), ['a']);
      assert.equal(freeBots(), 2);
    } finally {
      bridge.end('requested');
    }
  });

  test('サブBotより多くのVCを渡されると、余ったVCを接続できなかったVCとして返す', async () => {
    const { open, sources } = setup();
    const { bridge, failed } = await open(['a', 'b', 'c', 'd']);
    try {
      assert.deepEqual(failed, ['d']);
      assert.deepEqual(sources(bridge), ['a', 'b', 'c']);
    } finally {
      bridge.end('requested');
    }
  });

  test('サブBotは、渡されたVCの順に、プールの順で割り当てる', async () => {
    const { open, joined } = setup();
    const { bridge } = await open(['b', 'a']);
    try {
      assert.equal(joined.get('b'), 'sub-1');
      assert.equal(joined.get('a'), 'sub-2');
    } finally {
      bridge.end('requested');
    }
  });

  test('どのVCにも接続できなければ開かず、出力の接続を閉じて借りたBotをすべて返す', async () => {
    const { open, freeBots, connections } = setup(['a', 'b']);

    await assert.rejects(open(['a', 'b']), UserError);
    assert.equal(connections.get(OUTPUT)?.state.status, VoiceConnectionStatus.Destroyed);
    assert.equal(freeBots(), 3);
  });

  test('VCの1つとの接続が切れても続き、そのVCのBotだけを返す', async () => {
    const { open, onLost, freeBots, sources } = setup();
    const { bridge, ends } = await open(['a', 'b']);
    try {
      onLost.get('a')?.();

      assert.deepEqual(ends, []);
      assert.deepEqual(sources(bridge), ['b']);
      assert.equal(freeBots(), 2);
    } finally {
      bridge.end('requested');
    }
  });

  test('すべてのVCとの接続が切れたら終了を1度だけ通知し、出力も閉じてBotをすべて返す', async () => {
    const { open, onLost, freeBots, connections } = setup();
    const { ends } = await open(['a', 'b']);
    onLost.get('a')?.();
    onLost.get('b')?.();

    assert.deepEqual(ends, ['sources-lost']);
    assert.equal(connections.get(OUTPUT)?.state.status, VoiceConnectionStatus.Destroyed);
    assert.equal(freeBots(), 3);
  });

  test('出力の接続が切れたら終了し、Botをすべて返す', async () => {
    const { open, onLost, freeBots } = setup();
    const { ends } = await open(['a', 'b']);
    onLost.get(OUTPUT)?.();

    assert.deepEqual(ends, ['output-lost']);
    assert.equal(freeBots(), 3);
  });

  test('出力先のVCが30秒間無人になると終了し、それまでに人が戻れば続く', async () => {
    const { open, listeners } = setup();
    const { bridge, ends } = await open(['a']);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      listeners.delete('listener');
      bridge.handleVoiceStateUpdate(voiceState('listener', OUTPUT), voiceState('listener', null));
      mock.timers.tick(29_000);
      listeners.set('listener', { user: { bot: false } });
      bridge.handleVoiceStateUpdate(voiceState('listener', null), voiceState('listener', OUTPUT));
      mock.timers.tick(60_000);
      assert.deepEqual(ends, []);

      listeners.delete('listener');
      bridge.handleVoiceStateUpdate(voiceState('listener', OUTPUT), voiceState('listener', null));
      mock.timers.tick(30_000);
      assert.deepEqual(ends, ['empty']);
    } finally {
      mock.timers.reset();
      bridge.end('requested');
    }
  });

  test('聴くVCを選び直すと、外したVCのBotを返し、Botの順が保たれるVCはつないだままにする', async () => {
    const { open, connections, freeBots, sources } = setup();
    const { bridge } = await open(['a', 'b']);
    try {
      const kept = connections.get('a');
      const removed = connections.get('b');
      const failed = await bridge.setSources(['a', 'c']);

      assert.deepEqual(failed, []);
      assert.deepEqual(sources(bridge), ['a', 'c']);
      assert.equal(connections.get('a'), kept);
      assert.equal(removed?.state.status, VoiceConnectionStatus.Destroyed);
      assert.equal(freeBots(), 1);
    } finally {
      bridge.end('requested');
    }
  });

  test('聴くVCを選び直しても、渡されたVCの順にプールの順でBotを割り当て直す', async () => {
    const { open, joined, freeBots } = setup();
    const { bridge } = await open(['a', 'b']);
    try {
      await bridge.setSources(['c', 'a']);

      assert.equal(joined.get('c'), 'sub-1');
      assert.equal(joined.get('a'), 'sub-2');
      assert.equal(freeBots(), 1);
    } finally {
      bridge.end('requested');
    }
  });

  test('聴くVCを選び直している途中は、次の選び直しを受け付けない', async () => {
    const { open, sources } = setup();
    const { bridge } = await open(['a']);
    try {
      const first = bridge.setSources(['a', 'b']);
      await assert.rejects(bridge.setSources(['c']), UserError);
      await first;

      assert.deepEqual(sources(bridge), ['a', 'b']);
    } finally {
      bridge.end('requested');
    }
  });

  test('サブBotがほかのVCへ移されたり切断されたりしたら、そのVCをソースから外す', async () => {
    const { open, freeBots, sources } = setup();
    const { bridge } = await open(['a', 'b']);
    try {
      bridge.handleVoiceStateUpdate(voiceState('sub-1', 'a'), voiceState('sub-1', 'elsewhere'));

      assert.deepEqual(sources(bridge), ['b']);
      assert.equal(freeBots(), 2);
    } finally {
      bridge.end('requested');
    }
  });

  test('中継を始めたときは、どのVCの音声も受け取らず、すべてのサブBotがスピーカーミュートになっている', async () => {
    const { open, heard, connections } = setup();
    const { bridge } = await open(['a', 'b']);
    try {
      connections.get('a')?.receiver.speaking.emit('start', 'speaker');

      assert.equal(bridge.listening, 'none');
      assert.deepEqual(connections.get('a')?.subscriptions, []);
      assert.deepEqual(heard(bridge), []);
    } finally {
      bridge.end('requested');
    }
  });

  test('VCを1つだけ聴くと、ほかのVCのサブBotだけがスピーカーミュートになり、すべて聴くに戻すと解除される', async () => {
    const { open, connections, heard } = setup();
    const { bridge } = await open(['a', 'b']);
    try {
      bridge.setListening('all');
      bridge.setListening({ only: 'a' });
      assert.deepEqual(heard(bridge), ['a']);
      bridge.setListening('all');

      assert.deepEqual(
        connections.get('a')?.rejoins.map((config) => config.selfDeaf),
        [false]
      );
      assert.deepEqual(
        connections.get('b')?.rejoins.map((config) => config.selfDeaf),
        [false, true, false]
      );
      assert.deepEqual(heard(bridge), ['a', 'b']);
    } finally {
      bridge.end('requested');
    }
  });

  test('どのVCも聴かないと、どのVCの音声も受け取らず、すべてのサブBotがスピーカーミュートになり、中継は続く', async () => {
    const { open, heard, connections } = setup();
    const { bridge, ends } = await open(['a', 'b']);
    try {
      bridge.setListening('all');
      bridge.setListening('none');
      connections.get('a')?.receiver.speaking.emit('start', 'speaker');

      assert.deepEqual(connections.get('a')?.subscriptions, []);
      assert.deepEqual(heard(bridge), []);
      assert.deepEqual(ends, []);
    } finally {
      bridge.end('requested');
    }
  });

  test('聴くVCを選び直しても、聴き方は変わらず、足したVCも同じ聴き方に従う', async () => {
    const { open, heard, connections } = setup();
    const { bridge } = await open(['b']);
    try {
      bridge.setListening({ only: 'b' });
      // 'a' comes first in the given order, so 'b' changes its sub bot and joins again.
      await bridge.setSources(['a', 'b']);
      connections.get('a')?.receiver.speaking.emit('start', 'speaker');

      assert.deepEqual(bridge.listening, { only: 'b' });
      assert.deepEqual(heard(bridge), ['b']);
      assert.deepEqual(connections.get('a')?.subscriptions, []);
    } finally {
      bridge.end('requested');
    }
  });

  test('1つだけ聴いていたVCを外したり接続が切れたりしたら、ほかのVCを聴き始めず、どのVCも聴かない', async () => {
    const { open, onLost, heard } = setup();
    const { bridge } = await open(['a', 'b', 'c']);
    try {
      bridge.setListening({ only: 'a' });
      onLost.get('a')?.();
      assert.equal(bridge.listening, 'none');
      assert.deepEqual(heard(bridge), []);

      bridge.setListening({ only: 'b' });
      await bridge.setSources(['c']);
      assert.equal(bridge.listening, 'none');
      assert.deepEqual(heard(bridge), []);
    } finally {
      bridge.end('requested');
    }
  });
});
