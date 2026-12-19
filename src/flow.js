/**
 * Lemonade Moderator's application flow, step by step:
 *  1. The bot keeps one message in the apply channel (ensureApplyPanel) with a reaction on it.
 *     Someone reacts: the bot removes their reaction (so it's ready for the next person), opens
 *     their DM, sends the first question there, and posts a short-lived reply in the channel
 *     with a link to their DMs. (DMing the bot directly just points them to the channel.)
 *  2. They answer the form's questions one at a time in their DMs.
 *  3. Send application runs the auto-checks (checks.js: messages in the whole
 *     server and days in it) and posts the answers with the results in the form
 *     review channel. The checks never block anyone and the applicant is never
 *     told them.
 *  4. Staff review it once. Accept gives the QA role and tells them (staff
 *     welcome them by hand); Deny sends only the denial message.
 * Every step is saved on the application, so a restart carries on where it was.
 */
import { randomUUID } from "node:crypto";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { LEMONADE_MOD_ACTIVE, LEMONADE_MOD_LIMITS, LEMONADE_MOD_TEXT } from "./constants.js";
import { logger } from "./logger.js";
import { clearOldCancelButtons } from "./dm-stale-buttons.js";
import { getStore } from "./store.js";
import { runChecks } from "./checks.js";
import { acceptDm, answersFile, applyPanelMessage, confirmMessage, dmLinkNotice, dmText, formPost, questionMessage } from "./messages.js";
import { getLemonadeModSettings } from "./settings.js";

const DAY_MS = 86_400_000;
const NO_PINGS = { parse: [] };
/** How long the "check your DMs" reply stays in the apply channel before the bot deletes it. */
export const NOTICE_MS = 30_000;

/** Fills {channel} and {emoji} in one of the LEMONADE_MOD_TEXT texts. Pure, exported for tests. */
export function fillText(text, settings) {
  return text.replaceAll("{channel}", `<#${settings.applyChannelId}>`).replaceAll("{emoji}", settings.applyEmoji);
}

function strings(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}

function checksOf(row) {
  return row.checks && typeof row.checks === "object" ? row.checks : null;
}

function qaOf(row) {
  const answers = strings(row.answers);
  return strings(row.questions).map((question, i) => ({ question, answer: answers[i] ?? "" }));
}

// One thing at a time per person: two quick DMs can't both answer the same question.
const queues = new Map();
function oneAtATime(userId, run) {
  const next = (queues.get(userId) ?? Promise.resolve()).catch(() => undefined).then(run);
  queues.set(userId, next);
  void next
    .finally(() => {
      if (queues.get(userId) === next) queues.delete(userId);
    })
    .catch(() => undefined);
  return next;
}

/** Moves an application on only if it's still where we expect (a double click or two staff at once do it once). */
async function move(id, from, data) {
  const count = await getStore().updateApplicationIf(id, { status: from }, data);
  return count === 1;
}

async function latestApplication(userId) {
  return getStore().latestApplication(userId);
}

async function activeApplication(userId) {
  return getStore().latestApplication(userId, LEMONADE_MOD_ACTIVE);
}

/** Sends them a DM; false when it can't (DMs closed, blocked the bot). */
async function dm(client, userId, payload) {
  try {
    const user = await client.users.fetch(userId);
    await user.send(payload);
    return true;
  } catch (error) {
    logger.info({ err: error, userId }, "lemonade moderator: couldn't DM an applicant");
    return false;
  }
}

/** The set server, when the bot is in it. Applications are always open: nothing switches them off. */
function setGuild(client, settings) {
  return client.guilds.cache.get(settings.guildId) ?? null;
}

// --- DMs -------------------------------------------------------------------

// Status replies ("it's with staff") at most this often per person, so chatting at it doesn't spam back.
const STATUS_EVERY_MS = 10 * 60_000;
const lastStatusReply = new Map();

