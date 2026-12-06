/**
 * Lemonade Moderator's moderation in the set server (the posts and commands
 * are in moderation-text.ts):
 *  /timeout, /ban and /warn give a punishment, save it as a numbered case and
 *  post it in the log channel, with View previous punishments (a private list
 *  of their earlier cases) and Reason change (a form that edits the post; old
 *  reasons are kept on the case).
 *  /ban takes a duration or "permanent": a temporary ban's unban is saved as a
 *  timer before the ban, and only that ban is lifted (an unban by hand drops it).
 *  /sotw gives the SOTW role and saves a timer that takes it away 6 days 20
 *  hours later (running it again restarts the timer). /slowmode sets this
 *  channel's slowmode. /purge deletes up to 100 recent messages in this
 *  channel (only one person's when a user is given), never pinned ones or any
 *  over 14 days old, which Discord won't bulk delete. /resetnick sets a
 *  member's server nickname to "Nickname Reset" (no case, like /slowmode and /purge).
 * Timers are in the store and checked every 15 seconds, so anything due
 * while it was offline runs when it starts again.
 */
import { ActionRowBuilder, DiscordAPIError, MessageFlags, ModalBuilder, RESTJSONErrorCodes, TextInputBuilder, TextInputStyle } from "discord.js";
import { LEMONADE_MOD_CASE_TYPES, LEMONADE_MOD_LIMITS } from "./constants.js";
import { logger } from "./logger.js";
import { withKeyedLock } from "./keyed-lock.js";
import { getStore } from "./store.js";
import { getLemonadeModSettings } from "./settings.js";
import { CONFIG_COMMAND } from "./config-text.js";
import { PAPER_COMMAND } from "./paper.js";
import {
  MODERATION_COMMANDS,
  MODERATION_COMMAND_NAMES,
  MODERATION_LIMITS,
  auditReason,
  banMarker,
  caseHistoryPost,
  caseLogPost,
  casePermission,
  formatDuration,
  parseBanDuration,
  parseDuration,
  parseSlowmode,
  nicknameBlocker,
  resetNickReply,
  RESET_NICKNAME,
  pickPurgeMessages,
  purgeReply,
} from "./moderation-text.js";

const NO_PINGS = { parse: [] };

/** An error whose message is meant for the moderator. */
export class ModerationError extends Error {}

/** What the moderator is told when something fails. Pure, exported for tests. */
export function describeModerationError(error) {
  if (error instanceof ModerationError) return error.message;
  if (error instanceof DiscordAPIError && (error.code === RESTJSONErrorCodes.MissingPermissions || error.code === RESTJSONErrorCodes.MissingAccess)) {
    return "I don't have permission to do that. Check my role's permissions and position.";
  }
  return "Something went wrong. Try again in a moment.";
}

/** Resolves to null only for Discord's "not found" code; any other failure is thrown, so an API error can't skip a check. */
async function nullIf(code, promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === code) return null;
    throw error;
  }
}

function fetchMember(guild, userId) {
  return nullIf(RESTJSONErrorCodes.UnknownMember, guild.members.fetch({ user: userId, force: true }));
}

/** Why the moderator can't punish this person, or null. Pure, exported for tests. */
export function moderationBlocker(input) {
  if (input.targetId === input.moderatorId) return "You can't punish yourself.";
  if (input.targetId === input.botId) return "I can't punish myself.";
  if (input.targetId === input.ownerId) return "You can't punish the server owner.";
  if (input.targetTop !== null && input.moderatorId !== input.ownerId && input.moderatorTop <= input.targetTop) return "You can't punish someone whose top role is equal to or higher than yours.";
  return null;
}

function assertCanModerate(interaction, user, member) {
  const { guild, member: moderator } = interaction;
  const problem = moderationBlocker({
    targetId: user.id,
    moderatorId: moderator.id,
    botId: interaction.client.user.id,
    ownerId: guild.ownerId,
    targetTop: member ? member.roles.highest.position : null,
    moderatorTop: moderator.roles.highest.position,
  });
  if (problem) throw new ModerationError(problem);
}

function cleanReason(reason) {
  const text = (reason ?? "").trim().slice(0, LEMONADE_MOD_LIMITS.reason);
  if (!text) throw new ModerationError("Please give a reason.");
  return text;
}

