/**
 * Lemonade Moderator's moderation, the pure parts: its slash commands, the
 * durations they take, and the case log and history posts. Custom ids:
 *   lmod:case-history:<case>          View previous punishments, on a case post
 *   lmod:case-page:<case>:<page>      Newer / Older in that private list
 *   lmod:case-reason:<case>           Reason change, on a case post (opens a form)
 *   lmod:case-reason-submit:<case>    That form
 * The case number is in the button, so old posts keep working after a restart.
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { LEMONADE_MOD_LIMITS } from "./constants.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MODERATION_LIMITS = {
  /** Discord's maximum. */
  maxTimeout: 28 * DAY,
  minTempBan: MINUTE,
  maxTempBan: 365 * DAY,
  /** What delete_messages: Yes removes (Discord's maximum). */
  banDeleteSeconds: 7 * 24 * 60 * 60,
  /** Discord's maximum. */
  maxSlowmodeSeconds: 6 * 60 * 60,
  /** Discord's bulk delete takes at most 100 messages... */
  maxPurge: 100,
  /** ...and none older than 14 days. */
  purgeMaxAge: 14 * DAY,
  /** How far back /purge with a user looks for their messages. */
  purgeScan: 500,
};

export const HISTORY_PAGE_SIZE = 5;

/** A case as the posts need it: { number, type, userId, userTag, moderatorId, moderatorName (username), punishment, reason, edited, createdAt (Date) }. */

