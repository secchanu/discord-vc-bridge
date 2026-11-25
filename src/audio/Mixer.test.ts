import assert from 'node:assert/strict';
import { AudioPlayerStatus } from '@discordjs/voice';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { FRAME_SAMPLES } from './constants.js';
import { Mixer, type AudioSource } from './Mixer.js';

// These tests run the real @discordjs/voice AudioPlayer, whose cycle reads one packet per 20 ms.

function recordingEncoder() {
  const encoded: Int16Array[] = [];
  return {
    encoded,
    encode(pcm: Buffer): Buffer {
      encoded.push(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1).slice());
      return Buffer.from([0xfc, 0x00]);
    },
  };
}

/** A source that hands out the given frames on consecutive pulls. */
function scriptedSource(...values: number[]): AudioSource {
  return {
    pull(out) {
      const value = values.shift();
      if (value !== undefined) out.push(new Int16Array(FRAME_SAMPLES).fill(value));
    },
  };
}

async function withMixer(run: (mixer: Mixer, encoded: Int16Array[]) => Promise<void>) {
  const encoder = recordingEncoder();
  const mixer = new Mixer(encoder);
  try {
    await run(mixer, encoder.encoded);
  } finally {
    mixer.destroy();
  }
}

describe('Mixer', () => {
  test('同じ時刻に届いた全ソースの音声を合算し、1つのパケットにエンコードする', async () => {
    await withMixer(async (mixer, encoded) => {
      mixer.add(scriptedSource(1000));
      mixer.add(scriptedSource(234));
      await sleep(100);

      assert.equal(encoded.length, 1);
      assert.equal(encoded[0]?.[0], 1234);
    });
  });

  test('無音が続くと再生を一時停止し、音声が届いて起こされると再開する', async () => {
    await withMixer(async (mixer, encoded) => {
      await sleep(400);
      assert.equal(mixer.player.state.status, AudioPlayerStatus.Paused);

      mixer.add(scriptedSource(42));
      mixer.wake();
      assert.equal(mixer.player.state.status, AudioPlayerStatus.Playing);
      await sleep(100);
      assert.equal(encoded[0]?.[0], 42);
    });
  });

  test('ソースの読み出しに失敗しても、プレイヤーを止めずに再生を続ける', async () => {
    await withMixer(async (mixer) => {
      let pulls = 0;
      mixer.add({
        pull() {
          pulls++;
          throw new Error('broken source');
        },
      });
      await sleep(300);

      assert.ok(pulls > 5, `expected the player to keep reading, got ${pulls} reads`);
      assert.equal(mixer.player.state.status, AudioPlayerStatus.Playing);
    });
  });
});
