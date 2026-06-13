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

/** Error that carries a localized message safe to show to the end user. */
export class UserFacingError extends VCBridgeError {
  constructor(
    message: string,
    public userMessage: string,
    details?: unknown
  ) {
    super(message, details);
    this.name = 'UserFacingError';
  }
}

export class ConfigurationError extends VCBridgeError {
  constructor(
    message: string,
    public problems: string[]
  ) {
    super(message, problems);
    this.name = 'ConfigurationError';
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
