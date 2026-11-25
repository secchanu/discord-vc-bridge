import { EventEmitter } from 'node:events';
import { Events } from 'discord.js';
import { UserError } from '../errors.js';
import { BUSY, Bridge, type BridgeDeps, type EndReason, type OpenRequest } from './Bridge.js';

export function inUseMessage(outputChannelId: string): string {
  return `このサーバーでは既に <#${outputChannelId}> で使用中です。`;
}

/**
 * Keeps track of the bridges, one per guild at most: the main bot can only be in one
 * voice channel per guild. Passes on each bridge's 'lose' and 'end' with its guild ID.
 */
export class BridgeManager extends EventEmitter<{
  lose: [guildId: string];
  end: [guildId: string, reason: EndReason];
}> {
  private readonly deps: BridgeDeps;
  private readonly bridges = new Map<string, Bridge>();
  private readonly opening = new Set<string>();

  constructor(deps: BridgeDeps) {
    super();
    this.deps = deps;
    deps.main.client.on(Events.VoiceStateUpdate, (oldState, newState) => {
      this.bridges.get(newState.guild.id)?.handleVoiceStateUpdate(oldState, newState);
    });
  }

  get(guildId: string): Bridge | undefined {
    return this.bridges.get(guildId);
  }

  isOpening(guildId: string): boolean {
    return this.opening.has(guildId);
  }

  availableSubBots(guildId: string): number {
    return this.deps.pool.available(guildId).length;
  }

  async open(request: OpenRequest): Promise<{ bridge: Bridge; failed: string[] }> {
    const guildId = request.outputChannel.guildId;
    const active = this.bridges.get(guildId);
    if (active) {
      throw new UserError(inUseMessage(active.outputChannelId));
    }
    if (this.opening.has(guildId)) throw new UserError(BUSY);

    this.opening.add(guildId);
    try {
      const result = await Bridge.open(this.deps, request);
      const { bridge } = result;
      // Its connections may have dropped right after joining.
      if (bridge.isEnded) {
        throw new UserError('接続できませんでした。少し待ってからお試しください。');
      }
      this.bridges.set(guildId, bridge);
      bridge.on('lose', () => this.emit('lose', guildId));
      bridge.once('end', (reason) => {
        this.bridges.delete(guildId);
        this.emit('end', guildId, reason);
      });
      return result;
    } finally {
      this.opening.delete(guildId);
    }
  }

  closeAll(): void {
    for (const bridge of [...this.bridges.values()]) bridge.end('shutdown');
  }
}
