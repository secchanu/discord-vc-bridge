import { EndBehaviorType } from '@discordjs/voice';
import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { logger, type LogContext } from '../logger.js';
import { JitterBuffer } from './JitterBuffer.js';

/** The part of @discordjs/voice's VoiceReceiver that SourceReceiver relies on. */
export interface VoiceReceiverLike {
  readonly speaking: EventEmitter & { readonly users: ReadonlyMap<string, number> };
  readonly ssrcMap: EventEmitter;
  subscribe(userId: string, options: { end: { behavior: EndBehaviorType.Manual } }): Readable;
}

export interface OpusDecoder {
  decode(packet: Buffer): Buffer;
}

export interface SourceReceiverOptions {
  /** Opus decoders are stateful, so every speaker gets one of its own. */
  createDecoder: () => OpusDecoder;
  /** Called whenever new audio has been queued. */
  onAudio: () => void;
  /** Added to the receiver's logs. */
  logContext?: LogContext;
  /** Whether the receiver starts enabled. Defaults to true. */
  enabled?: boolean;
}

interface Speaker {
  readonly decoder: OpusDecoder;
  readonly buffer: JitterBuffer;
  stream: Readable | null;
}

/**
 * Collects the audio of one source voice channel, decoded and queued per speaker.
 *
 * A speaker's subscription lives until they leave the channel. If the library closes
 * it early (for example when a packet fails to decrypt), it is renewed at once;
 * otherwise the speaker would stay silent until the next pause in their speech.
 */
export class SourceReceiver {
  private readonly receiver: VoiceReceiverLike;
  private readonly options: SourceReceiverOptions;
  private readonly speakers = new Map<string, Speaker>();
  private enabled: boolean;
  private destroyed = false;

  constructor(receiver: VoiceReceiverLike, options: SourceReceiverOptions) {
    this.receiver = receiver;
    this.options = options;
    this.enabled = options.enabled ?? true;
    receiver.speaking.on('start', this.onSpeakingStart);
    receiver.ssrcMap.on('delete', this.onUserLeft);
  }

  /** Moves at most one queued frame per speaker into `out`. */
  pull(out: Int16Array[]): void {
    for (const speaker of this.speakers.values()) {
      const frame = speaker.buffer.shift();
      if (frame) out.push(frame);
    }
  }

  /** While disabled, nothing is received, decoded or queued. */
  setEnabled(enabled: boolean): void {
    if (this.destroyed || this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      for (const userId of this.receiver.speaking.users.keys()) this.subscribe(userId);
    } else {
      this.dropAllSpeakers();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.receiver.speaking.off('start', this.onSpeakingStart);
    this.receiver.ssrcMap.off('delete', this.onUserLeft);
    this.dropAllSpeakers();
  }

  private readonly onSpeakingStart = (userId: string): void => {
    this.subscribe(userId);
  };

  private readonly onUserLeft = (data: { userId: string }): void => {
    this.dropSpeaker(data.userId);
  };

  private subscribe(userId: string): void {
    if (this.destroyed || !this.enabled) return;

    let speaker = this.speakers.get(userId);
    if (speaker?.stream) return;
    if (!speaker) {
      speaker = { decoder: this.options.createDecoder(), buffer: new JitterBuffer(), stream: null };
      this.speakers.set(userId, speaker);
    }

    const stream = this.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.Manual } });
    speaker.stream = stream;
    const current = speaker;

    stream.on('data', (packet: Buffer) => {
      this.onPacket(current, userId, packet);
    });
    stream.on('error', (error) => {
      logger.debug('Could not receive audio', { ...this.options.logContext, userId, error });
    });
    stream.once('close', () => {
      if (current.stream !== stream) return;
      current.stream = null;
      if (this.speakers.get(userId) === current) this.subscribe(userId);
    });
  }

  private onPacket(speaker: Speaker, userId: string, packet: Buffer): void {
    let pcm: Buffer;
    try {
      pcm = speaker.decoder.decode(packet);
    } catch (error) {
      logger.debug('Could not decode audio', { ...this.options.logContext, userId, error });
      return;
    }
    speaker.buffer.push(toSamples(pcm));
    this.options.onAudio();
  }

  private dropSpeaker(userId: string): void {
    const speaker = this.speakers.get(userId);
    if (!speaker) return;
    this.speakers.delete(userId);
    speaker.stream?.destroy();
  }

  private dropAllSpeakers(): void {
    for (const userId of [...this.speakers.keys()]) this.dropSpeaker(userId);
  }
}

/** Views 16-bit PCM bytes as samples, copying only when the bytes are misaligned. */
function toSamples(pcm: Buffer): Int16Array {
  if (pcm.byteOffset % Int16Array.BYTES_PER_ELEMENT === 0) {
    return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
  }
  return new Int16Array(Uint8Array.from(pcm).buffer);
}
