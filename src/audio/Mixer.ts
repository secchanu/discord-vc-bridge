import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
  StreamType,
  type AudioPlayer,
} from '@discordjs/voice';
import { Readable } from 'node:stream';
import { logger, type LogContext } from '../logger.js';
import { OPUS_SILENCE_FRAME } from './constants.js';
import { Limiter } from './Limiter.js';

export interface AudioSource {
  pull(out: Int16Array[]): void;
}

export interface OpusEncoderLike {
  encode(pcm: Buffer): Buffer;
}

/** Silent frames to keep sending before pausing, so short gaps in speech stay seamless. */
const HANGOVER_FRAMES = 10;

/**
 * Mixes all sources into a single long-lived AudioResource.
 *
 * The resource stream produces a frame only when the player asks for one, so the
 * player's 20 ms cycle is the only clock and nothing queues up between the mixer and
 * the player. While nobody is speaking the player is paused, which stops packets and
 * the speaking indicator; new audio from any source resumes it.
 */
export class Mixer {
  readonly player: AudioPlayer;
  private readonly encoder: OpusEncoderLike;
  private readonly logContext: LogContext;
  private readonly sources = new Set<AudioSource>();
  private readonly limiter = new Limiter();
  private readonly stream: Readable;
  private silentFrames = 0;
  private failing = false;

  /** `logContext` is added to the mixer's logs. */
  constructor(encoder: OpusEncoderLike, logContext: LogContext = {}) {
    this.encoder = encoder;
    this.logContext = logContext;
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
    this.stream = new Readable({
      objectMode: true,
      // No read-ahead: each frame is mixed at the moment the player needs it.
      highWaterMark: 0,
      read: () => {
        this.stream.push(this.nextPacket());
      },
    });
    this.player.play(createAudioResource(this.stream, { inputType: StreamType.Opus }));
  }

  add(source: AudioSource): void {
    this.sources.add(source);
  }

  remove(source: AudioSource): void {
    this.sources.delete(source);
  }

  /** Resumes playback after a silent pause; sources call this when audio arrives. */
  wake(): void {
    this.silentFrames = 0;
    if (this.player.state.status === AudioPlayerStatus.Paused) this.player.unpause();
  }

  destroy(): void {
    this.sources.clear();
    this.player.stop(true);
    this.stream.destroy();
  }

  private nextPacket(): Buffer {
    // The player stops for good when a read yields nothing, so this must always return a packet.
    try {
      const packet = this.mix();
      this.failing = false;
      return packet;
    } catch (error) {
      // Logged once per run of failures, as this runs 50 times a second.
      if (!this.failing) logger.error('Could not mix audio', { ...this.logContext, error });
      this.failing = true;
      return OPUS_SILENCE_FRAME;
    }
  }

  private mix(): Buffer {
    const frames: Int16Array[] = [];
    for (const source of this.sources) source.pull(frames);

    if (frames.length === 0) {
      this.silentFrames++;
      if (this.silentFrames === HANGOVER_FRAMES) {
        // Pausing inside the player's own read would race its state update.
        setImmediate(() => {
          if (this.silentFrames >= HANGOVER_FRAMES) this.player.pause(true);
        });
      }
      return OPUS_SILENCE_FRAME;
    }

    this.silentFrames = 0;
    const pcm = this.limiter.mix(frames);
    return this.encoder.encode(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  }
}