/** Only the set server, as the bot sees it. */
async function assertHomeGuild(interaction) {
  const { guildId } = await getLemonadeModSettings();
  if (!guildId || interaction.guildId !== guildId || !interaction.inCachedGuild()) throw new ModerationError("I'm not set up for this server.");
}

// --- Cases -----------------------------------------------------------------

function recordOf(row) {
  const type = LEMONADE_MOD_CASE_TYPES.includes(row.type) ? row.type : "warn";
  return { number: row.number, type, userId: row.userId, userTag: row.userTag, moderatorId: row.moderatorId, punishment: row.punishment, reason: row.reason, edited: Array.isArray(row.reasonHistory) && row.reasonHistory.length > 0, createdAt: row.createdAt };
}

/** The next case number in a server. Never one that's already used, even if the counter was lost. */
export function reserveCaseNumber(guildId) {
  return withKeyedLock(`lemonade-mod-case:${guildId}`, async () => {
    const store = getStore();
    const next = Math.max(store.caseCounter(guildId), store.topCaseNumber(guildId)) + 1;
    await store.setCaseCounter(guildId, next);
    return next;
  });
}

async function getCase(guildId, number) {
  return getStore().getCase(guildId, number);
}

async function logChannel(guild, channelId) {
  if (!channelId) throw new Error("no log channel set");
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased()) throw new Error("the log channel isn't a text channel");
  return channel;
}

/**
 * Saves a punishment that's ALREADY been given and posts it in the log channel. Never throws:
 * a problem saving or posting comes back as a line for the reply, so it isn't reported as a failed punishment.
 */
async function recordPunishment(interaction, input) {
  let row;
  try {
    row = await getStore().createCase({ guildId: interaction.guildId, number: input.number, type: input.type, userId: input.user.id, userTag: input.user.tag.slice(0, 100), moderatorId: interaction.user.id, punishment: input.punishment, reason: input.reason, reasonHistory: [] });
  } catch (error) {
    logger.error({ err: error, case: input.number }, "lemonade moderator: couldn't save a case");
    return "\n⚠️ I couldn't save or log it. Please note it down by hand.";
  }
  try {
    const { logChannelId } = await getLemonadeModSettings();
    if (!logChannelId) return "\n⚠️ It was saved, but no log channel is set (/config > Moderation), so it wasn't posted.";
    const channel = await logChannel(interaction.guild, logChannelId);
    const message = await channel.send(caseLogPost(recordOf(row)));
    await getStore().updateCase(row.id, { logChannelId: channel.id, logMessageId: message.id });
  } catch (error) {
    logger.warn({ err: error, case: input.number }, "lemonade moderator: couldn't post a case in the log channel");
    return "\n⚠️ It was saved, but I couldn't post it in the log channel. Check the channel and my permissions there.";
  }
  return "";
}

// --- Timers ----------------------------------------------------------------

// A timer: { type: "unban" | "sotw", guildId, userId, roleId (sotw), caseNumber (unban), runAt }.

const TICK_MS = 15_000;
const RETRY_MS = 5 * 60_000;
/** Codes that mean there's nothing left to do (they left, the role or ban is gone). */
const GONE = new Set([RESTJSONErrorCodes.UnknownGuild, RESTJSONErrorCodes.UnknownMember, RESTJSONErrorCodes.UnknownRole, RESTJSONErrorCodes.UnknownUser, RESTJSONErrorCodes.UnknownBan]);

export const timerKey = (type, guildId, userId) => `${type}:${guildId}:${userId}`;

/** Hold this while changing a timer AND the Discord state it controls. */
const withTimerLock = (key, run) => withKeyedLock(`lemonade-mod-timer:${key}`, run);

async function getTimer(key) {
  return getStore().getTimer(key);
}

/** Saves a timer, or deletes it when `timer` is null. */
async function putTimer(key, timer) {
  retryAfter.delete(key);
  await getStore().putTimer(key, timer);
}

const restore = (row) => (row ? { type: row.type, guildId: row.guildId, userId: row.userId, roleId: row.roleId, caseNumber: row.caseNumber, runAt: row.runAt } : null);

