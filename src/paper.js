/**
 * Lemonade Moderator's paper command: a message context-menu command (right
 * click a message > Apps > "Send user feedback"). When someone with one of the
 * paper roles (/config > Paper) uses it on a message in the set server, it
 * copies the message to the paper channel: who wrote it (at the top), its text,
 * its attachments (re-uploaded, see reuploads.js), who sent it (in the footer) and a link back. Each message
 * is copied once, however many staff use it (the message is claimed in the
 * store before posting). The paper roles are checked here, not only by
 * Discord's command permissions, which a server can change. The reply is
 * private to whoever used it.
 */
import { ApplicationCommandType, ButtonStyle, ComponentType, ContextMenuCommandBuilder, EmbedBuilder, InteractionContextType, MessageFlags } from "discord.js";
import { LEMONADE_MOD_PAPER_COMMAND } from "./constants.js";
import { logger } from "./logger.js";
import { reuploads, shownParts } from "./reuploads.js";
import { getStore } from "./store.js";
import { getLemonadeModSettings } from "./settings.js";
import { LMOD_COLORS } from "./messages.js";

const NO_PINGS = { parse: [] };

/** The command as registered in the set server (with the other commands, moderation.js). Usable in servers only. */
export const PAPER_COMMAND = new ContextMenuCommandBuilder().setName(LEMONADE_MOD_PAPER_COMMAND).setType(ApplicationCommandType.Message).setContexts(InteractionContextType.Guild).toJSON();

/** Why this can't copy a message, or null: it needs a paper channel and at least one paper role, and never copies a copy. Pure. */
export function paperBlocker(settings, at) {
  if (!settings.guildId || at.guildId !== settings.guildId) return "I'm not set up for this server.";
  if (!settings.paperChannelId || !settings.paperRoleIds.length) return "Paper isn't set up yet. Ask a server admin to pick a paper channel and paper roles in /config.";
  if (at.channelId === settings.paperChannelId) return "That message is already in the paper channel.";
  return null;
}

/** Only the paper roles count (no Manage Server override: it's set per role on purpose). Pure. */
export function isPaperStaff(memberRoleIds, paperRoleIds) {
  const has = new Set(memberRoleIds);
  return paperRoleIds.some((id) => has.has(id));
}

/** Whole links that fit an embed field (1024), with how many more there were. Pure, exported for tests. */
export function fitLinks(links, max = 1024) {
  const kept = [];
  let length = 0;
  for (const [i, link] of links.entries()) {
    const more = links.length - i - 1;
    const tail = more ? `\n+${more} more`.length : 0;
    if (length + link.length + (kept.length ? 1 : 0) + tail > max) {
      kept.push(`+${links.length - i} more`);
      break;
    }
    kept.push(link);
    length += link.length + (kept.length > 1 ? 1 : 0);
  }
  return kept.join("\n");
}

/** Text cut to max characters without splitting an emoji's surrogate pair. Pure. */
function cut(text, max) {
  if (text.length <= max) return text;
  const kept = text.slice(0, max - 1);
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

/**
 * The copy posted in the paper channel. The top shows whoever wrote the message; the footer shows who sent it
 * to paper, `by` being { name, iconURL }. Exported for tests.
 */
export function paperPost(message, by) {
  const shown = shownParts(message);
  const { files, images, linked } = reuploads(message, shown.attachments);
  const link = message.url;
  const embed = new EmbedBuilder()
    .setColor(LMOD_COLORS.brand)
    .setAuthor({ name: message.member?.displayName ?? message.author.displayName ?? message.author.username, iconURL: message.author.displayAvatarURL({ size: 64 }) })
    .setTimestamp(message.createdAt)
    .setFooter({ text: `Forwarded by ${by.name}`, iconURL: by.iconURL });
  const text = shown.content || (shown.embeds[0]?.description ?? "");
  if (text) embed.setDescription(cut(text, 4000));
  if (images[0]) embed.setImage(images[0]);
  if (linked.length) embed.addFields({ name: "Attachments", value: fitLinks(linked) });
  // Extra images show as one gallery with the main embed (same URL).
  embed.setURL(link);
  const gallery = images.slice(1).map((image) => new EmbedBuilder().setURL(link).setImage(image));
  return {
    embeds: [embed, ...gallery],
    files,
    components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: ButtonStyle.Link, label: "Go to message", url: link }] }],
    allowedMentions: NO_PINGS,
  };
}

/** What the person who used the command is told. Always private. */
async function copyToPaper(interaction) {
  const settings = await getLemonadeModSettings();
  const message = interaction.targetMessage;
  const blocker = paperBlocker(settings, { guildId: interaction.guildId, channelId: message.channelId });
  if (blocker) return blocker;
  if (!interaction.inCachedGuild() || !isPaperStaff(interaction.member.roles.cache.keys(), settings.paperRoleIds)) return "You need a paper role to send messages to paper.";
  // Copied already (another staff member got there first, or this one used it again): nothing to do.
  if (getStore().getPaper(message.id)) return "That message was already sent to paper.";
  const channel = await interaction.guild.channels.fetch(settings.paperChannelId).catch(() => null);
  if (!channel?.isSendable()) {
    logger.warn({ guildId: interaction.guildId, channelId: settings.paperChannelId }, "lemonade moderator: the paper channel is gone or not a text channel, so a message wasn't copied");
    return "I can't post in the paper channel. Ask a server admin to check it in /config.";
  }
  // Claimed first, so two staff using it at once copy it once.
  if (!(await getStore().claimPaper({ messageId: message.id, guildId: interaction.guildId, channelId: message.channelId }))) return "That message was already sent to paper.";
  try {
    const by = { name: interaction.member.displayName ?? interaction.user.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL({ size: 64 }) };
    await channel.send(paperPost(message, by));
  } catch (error) {
    // Not copied: it can be tried again.
    await getStore()
      .freePaper(message.id)
      .catch(() => undefined);
    logger.warn({ err: error, guildId: interaction.guildId, channelId: settings.paperChannelId }, "lemonade moderator: couldn't post a paper copy (check its permissions in the paper channel)");
    return "I couldn't post it in the paper channel. Check my permissions there.";
  }
  return `Sent to <#${settings.paperChannelId}>.`;
}

/** The paper command. True when it was that command. */
export async function handlePaperInteraction(interaction) {
  if (!interaction.isMessageContextMenuCommand() || interaction.commandName !== LEMONADE_MOD_PAPER_COMMAND) return false;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content;
  try {
    content = await copyToPaper(interaction);
  } catch (error) {
    logger.warn({ err: error, messageId: interaction.targetId }, "lemonade moderator: the paper command failed");
    content = "Something went wrong. Try again in a moment.";
  }
  await interaction.editReply({ content, allowedMentions: NO_PINGS });
  return true;
}
