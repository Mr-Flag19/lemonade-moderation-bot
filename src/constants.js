/**
 * Lemonade Moderator: a Discord bot that takes QA applications for Lemonade
 * in one server (GUILD_ID). Someone DMs it, presses Apply, it runs the
 * auto-checks (messages in the whole server, time in it) and staff approve or
 * deny every attempt; approved people answer the form in DMs, staff review it,
 * and accepting it gives the QA role and a welcome. Set up in that server with
 * /config by anyone with Manage Server (config.js).
 * It also moderates that server: /timeout, /ban (temporary or permanent),
 * /warn, /slowmode, /sotw, /purge and /resetnick, with a case log (moderation.js),
 * and copies a message to a channel when staff use "Send user feedback" on it (paper.js).
 */

/** Where an application is:
 *  checks       the auto-check post waits for staff
 *  form         approved: they're answering the form in DMs
 *  form_review  the answers wait for staff
 *  accepted     given the QA role
 *  denied       denied at any step (they got the denial message)
 *  cancelled    they cancelled the form */
export const LEMONADE_MOD_STATUSES = ["checks", "form", "form_review", "accepted", "denied", "cancelled"];

/** Statuses still in progress: only one of these per person at a time. */
export const LEMONADE_MOD_ACTIVE = ["checks", "form", "form_review"];

export const LEMONADE_MOD_LIMITS = {
  questions: 10,
  question: 300,
  /** One answer (an embed field holds 1024). */
  answer: 1000,
  message: 2000,
  staffRoles: 20,
  /** A punishment's reason. */
  reason: 400,
  paperRoles: 20,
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
  accept: "Welcome to Lemonade QA! You've been given the QA role.",
  welcome: "Welcome to QA, {user}!",
};

/**
 * The settings, as the rest of the code reads them (settings.js):
 *   open              Off: DMs get "applications are closed" and Apply does nothing.
 *   guildId           The one server it works in (GUILD_ID).
 *   checksChannelId   Where every attempt's auto-check results go for staff to approve or deny.
 *   formChannelId     Where filled-in forms go for staff to accept or deny.
 *   roleId            The role an accepted applicant gets.
 *   welcomeChannelId
 *   staffRoleIds      Who can press the staff buttons (people with Manage Server always can).
 *   minMessages, minDays
 *   reapplyDays       Days before someone denied can apply again (0: any time).
 *   questions
 *   introMessage, denyMessage, acceptMessage, welcomeMessage   Null: the default text (LEMONADE_MOD_DEFAULT_TEXT).
 *   logChannelId      Moderation: where /timeout, /ban and /warn post each case.
 *   sotwRoleId        Moderation: the role /sotw gives for 6 days 20 hours.
 *   paperChannelId    Paper: where a message is copied when one of paperRoleIds uses "Send user feedback" on it (null: off).
 *   paperRoleIds      The only roles who can use it (empty: off).
 */

/**
 * The auto-checks' results, saved on the application and shown to staff only:
 *   { at, inServer, messages (null when Discord's search couldn't count them), joinedAt,
 *     failures (why it failed, in plain words; empty when every check passed), passed }
 */

export const LEMONADE_MOD_CASE_TYPES = ["warn", "timeout", "ban"];

/** The name of the message context-menu command (right click a message > Apps) that copies it to the paper channel. */
export const LEMONADE_MOD_PAPER_COMMAND = "Send user feedback";

/** {user} in a message becomes a mention of them. */
export function fillLemonadeModText(text, userId) {
  return text.replaceAll("{user}", `<@${userId}>`);
}