async function performTimer(client, timer) {
  const guild = await client.guilds.fetch(timer.guildId);
  if (timer.type === "sotw" && timer.roleId) {
    await guild.members.removeRole({ user: timer.userId, role: timer.roleId, reason: "SOTW period ended" });
    logger.info({ userId: timer.userId }, "lemonade moderator: took the SOTW role away");
  } else if (timer.type === "unban" && timer.caseNumber !== null) {
    const ban = await nullIf(RESTJSONErrorCodes.UnknownBan, guild.bans.fetch({ user: timer.userId, force: true }));
    if (!ban) return;
    // Someone lifted this ban and banned them again by hand: leave theirs alone.
    if (!ban.reason?.startsWith(banMarker(timer.caseNumber))) {
      logger.warn({ userId: timer.userId, case: timer.caseNumber }, "lemonade moderator: not unbanning, the ban in place isn't its own");
      return;
    }
    await guild.members.unban(timer.userId, `Temporary ban ended (case #${timer.caseNumber})`);
    logger.info({ userId: timer.userId, case: timer.caseNumber }, "lemonade moderator: temporary ban ended");
  }
}

const retryAfter = new Map();
let ticker = null;
let running = false;

/** Runs every timer that's due. Exported for tests. */
export async function runDueTimers(client, now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const due = getStore().dueTimers(new Date(now), 100);
    for (const snapshot of due) {
      if ((retryAfter.get(snapshot.id) ?? 0) > now) continue;
      await withTimerLock(snapshot.id, async () => {
        // Read again: a command may have renewed or dropped it meanwhile.
        const timer = await getTimer(snapshot.id);
        if (!timer || timer.runAt.getTime() > now) return;
        try {
          await performTimer(client, timer);
          await putTimer(timer.id, null);
        } catch (error) {
          if (error instanceof DiscordAPIError && GONE.has(Number(error.code))) {
            await putTimer(timer.id, null);
          } else {
            retryAfter.set(timer.id, now + RETRY_MS);
            logger.warn({ err: error, timer: timer.id }, "lemonade moderator: a timer failed, trying again in 5 minutes");
          }
        }
      });
    }
  } finally {
    running = false;
  }
}

export function startModerationTimers(client) {
  stopModerationTimers();
  const tick = () => void runDueTimers(client).catch((error) => logger.warn({ err: error }, "lemonade moderator: checking timers failed"));
  ticker = setInterval(tick, TICK_MS);
  ticker.unref?.();
  tick();
}

export function stopModerationTimers() {
  if (ticker) clearInterval(ticker);
  ticker = null;
}

/** Someone was unbanned (by hand or by it): their temporary ban's unban isn't needed any more. */
export async function handleBanRemove(guildId, userId) {
  const key = timerKey("unban", guildId, userId);
  await withTimerLock(key, async () => {
    if (await getTimer(key)) await putTimer(key, null);
  });
}

// --- Commands --------------------------------------------------------------

/** Puts its commands (moderation, /config and the paper command) in the set server, and only there. Never throws. */
export async function registerModerationCommands(client) {
  const { guildId } = await getLemonadeModSettings();
  const guild = guildId ? client.guilds.cache.get(guildId) : undefined;
  if (!guild) return;
  await guild.commands.set([...MODERATION_COMMANDS, CONFIG_COMMAND, PAPER_COMMAND]).then(
    () => logger.info({ guildId }, "lemonade moderator: moderation commands registered"),
    (error) => logger.warn({ err: error, guildId }, "lemonade moderator: couldn't register its commands"),
  );
}

/** Answers privately: runs the task and shows what it returns, or what went wrong. */
async function respond(interaction, task) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content;
  try {
    await assertHomeGuild(interaction);
    content = await task(interaction);
  } catch (error) {
    if (!(error instanceof ModerationError)) logger.warn({ err: error, command: interaction.commandName }, "lemonade moderator: a command failed");
    content = describeModerationError(error);
  }
  await interaction.editReply({ content, allowedMentions: NO_PINGS });
}

async function timeoutCommand(interaction) {
  const user = interaction.options.getUser("user", true);
  const reason = cleanReason(interaction.options.getString("reason", true));
  const duration = parseDuration(interaction.options.getString("duration", true));
  if (!duration || duration > MODERATION_LIMITS.maxTimeout) throw new ModerationError("Use a duration like `10m`, `2h` or `1d12h`, up to 28 days.");
  const member = await fetchMember(interaction.guild, user.id);
  if (!member) throw new ModerationError("That user isn't in this server.");
  assertCanModerate(interaction, user, member);
  if (!member.moderatable) throw new ModerationError("I can't timeout that member. Administrators can't be timed out, and my role must be above theirs.");

  const number = await reserveCaseNumber(interaction.guildId);
  await member.timeout(duration, auditReason(number, interaction.user.tag, reason));
  const length = formatDuration(duration);
  const warning = await recordPunishment(interaction, { number, type: "timeout", user, punishment: `Timeout (${length})`, reason });
  return `Timed out <@${user.id}> for ${length} (case #${number}).${warning}`;
}

