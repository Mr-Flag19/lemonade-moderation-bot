/**
 * Lemonade Moderator's status post (/config > Status post): one message in
 * the status channel saying whether QA applications are open, kept as that
 * channel's newest message, like a sticky.
 *
 *   - A person's message there moves it back to the bottom, once the channel
 *     has been quiet for a few seconds (at most QUIET_MAX_MS later), so a burst
 *     reposts it once. Bots' messages don't move it, so it never takes turns
 *     with another bot's sticky message.
 *   - Opening or closing applications, or changing its text, edits it in place.
 *   - A new channel moves it there; clearing the channel or changing the
 *     server deletes it. Deleted by hand, it's posted again at once.
 *   - On startup it's put back at the bottom if anything was posted while the
 *     bot was off, and its text brought up to date.
 *
 * It says "open" only when DMs can really apply (takingApplications): open
 * and nothing applications need missing. Two copies of the bot running at once
 * (say, an old one still stopping while a new one starts) could both post it, so
 * a new post only replaces the saved one if that's still the one this process
 * read (claimPost); the other copy is deleted.
 */
import { ChannelType, EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { logger } from "./logger.js";
import { withKeyedLock } from "./keyed-lock.js";
import { getStore } from "./store.js";
import { getLemonadeModSettings, getLemonadeModSettingsCached, takingApplications, textOf } from "./settings.js";
import { LMOD_COLORS } from "./messages.js";

/** How long the channel has to be quiet before the post moves back down. */
export const QUIET_MS = 3_000;
/** A channel that never goes quiet still gets it back this long after the first message. */
export const QUIET_MAX_MS = 15_000;

const NO_PINGS = { parse: [] };

/** The status post as it should read now. Pure. */
export function statusPost(settings) {
  const open = takingApplications(settings);
  return {
    embeds: [new EmbedBuilder().setColor(open ? LMOD_COLORS.good : LMOD_COLORS.bad).setTitle("Lemonade QA").setDescription(textOf(settings, open ? "statusOpen" : "statusClosed").slice(0, 4000))],
    components: [],
    allowedMentions: NO_PINGS,
  };
}

/** Everything the post depends on: when this changes after a save, the post needs a sync. Pure. */
export function statusKey(settings) {
  const open = takingApplications(settings);
  return JSON.stringify([settings.guildId, settings.statusChannelId, open, textOf(settings, open ? "statusOpen" : "statusClosed")]);
}

/** Whether a message there should move the post back down: a person's, in the status channel of the set server. Pure. */
export function movesStatusPost(settings, message) {
  return Boolean(settings.guildId && settings.statusChannelId) && message.guildId === settings.guildId && message.channelId === settings.statusChannelId && !message.authorBot;
}

function textChannel(channel) {
  const type = channel?.type;
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement ? channel : null;
}

async function savedPost() {
  return getStore().getStatusPost();
}

/** The post this process last saw saved, so a deleted message can be checked without reading the store. */
let knownPost = null;

/** Saves the new post only if the saved one is still `previous` (another process may have moved it meanwhile). */
async function claimPost(previous, next) {
  const done = await getStore().claimStatusPost(previous, next);
  if (done) knownPost = next?.id ?? null;
  return done;
}

async function deletePost(client, channelId, messageId) {
  const channel = textChannel(channelId ? client.channels.cache.get(channelId) : null);
  // Already gone, or the channel is: nothing to delete.
  await channel?.messages.delete(messageId).catch(() => undefined);
}

/**
 * Sync modes:
 * "update": edit the post in place (a new post only if there's none in the channel yet).
 * "bump": post it again at the bottom and delete the old one.
 * "startup": bump only if it isn't the newest message any more, otherwise update.
 */

/** Brings the status post in line with the settings. One at a time; never throws. */
export function syncStatusPost(client, mode) {
  return withKeyedLock("lemonade-mod-status", () => sync(client, mode)).catch((error) => logger.warn({ err: error, mode }, "lemonade moderator: status post sync failed"));
}

async function sync(client, mode) {
  const settings = await getLemonadeModSettings();
  const old = await savedPost();
  knownPost = old.id;
  const guild = settings.guildId ? client.guilds.cache.get(settings.guildId) : undefined;
  const oldChannel = old.channelId ? client.channels.cache.get(old.channelId) : undefined;
  const elsewhere = Boolean(oldChannel && "guildId" in oldChannel && oldChannel.guildId !== settings.guildId);
  if (!settings.statusChannelId || elsewhere) {
    // Turned off, or the server changed (synced before it leaves the old one): the old post goes.
    if (old.id && (await claimPost(old.id, null))) await deletePost(client, old.channelId, old.id);
    if (!settings.statusChannelId) return;
    old.id = null;
    old.channelId = null;
  }
  // Not in the server (yet, or it's unavailable): leave things as they are.
  if (!guild) return;
  const channel = textChannel(guild.channels.cache.get(settings.statusChannelId));
  // The channel was deleted or isn't cached: leave things as they are until it's changed.
  if (!channel) return;
  const post = statusPost(settings);
  const here = old.id && old.channelId === channel.id ? old.id : null;
  if (here && mode === "startup") {
    const newest = await channel.messages.fetch({ limit: 1 }).then((m) => m.first()?.id ?? null, () => null);
    mode = newest === here ? "update" : "bump";
  }
  if (here && mode === "update") {
    // Deleted by hand: post a fresh one below.
    if (await channel.messages.edit(here, post).then(() => true, () => false)) return;
  }
  let sent;
  try {
    sent = await channel.send(post);
  } catch (error) {
    logger.warn({ err: error, channelId: channel.id }, "lemonade moderator: couldn't post the status post (it needs View Channel, Send Messages and Embed Links there)");
    return;
  }
  if (!(await claimPost(old.id, { id: sent.id, channelId: channel.id }))) {
    // Another process posted one at the same time: keep theirs.
    await sent.delete().catch(() => undefined);
    return;
  }
  if (old.id) await deletePost(client, old.channelId, old.id);
}

/** A deleted message: the status post, deleted by hand, is posted again. */
export function handleStatusPostDelete(client, message) {
  if (knownPost && message.id === knownPost) void syncStatusPost(client, "update");
}

/** Why the status post can't go in this channel (what it's missing there), or null. */
export function statusChannelProblem(guild, channelId) {
  const channel = textChannel(guild.channels.cache.get(channelId));
  const me = guild.members.me;
  if (!channel || !me || !("permissionsFor" in channel)) return null;
  const needed = [
    [PermissionFlagsBits.ViewChannel, "View Channel"],
    [PermissionFlagsBits.SendMessages, "Send Messages"],
    [PermissionFlagsBits.EmbedLinks, "Embed Links"],
    [PermissionFlagsBits.ReadMessageHistory, "Read Message History"],
  ];
  const has = channel.permissionsFor(me);
  const missing = needed.filter(([bit]) => !has?.has(bit)).map(([, name]) => name);
  return missing.length ? `I need ${missing.join(", ")} in the status channel to post there.` : null;
}

let quietTimer = null;
let firstMessageAt = 0;

/** A message anywhere it can see: moves the status post back down once the status channel goes quiet, if it's in there. */
export async function handleStatusChannelMessage(client, message) {
  const settings = await getLemonadeModSettingsCached();
  if (!movesStatusPost(settings, { guildId: message.guildId, channelId: message.channelId, authorBot: message.author.bot })) return;
  const now = Date.now();
  if (!quietTimer) firstMessageAt = now;
  else clearTimeout(quietTimer);
  const wait = Math.max(0, Math.min(QUIET_MS, firstMessageAt + QUIET_MAX_MS - now));
  quietTimer = setTimeout(() => {
    quietTimer = null;
    void syncStatusPost(client, "bump");
  }, wait);
}

/** Drops a move that's waiting (the bot is stopping; the startup sync catches up next time). */
export function stopStatusPost() {
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = null;
}
