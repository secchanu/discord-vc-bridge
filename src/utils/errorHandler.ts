import {
  ChatInputCommandInteraction,
  ButtonInteraction,
  StringSelectMenuInteraction,
  MessageFlags,
} from 'discord.js';
import { i18n } from './i18n';
import { logger } from './logger';

export enum ErrorType {
  VALIDATION = 'validation',
  CONNECTION = 'connection',
  PERMISSION = 'permission',
  RESOURCE = 'resource',
  INTERNAL = 'internal',
}

export interface ErrorDetails {
  type: ErrorType;
  message: string;
  userMessage?: string;
  context?: Record<string, unknown>;
}

export class ErrorHandler {
  static createError(
    type: ErrorType,
    message: string,
    userMessage?: string,
    context?: Record<string, unknown>
  ): Error {
    const error = new Error(message);
    (error as Error & { errorDetails: ErrorDetails }).errorDetails = {
      type,
      message,
      userMessage: userMessage || this.getDefaultUserMessage(type),
      context,
    };
    return error;
  }

  static async handleInteractionError(
    interaction: ChatInputCommandInteraction | ButtonInteraction | StringSelectMenuInteraction,
    error: unknown
  ): Promise<void> {
    let errorDetails: ErrorDetails;

    if (error instanceof Error && (error as Error & { errorDetails?: ErrorDetails }).errorDetails) {
      errorDetails = (error as Error & { errorDetails: ErrorDetails }).errorDetails;
    } else if (error instanceof Error) {
      errorDetails = {
        type: ErrorType.INTERNAL,
        message: error.message,
        userMessage: this.getDefaultUserMessage(ErrorType.INTERNAL),
      };
    } else if (this.isErrorDetails(error)) {
      errorDetails = error;
    } else {
      errorDetails = {
        type: ErrorType.INTERNAL,
        message: String(error),
        userMessage: this.getDefaultUserMessage(ErrorType.INTERNAL),
      };
    }

    // Log the error
    const commandName = 'commandName' in interaction ? interaction.commandName : 'component';
    this.logError(errorDetails, interaction.user.id, commandName || 'unknown');

    // Send user-friendly message
    const content = errorDetails.userMessage || i18n.t('errors.commandError');

    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({
          content,
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.reply({
          content,
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (responseError) {
      logger.error('Failed to send error response', {
        error: responseError instanceof Error ? responseError.message : String(responseError),
      });
    }
  }

  static logError(error: ErrorDetails, userId: string, command: string): void {
    const context = {
      userId,
      command,
      errorType: error.type,
      ...error.context,
    };

    switch (error.type) {
      case ErrorType.INTERNAL:
        logger.error(error.message, context);
        break;
      case ErrorType.CONNECTION:
      case ErrorType.RESOURCE:
        logger.warn(error.message, context);
        break;
      case ErrorType.VALIDATION:
      case ErrorType.PERMISSION:
        logger.info(error.message, context);
        break;
      default:
        logger.error(error.message, context);
    }
  }

  private static getDefaultUserMessage(type: ErrorType): string {
    switch (type) {
      case ErrorType.VALIDATION:
        return i18n.t('errors.validation');
      case ErrorType.CONNECTION:
        return i18n.t('errors.connection');
      case ErrorType.PERMISSION:
        return i18n.t('errors.permission');
      case ErrorType.RESOURCE:
        return i18n.t('errors.resource');
      case ErrorType.INTERNAL:
      default:
        return i18n.t('errors.commandError');
    }
  }

  private static isErrorDetails(error: unknown): error is ErrorDetails {
    return typeof error === 'object' && error !== null && 'type' in error && 'message' in error;
  }
}
