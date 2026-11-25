import { FRAME_SAMPLES } from './constants.js';

const INT16_MAX = 32_767;
const INT16_MIN = -32_768;
/** Gain recovered per frame once the mix gets quieter (full recovery takes at most 400 ms). */
const RELEASE_PER_FRAME = 0.05;

/**
 * Sums 20 ms PCM frames into one without clipping.
 *
 * When the sum would exceed the 16-bit range the gain drops at once, and it recovers
 * gradually afterwards. Carrying the gain across frames avoids the pumping that
 * per-frame normalization causes at every 20 ms boundary.
 */
export class Limiter {
  private gain = 1;
  private readonly sum = new Int32Array(FRAME_SAMPLES);

  mix(frames: readonly Int16Array[]): Int16Array {
    const sum = this.sum;
    sum.fill(0);
    for (const frame of frames) {
      for (let i = 0; i < FRAME_SAMPLES; i++) {
        sum[i] = (sum[i] ?? 0) + (frame[i] ?? 0);
      }
    }

    let peak = 0;
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      const magnitude = Math.abs(sum[i] ?? 0);
      if (magnitude > peak) peak = magnitude;
    }

    const required = peak > INT16_MAX ? INT16_MAX / peak : 1;
    const startGain = Math.min(this.gain, required);
    const endGain = Math.min(required, startGain + RELEASE_PER_FRAME);
    this.gain = endGain;

    const out = new Int16Array(FRAME_SAMPLES);
    if (startGain === 1 && endGain === 1) {
      out.set(sum);
      return out;
    }

    // Ramp the gain over the frame so that the release introduces no step.
    const step = (endGain - startGain) / FRAME_SAMPLES;
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      const value = Math.round((sum[i] ?? 0) * (startGain + step * i));
      out[i] = Math.max(INT16_MIN, Math.min(INT16_MAX, value));
    }
    return out;
  }
}
