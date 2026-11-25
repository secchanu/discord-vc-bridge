import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Bot } from './Bot.js';
import { BotPool } from './BotPool.js';

function fakeBot(label: string, guildIds: string[]): Bot {
  const guilds = new Set(guildIds);
  return { label, client: { guilds: { cache: guilds } } } as unknown as Bot;
}

const anyBot = (): boolean => true;

describe('BotPool', () => {
  test('同じサーバーでは、貸し出し中のBotを重ねて貸さない', () => {
    const bot = fakeBot('sub-1', ['g1']);
    const pool = new BotPool([bot]);

    assert.equal(pool.acquire('g1', anyBot), bot);
    assert.equal(pool.acquire('g1', anyBot), undefined);
  });

  test('別のサーバーでは、貸し出し中のBotも貸せる', () => {
    const bot = fakeBot('sub-1', ['g1', 'g2']);
    const pool = new BotPool([bot]);
    pool.acquire('g1', anyBot);

    assert.equal(pool.acquire('g2', anyBot), bot);
  });

  test('参加していないサーバーにはBotを貸さない', () => {
    const pool = new BotPool([fakeBot('sub-1', ['g1'])]);

    assert.equal(pool.acquire('g2', anyBot), undefined);
    assert.equal(pool.available('g2').length, 0);
  });

  test('条件を満たさないBotは飛ばして、満たす最初のBotを貸す', () => {
    const blocked = fakeBot('sub-1', ['g1']);
    const allowed = fakeBot('sub-2', ['g1']);
    const pool = new BotPool([blocked, allowed]);

    assert.equal(
      pool.acquire('g1', (bot) => bot !== blocked),
      allowed
    );
    assert.deepEqual(pool.available('g1'), [blocked]);
  });

  test('返却されたBotは再び貸せる', () => {
    const bot = fakeBot('sub-1', ['g1']);
    const pool = new BotPool([bot]);
    pool.acquire('g1', anyBot);
    pool.release('g1', bot);

    assert.equal(pool.acquire('g1', anyBot), bot);
  });
});
