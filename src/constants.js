/**
 * Lemonade Moderator: a Discord bot that takes QA applications for Lemonade
 * in one server (GUILD_ID). Someone DMs it, presses Apply and answers the
 * form in DMs; staff review it once, with the auto-checks (messages in the
 * whole server, time in it) beside the answers, and accepting it gives the QA
 * role (staff welcome them by hand). Everything it needs is fixed in code
 * (settings.js, constants.js): there's no /config.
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
  /** One answer (an embed field holds 1024). */
  answer: 1000,
  /** A punishment's reason. */
  reason: 400,
};

/** The application form's questions, in order. */
export const LEMONADE_MOD_QUESTIONS = [
  "Roblox Username:",
  "How old are you?",
  "Do you have any prior experience testing games or reporting bugs? (Roblox or otherwise, feel free to give examples)",
  "How often do you use Lemonade?",
  "How much time can you realistically dedicate to QA each week? (We regularly remove inactive QA)",
  "Would you be able to consistently write detailed, honest and harsh feedback about Lemonade updates?",
];

/** What the bot says to applicants. */
export const LEMONADE_MOD_TEXT = {
  /** Sent in DMs to someone with no application open. {channel} is filled in from settings.js. */
  intro: "If you want to apply for **Lemonade QA**, head to {channel} and press **Start application** on the message there. You'll be given a link to start your application.",
  /** The message in the apply channel with the Start application button. */
  panel: "Applications for  <:Lemonade:1515133940321616005>  QA Insider are open!\n\nApply below, you'll be given a link to start your application. The questions are answered in your DMs, so make sure direct messages from server members are turned on.\n\nEvery application is reviewed by the admin team.",
  deny: "Thanks for applying for Lemonade QA. Unfortunately your application wasn't accepted this time.",
  accept: "📈 You have been granted the **QA role in Lemonade!**\n\nWe're thrilled to have you on board. Say hi in the welcome channel and have a look around.",
};

/**
 * The settings, as the rest of the code reads them (settings.js, fixed in code):
 *   guildId           The one server it works in (GUILD_ID).
 *   applyChannelId    The channel with the apply message: its Start application button gives people a link to start an application in their DMs.
 *   formChannelId     Where filled-in forms (with the auto-checks) go for staff to accept or deny.
 *   roleId            The role an accepted applicant gets.
 *   managementRoleId  Who can press Accept and Deny on an application (people with Manage Server always can).
 *   slowmodePurgeRoleId   The role /slowmode and /purge need.
 *   minMessages, minDays   What the auto-checks look for. Shown to staff; they don't block anyone.
 *   reapplyDays       Days before someone denied can apply again (0: any time).
 *   questions
 *   logChannelId      Moderation: where /timeout, /ban, /tempban and /warn post each case.
 */

/**
 * The auto-checks' results, saved on the application and shown to staff only (set when the application is sent):
 *   { at, inServer, messages (null when Discord's search couldn't count them), joinedAt,
 *     failures (why it failed, in plain words; empty when every check passed), passed }
 */

export const LEMONADE_MOD_CASE_TYPES = ["warn", "timeout", "ban"];
