import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, DiscordjsErrorCodes, Events, GatewayIntentBits } from 'discord.js';
import { errorMessage, logger } from '../logger.js';

export interface Bot {
  /** Label used in logs ("main", "sub-1", ...). */
  readonly label: string;
  readonly client: Client<true>;
}

const LOGIN_ATTEMPTS = 3;
const LOGIN_RETRY_DELAY = 2_000;

/** Errors that a retry cannot fix. */
const PERMANENT_LOGIN_ERRORS: readonly string[] = [
  DiscordjsErrorCodes.TokenInvalid,
  DiscordjsErrorCodes.TokenMissing,
];

/** Logs a bot in and resolves once its guilds are cached. */
export async function loginBot(label: string, token: string): Promise<Bot> {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({
      // Only the voice-related intents are needed, none of them privileged.
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
    try {
      const ready = once(client, Events.ClientReady);
      // Keep a failed login from also surfacing as an unhandled rejection here.
      ready.catch(() => undefined);
      await client.login(token);
      await ready;
      if (!client.isReady()) throw new Error('Client is not ready after login');
      logger.info('Bot logged in', { bot: label, tag: client.user.tag });
      return { label, client };
    } catch (error) {
      await client.destroy();
      const code = (error as { code?: unknown }).code;
      const permanent = typeof code === 'string' && PERMANENT_LOGIN_ERRORS.includes(code);
      if (permanent || attempt >= LOGIN_ATTEMPTS) throw error;
      logger.warn('Bot login failed, retrying', {
        bot: label,
        attempt,
        error: errorMessage(error),
      });
      await sleep(LOGIN_RETRY_DELAY * attempt);
    }
  }
}