async function banCommand(interaction) {
  const { guild } = interaction;
  const user = interaction.options.getUser("user", true);
  const reason = cleanReason(interaction.options.getString("reason", true));
  const duration = parseBanDuration(interaction.options.getString("duration", true));
  if (duration === "invalid") throw new ModerationError("Use a duration like `12h`, `7d` or `4w` (1 minute to 365 days), or `permanent`.");
  // People who already left can still be banned.
  const member = await fetchMember(guild, user.id);
  assertCanModerate(interaction, user, member);
  if (member && !member.bannable) throw new ModerationError("I can't ban that member. My role must be above theirs and I need Ban Members.");

  const key = timerKey("unban", guild.id, user.id);
  const { number, runAt } = await withTimerLock(key, async () => {
    if (await nullIf(RESTJSONErrorCodes.UnknownBan, guild.bans.fetch({ user: user.id, force: true }))) throw new ModerationError("That user is already banned. Unban them first to change the ban.");
    const caseNumber = await reserveCaseNumber(guild.id);
    const previous = await getTimer(key);
    const at = duration === null ? null : new Date(Date.now() + duration);
    // The unban is saved first, so a temporary ban is never given without one.
    await putTimer(key, at ? { type: "unban", guildId: guild.id, userId: user.id, caseNumber, runAt: at } : null);
    try {
      await guild.members.ban(user.id, { reason: auditReason(caseNumber, interaction.user.tag, reason) });
    } catch (error) {
      await putTimer(key, restore(previous)).catch((restoreError) => logger.warn({ err: restoreError }, "lemonade moderator: couldn't put a timer back"));
      throw error;
    }
    return { number: caseNumber, runAt: at };
  });

  const length = duration === null ? "permanent" : formatDuration(duration);
  const warning = await recordPunishment(interaction, { number, type: "ban", user, punishment: `Ban (${length})`, reason });
  const ends = runAt ? ` They'll be unbanned <t:${Math.floor(runAt.getTime() / 1000)}:R>.` : "";
  return `Banned <@${user.id}>: ${length} (case #${number}).${ends}${warning}`;
}

async function warnCommand(interaction) {
  const user = interaction.options.getUser("user", true);
  const reason = cleanReason(interaction.options.getString("reason", true));
  if (user.bot) throw new ModerationError("You can't warn a bot.");
  const member = await fetchMember(interaction.guild, user.id);
  if (!member) throw new ModerationError("That user isn't in this server.");
  assertCanModerate(interaction, user, member);

  const number = await reserveCaseNumber(interaction.guildId);
  const warning = await recordPunishment(interaction, { number, type: "warn", user, punishment: "Warn", reason });
  return `Warned <@${user.id}> (case #${number}). They weren't sent a message.${warning}`;
}

async function slowmodeCommand(interaction) {
  const seconds = parseSlowmode(interaction.options.getString("time", true));
  if (seconds === null) throw new ModerationError("Use a time like `5s`, `2m` or `1h` (max 6 hours), or `off`.");
  const { channel } = interaction;
  if (!channel || !("setRateLimitPerUser" in channel)) throw new ModerationError("Slowmode can't be set in this channel.");
  await channel.setRateLimitPerUser(seconds, `Set by ${interaction.user.tag}`);
  return seconds ? `Slowmode set to ${formatDuration(seconds * 1000)}.` : "Slowmode turned off.";
}