function shouldReply(userId, now = Date.now()) {
  const last = lastStatusReply.get(userId) ?? 0;
  if (now - last < STATUS_EVERY_MS) return false;
  lastStatusReply.set(userId, now);
  return true;
}

/** Someone DMed the bot. */
export function handleDm(client, message) {
  return oneAtATime(message.author.id, () => handleDmNow(client, message));
}

async function handleDmNow(client, message) {
  const userId = message.author.id;
  const settings = getLemonadeModSettings();
  const app = await activeApplication(userId);
  if (app?.status === "form") return answerQuestion(message, app);
  if (app) {
    if (shouldReply(userId)) await message.reply({ ...dmText("Your application is with staff. You'll hear back here once they've reviewed it."), allowedMentions: { repliedUser: false, parse: [] } });
    return;
  }
  // Nothing open: point them to the apply channel (not every message, so chatting at the bot doesn't spam back).
  if (shouldReply(userId)) await message.reply({ ...dmText(fillText(LEMONADE_MOD_TEXT.intro, settings)), allowedMentions: { repliedUser: false, parse: [] } });
}

function messageText(message) {
  const files = [...message.attachments.values()].map((a) => a.url);
  return [message.content.trim(), ...files].filter(Boolean).join("\n");
}

/** Sends them the question they're on (or the answers to send), from their DMs. */
async function sendNextStep(send, appId, questions, answers) {
  if (answers.length < questions.length) await send(questionMessage(appId, questions[answers.length], answers.length, questions.length));
  else await send(confirmMessage(appId, questions.map((question, i) => ({ question, answer: answers[i] ?? "" }))));
}

async function answerQuestion(message, app) {
  if (!message.channel.isSendable()) return;
  const channel = message.channel;
  const questions = strings(app.questions);
  // answers stays null until the first question reached them (the DM can fail): a message before that isn't an answer.
  if (app.answers === null) {
    await sendNextStep((p) => channel.send(p), app.id, questions, []);
    await getStore().updateApplicationIf(app.id, { status: "form" }, { answers: [] });
    return;
  }
  const answers = strings(app.answers);
  if (answers.length >= questions.length) {
    await message.reply({ content: "You've answered every question. Press **Send application** above, or Cancel.", allowedMentions: { repliedUser: false, parse: [] } });
    return;
  }
  const answer = messageText(message);
  if (!answer) return;
  if (answer.length > LEMONADE_MOD_LIMITS.answer) {
    await message.reply({ content: `That's a bit long: keep each answer under ${LEMONADE_MOD_LIMITS.answer} characters (it's ${answer.length}). Send it again shorter.`, allowedMentions: { repliedUser: false, parse: [] } });
    return;
  }
  const next = [...answers, answer];
  const saved = await getStore().updateApplicationIf(app.id, { status: "form", updatedAt: app.updatedAt }, { answers: next });
  if (!saved) return;
  await sendNextStep(async (p) => {
    const sent = await channel.send(p);
    // Only the question they're on keeps Cancel application.
    await clearOldCancelButtons(sent.channel, sent.client.user.id, `lmod:fcancel:${app.id}`, sent.id);
  }, app.id, questions, next);
}

// --- Buttons ---------------------------------------------------------------

/** Every lmod: button. True when it was one. Applicant buttons are answered first: they wait their turn behind each other, and sending one runs the checks, which can take a while. */
export async function handleInteraction(client, interaction) {
  if (!interaction.isButton() || !interaction.customId.startsWith("lmod:")) return false;
  const [, action, id] = interaction.customId.split(":");
  // The old Apply for QA button, still under DM intros sent before applying moved to a reaction.
  if (action === "apply") await ephemeral(interaction, fillText(LEMONADE_MOD_TEXT.intro, getLemonadeModSettings()));
  else if ((action === "fcancel" || action === "fsend") && id) {
    await interaction.deferUpdate();
    await oneAtATime(interaction.user.id, () => formButton(client, interaction, action, id));
  } else if (id && ["fok", "fno"].includes(action ?? "")) await staffButton(client, interaction, action, id);
  // Any other lmod: button is from an older version (like the ticket buttons that were removed).
  else await ephemeral(interaction, "This button doesn't do anything any more.");
  return true;
}

