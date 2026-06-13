import { PassThrough, Readable } from 'stream';
import { OpusEncoder } from '@discordjs/opus';
import { logger, errorMessage } from '../logger';
import {
  CHANNELS,
  FRAME_BYTES,
  FRAME_DURATION_MS,
  FRAME_SIZE,
  OPUS_SILENCE_FRAME,
  SAMPLE_RATE,
} from './constants';
import { ChannelReceiver } from './ChannelReceiver';

/** Stop producing if the player stops consuming (~1s of packets). */
const MAX_BUFFERED_PACKETS = 50;

/**
 * Mixes audio from all source channels on a fixed 20ms clock.
 *
 * Each tick pulls at most one PCM frame per active speaker, sums them with a
 * clipping-safe limiter, encodes once, and writes a single Opus packet to a
 * persistent object-mode stream. When nobody is speaking, a pre-built Opus
 * silence frame is written instead (no encode cost), keeping the output
 * continuous so the AudioPlayer never goes idle.
 */
export class Mixer {
  // Object mode preserves packet boundaries, which StreamType.Opus requires.
  private readonly output = new PassThrough({ objectMode: true, highWaterMark: 64 });
  private readonly encoder = new OpusEncoder(SAMPLE_RATE, CHANNELS);
  private readonly sources = new Map<string, ChannelReceiver>();
  private timer: NodeJS.Timeout | null = null;
  private nextFrameAt = 0;

  /** Continuous Opus packet stream for a single long-lived AudioResource. */
  get stream(): Readable {
    return this.output;
  }

  addSource(channelId: string, receiver: ChannelReceiver): void {
    this.sources.set(channelId, receiver);
  }

  removeSource(channelId: string): void {
    this.sources.delete(channelId);
  }

  start(): void {
    if (this.timer) return;
    this.nextFrameAt = Date.now();
    // The interval fires faster than the frame rate; the wall-clock loop below
    // corrects for timer drift so the long-term output rate stays at 50 fps.
    this.timer = setInterval(() => {
      const now = Date.now();
      while (this.nextFrameAt <= now) {
        this.writeFrame();
        this.nextFrameAt += FRAME_DURATION_MS;
      }
    }, FRAME_DURATION_MS / 2);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.sources.clear();
    this.output.end();
  }

  private writeFrame(): void {
    if (this.output.readableLength >= MAX_BUFFERED_PACKETS) return;

    const frames: Buffer[] = [];
    for (const source of this.sources.values()) {
      if (!source.isMuted) {
        frames.push(...source.readFrames());
      }
    }

    if (frames.length === 0) {
      this.output.write(OPUS_SILENCE_FRAME);
      return;
    }

    const pcm = frames.length === 1 ? frames[0] : mixPCMFrames(frames);
    try {
      this.output.write(this.encoder.encode(pcm));
    } catch (error) {
      logger.error('Opus encode failed', { error: errorMessage(error) });
    }
  }
}

/** Sums PCM frames; if the sum would clip, the whole frame is scaled down. */
function mixPCMFrames(frames: Buffer[]): Buffer {
  const acc = new Int32Array(FRAME_SIZE);
  for (const frame of frames) {
    const samples = int16View(frame);
    for (let i = 0; i < FRAME_SIZE; i++) {
      acc[i] += samples[i];
    }
  }

  let peak = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    const v = Math.abs(acc[i]);
    if (v > peak) peak = v;
  }

  const out = new ArrayBuffer(FRAME_BYTES);
  const view = new Int16Array(out);
  if (peak <= 32767) {
    view.set(acc);
  } else {
    const scale = 32767 / peak;
    for (let i = 0; i < FRAME_SIZE; i++) {
      view[i] = Math.round(acc[i] * scale);
    }
  }
  return Buffer.from(out);
}

/** Int16 view over a PCM buffer, copying only if the buffer is misaligned. */
function int16View(buffer: Buffer): Int16Array {
  if (buffer.byteOffset % 2 === 0) {
    return new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length >> 1);
  }
  const aligned = new Uint8Array(buffer.length);
  aligned.set(buffer);
  return new Int16Array(aligned.buffer, 0, buffer.length >> 1);
}
