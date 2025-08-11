export enum LogLevel {
  ERROR = 0,
  WARN = 1,
  INFO = 2,
  DEBUG = 3,
}

export interface LogContext {
  userId?: string;
  guildId?: string;
  channelId?: string;
  botId?: string;
  command?: string;
  [key: string]: unknown;
}

export class Logger {
  private static instance: Logger;
  private currentLevel: LogLevel;

  private constructor() {
    this.currentLevel = this.parseLogLevel(process.env.LOG_LEVEL || 'INFO');
  }

  static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  private parseLogLevel(level: string): LogLevel {
    switch (level.toUpperCase()) {
      case 'ERROR':
        return LogLevel.ERROR;
      case 'WARN':
        return LogLevel.WARN;
      case 'INFO':
        return LogLevel.INFO;
      case 'DEBUG':
        return LogLevel.DEBUG;
      default:
        return LogLevel.INFO;
    }
  }

  setLogLevel(level: LogLevel): void {
    this.currentLevel = level;
  }

  private shouldLog(level: LogLevel): boolean {
    return level <= this.currentLevel;
  }

  private formatMessage(level: string, message: string, context?: LogContext): string {
    const timestamp = new Date().toISOString();
    const contextStr = context ? ` ${JSON.stringify(context)}` : '';
    return `[${timestamp}] ${level}: ${message}${contextStr}`;
  }

  error(message: string, context?: LogContext): void {
    if (this.shouldLog(LogLevel.ERROR)) {
      console.error(this.formatMessage('ERROR', message, context));
    }
  }

  warn(message: string, context?: LogContext): void {
    if (this.shouldLog(LogLevel.WARN)) {
      console.warn(this.formatMessage('WARN', message, context));
    }
  }

  info(message: string, context?: LogContext): void {
    if (this.shouldLog(LogLevel.INFO)) {
      console.info(this.formatMessage('INFO', message, context));
    }
  }

  debug(message: string, context?: LogContext): void {
    if (this.shouldLog(LogLevel.DEBUG)) {
      console.debug(this.formatMessage('DEBUG', message, context));
    }
  }

  // Connection-specific logging
  connectionStart(userId: string, guildId: string, channelIds: string[]): void {
    this.info('Connection started', {
      userId,
      guildId,
      sourceChannels: channelIds,
      action: 'connection_start',
    });
  }

  connectionEnd(userId: string, guildId: string): void {
    this.info('Connection ended', {
      userId,
      guildId,
      action: 'connection_end',
    });
  }

  botConnected(botId: string, channelId: string, channelName: string): void {
    this.info('Bot connected to voice channel', {
      botId,
      channelId,
      channelName,
      action: 'bot_connected',
    });
  }

  botDisconnected(botId: string, channelId: string): void {
    this.info('Bot disconnected from voice channel', {
      botId,
      channelId,
      action: 'bot_disconnected',
    });
  }

  audioToggle(userId: string, channelId: string, enabled: boolean): void {
    this.info('Audio toggle', {
      userId,
      channelId,
      enabled,
      action: 'audio_toggle',
    });
  }

  muteStateUpdate(botId: string, state: string, reason: string): void {
    this.debug('Mute state updated', {
      botId,
      state,
      reason,
      action: 'mute_update',
    });
  }

  voiceConnectionError(botId: string, error: string, context?: Record<string, unknown>): void {
    this.error('Voice connection error', {
      botId,
      error,
      action: 'voice_error',
      ...context,
    });
  }
}

export const logger = Logger.getInstance();
