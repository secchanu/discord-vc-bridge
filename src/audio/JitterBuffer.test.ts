import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FRAME_SAMPLES } from './constants.js';
import { JitterBuffer } from './JitterBuffer.js';

function pcm(value: number, frames = 1): Int16Array {
  return new Int16Array(FRAME_SAMPLES * frames).fill(value);
}

function firstSample(frame: Int16Array | undefined): number | undefined {
  return frame?.[0];
}

describe('JitterBuffer', () => {
  test('発話の冒頭は指定フレーム数が溜まるまで待ち、その後は到着順に1フレームずつ渡す', () => {
    const buffer = new JitterBuffer({ primeFrames: 3 });
    buffer.push(pcm(1));
    buffer.push(pcm(2));
    assert.equal(buffer.shift(), undefined);

    buffer.push(pcm(3));
    assert.deepEqual([buffer.shift(), buffer.shift(), buffer.shift()].map(firstSample), [1, 2, 3]);
  });

  test('指定フレーム数に満たない短い発話も、その数のフレーム分待てば再生される', () => {
    const buffer = new JitterBuffer({ primeFrames: 3 });
    buffer.push(pcm(7));

    assert.equal(buffer.shift(), undefined);
    assert.equal(buffer.shift(), undefined);
    assert.equal(firstSample(buffer.shift()), 7);
  });

  test('20ms以外の長さのPCMも20msのフレームに切り直して渡す', () => {
    const buffer = new JitterBuffer({ primeFrames: 1 });
    const half = FRAME_SAMPLES / 2;
    buffer.push(new Int16Array(half).fill(1));
    assert.equal(buffer.shift(), undefined);
    buffer.push(new Int16Array(half).fill(2));
    buffer.push(pcm(3, 2));

    const first = buffer.shift();
    assert.deepEqual([first?.[0], first?.[half]], [1, 2]);
    assert.deepEqual([buffer.shift(), buffer.shift()].map(firstSample), [3, 3]);
  });

  test('溜まりすぎたときは古いフレームから捨てて遅延を抑える', () => {
    const buffer = new JitterBuffer({ primeFrames: 1, capacity: 2 });
    buffer.push(pcm(1));
    buffer.push(pcm(2));
    buffer.push(pcm(3));

    assert.deepEqual([buffer.shift(), buffer.shift()].map(firstSample), [2, 3]);
  });

  test('途切れた後に届いた音声は、再び溜めてから再生する', () => {
    const buffer = new JitterBuffer({ primeFrames: 2 });
    buffer.push(pcm(1));
    buffer.push(pcm(2));
    buffer.shift();
    buffer.shift();
    assert.equal(buffer.shift(), undefined);

    buffer.push(pcm(3));
    assert.equal(buffer.shift(), undefined);
    buffer.push(pcm(4));
    assert.equal(firstSample(buffer.shift()), 3);
  });
});
