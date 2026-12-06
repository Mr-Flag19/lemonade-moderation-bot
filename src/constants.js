/**
 * Lemonade Moderator: a Discord bot that takes QA applications for Lemonade
 * in one server (GUILD_ID). Someone DMs it, presses Apply, it runs the
 * auto-checks (messages in the whole server, time in it) and staff approve or
 * deny every attempt; approved people answer the form in DMs, staff review it,
 * and accepting it gives the QA role and a welcome. Set up in that server with
 * /config by anyone with Manage Server (config.js).
 * It also moderates that server: /timeout, /ban (temporary or permanent),
 * /warn, /slowmode, /sotw, /purge and /resetnick, with a case log (moderation.js),
 * A status post in a channel says whether applications are open (status.js).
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
  statusOpen: "Lemonade QA applications are **open**! DM me to apply.",
  statusClosed: "Lemonade QA applications are **closed** right now. Check back later!",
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
 *   statusChannelId   Status post: the channel where a message saying whether applications are open stays at the bottom (null: off).
 *   statusOpenMessage, statusClosedMessage   The status post's text while applications are open / closed. Null: the default text.
 */

/**
 * The auto-checks' results, saved on the application and shown to staff only:
 *   { at, inServer, messages (null when Discord's search couldn't count them), joinedAt,
 *     failures (why it failed, in plain words; empty when every check passed), passed }
 */

export const LEMONADE_MOD_CASE_TYPES = ["warn", "timeout", "ban"];

/** {user} in a message becomes a mention of them. */
export function fillLemonadeModText(text, userId) {
  return text.replaceAll("{user}", `<@${userId}>`);
}
