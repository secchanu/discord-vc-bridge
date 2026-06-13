import {
  AudioReceiveStream,
  EndBehaviorType,
  VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { OpusEncoder } from '@discordjs/opus';
import { logger, errorMessage } from '../logger';
import { CHANNELS, FRAME_BYTES, MAX_QUEUED_FRAMES, SAMPLE_RATE } from './constants';

interface SpeakerState {
  /** Opus decoders are stateful, so each speaker needs a dedicated one. */
  decoder: OpusEncoder;
  /** Decoded 20ms PCM frames waiting to be mixed. */
  frames: Buffer[];
}

/**
 * Receives audio from one source voice channel through a sub bot.
 *
 * Listeners are registered exactly once per user stream; decoded PCM frames are
 * queued per speaker and pulled by the Mixer on its 20ms clock. Discord does not
 * officially support receiving audio, so packets come as-is with no jitter
 * correction — the small per-speaker queue absorbs arrival jitter.
 */
export class ChannelReceiver {
  private readonly speakers = new Map<string, SpeakerState>();
  private readonly streams = new Map<string, AudioReceiveStream>();
  private muted = false;
  private destroyed = false;
  private readonly onSpeakingStart: (userId: string) => void;

  constructor(
    readonly channelId: string,
    private readonly connection: VoiceConnection
  ) {
    this.onSpeakingStart = (userId: string) => this.subscribeUser(userId);
    connection.receiver.speaking.on('start', this.onSpeakingStart);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  private subscribeUser(userId: string): void {
    if (this.destroyed || this.streams.has(userId)) return;

    const stream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 200 },
    });
    this.streams.set(userId, stream);

    stream.on('data', (packet: Buffer) => this.onPacket(userId, packet));
    stream.on('error', (error) => {
      logger.debug('Audio receive stream error', {
        channelId: this.channelId,
        userId,
        error: error.message,
      });
      if (!stream.destroyed) stream.destroy();
    });
    const remove = () => this.streams.delete(userId);
    stream.once('end', remove);
    stream.once('close', remove);
  }

  private onPacket(userId: string, packet: Buffer): void {
    if (this.muted || this.destroyed) return;

    let speaker = this.speakers.get(userId);
    if (!speaker) {
      speaker = { decoder: new OpusEncoder(SAMPLE_RATE, CHANNELS), frames: [] };
      this.speakers.set(userId, speaker);
    }

    let pcm: Buffer;
    try {
      pcm = speaker.decoder.decode(packet);
    } catch (error) {
      logger.debug('Opus decode failed', {
        channelId: this.channelId,
        userId,
        error: errorMessage(error),
      });
      return;
    }

    // Only standard 20ms frames are mixable on the fixed clock.
    if (pcm.length !== FRAME_BYTES) return;

    speaker.frames.push(pcm);
    if (speaker.frames.length > MAX_QUEUED_FRAMES) {
      speaker.frames.shift();
    }
  }

  /** Pulls at most one pending 20ms PCM frame per active speaker. */
  readFrames(): Buffer[] {
    const frames: Buffer[] = [];
    for (const speaker of this.speakers.values()) {
      const frame = speaker.frames.shift();
      if (frame) frames.push(frame);
    }
    return frames;
  }

  /** Immediately stops feeding audio into the mixer and drops queued frames. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      for (const speaker of this.speakers.values()) {
        speaker.frames.length = 0;
      }
    }
  }

  /**
   * Toggles self-deaf via rejoin, which keeps the connection and receiver
   * intact (no destroy/reconnect). While deafened, Discord stops sending
   * audio packets entirely, saving bandwidth and decode work.
   */
  setDeafened(deafened: boolean): void {
    if (this.destroyed || this.connection.state.status === VoiceConnectionStatus.Destroyed) {
      return;
    }
    const ok = this.connection.rejoin({
      channelId: this.connection.joinConfig.channelId,
      selfMute: true,
      selfDeaf: deafened,
    });
    if (!ok) {
      logger.warn('Failed to update self-deaf state', {
        channelId: this.channelId,
        deafened,
      });
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.connection.receiver.speaking.off('start', this.onSpeakingStart);
    for (const stream of this.streams.values()) {
      if (!stream.destroyed) stream.destroy();
    }
    this.streams.clear();
    this.speakers.clear();

    if (this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
  }
}
