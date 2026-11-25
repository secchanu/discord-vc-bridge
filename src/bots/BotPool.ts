import type { Bot } from './Bot.js';

/**
 * Lends sub bots to bridges.
 *
 * A bot can be in one voice channel per guild, so it is leased per guild: a bot
 * listening in one guild is still available to a bridge in another.
 */
export class BotPool {
  private readonly bots: readonly Bot[];
  private readonly leases = new Map<string, Set<Bot>>();

  constructor(bots: readonly Bot[]) {
    this.bots = bots;
  }

  get all(): readonly Bot[] {
    return this.bots;
  }

  /** Bots that are members of the guild and not lent out there. */
  available(guildId: string): Bot[] {
    const leased = this.leases.get(guildId);
    return this.bots.filter((bot) => bot.client.guilds.cache.has(guildId) && !leased?.has(bot));
  }

  acquire(guildId: string, canUse: (bot: Bot) => boolean): Bot | undefined {
    const bot = this.available(guildId).find(canUse);
    if (!bot) return undefined;
    let leased = this.leases.get(guildId);
    if (!leased) {
      leased = new Set();
      this.leases.set(guildId, leased);
    }
    leased.add(bot);
    return bot;
  }

  release(guildId: string, bot: Bot): void {
    const leased = this.leases.get(guildId);
    if (!leased) return;
    leased.delete(bot);
    if (leased.size === 0) this.leases.delete(guildId);
  }
}
