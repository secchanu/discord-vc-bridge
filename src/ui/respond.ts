import { MessageComponentInteraction, MessageFlags, RepliableInteraction } from 'discord.js';
import { UserFacingError } from '../errors';
import { i18n } from '../i18n';
import { logger, errorMessage } from '../logger';

/** Replies to a failed interaction with a localized, ephemeral message. */
export async function replyError(
  interaction: RepliableInteraction | MessageComponentInteraction,
  error: unknown
): Promise<void> {
  if (error instanceof UserFacingError) {
    logger.info('Interaction rejected', { userId: interaction.user.id, reason: error.message });
  } else {
    logger.error('Interaction failed', {
      userId: interaction.user.id,
      error: errorMessage(error),
    });
  }

  const content =
    error instanceof UserFacingError ? error.userMessage : i18n.t('errors.commandError');

  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (responseError) {
    logger.error('Failed to send error response', { error: errorMessage(responseError) });
  }
}
