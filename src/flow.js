/**
 * Lemonade Moderator's application flow, step by step:
 *  1. Someone DMs it: it asks if they'd like to apply for QA (Apply button).
 *  2. Apply runs the auto-checks (checks.js: messages in the whole server and
 *     days in it) and posts the results and why it failed in the checks channel. Staff approve or
 *     deny every attempt, passed or not; the applicant is only told it's
 *     with staff, never why.
 *  3. Approved: the form's questions come one at a time in their DMs, then
 *     Send application posts the answers in the form review channel.
 *  4. Accept on the form gives the QA role, posts the welcome and tells
 *     them. A deny at any step sends only the denial message set with /config.
 * Every step is saved on the application, so a restart carries on where it was.
 */
import { randomUUID } from "node:crypto";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { LEMONADE_MOD_ACTIVE, LEMONADE_MOD_LIMITS, fillLemonadeModText } from "./constants.js";
import { logger } from "./logger.js";
import { clearOldCancelButtons } from "./dm-stale-buttons.js";
import { getStore } from "./store.js";
import { runChecks } from "./checks.js";
import { answersFile, checksPost, confirmMessage, dmText, formPost, introMessage, questionMessage } from "./messages.js";
import { getLemonadeModSettings, missingSettings, textOf } from "./settings.js";

const DAY_MS = 86_400_000;
const NO_PINGS = { parse: [] };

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

/** The set server, when the bot is in it and nothing it needs is missing. */
function readyGuild(client, settings) {
  if (!settings.guildId || missingSettings(settings).length) return null;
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
  const settings = await getLemonadeModSettings();
  const app = await activeApplication(userId);
  if (app?.status === "form") return answerQuestion(message, app);
  if (app) {
    if (shouldReply(userId)) await message.reply({ ...dmText("Your application is with staff. You'll hear back here once they've reviewed it."), allowedMentions: { repliedUser: false, parse: [] } });
    return;
  }
  if (!settings.open || !readyGuild(client, settings)) {
    if (shouldReply(userId)) await message.reply({ ...dmText("QA applications aren't open right now. Check back later!"), allowedMentions: { repliedUser: false, parse: [] } });
    return;
  }
  // The intro every time they DM with nothing open (not rate limited: it's the way in).
  await message.reply({ ...introMessage(textOf(settings, "intro")), allowedMentions: { repliedUser: false, parse: [] } });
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

/** Every lmod: button. True when it was one. Applicant buttons are answered first: they wait their turn behind each other, and Apply's checks can take a while. */
export async function handleInteraction(client, interaction) {
  if (!interaction.isButton() || !interaction.customId.startsWith("lmod:")) return false;
  const [, action, id] = interaction.customId.split(":");
  if (action === "apply") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await oneAtATime(interaction.user.id, () => apply(client, interaction));
  } else if ((action === "fcancel" || action === "fsend") && id) {
    await interaction.deferUpdate();
    await oneAtATime(interaction.user.id, () => formButton(client, interaction, action, id));
  } else if (id && ["cok", "cno", "fok", "fno"].includes(action ?? "")) await staffButton(client, interaction, action, id);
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
  if (LEMONADE_MOD_ACTIVE.includes(latest.status)) return "You already have an application in progress. You'll hear back here.";
  if (latest.status === "accepted" && input.hasRole) return "You're already in Lemonade QA!";
  if (latest.status === "denied" && input.reapplyDays > 0) {
    const again = (latest.decidedAt ?? latest.updatedAt).getTime() + input.reapplyDays * DAY_MS;
    if (again > input.now.getTime()) return `You can apply again <t:${Math.floor(again / 1000)}:R>.`;
  }
  return null;
}

async function apply(client, interaction) {
  const settings = await getLemonadeModSettings();
  const guild = readyGuild(client, settings);
  if (!settings.open || !guild) return void (await ephemeral(interaction, "QA applications aren't open right now. Check back later!"));
  const userId = interaction.user.id;
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  const blocker = applyBlocker({ latest: await latestApplication(userId), hasRole: Boolean(member?.roles.cache.has(settings.roleId)), reapplyDays: settings.reapplyDays, now: new Date() });
  if (blocker) return void (await ephemeral(interaction, blocker));
  const checks = await runChecks(client, guild, userId, { minMessages: settings.minMessages, minDays: settings.minDays });
  // Posted before it's saved: a restart in between leaves a post whose buttons say it's gone, never an application stuck "in progress".
  const id = randomUUID();
  try {
    const channel = await guild.channels.fetch(settings.checksChannelId);
    if (!channel?.isSendable()) throw new Error("the checks channel isn't a text channel the bot can post in");
    const post = await channel.send(checksPost({ appId: id, userId, userName: interaction.user.username, checks, minMessages: settings.minMessages, minDays: settings.minDays }));
    await getStore()
      .createApplication({ id, userId, status: "checks", checks, checksMessageId: post.id })
      .catch(async (error) => {
        await post.delete().catch(() => undefined);
        throw error;
      });
  } catch (error) {
    logger.warn({ err: error, userId }, "lemonade moderator: couldn't send an application to the checks channel");
    return void (await ephemeral(interaction, "Your application couldn't be sent to staff right now. Please try again later."));
  }
  // Never says how the checks went: staff decide either way.
  await ephemeral(interaction, "✅ Your application was sent to staff. You'll hear back here once they've reviewed it.");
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
    return void (await say("Your application was cancelled. DM me any time to start again."));
  }
  const qa = qaOf(app);
  if (qa.some((p) => !p.answer)) return void (await say("Answer every question first."));
  const settings = await getLemonadeModSettings();
  const guild = readyGuild(client, settings);
  const channel = guild ? await guild.channels.fetch(settings.formChannelId).catch(() => null) : null;
  if (!channel?.isSendable()) return void (await say("Your application couldn't be sent to staff right now. Please try again in a bit."));
  if (!(await move(id, "form", { status: "form_review" }))) return void (await say("This application isn't open any more."));
  try {
    const post = await channel.send({ ...formPost({ appId: id, userId: app.userId, userName: interaction.user.username, qa, checks: checksOf(app) }), files: answersFile(qa) });
    await getStore().updateApplication(id, { formMessageId: post.id });
  } catch (error) {
    logger.warn({ err: error, appId: id }, "lemonade moderator: couldn't post a form for review");
    await move(id, "form_review", { status: "form" });
    return void (await say("Your application couldn't be sent to staff right now. Please try again in a bit."));
  }
  await interaction.editReply({ components: [] }).catch(() => undefined);
  await say("✅ Your answers were sent to staff. You'll hear back here once they've reviewed them.");
}

