import { VoiceChannel } from 'discord.js';
import { Bridge } from './Bridge';
import { BotPool, ManagedBot } from '../bots/BotPool';
import { Config } from '../config';
import { UserFacingError } from '../errors';
import { i18n } from '../i18n';

/**
 * Creates and tracks bridges.
 *
 * There is a single output bot, so only one bridge can exist at a time; the
 * bookkeeping is still keyed by owner so that pooling output bots later only
 * changes the capacity check.
 */
export class BridgeManager {
  private readonly bridges = new Map<string, Bridge>();
  private creating = false;

  constructor(
    private readonly outputBot: ManagedBot,
    private readonly pool: BotPool,
    private readonly config: Config
  ) {}

  getBridge(userId: string): Bridge | undefined {
    return this.bridges.get(userId);
  }

  getActiveBridge(): Bridge | undefined {
    return this.bridges.values().next().value;
  }

  get availableSubBots(): number {
    return this.pool.availableCount;
  }

  async create(
    userId: string,
    outputChannel: VoiceChannel,
    sourceChannels: VoiceChannel[]
  ): Promise<Bridge> {
    const active = this.getActiveBridge();
    if (active) {
      throw new UserFacingError(
        'Bridge already active',
        i18n.t('panel.busy', { user: `<@${active.userId}>`, channel: active.outputChannelId })
      );
    }
    if (this.creating) {
      throw new UserFacingError('Bridge creation in progress', i18n.t('panel.busyProcessing'));
    }

    this.creating = true;
    try {
      const bridge = await Bridge.create({
        userId,
        outputBot: this.outputBot,
        outputChannel,
        sourceChannels,
        pool: this.pool,
        connectionTimeout: this.config.voiceConnectionTimeout,
      });
      this.bridges.set(userId, bridge);
      bridge.once('ended', () => {
        if (this.bridges.get(userId) === bridge) {
          this.bridges.delete(userId);
        }
      });
      return bridge;
    } finally {
      this.creating = false;
    }
  }

  destroy(userId: string): boolean {
    const bridge = this.bridges.get(userId);
    if (!bridge) return false;
    bridge.destroy('user-disconnect');
    return true;
  }

  destroyAll(): void {
    for (const bridge of [...this.bridges.values()]) {
      bridge.destroy('shutdown');
    }
  }
}
