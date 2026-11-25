import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import opus from '@discordjs/opus';
import { CHANNELS, FRAME_SAMPLES, SAMPLE_RATE } from './constants.js';
import { Mixer } from './Mixer.js';
import { SourceReceiver, type VoiceReceiverLike } from './SourceReceiver.js';

const { OpusEncoder } = opus;

function receiverWith(stream: PassThrough): VoiceReceiverLike {
  return {
    speaking: Object.assign(new EventEmitter(), { users: new Map<string, number>() }),
    ssrcMap: new EventEmitter(),
    subscribe: (): Readable => stream,
  };
}

function rms(pcm: Buffer): number {
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
  return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
}

test('受信したOpus音声は、ミックスを経て再生できるOpus音声として出力される', async () => {
  const speaker = new OpusEncoder(SAMPLE_RATE, CHANNELS);
  const tone = new Int16Array(FRAME_SAMPLES).map((_, i) => Math.round(8000 * Math.sin(i / 8)));
  const packet = speaker.encode(Buffer.from(tone.buffer));

  const outputs: Buffer[] = [];
  const outputEncoder = new OpusEncoder(SAMPLE_RATE, CHANNELS);
  const mixer = new Mixer({
    encode(pcm) {
      const encoded = outputEncoder.encode(pcm);
      outputs.push(encoded);
      return encoded;
    },
  });

  const incoming = new PassThrough({ objectMode: true });
  const voiceReceiver = receiverWith(incoming);
  const receiver = new SourceReceiver(voiceReceiver, {
    createDecoder: () => new OpusEncoder(SAMPLE_RATE, CHANNELS),
    onAudio: () => {
      mixer.wake();
    },
  });
  mixer.add(receiver);

  try {
    voiceReceiver.speaking.emit('start', 'alice');
    for (let i = 0; i < 10; i++) incoming.write(packet);
    await sleep(300);
  } finally {
    receiver.destroy();
    mixer.destroy();
  }

  assert.ok(outputs.length >= 5, `expected mixed packets, got ${outputs.length}`);
  const listener = new OpusEncoder(SAMPLE_RATE, CHANNELS);
  const loudness = outputs.map((encoded) => rms(listener.decode(encoded)));
  assert.ok(Math.max(...loudness) > 1000, 'the mixed output should carry the tone');
});
