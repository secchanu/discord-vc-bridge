// Discord voice uses 48kHz stereo Opus with 20ms frames.
export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;
/** Samples per channel in one 20ms frame. */
export const FRAME_SAMPLES = 960;
/** Total samples (all channels) in one frame. */
export const FRAME_SIZE = FRAME_SAMPLES * CHANNELS;
/** Bytes of signed 16-bit PCM in one frame. */
export const FRAME_BYTES = FRAME_SIZE * 2;
export const FRAME_DURATION_MS = 20;

/** A single Opus silence frame; can be sent as-is without encoding. */
export const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

/** Per-speaker jitter buffer depth (frames). 10 frames = 200ms. */
export const MAX_QUEUED_FRAMES = 10;
