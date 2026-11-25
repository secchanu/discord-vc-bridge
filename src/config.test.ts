import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MAX_SUB_BOTS, parseConfig } from './config.js';
import { ConfigurationError } from './errors.js';

/** A string shaped like a bot token whose first segment encodes the given user ID. */
function token(userId: number): string {
  const id = Buffer.from(`1000000000000000${String(userId).padStart(3, '0')}`).toString('base64');
  return `${id}.GabCde.${'x'.repeat(38)}`;
}

function problemsOf(env: NodeJS.ProcessEnv): readonly string[] {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof ConfigurationError) return error.problems;
    throw error;
  }
  assert.fail('expected the configuration to be rejected');
}

describe('parseConfig', () => {
  test('メインとサブのトークンがあれば、未設定の項目を既定値で補った設定を返す', () => {
    const config = parseConfig({
      DISCORD_TOKEN_MAIN: token(0),
      DISCORD_TOKEN_SUB_1: token(1),
    });

    assert.deepEqual(config, {
      mainToken: token(0),
      subTokens: [token(1)],
      logLevel: 'info',
      voiceConnectionTimeout: 30_000,
    });
  });

  test('サブBotのトークンは番号が飛んでいても番号順にすべて読み込む', () => {
    const config = parseConfig({
      DISCORD_TOKEN_MAIN: token(0),
      DISCORD_TOKEN_SUB_10: token(10),
      DISCORD_TOKEN_SUB_2: token(2),
      DISCORD_TOKEN_SUB_1: token(1),
    });

    assert.deepEqual(config.subTokens, [token(1), token(2), token(10)]);
  });

  test('空欄の変数は未設定として扱う', () => {
    const problems = problemsOf({
      DISCORD_TOKEN_MAIN: token(0),
      DISCORD_TOKEN_SUB_1: '  ',
      LOG_LEVEL: '',
    });

    assert.deepEqual(problems, ['At least one sub bot token is required (DISCORD_TOKEN_SUB_1)']);
  });

  test('すべての問題を1度にまとめて報告する', () => {
    const problems = problemsOf({
      DISCORD_TOKEN_SUB_1: 'not-a-token',
      LOG_LEVEL: 'verbose',
      VOICE_CONNECTION_TIMEOUT: '-1',
    });

    assert.equal(problems.length, 4);
  });

  test('同じトークンを複数のBotに使う設定を拒否する', () => {
    const problems = problemsOf({ DISCORD_TOKEN_MAIN: token(0), DISCORD_TOKEN_SUB_1: token(0) });

    assert.deepEqual(problems, [
      'DISCORD_TOKEN_SUB_1 duplicates another token; every bot must be distinct',
    ]);
  });

  test(`サブBotは${MAX_SUB_BOTS}個まで受け付け、それを超える設定を拒否する`, () => {
    const env = (count: number): NodeJS.ProcessEnv =>
      Object.fromEntries([
        ['DISCORD_TOKEN_MAIN', token(0)],
        ...Array.from({ length: count }, (_, i) => [`DISCORD_TOKEN_SUB_${i + 1}`, token(i + 1)]),
      ]) as NodeJS.ProcessEnv;

    assert.equal(parseConfig(env(MAX_SUB_BOTS)).subTokens.length, MAX_SUB_BOTS);
    assert.equal(problemsOf(env(MAX_SUB_BOTS + 1)).length, 1);
  });
});