const UNITS = { w: 7 * DAY, d: DAY, h: HOUR, m: MINUTE, s: SECOND };
const PART = /(\d+)\s*(weeks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/g;

/** "10m", "2h", "1d12h", "1 week 2 days" in milliseconds; null for anything it doesn't fully read, bare numbers included. */
export function parseDuration(input) {
  const text = input.trim().toLowerCase();
  let total = 0;
  const leftover = text.replace(PART, (_, amount, unit) => {
    total += Number(amount) * UNITS[unit[0]];
    return "";
  });
  if (leftover.replace(/\band\b|[\s,]/g, "") !== "" || total <= 0 || !Number.isSafeInteger(total)) return null;
  return total;
}

/** Milliseconds as "1d 12h", "10m", "0s". */
export function formatDuration(ms) {
  let rest = Math.floor(ms / 1000);
  const parts = [];
  for (const [label, size] of [["d", 86_400], ["h", 3600], ["m", 60], ["s", 1]]) {
    const amount = Math.floor(rest / size);
    if (amount) parts.push(`${amount}${label}`);
    rest %= size;
  }
  return parts.join(" ") || "0s";
}

/** /slowmode's time in seconds (a bare number is seconds, "off" is 0); null when invalid or over 6 hours. */
export function parseSlowmode(input) {
  const text = input.trim().toLowerCase();
  if (text === "off" || /^0+\s*s?$/.test(text)) return 0;
  if (/^\d+$/.test(text)) return Number(text) <= MODERATION_LIMITS.maxSlowmodeSeconds ? Number(text) : null;
  const ms = parseDuration(text);
  return ms && ms / 1000 <= MODERATION_LIMITS.maxSlowmodeSeconds ? ms / 1000 : null;
}

const PERMANENT = new Set(["permanent", "perm", "forever"]);

/** /tempban's duration: null for permanent, milliseconds for a temporary ban, "invalid" otherwise. */
export function parseBanDuration(input) {
  if (PERMANENT.has(input.trim().toLowerCase())) return null;
  const ms = parseDuration(input);
  return ms && ms >= MODERATION_LIMITS.minTempBan && ms <= MODERATION_LIMITS.maxTempBan ? ms : "invalid";
}

/** Starts the reason of every ban it gives, so the timer only ever lifts its own ban. */
export const banMarker = (caseNumber) => `Case #${caseNumber} |`;

/** Discord's audit log reason: "Case #3 | by sam: spam", at most 512 characters. */
export const auditReason = (caseNumber, moderatorTag, reason) => `${banMarker(caseNumber)} by ${moderatorTag}: ${reason}`.slice(0, 512);

const reasonOption = (description) => (o) => o.setName("reason").setDescription(description).setRequired(true).setMaxLength(LEMONADE_MOD_LIMITS.reason);

const deleteMessagesOption = (o) => o.setName("delete_messages").setDescription("Delete their messages from the past 7 days? (default: No)").addChoices({ name: "Yes", value: "yes" }, { name: "No", value: "no" });

/** Its slash commands, registered in the set server only. Who can use each can be changed in Server Settings > Integrations. */
export const MODERATION_COMMANDS = [
  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a member")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) => o.setName("user").setDescription("Who to timeout").setRequired(true))
    .addStringOption((o) => o.setName("duration").setDescription("e.g. 10m, 2h, 1d12h (max 28d)").setRequired(true).setMaxLength(50))
    .addStringOption(reasonOption("Why they are being timed out")),
  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Permanently ban a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption((o) => o.setName("user").setDescription("Who to ban").setRequired(true))
    .addStringOption(reasonOption("Why they are being banned"))
    .addStringOption(deleteMessagesOption),
  new SlashCommandBuilder()
    .setName("tempban")
    .setDescription("Ban a user for a set time")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption((o) => o.setName("user").setDescription("Who to ban").setRequired(true))
    .addStringOption((o) => o.setName("duration").setDescription("e.g. 12h, 7d, 4w (1 minute to 365 days)").setRequired(true).setMaxLength(50))
    .addStringOption(reasonOption("Why they are being banned"))
    .addStringOption(deleteMessagesOption),
  new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Warn a member")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) => o.setName("user").setDescription("Who to warn").setRequired(true))
    .addStringOption(reasonOption("Why they are being warned")),
  new SlashCommandBuilder()
    .setName("slowmode")
    .setDescription("Set slowmode in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addStringOption((o) => o.setName("time").setDescription('e.g. 5s, 2m, 1h (max 6h), or "off"').setRequired(true).setMaxLength(50)),
  new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Delete recent messages in this channel (pinned ones are kept)")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption((o) => o.setName("amount").setDescription("How many messages to delete (1 to 100)").setRequired(true).setMinValue(1).setMaxValue(MODERATION_LIMITS.maxPurge))
    .addUserOption((o) => o.setName("user").setDescription("Only delete this person's messages")),
].map((command) => command.toJSON());

export const MODERATION_COMMAND_NAMES = new Set(MODERATION_COMMANDS.map((c) => c.name));

/**
 * Which of these messages (newest first; each { id, authorId, pinned, createdTimestamp }) /purge deletes: up to `amount`,
 * only `userId`'s when given, never pinned ones.
 * `reachedOld` is true once it got to a message over 14 days old, which Discord won't bulk delete (nor anything older).
 */
export function pickPurgeMessages(messages, input) {
  const ids = [];
  for (const message of messages) {
    if (ids.length >= input.amount) break;
    // A minute's margin, so one right at the limit isn't refused by the time the request lands.
    if (input.now - message.createdTimestamp >= MODERATION_LIMITS.purgeMaxAge - MINUTE) return { ids, reachedOld: true };
    if (message.pinned || (input.userId && message.authorId !== input.userId)) continue;
    ids.push(message.id);
  }
  return { ids, reachedOld: false };
}

/** /purge's reply: how many it deleted and, when it's fewer than asked, why. */
export function purgeReply(input) {
  const from = input.userId ? ` from <@${input.userId}>` : "";
  const done = input.deleted ? `Deleted ${input.deleted} message${input.deleted === 1 ? "" : "s"}${from}.` : `Nothing to delete${from}.`;
  if (input.deleted >= input.amount) return done;
  if (input.reachedOld) return `${done} Older messages can't be deleted this way: Discord only bulk deletes messages from the last 14 days.`;
  if (input.userId) return `${done} That's all of theirs in the last ${MODERATION_LIMITS.purgeScan} messages (pinned ones are kept).`;
  return `${done} There weren't more (pinned ones are kept).`;
}

const COLORS = { warn: 0xfacc15, timeout: 0xf97316, ban: 0xdc2626 };
const NO_PINGS = { parse: [] };

/** Permission needed to see or change a case through its buttons. */
export function casePermission(type) {
  return type === "ban" ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.ModerateMembers;
}

/** The post in the log channel for one case. */
export function caseLogPost(record) {
  const embed = new EmbedBuilder()
    .setColor(COLORS[record.type])
    .setDescription([`**User:** <@${record.userId}> (${record.userTag}, ${record.userId})`, `**Punishment:** ${record.punishment}`, `**Reason:** ${record.reason}`].join("\n"))
    .setFooter({ text: `Case #${record.number} · ${record.moderatorName}` });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`lmod:case-history:${record.number}`).setLabel("View previous punishments").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`lmod:case-reason:${record.number}`).setLabel("Reason change").setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row], allowedMentions: NO_PINGS };
}

