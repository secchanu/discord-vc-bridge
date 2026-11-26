import { inspect } from 'node:util';

/**
 * From the most severe:
 * - error: a failure the bot cannot handle, such as a bug, or one that keeps it from starting
 * - warn: a failure the bot handles, carrying on with less
 * - info: a change in what the bot is doing
 * - debug: details for tracking down a problem, which may come many times a second
 */
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * An `error` field is written as its message followed by those of its causes. At the error
 * level its stack is written too, on the following lines.
 */
export type LogContext = Record<string, unknown>;

class Logger {
  private threshold = LOG_LEVELS.indexOf('info');

  setLevel(level: LogLevel): void {
    this.threshold = LOG_LEVELS.indexOf(level);
  }

  error(message: string, context?: LogContext): void {
    this.write('error', message, context);
  }

  warn(message: string, context?: LogContext): void {
    this.write('warn', message, context);
  }

  info(message: string, context?: LogContext): void {
    this.write('info', message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.write('debug', message, context);
  }

  private write(level: LogLevel, message: string, context: LogContext = {}): void {
    if (LOG_LEVELS.indexOf(level) > this.threshold) return;
    const { error, ...fields } = context;
    if (error !== undefined) fields.error = describe(error);
    let line = `[${new Date().toISOString()}] ${level.toUpperCase()}: ${message}`;
    if (Object.keys(fields).length > 0) line += ` ${JSON.stringify(fields)}`;
    if (level === 'error' && error instanceof Error) line += `\n${inspect(error)}`;

    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }
}

export const logger = new Logger();

function describe(error: unknown): string {
  const messages: string[] = [];
  let current = error;
  while (current !== undefined) {
    if (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    } else {
      messages.push(typeof current === 'string' ? current : inspect(current));
      current = undefined;
    }
  }
  return messages.join(': ');
}
