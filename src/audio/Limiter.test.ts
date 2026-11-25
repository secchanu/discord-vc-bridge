import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FRAME_SAMPLES } from './constants.js';
import { Limiter } from './Limiter.js';

function frame(value: number): Int16Array {
  return new Int16Array(FRAME_SAMPLES).fill(value);
}

function peak(samples: Int16Array): number {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
}

describe('Limiter', () => {
  test('合計が16bitの範囲に収まる間は、各フレームの単純な和を返す', () => {
    const mixed = new Limiter().mix([frame(1000), frame(-300), frame(20)]);
    assert.ok(mixed.every((sample) => sample === 720));
  });

  test('合計が16bitの範囲を超えるときは、波形を潰さずに全体の音量を下げて範囲に収める', () => {
    const loud = frame(10_000);
    loud[0] = -30_000;
    const mixed = new Limiter().mix([loud, loud, loud]);

    assert.ok(peak(mixed) <= 32_767);
    // Clipping would flatten the loud sample towards the quiet ones; scaling keeps the 3:1 ratio.
    assert.ok(Math.abs((mixed[0] ?? 0) / (mixed[1] ?? 1) + 3) < 0.01);
  });

  test('大きな音の直後に音量を急に戻さず、静かな状態が続けば元の音量に戻す', () => {
    const limiter = new Limiter();
    limiter.mix([frame(30_000), frame(30_000)]);

    const right = limiter.mix([frame(10_000)]);
    assert.ok(peak(right) < 10_000);

    let last = right;
    for (let i = 0; i < 50; i++) last = limiter.mix([frame(10_000)]);
    assert.equal(peak(last), 10_000);
  });
});