function ephemeral(interaction, content) {
  const payload = { content, allowedMentions: NO_PINGS };
  return interaction.deferred || interaction.replied ? interaction.editReply(payload) : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

/** Why someone can't start a new application now, or null if they can. Pure, exported for tests. */
export function applyBlocker(input) {
  const { latest } = input;
  if (!latest) return null;
  if (latest.status === "form") return "You've already started an application. Finish it in your DMs with me, or press Cancel application there.";
  if (latest.status === "form_review") return "Your application is already with staff. You'll hear back in your DMs.";
  if (latest.status === "accepted" && input.hasRole) return "You're already in Lemonade QA!";
  if (latest.status === "denied" && input.reapplyDays > 0) {
    const again = (latest.decidedAt ?? latest.updatedAt).getTime() + input.reapplyDays * DAY_MS;
    if (again > input.now.getTime()) return `You can apply again <t:${Math.floor(again / 1000)}:R>.`;
  }
  return null;
}

/**
 * Starts an application for someone who reacted: opens their DM, saves the application and sends the first question.
 * Returns what to tell them in the channel ({ text, dmChannelId }). Never throws on a closed DM.
 */
async function startApplication(client, user) {
  const settings = getLemonadeModSettings();
  const guild = setGuild(client, settings);
  const dmChannel = await user.createDM().catch(() => null);
  const dmChannelId = dmChannel?.id ?? null;
  if (!guild) return { text: "Something went wrong on my side. Please try again in a bit.", dmChannelId };
  const member = await guild.members.fetch({ user: user.id, force: true }).catch(() => null);
  const blocker = applyBlocker({ latest: await latestApplication(user.id), hasRole: Boolean(member?.roles.cache.has(settings.roleId)), reapplyDays: settings.reapplyDays, now: new Date() });
  if (blocker) return { text: blocker, dmChannelId };
  const id = randomUUID();
  const { questions } = settings;
  // answers stays null until the first question reaches them (answerQuestion sends it when they DM, if this DM fails).
  await getStore().createApplication({ id, userId: user.id, status: "form", questions });
  let sent = false;
  try {
    await dmChannel?.send(questionMessage(id, questions[0], 0, questions.length));
    sent = Boolean(dmChannel);
  } catch (error) {
    logger.info({ err: error, userId: user.id }, "lemonade moderator: couldn't DM an applicant");
  }
  if (sent) {
    await getStore().updateApplicationIf(id, { status: "form", answers: null }, { answers: [] });
    return { text: "Your application has started. Answer the questions in your DMs with me, one message per answer.", dmChannelId };
  }
  return { text: `I couldn't send you the first question (your DMs are closed to me). ${dmChannelId ? "Open the link and send" : "Send"} me any message to get it.`, dmChannelId };
}

/** Posts the reply in the apply channel and deletes it again after NOTICE_MS, so the channel stays clean. */
async function postNotice(channel, userId, result) {
  if (!channel?.isSendable?.()) return;
  const sent = await channel.send(dmLinkNotice(userId, result.text, result.dmChannelId)).catch((error) => {
    logger.warn({ err: error, userId }, "lemonade moderator: couldn't reply in the apply channel");
    return null;
  });
  if (sent) setTimeout(() => void sent.delete().catch(() => undefined), NOTICE_MS).unref?.();
}

/**
 * Someone reacted on a message. Starts an application when it's the apply message with the apply emoji
 * (true), otherwise does nothing (false). Their reaction is removed afterwards so the count never builds up
 * and they can react again if they need the link again.
 */
export async function handleApplyReaction(client, reaction, user) {
  const settings = getLemonadeModSettings();
  if (user.bot || reaction.emoji.name !== settings.applyEmoji) return false;
  const panel = getStore().getApplyPanel();
  const { message } = reaction;
  if (!panel || message.id !== panel.messageId || message.channelId !== settings.applyChannelId || message.guildId !== settings.guildId) return false;
  // After a restart the reaction can be partial: all that's needed from it is already here, but the user may need fetching.
  const person = user.partial ? await user.fetch().catch(() => null) : user;
  if (!person) return false;
  const channel = message.channel ?? (await client.channels.fetch(settings.applyChannelId).catch(() => null));
  await oneAtATime(person.id, async () => {
    await postNotice(channel, person.id, await startApplication(client, person));
    await reaction.users.remove(person.id).catch((error) => logger.info({ err: error }, "lemonade moderator: couldn't remove a reaction (it needs Manage Messages in the apply channel)"));
  });
  return true;
}

/**
 * Makes sure the apply message exists in the apply channel with the bot's own reaction on it: posts it the
 * first time (or when it was deleted) and remembers where it is. Returns the message, or null when it can't.
 */
export async function ensureApplyPanel(client) {
  const settings = getLemonadeModSettings();
  const channel = await client.channels.fetch(settings.applyChannelId).catch(() => null);
  if (!channel?.isSendable() || (channel.guildId && channel.guildId !== settings.guildId)) {
    logger.warn({ channelId: settings.applyChannelId }, "lemonade moderator: can't reach the apply channel: check the bot can see it and send messages there");
    return null;
  }
  const payload = applyPanelMessage(fillText(LEMONADE_MOD_TEXT.panel, settings), settings.applyEmoji);
  const saved = getStore().getApplyPanel();
  let message = saved?.channelId === channel.id ? await channel.messages.fetch(saved.messageId).catch(() => null) : null;
  if (message) {
    // Keep its text in step with the code.
    await message.edit(payload).catch(() => undefined);
  } else {
    message = await channel.send(payload);
    await getStore().setApplyPanel({ channelId: channel.id, messageId: message.id });
  }
  await message.react(settings.applyEmoji).catch((error) => logger.warn({ err: error }, "lemonade moderator: couldn't add the apply reaction (needs Add Reactions and Read Message History there)"));
  return message;
}

/** Cancel or Send under their DM form (already deferred as an update of that message). */
async function formButton(client, interaction, action, id) {
  const say = (content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS }).catch(() => undefined);
  const app = getStore().getApplication(id);
  if (!app || app.userId !== interaction.user.id || app.status !== "form") {
    await interaction.editReply({ components: [] }).catch(() => undefined);
    return void (await say("This application isn't open any more."));
  }
  if (action === "fcancel") {
    if (!(await move(id, "form", { status: "cancelled" }))) return void (await say("This application isn't open any more."));
    await interaction.editReply({ components: [] }).catch(() => undefined);
    return void (await say(`Your application was cancelled. ${fillText("React with {emoji} in {channel} any time to start again.", getLemonadeModSettings())}`));
  }
  const qa = qaOf(app);
  if (qa.some((p) => !p.answer)) return void (await say("Answer every question first."));
  const settings = getLemonadeModSettings();
  const guild = setGuild(client, settings);
  const channel = guild ? await guild.channels.fetch(settings.formChannelId).catch(() => null) : null;
  if (!channel?.isSendable()) return void (await say("Your application couldn't be sent to staff right now. Please try again in a bit."));
  const { minMessages, minDays } = settings;
  // For staff only, shown with the answers. Run before it moves on, so a restart meanwhile leaves it sendable.
  const checks = await runChecks(client, guild, app.userId, { minMessages, minDays });
  if (!(await move(id, "form", { status: "form_review", checks }))) return void (await say("This application isn't open any more."));
  try {
    const post = await channel.send({ ...formPost({ appId: id, userId: app.userId, userName: interaction.user.username, qa, checks, minMessages, minDays }), files: answersFile(qa) });
    await getStore().updateApplication(id, { formMessageId: post.id });
  } catch (error) {
    logger.warn({ err: error, appId: id }, "lemonade moderator: couldn't post a form for review");
    await move(id, "form_review", { status: "form" });
    return void (await say("Your application couldn't be sent to staff right now. Please try again in a bit."));
  }
  await interaction.editReply({ components: [] }).catch(() => undefined);
  await say("✅ Your answers were sent to staff. You'll hear back here once they've reviewed them.");
}

