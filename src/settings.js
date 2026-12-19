/**
 * Lemonade Moderator's settings. They're fixed in code: there's no /config and nothing is saved,
 * so a change here (and a restart) is the only way to change them. Only the server comes from the
 * environment (GUILD_ID).
 */
import { LEMONADE_MOD_QUESTIONS } from "./constants.js";
import { guildId as configuredGuildId } from "./env.js";

/** Where filled-in forms go for staff, with the auto-checks beside the answers. */
export const FORM_CHANNEL_ID = "1578900664325767238";
/** The channel with the "react to apply" message. Reacting there starts an application in the person's DMs. */
export const APPLY_CHANNEL_ID = "1583925043749064844";
/** The reaction people press on that message (the bot adds it first, so it's one click). */
export const APPLY_EMOJI = "🍋";
/** Where each moderation case is posted. */
export const LOG_CHANNEL_ID = "1483899753124331710";
/** The role an accepted applicant gets. */
export const QA_ROLE_ID = "1454082075891073034";

/** The management role: with Manage Server, who can press Accept and Deny on an application. */
export const MANAGEMENT_ROLE_ID = "1492939643841282148";
/** The role /slowmode and /purge need. */
export const SLOWMODE_PURGE_ROLE_ID = "1437154633674920026";

/** The settings, as the rest of the code reads them (constants.js lists the fields). */
export function getLemonadeModSettings() {
  return {
    guildId: configuredGuildId(),
    applyChannelId: APPLY_CHANNEL_ID,
    applyEmoji: APPLY_EMOJI,
    formChannelId: FORM_CHANNEL_ID,
    roleId: QA_ROLE_ID,
    managementRoleId: MANAGEMENT_ROLE_ID,
    slowmodePurgeRoleId: SLOWMODE_PURGE_ROLE_ID,
    minMessages: 150,
    minDays: 14,
    reapplyDays: 30,
    questions: [...LEMONADE_MOD_QUESTIONS],
    logChannelId: LOG_CHANNEL_ID,
  };
}