const DM_TITLES = {
  warn: (server) => `You've been warned in ${server}`,
  timeout: (server, length) => `You've been timed out in ${server} for ${length}`,
  ban: (server, length) => (length ? `You've been banned from ${server} for ${length}` : `You've been permanently banned from ${server}`),
};

/**
 * What the punished person is DMed, with their avatar in the corner. `length` is "2h" and the like and
 * `endsAt` when it's over (both null for a warn or a permanent ban).
 */
export function punishmentDm({ type, server, avatarURL, length = null, endsAt = null, reason, number, moderatorName }) {
  const lines = [`**Reason:** ${reason}`];
  // What happens next. Discord shows the time as a live countdown in their own time zone.
  if (type === "warn") lines.push("", "Further rule breaks may lead to a timeout or ban.");
  else if (endsAt) lines.push("", `**Ends:** <t:${Math.floor(endsAt.getTime() / 1000)}:R>`);
  const embed = new EmbedBuilder()
    .setColor(COLORS[type])
    .setTitle(DM_TITLES[type](server, length).slice(0, 256))
    .setThumbnail(avatarURL)
    .setDescription(lines.join("\n"))
    .setFooter({ text: `Case #${number} · ${moderatorName}` });
  return { embeds: [embed], allowedMentions: NO_PINGS };
}

/** The private list of someone's earlier cases (before `record`), newest first, a page at a time. */
export function caseHistoryPost(record, previous, requestedPage = 0) {
  const pages = Math.max(1, Math.ceil(previous.length / HISTORY_PAGE_SIZE));
  const page = Math.min(Math.max(Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 0, 0), pages - 1);
  const entries = previous.slice(page * HISTORY_PAGE_SIZE, (page + 1) * HISTORY_PAGE_SIZE).map((item) =>
    [
      `**Case #${item.number}** · <t:${Math.floor(item.createdAt.getTime() / 1000)}:f> · by <@${item.moderatorId}>`,
      `**Punishment:** ${item.punishment}`,
      `**Reason:** ${item.reason}${item.edited ? " (edited)" : ""}`,
    ].join("\n"),
  );
  const embed = new EmbedBuilder()
    .setTitle(`Previous punishments for ${record.userTag}`.slice(0, 256))
    .setDescription(entries.join("\n\n") || "No previous punishments.")
    .setFooter({ text: `Page ${page + 1} of ${pages} · ${previous.length} total` });
  const components =
    pages > 1
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`lmod:case-page:${record.number}:${page - 1}`).setLabel("Newer").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
            new ButtonBuilder().setCustomId(`lmod:case-page:${record.number}:${page + 1}`).setLabel("Older").setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
          ),
        ]
      : [];
  return { embeds: [embed], components, allowedMentions: NO_PINGS };
}
