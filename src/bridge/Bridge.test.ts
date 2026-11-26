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
  const sources = (bridge: Bridge) => bridge.sourceStates.map((source) => source.channelId);
  return { ...fakes, open, sources };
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

  test('VCをOFFにするとそのサブBotがスピーカーミュートになり、ONに戻すと解除される', async () => {
    const { open, connections } = setup();
    const { bridge } = await open(['a']);
    try {
      bridge.toggleSource('a');
      assert.deepEqual(bridge.sourceStates, [{ channelId: 'a', enabled: false }]);
      bridge.toggleSource('a');

      assert.deepEqual(
        connections.get('a')?.rejoins.map((config) => config.selfDeaf),
        [true, false]
      );
      assert.deepEqual(bridge.sourceStates, [{ channelId: 'a', enabled: true }]);
    } finally {
      bridge.end('requested');
    }
  });
});