/** Management: Manage Server, or the management role. Pure, exported for tests. */
export function isLemonadeModManagement(member, managementRoleId) {
  return member.permissions.has(PermissionFlagsBits.ManageGuild) || member.roles.cache.has(managementRoleId);
}

async function staffButton(client, interaction, action, id) {
  const settings = getLemonadeModSettings();
  if (!interaction.inCachedGuild() || interaction.guildId !== settings.guildId) return void (await ephemeral(interaction, "This only works in the QA server."));
  if (!isLemonadeModManagement(interaction.member, settings.managementRoleId)) return void (await ephemeral(interaction, "Only management can do this."));
  const app = getStore().getApplication(id);
  if (!app) return void (await ephemeral(interaction, "This application doesn't exist any more."));
  const user = await client.users.fetch(app.userId).catch(() => null);
  const userName = user?.username ?? app.userId;
  const by = interaction.user.id;
  const decided = { decidedBy: by, decidedAt: new Date() };
  const decision = (label, good) => ({ label, by, good });
  const dmNote = (sent) => (sent ? "" : " Couldn't DM them (their DMs are closed or they blocked the bot).");

  const qa = qaOf(app);
  const post = { appId: id, userId: app.userId, userName, qa, checks: checksOf(app), minMessages: settings.minMessages, minDays: settings.minDays };
  if (action === "fno") {
    if (!(await move(id, "form_review", { status: "denied", ...decided }))) return void (await ephemeral(interaction, "Someone already decided this one."));
    await interaction.update(formPost({ ...post, decision: decision("Denied by", false) }));
    const sent = await dm(client, app.userId, dmText(LEMONADE_MOD_TEXT.deny));
    return void (await interaction.followUp({ content: `Denied: they got the denial message.${dmNote(sent)}`, flags: MessageFlags.Ephemeral }));
  }
  if (app.status !== "form_review") return void (await ephemeral(interaction, "Someone already decided this one."));
  await interaction.deferUpdate();
  const member = await interaction.guild.members.fetch({ user: app.userId, force: true }).catch(() => null);
  if (!member) return void (await interaction.followUp({ content: "They aren't in the server any more, so they can't get the QA role.", flags: MessageFlags.Ephemeral }));
  try {
    await member.roles.add(settings.roleId, `Lemonade QA application accepted by ${interaction.user.username}`);
  } catch (error) {
    logger.warn({ err: error, appId: id }, "lemonade moderator: couldn't give the QA role");
    return void (await interaction.followUp({ content: "Couldn't give them the QA role. Check the bot's role is above it and it can manage roles, then press Accept again.", flags: MessageFlags.Ephemeral }));
  }
  if (!(await move(id, "form_review", { status: "accepted", ...decided }))) {
    // Denied while the role was being given: take it back. A second Accept at the same time leaves it.
    const latest = getStore().getApplication(id);
    if (latest?.status !== "accepted") await member.roles.remove(settings.roleId, "Lemonade QA application was denied at the same time").catch(() => undefined);
    return void (await interaction.followUp({ content: "Someone already decided this one.", flags: MessageFlags.Ephemeral }));
  }
  await interaction.editReply(formPost({ ...post, decision: decision("Accepted by", true) }));
  const sent = await dm(client, app.userId, acceptDm(LEMONADE_MOD_TEXT.accept, interaction.guild));
  await interaction.followUp({ content: `Accepted: They got QA. Welcome them yourself.${dmNote(sent)}`, flags: MessageFlags.Ephemeral });
}