async function sotwCommand(interaction) {
  const { guild } = interaction;
  const { sotwRoleId } = await getLemonadeModSettings();
  const role = sotwRoleId ? await nullIf(RESTJSONErrorCodes.UnknownRole, guild.roles.fetch(sotwRoleId)) : null;
  if (!role) throw new ModerationError("No SOTW role is set, or it was deleted. Pick one with /config > Moderation.");
  if (!role.editable) throw new ModerationError("I can't manage the SOTW role. I need Manage Roles, and my role must be above it.");
  const user = interaction.options.getUser("user", true);
  const member = await fetchMember(guild, user.id);
  if (!member) throw new ModerationError("That user isn't in this server.");

  const key = timerKey("sotw", guild.id, member.id);
  const runAt = new Date(Date.now() + MODERATION_LIMITS.sotwDuration);
  await withTimerLock(key, async () => {
    const previous = await getTimer(key);
    // The removal is saved first, so the role is never given without one.
    await putTimer(key, { type: "sotw", guildId: guild.id, userId: member.id, roleId: role.id, runAt });
    try {
      await member.roles.add(role, `SOTW given by ${interaction.user.tag}`);
    } catch (error) {
      await putTimer(key, restore(previous)).catch((restoreError) => logger.warn({ err: restoreError }, "lemonade moderator: couldn't put a timer back"));
      throw error;
    }
  });
  const at = Math.floor(runAt.getTime() / 1000);
  return `Gave <@&${role.id}> to <@${member.id}> for ${formatDuration(MODERATION_LIMITS.sotwDuration)}. It's taken away <t:${at}:F> (<t:${at}:R>).`;
}

async function purgeCommand(interaction) {
  const amount = interaction.options.getInteger("amount", true);
  if (!Number.isInteger(amount) || amount < 1 || amount > MODERATION_LIMITS.maxPurge) throw new ModerationError(`Pick an amount from 1 to ${MODERATION_LIMITS.maxPurge}.`);
  const user = interaction.options.getUser("user");
  const { channel } = interaction;
  if (!channel || !("bulkDelete" in channel)) throw new ModerationError("Messages can't be purged in this channel.");

  // Newest first, a page of 100 at a time, until it has enough, reaches 14 days old or has looked through purgeScan messages.
  const now = Date.now();
  const ids = [];
  let reachedOld = false;
  let before;
  for (let scanned = 0; ids.length < amount && !reachedOld && scanned < MODERATION_LIMITS.purgeScan; ) {
    const page = [...(await channel.messages.fetch({ limit: 100, before, cache: false })).values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    if (!page.length) break;
    scanned += page.length;
    before = page[page.length - 1].id;
    const picked = pickPurgeMessages(
      page.map((m) => ({ id: m.id, authorId: m.author.id, pinned: m.pinned, createdTimestamp: m.createdTimestamp })),
      { amount: amount - ids.length, userId: user?.id ?? null, now },
    );
    ids.push(...picked.ids);
    reachedOld = picked.reachedOld;
    if (page.length < 100) break;
  }

  let deleted = 0;
  if (ids.length === 1) deleted = (await nullIf(RESTJSONErrorCodes.UnknownMessage, channel.messages.delete(ids[0]).then(() => true))) ? 1 : 0;
  else if (ids.length > 1) deleted = (await channel.bulkDelete(ids, true)).size;
  logger.info({ channelId: channel.id, moderatorId: interaction.user.id, userId: user?.id, deleted }, "lemonade moderator: purged messages");
  return purgeReply({ deleted, amount, userId: user?.id ?? null, reachedOld });
}

async function resetNickCommand(interaction) {
  const user = interaction.options.getUser("user", true);
  const member = await fetchMember(interaction.guild, user.id);
  if (!member) throw new ModerationError("That user isn't in this server.");
  const problem = nicknameBlocker({
    targetId: member.id,
    moderatorId: interaction.user.id,
    botId: interaction.client.user.id,
    ownerId: interaction.guild.ownerId,
    targetTop: member.roles.highest.position,
    moderatorTop: interaction.member.roles.highest.position,
  });
  if (problem) throw new ModerationError(problem);
  // discord.js's manageable is always false for itself, though it can change its own nickname (Change Nickname).
  if (member.id !== interaction.client.user.id && !member.manageable) throw new ModerationError("I can't change that member's nickname. My role must be above theirs and I need Manage Nicknames.");
  const oldNickname = member.nickname;
  await member.setNickname(RESET_NICKNAME, `Nickname reset by ${interaction.user.tag}`);
  logger.info({ moderatorId: interaction.user.id, userId: member.id }, "lemonade moderator: reset a nickname");
  return resetNickReply(user.id, oldNickname);
}

const COMMANDS = {
  timeout: timeoutCommand,
  ban: banCommand,
  warn: warnCommand,
  slowmode: slowmodeCommand,
  sotw: sotwCommand,
  purge: purgeCommand,
  resetnick: resetNickCommand,
};

// --- Case buttons and the Reason change form ---------------------------------

/** The case, when the person pressing may see it (Timeout Members, or Ban Members for a ban). */
async function authorizedCase(interaction, number) {
  await assertHomeGuild(interaction);
  const row = Number.isSafeInteger(number) ? await getCase(interaction.guildId, number) : null;
  if (!row) throw new ModerationError("I couldn't find that case.");
  if (!interaction.memberPermissions?.has(casePermission(recordOf(row).type))) throw new ModerationError("You don't have permission to do that.");
  return row;
}

async function showHistory(interaction, number, page) {
  if (page === undefined) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  else await interaction.deferUpdate();
  const row = await authorizedCase(interaction, number);
  const previous = getStore().previousCases(row.guildId, row.userId, row.number);
  await interaction.editReply(caseHistoryPost(recordOf(row), previous.map(recordOf), page ?? 0));
}

async function showReasonForm(interaction, number) {
  // A form has to be the first answer, so this can't defer.
  const row = await authorizedCase(interaction, number);
  const input = new TextInputBuilder().setCustomId("reason").setLabel("New reason").setStyle(TextInputStyle.Paragraph).setMaxLength(LEMONADE_MOD_LIMITS.reason).setRequired(true).setValue(row.reason.slice(0, LEMONADE_MOD_LIMITS.reason));
  await interaction.showModal(
    new ModalBuilder()
      .setCustomId(`lmod:case-reason-submit:${row.number}`)
      .setTitle(`Change reason: case #${row.number}`)
      .addComponents(new ActionRowBuilder().addComponents(input)),
  );
}

// Each Reason change is kept on the case as { from, to, by, at }.

async function submitReason(interaction, number) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const existing = await authorizedCase(interaction, number);
  const reason = cleanReason(interaction.fields.getTextInputValue("reason"));
  const row = await withKeyedLock(`lemonade-mod-case-row:${existing.id}`, async () => {
    const saved = getStore().getCaseById(existing.id) ?? existing;
    const history = Array.isArray(saved.reasonHistory) ? saved.reasonHistory : [];
    return getStore().updateCase(saved.id, { reason, reasonHistory: [...history, { from: saved.reason, to: reason, by: interaction.user.id, at: new Date().toISOString() }] });
  });

  // The form is opened from the case post itself; otherwise its saved place.
  try {
    let message = interaction.isFromMessage() ? interaction.message : null;
    if (!message) {
      const channel = await logChannel(interaction.guild, row.logChannelId);
      message = await channel.messages.fetch(row.logMessageId ?? "");
    }
    await message.edit(caseLogPost(recordOf(row)));
  } catch (error) {
    logger.warn({ err: error, case: row.number }, "lemonade moderator: couldn't edit a case post");
    await interaction.editReply({ content: "The reason was saved, but I couldn't update the log post.", allowedMentions: NO_PINGS });
    return;
  }
  await interaction.editReply({ content: `Changed the reason for case #${row.number}.`, allowedMentions: NO_PINGS });
}

