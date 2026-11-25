import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { UserError } from '../errors.js';
import { fakeBridgeDeps, GUILD } from '../testing/bridge.js';
import { BridgeManager } from './BridgeManager.js';

describe('BridgeManager', () => {
  test('同じサーバーでは、開いている途中も開いた後も、別のブリッジを開かない', async () => {
    const { deps, outputChannel } = fakeBridgeDeps();
    const manager = new BridgeManager(deps);
    const request = (id: string) => ({
      ownerId: 'listener',
      outputChannel: outputChannel(GUILD, id),
      sourceChannelIds: ['a'],
    });

    const first = manager.open(request('output-1'));
    await assert.rejects(manager.open(request('output-2')), UserError);
    const { bridge } = await first;
    try {
      await assert.rejects(manager.open(request('output-2')), UserError);
    } finally {
      bridge.end('requested');
    }
  });

  test('別のサーバーでは、同時にブリッジを開ける', async () => {
    const { deps, outputChannel } = fakeBridgeDeps({ guilds: ['g1', 'g2'] });
    const manager = new BridgeManager(deps);
    const open = (guildId: string) =>
      manager.open({
        ownerId: 'listener',
        outputChannel: outputChannel(guildId),
        sourceChannelIds: ['a'],
      });

    const results = await Promise.all([open('g1'), open('g2')]);
    try {
      assert.deepEqual(
        results.map(({ bridge }) => manager.get(bridge.guildId)),
        results.map(({ bridge }) => bridge)
      );
    } finally {
      manager.closeAll();
    }
  });

  test('ブリッジが終わったら、同じサーバーで再び開ける', async () => {
    const { deps, outputChannel } = fakeBridgeDeps();
    const manager = new BridgeManager(deps);
    const open = () =>
      manager.open({
        ownerId: 'listener',
        outputChannel: outputChannel(),
        sourceChannelIds: ['a'],
      });

    (await open()).bridge.end('requested');
    const { bridge } = await open();
    try {
      assert.equal(manager.get(GUILD), bridge);
    } finally {
      bridge.end('requested');
    }
  });
});
