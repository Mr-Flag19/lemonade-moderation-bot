import { ButtonStyle, ComponentType } from "discord.js";

/**
 * Takes the buttons off the application questions already asked in a DM
 * (everything but link buttons), so only the question they're on shows
 * Cancel application. `cancelId` is the Cancel button's customId. Best
 * effort: a failure leaves the old buttons, which still work.
 */
export async function clearOldCancelButtons(channel, botId, cancelId, exceptMessageId) {
  const recent = await channel.messages.fetch({ limit: 25 }).catch(() => null);
  if (!recent) return;
  for (const message of recent.values()) {
    if (message.id === exceptMessageId || message.author.id !== botId) continue;
    if (!hasButton(message, cancelId)) continue;
    const rows = message.components
      .map((row) => row.toJSON())
      .map((row) => ({ ...row, components: ("components" in row ? row.components : []).filter((c) => c.type === ComponentType.Button && c.style === ButtonStyle.Link) }))
      .filter((row) => row.components.length > 0);
    await message.edit({ components: rows }).catch(() => undefined);
  }
}

function hasButton(message, customId) {
  return message.components.some((row) => "components" in row && row.components.some((c) => "customId" in c && c.customId === customId));
}
