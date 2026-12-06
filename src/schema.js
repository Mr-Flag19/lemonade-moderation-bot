import { z } from "zod";
import { LEMONADE_MOD_LIMITS } from "./constants.js";

export const snowflakeSchema = z
  .string()
  .regex(/^\d{17,20}$/, "Must be a valid Discord ID (snowflake)");

const id = snowflakeSchema.nullable();
// Empty or only spaces: back to the default text.
const text = z
  .string()
  .max(LEMONADE_MOD_LIMITS.message, `Keep messages under ${LEMONADE_MOD_LIMITS.message} characters (Discord's limit).`)
  .nullable()
  .transform((value) => (value?.trim() ? value.trim() : null));

/** Lemonade Moderator's settings (/config in the set server). It also checks the channels and roles are in the set server. */
export const lemonadeModSettingsSchema = z.object({
  open: z.boolean(),
  guildId: id,
  checksChannelId: id,
  formChannelId: id,
  roleId: id,
  welcomeChannelId: id,
  staffRoleIds: z
    .array(snowflakeSchema)
    .max(LEMONADE_MOD_LIMITS.staffRoles, `Up to ${LEMONADE_MOD_LIMITS.staffRoles} staff roles.`)
    .transform((ids) => [...new Set(ids)]),
  minMessages: z.number().int().min(0).max(1_000_000, "Messages in the server can be up to 1,000,000."),
  minDays: z.number().int().min(0).max(3650, "Days in the server can be up to 3650."),
  reapplyDays: z.number().int().min(0).max(3650, "Days before applying again can be up to 3650."),
  questions: z
    .array(z.string().trim().min(1, "A question can't be empty.").max(LEMONADE_MOD_LIMITS.question, `Keep questions under ${LEMONADE_MOD_LIMITS.question} characters.`))
    .min(1, "The form needs at least one question.")
    .max(LEMONADE_MOD_LIMITS.questions, `Up to ${LEMONADE_MOD_LIMITS.questions} questions.`),
  introMessage: text,
  denyMessage: text,
  acceptMessage: text,
  welcomeMessage: text,
  logChannelId: id,
  sotwRoleId: id,
  // Added after the rest: left out (an older import file) means off and the default text.
  statusChannelId: id.default(null),
  statusOpenMessage: text.default(null),
  statusClosedMessage: text.default(null),
});
