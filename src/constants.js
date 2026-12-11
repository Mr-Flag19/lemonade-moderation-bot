/**
 * Lemonade Moderator: a Discord bot that takes QA applications for Lemonade
 * in one server (GUILD_ID). Someone DMs it, presses Apply and answers the
 * form in DMs; staff review it once, with the auto-checks (messages in the
 * whole server, time in it) beside the answers, and accepting it gives the QA
 * role and a welcome. Set up in that server with /config by anyone with Manage
 * Server (config.js).
 * It also moderates that server: /timeout, /ban, /tempban,
 * /warn, /slowmode and /purge, with a case log (moderation.js).
 */

/** Where an application is:
 *  form         they're answering the form in DMs
 *  form_review  the answers wait for staff
 *  accepted     given the QA role
 *  denied       staff denied it (they got the denial message)
 *  cancelled    they cancelled the form
 *  ("checks", waiting on the removed first review, can still be in old data: it doesn't block applying again.) */
export const LEMONADE_MOD_STATUSES = ["form", "form_review", "accepted", "denied", "cancelled"];

/** Statuses still in progress: only one of these per person at a time. */
export const LEMONADE_MOD_ACTIVE = ["form", "form_review"];

export const LEMONADE_MOD_LIMITS = {
  questions: 10,
  question: 300,
  /** One answer (an embed field holds 1024). */
  answer: 1000,
  message: 2000,
  staffRoles: 20,
  /** A punishment's reason. */
  reason: 400,
};

export const LEMONADE_MOD_DEFAULT_QUESTIONS = [
  "Roblox Username:",
  "How old are you?",
  "Do you have any prior experience testing games or reporting bugs? (Roblox or otherwise, feel free to give examples)",
  "How often do you use Lemonade?",
  "How much time can you realistically dedicate to QA each week? (We regularly remove inactive QA)",
  "Would you be able to consistently write detailed, honest and harsh feedback about Lemonade updates?",
];

/** What the bot says when nothing is set with /config. {user} is a mention of them. */
export const LEMONADE_MOD_DEFAULT_TEXT = {
  intro: "Hi! Would you like to apply for **Lemonade QA**? Press the button below to start.",
  deny: "Thanks for applying for Lemonade QA. Unfortunately your application wasn't accepted this time.",
  accept: "📈 You have been granted the **QA role in Lemonade!**\n\nWe're thrilled to have you on board. Say hi in the welcome channel and have a look around.",
  welcome: "Welcome to QA, {user}!",
};

/**
 * The settings, as the rest of the code reads them (settings.js):
 *   guildId           The one server it works in (GUILD_ID).
 *   formChannelId     Where filled-in forms go for staff to accept or deny.
 *   roleId            The role an accepted applicant gets.
 *   welcomeChannelId
 *   staffRoleIds      Who can press the staff buttons (people with Manage Server always can).
 *   minMessages, minDays   What the auto-checks look for. Shown to staff; they don't block anyone.
 *   reapplyDays       Days before someone denied can apply again (0: any time).
 *   questions
 *   introMessage, denyMessage, acceptMessage, welcomeMessage   Null: the default text (LEMONADE_MOD_DEFAULT_TEXT).
 *   logChannelId      Moderation: where /timeout, /ban, /tempban and /warn post each case.
 *   allowSelfPunish   Moderation, for testing: moderators can warn, time out and temp ban themselves.
 */

/**
 * The auto-checks' results, saved on the application and shown to staff only (set when the application is sent):
 *   { at, inServer, messages (null when Discord's search couldn't count them), joinedAt,
 *     failures (why it failed, in plain words; empty when every check passed), passed }
 */

export const LEMONADE_MOD_CASE_TYPES = ["warn", "timeout", "ban"];

/** {user} in a message becomes a mention of them. */
export function fillLemonadeModText(text, userId) {
  return text.replaceAll("{user}", `<@${userId}>`);
}
