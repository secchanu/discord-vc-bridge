export class VCBridgeError extends Error {
  constructor(
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'VCBridgeError';
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BotInitializationError extends VCBridgeError {
  constructor(
    message: string,
    public botId: string,
    details?: unknown
  ) {
    super(message, details);
    this.name = 'BotInitializationError';
  }
}

export class ConnectionError extends VCBridgeError {
  constructor(
    message: string,
    public channelId: string,
    details?: unknown
  ) {
    super(message, details);
    this.name = 'ConnectionError';
  }
}

export class AudioStreamError extends VCBridgeError {
  constructor(
    message: string,
    public streamId: string,
    details?: unknown
  ) {
    super(message, details);
    this.name = 'AudioStreamError';
  }
}

export class ConfigurationError extends VCBridgeError {
  constructor(
    message: string,
    public missingFields?: string[],
    details?: unknown
  ) {
    super(message, details);
    this.name = 'ConfigurationError';
  }
}

export class CommandError extends VCBridgeError {
  constructor(
    message: string,
    public command: string,
    details?: unknown
  ) {
    super(message, details);
    this.name = 'CommandError';
  }
}

export function isVCBridgeError(error: unknown): error is VCBridgeError {
  return error instanceof VCBridgeError;
}

export function formatErrorMessage(error: unknown): string {
  if (isVCBridgeError(error)) {
    return `${error.name}: ${error.message}${error.details ? ` (${JSON.stringify(error.details)})` : ''}`;
  }
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}
