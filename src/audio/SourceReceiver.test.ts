import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { describe, test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { FRAME_SAMPLES } from './constants.js';
import { SourceReceiver, type VoiceReceiverLike } from './SourceReceiver.js';

/** Mimics @discordjs/voice's VoiceReceiver: one subscription per user until it closes. */
class FakeReceiver implements VoiceReceiverLike {
  readonly speaking = Object.assign(new EventEmitter(), { users: new Map<string, number>() });
  readonly ssrcMap = new EventEmitter();
  readonly subscriptions = new Map<string, PassThrough>();

  subscribe(userId: string): Readable {
    const existing = this.subscriptions.get(userId);
    if (existing) return existing;
    const stream = new PassThrough({ objectMode: true });
    stream.once('close', () => this.subscriptions.delete(userId));
    this.subscriptions.set(userId, stream);
    return stream;
  }

  startSpeaking(userId: string): void {
    this.speaking.users.set(userId, Date.now());
    this.speaking.emit('start', userId);
  }

  async send(userId: string, ...values: number[]): Promise<void> {
    for (const value of values) this.subscriptions.get(userId)?.write(Buffer.from([value]));
    await tick();
  }
}

/** Decodes a one-byte packet into a 20 ms frame filled with that byte's value. */
const fakeDecoder = {
  decode(packet: Buffer): Buffer {
    const value = packet[0];
    if (value === undefined) throw new Error('corrupt packet');
    return Buffer.from(new Int16Array(FRAME_SAMPLES).fill(value).buffer);
  },
};

function setup() {
  const fake = new FakeReceiver();
  let audioEvents = 0;
  const receiver = new SourceReceiver(fake, {
    createDecoder: () => fakeDecoder,
    onAudio: () => {
      audioEvents++;
    },
  });
  /** Pulls as many ticks as priming may take and returns the first samples received. */
  const drain = (ticks = 4): number[] => {
    const samples: number[] = [];
    for (let i = 0; i < ticks; i++) {
      const out: Int16Array[] = [];
      receiver.pull(out);
      for (const frame of out) samples.push(frame[0] ?? NaN);
    }
    return samples;
  };
  return { fake, receiver, drain, audioEvents: () => audioEvents };
}

describe('SourceReceiver', () => {
  test('話し始めたユーザーの音声を、デコードして届いた順に取り出せる', async () => {
    const { fake, drain } = setup();
    fake.startSpeaking('alice');
    await fake.send('alice', 1, 2, 3);

    assert.deepEqual(drain(), [1, 2, 3]);
  });

  test('音声が届くたびに通知する', async () => {
    const { fake, audioEvents } = setup();
    fake.startSpeaking('alice');
    await fake.send('alice', 1, 2, 3);

    assert.equal(audioEvents(), 3);
  });

  test('受信ストリームが途中で閉じられても、購読し直して音声を受け続ける', async () => {
    const { fake, drain } = setup();
    fake.startSpeaking('alice');
    fake.subscriptions.get('alice')?.destroy(new Error('decryption failed'));
    await tick();

    await fake.send('alice', 5, 6, 7);
    assert.deepEqual(drain(), [5, 6, 7]);
  });

  test('デコードできないパケットは捨てて、後続の音声は受け続ける', async () => {
    const { fake, drain } = setup();
    fake.startSpeaking('alice');
    fake.subscriptions.get('alice')?.write(Buffer.alloc(0));
    await fake.send('alice', 1, 2, 3);

    assert.deepEqual(drain(), [1, 2, 3]);
  });

  test('ユーザーがチャンネルを抜けたら購読を解除し、溜まっていた音声も捨てる', async () => {
    const { fake, drain } = setup();
    fake.startSpeaking('alice');
    await fake.send('alice', 1, 2, 3);
    const stream = fake.subscriptions.get('alice');

    fake.ssrcMap.emit('delete', { userId: 'alice' });
    await tick();

    assert.equal(stream?.destroyed, true);
    assert.equal(fake.subscriptions.has('alice'), false);
    assert.deepEqual(drain(), []);
  });

  test('無効にすると受信を止めて溜まった音声を捨て、話し始めても購読しない', async () => {
    const { fake, receiver, drain } = setup();
    fake.startSpeaking('alice');
    await fake.send('alice', 1, 2, 3);

    receiver.setEnabled(false);
    await tick();
    fake.startSpeaking('bob');

    assert.equal(fake.subscriptions.size, 0);
    assert.deepEqual(drain(), []);
  });

  test('有効に戻すと、その時点で話しているユーザーを購読し直す', async () => {
    const { fake, receiver, drain } = setup();
    fake.startSpeaking('alice');
    receiver.setEnabled(false);
    await tick();

    receiver.setEnabled(true);
    await fake.send('alice', 4, 5, 6);
    assert.deepEqual(drain(), [4, 5, 6]);
  });

  test('破棄した後は購読を残さず、話し始めにも反応しない', async () => {
    const { fake, receiver } = setup();
    fake.startSpeaking('alice');
    receiver.destroy();
    await tick();
    fake.startSpeaking('bob');

    assert.equal(fake.subscriptions.size, 0);
  });
});
