// Discord voice carries 48 kHz stereo Opus in 20 ms frames.
export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;
export const FRAME_DURATION_MS = 20;
/** Interleaved samples (all channels) in one 20 ms frame. */
export const FRAME_SAMPLES = (SAMPLE_RATE / 1000) * FRAME_DURATION_MS * CHANNELS;

/** An Opus frame that decodes to silence; it can be sent without encoding. */
export const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);
