import { FRAME_SAMPLES } from './constants.js';

/** Frames to collect before a talk spurt starts playing (absorbs network jitter). */
const DEFAULT_PRIME_FRAMES = 3;
/** Upper bound of queued frames; older frames are dropped to keep latency bounded. */
const DEFAULT_CAPACITY = 10;

export interface JitterBufferOptions {
  primeFrames?: number;
  capacity?: number;
}

/**
 * Queues decoded PCM of a single speaker and hands it out one 20 ms frame at a time.
 *
 * Packets arrive at the sender's pace while frames are taken at the output player's
 * pace, so playback of each talk spurt is delayed until a few frames are queued.
 * Decoded PCM of any duration is accepted and re-cut into 20 ms frames.
 */
export class JitterBuffer {
  private readonly primeFrames: number;
  private readonly capacity: number;
  private readonly frames: Int16Array[] = [];
  private partial = new Int16Array(FRAME_SAMPLES);
  private partialLength = 0;
  private primed = false;
  private waitedFrames = 0;

  constructor(options: JitterBufferOptions = {}) {
    this.primeFrames = options.primeFrames ?? DEFAULT_PRIME_FRAMES;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
  }

  push(pcm: Int16Array): void {
    let offset = 0;
    while (offset < pcm.length) {
      const count = Math.min(FRAME_SAMPLES - this.partialLength, pcm.length - offset);
      this.partial.set(pcm.subarray(offset, offset + count), this.partialLength);
      this.partialLength += count;
      offset += count;

      if (this.partialLength === FRAME_SAMPLES) {
        this.frames.push(this.partial);
        this.partial = new Int16Array(FRAME_SAMPLES);
        this.partialLength = 0;
      }
    }

    if (this.frames.length > this.capacity) {
      this.frames.splice(0, this.frames.length - this.capacity);
    }
  }

  /**
   * Takes the next frame, or returns undefined while a talk spurt is still being primed
   * or the queue has run dry. Priming ends once enough frames are queued or the first
   * queued frame has waited as long as priming would take, so short spurts still play.
   */
  shift(): Int16Array | undefined {
    if (this.frames.length === 0) {
      this.primed = false;
      this.waitedFrames = 0;
      return undefined;
    }

    if (!this.primed) {
      this.waitedFrames++;
      if (this.frames.length < this.primeFrames && this.waitedFrames < this.primeFrames) {
        return undefined;
      }
      this.primed = true;
    }

    return this.frames.shift();
  }
}