/** Staff: Manage Server, or one of the staff roles set with /config. Pure, exported for tests. */
export function isLemonadeModStaff(member, staffRoleIds) {
  return member.permissions.has(PermissionFlagsBits.ManageGuild) || staffRoleIds.some((id) => member.roles.cache.has(id));
}

async function staffButton(client, interaction, action, id) {
  const settings = await getLemonadeModSettings();
  if (!interaction.inCachedGuild() || interaction.guildId !== settings.guildId) return void (await ephemeral(interaction, "This only works in the QA server."));
  if (!isLemonadeModStaff(interaction.member, settings.staffRoleIds)) return void (await ephemeral(interaction, "Only QA staff can do this."));
  const app = getStore().getApplication(id);
  if (!app) return void (await ephemeral(interaction, "This application doesn't exist any more."));
  const user = await client.users.fetch(app.userId).catch(() => null);
  const userName = user?.username ?? app.userId;
  const by = interaction.user.id;
  const decided = { decidedBy: by, decidedAt: new Date() };
  const decision = (label, good) => ({ label, by, good });
  const dmNote = (sent) => (sent ? "" : " Couldn't DM them (their DMs are closed or they blocked the bot).");

  if (action === "cok" || action === "cno") {
    const checks = checksOf(app);
    if (!checks) return void (await ephemeral(interaction, "This application has no check results."));
    const approve = action === "cok";
    const questions = settings.questions;
    // answers stays null until the first question reaches them (answerQuestion sends it when they DM, if this DM fails).
    if (!(await move(id, "checks", approve ? { status: "form", questions, answers: null, ...decided } : { status: "denied", ...decided }))) return void (await ephemeral(interaction, "Someone already decided this one."));
    await interaction.update(checksPost({ appId: id, userId: app.userId, userName, checks, minMessages: settings.minMessages, minDays: settings.minDays, decision: decision(approve ? "Approved by" : "Denied by", approve) }));
    let sent;
    if (approve) {
      sent = (await dm(client, app.userId, dmText("Your QA application moved on to the next step! Please answer these questions here, one message per answer."))) && (await dm(client, app.userId, questionMessage(id, questions[0], 0, questions.length)));
      if (sent) await getStore().updateApplicationIf(id, { status: "form", answers: null }, { answers: [] });
    } else sent = await dm(client, app.userId, dmText(textOf(settings, "deny")));
    await interaction.followUp({ content: approve ? (sent ? "Approved: the form was sent to their DMs." : `Approved, but the form couldn't be sent: their DMs are closed or they blocked the bot. They get it as soon as they DM it.`) : `Denied: they got the denial message.${dmNote(sent)}`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === "fok" || action === "fno") {
    const qa = qaOf(app);
    if (action === "fno") {
      if (!(await move(id, "form_review", { status: "denied", ...decided }))) return void (await ephemeral(interaction, "Someone already decided this one."));
      await interaction.update(formPost({ appId: id, userId: app.userId, userName, qa, checks: checksOf(app), decision: decision("Denied by", false) }));
      const sent = await dm(client, app.userId, dmText(textOf(settings, "deny")));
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
    await interaction.editReply(formPost({ appId: id, userId: app.userId, userName, qa, checks: checksOf(app), decision: decision("Accepted by", true) }));
    const welcome = await interaction.guild.channels.fetch(settings.welcomeChannelId).catch(() => null);
    const welcomed = welcome?.isSendable()
      ? await welcome
          .send({ content: fillLemonadeModText(textOf(settings, "welcome"), app.userId).slice(0, 2000), allowedMentions: { users: [app.userId] } })
          .then(() => true)
          .catch(() => false)
      : false;
    const sent = await dm(client, app.userId, dmText(textOf(settings, "accept")));
    await interaction.followUp({ content: `Accepted: they got the QA role${welcomed ? ` and a welcome in <#${settings.welcomeChannelId}>` : ", but the welcome couldn't be posted (check the welcome channel)"}.${dmNote(sent)}`, flags: MessageFlags.Ephemeral });
  }
}