/** Its moderation commands, case buttons and the Reason change form. True when it was one of them. */
export async function handleModerationInteraction(interaction) {
  if (interaction.isChatInputCommand()) {
    const run = COMMANDS[interaction.commandName];
    if (!run || !MODERATION_COMMAND_NAMES.has(interaction.commandName)) return false;
    await respond(interaction, run);
    return true;
  }
  if (!(interaction.isButton() || interaction.isModalSubmit()) || !interaction.customId.startsWith("lmod:case-")) return false;
  const [, action, caseNumber, page] = interaction.customId.split(":");
  const number = Number(caseNumber);
  try {
    if (interaction.isButton() && action === "case-history") await showHistory(interaction, number);
    else if (interaction.isButton() && action === "case-page") await showHistory(interaction, number, Number(page));
    else if (interaction.isButton() && action === "case-reason") await showReasonForm(interaction, number);
    else if (interaction.isModalSubmit() && action === "case-reason-submit") await submitReason(interaction, number);
  } catch (error) {
    if (!(error instanceof ModerationError)) logger.warn({ err: error, customId: interaction.customId }, "lemonade moderator: a case button failed");
    const payload = { content: describeModerationError(error), allowedMentions: NO_PINGS };
    // A page turn's reply is the list itself, so its error is a new private line instead.
    if (interaction.deferred && action !== "case-page") await interaction.editReply(payload).catch(() => undefined);
    else if (interaction.deferred || interaction.replied) await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => undefined);
  }
  return true;
}
