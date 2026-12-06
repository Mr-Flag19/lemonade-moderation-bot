/**
 * Lemonade Moderator's /config (pure builders and parsers; the handler is in
 * config.js). Custom ids:
 *   lmod:cfg-open | lmod:cfg-close       Open / Close applications, on the panel
 *   lmod:cfg-edit:<section>              Edit, beside a section (opens its form)
 *   lmod:cfg-save:<section>              That form
 *   lmod:cfg-export                      Export, sends the settings as a file
 *   lmod:cfg-import                      Import (opens a form with a file upload)
 *   lmod:cfg-import-submit               That form
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
} from "discord.js";
import { LEMONADE_MOD_DEFAULT_TEXT, LEMONADE_MOD_LIMITS } from "./constants.js";
import { lemonadeModSettingsSchema } from "./schema.js";
import { missingSettings } from "./settings.js";

export const CONFIG_COMMAND = new SlashCommandBuilder()
  .setName("config")
  .setDescription("Change Lemonade Moderator's settings, or export and import them")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .toJSON();

export const CONFIG_IDS = {
  open: "lmod:cfg-open",
  close: "lmod:cfg-close",
  edit: "lmod:cfg-edit",
  save: "lmod:cfg-save",
  export: "lmod:cfg-export",
  import: "lmod:cfg-import",
  importSubmit: "lmod:cfg-import-submit",
  importFile: "file",
};

/** The panel's sections, in the order people set it up: who reviews applications, who can apply, what they're asked and told, the status post saying whether they're open, then moderation. */
export const CONFIG_SECTIONS = ["applications", "requirements", "questions", "messages", "status", "moderation"];

export function isConfigSection(value) {
  return CONFIG_SECTIONS.includes(value ?? "");
}

const TITLES = {
  applications: "Applications",
  requirements: "Requirements",
  questions: "Form questions",
  messages: "Messages",
  status: "Status post",
  moderation: "Moderation",
};

/** A file carries every setting but the server, which stays the one it's imported into. */
export const CONFIG_FILE_FORMAT = "lemonade-moderator-settings";
/** An import file bigger than this can't be one of its exports. */
export const CONFIG_FILE_MAX_BYTES = 100_000;

const channel = (id) => (id ? `<#${id}>` : "Not set");
const role = (id) => (id ? `<@&${id}>` : "Not set");
/** Up to 10 roles, then how many more (the panel's text has a 4000 character limit). */
const roles = (ids, none) => (ids.length ? ids.slice(0, 10).map((id) => `<@&${id}>`).join(", ") + (ids.length > 10 ? ` and ${ids.length - 10} more` : "") : none);
const days = (n) => `${n} ${n === 1 ? "day" : "days"}`;

/** One line of someone's text, cut short for the panel (escaping can double it, so `max` is kept small). */
function preview(text, max) {
  const line = text.replace(/\s+/g, " ").trim();
  return escapeMarkdown(line.length > max ? line.slice(0, max - 1) : line) + (line.length > max ? "…" : "");
}

/** What the panel shows for each section. Pure, exported for tests. */
export function sectionText(section, s) {
  const lines = [`### ${TITLES[section]}`];
  if (section === "applications") {
    lines.push(`Checks channel: ${channel(s.checksChannelId)}`, `Form review channel: ${channel(s.formChannelId)}`, `Welcome channel: ${channel(s.welcomeChannelId)}`, `QA role: ${role(s.roleId)}`, `Staff roles: ${roles(s.staffRoleIds, "None (only Manage Server)")}`);
  } else if (section === "requirements") {
    lines.push(`At least **${s.minMessages}** messages and **${days(s.minDays)}** in the server.`, s.reapplyDays > 0 ? `Someone denied can apply again after **${days(s.reapplyDays)}**.` : "Someone denied can apply again any time.");
  } else if (section === "questions") {
    lines.push(...s.questions.map((q, i) => `${i + 1}. ${preview(q, 80)}`));
  } else if (section === "messages") {
    const shown = (set) => (set ? `"${preview(set, 60)}"` : "Default");
    lines.push(`DM intro: ${shown(s.introMessage)}`, `Denied: ${shown(s.denyMessage)}`, `Accepted: ${shown(s.acceptMessage)}`, `Welcome post: ${shown(s.welcomeMessage)}`);
  } else if (section === "status") {
    const shown = (set) => (set ? `"${preview(set, 60)}"` : "Default");
    lines.push(`Channel: ${channel(s.statusChannelId)}`, `When open: ${shown(s.statusOpenMessage)}`, `When closed: ${shown(s.statusClosedMessage)}`);
    lines.push(s.statusChannelId ? "Kept as the newest message there, and changed when applications open or close." : "Off until a channel is set.");
  } else {
    lines.push(`Log channel: ${channel(s.logChannelId)}`, `SOTW role: ${role(s.sotwRoleId)}`);
  }
  return lines.join("\n");
}

/** The /config panel: whether applications are open, Export and Import, then every section with its Edit button. Pure, exported for tests. */
export function configPanel(s) {
  // The server is always set here: /config only answers in it.
  const missing = missingSettings(s).filter((name) => name !== "Server");
  const status = [`## Lemonade Moderator settings`, s.open ? "Applications are **open**." : "Applications are **closed**: DMs are told so."];
  if (missing.length) status.push(`It can't take applications until these are set: ${missing.join(", ")}.`);
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(status.join("\n")))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        s.open
          ? new ButtonBuilder().setCustomId(CONFIG_IDS.close).setLabel("Close applications").setStyle(ButtonStyle.Danger)
          : new ButtonBuilder().setCustomId(CONFIG_IDS.open).setLabel("Open applications").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(CONFIG_IDS.export).setLabel("Export").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(CONFIG_IDS.import).setLabel("Import").setStyle(ButtonStyle.Secondary),
      ),
    );
  for (const section of CONFIG_SECTIONS) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(sectionText(section, s)))
          .setButtonAccessory(new ButtonBuilder().setCustomId(`${CONFIG_IDS.edit}:${section}`).setLabel("Edit").setStyle(ButtonStyle.Secondary)),
      );
  }
  return container;
}

// --- Forms -------------------------------------------------------------------

const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

function channelSelect(id, current) {
  const select = new ChannelSelectMenuBuilder().setCustomId(id).setChannelTypes(TEXT_CHANNELS).setMinValues(0).setMaxValues(1).setRequired(false);
  if (current) select.setDefaultChannels(current);
  return select;
}

function roleSelect(id, current, max = 1) {
  const select = new RoleSelectMenuBuilder().setCustomId(id).setMinValues(0).setMaxValues(max).setRequired(false);
  if (current.length) select.setDefaultRoles(current.slice(0, max));
  return select;
}

function textInput(id, style, max, value, placeholder) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(false);
  if (value) input.setValue(value);
  if (placeholder) input.setPlaceholder(placeholder.length > 100 ? `${placeholder.slice(0, 99)}…` : placeholder);
  return input;
}

const label = (text, description) => {
  const built = new LabelBuilder().setLabel(text);
  return description ? built.setDescription(description) : built;
};

/** A section's form, filled in with what's set now. Pure, exported for tests. */
export function sectionModal(section, s) {
  const modal = new ModalBuilder().setCustomId(`${CONFIG_IDS.save}:${section}`).setTitle(TITLES[section]);
  if (section === "applications") {
    modal.addLabelComponents(
      label("Checks channel", "Where each attempt's auto-checks go for staff to approve or deny").setChannelSelectMenuComponent(channelSelect("checks", s.checksChannelId)),
      label("Form review channel", "Where filled-in forms go for staff to accept or deny").setChannelSelectMenuComponent(channelSelect("form", s.formChannelId)),
      label("Welcome channel", "Where accepted people are welcomed").setChannelSelectMenuComponent(channelSelect("welcome", s.welcomeChannelId)),
      label("QA role", "Given when staff press Accept on a form").setRoleSelectMenuComponent(roleSelect("role", s.roleId ? [s.roleId] : [])),
      label("Staff roles", "Who can press the staff buttons (Manage Server always can)").setRoleSelectMenuComponent(roleSelect("staff", s.staffRoleIds, LEMONADE_MOD_LIMITS.staffRoles)),
    );
  } else if (section === "requirements") {
    modal.addLabelComponents(
      label("Messages in the server", "At least this many, counted in the whole server").setTextInputComponent(textInput("messages", TextInputStyle.Short, 7, String(s.minMessages)).setRequired(true)),
      label("Days in the server", "At least this long since they joined").setTextInputComponent(textInput("days", TextInputStyle.Short, 4, String(s.minDays)).setRequired(true)),
      label("Days before applying again", "After a denial (0: any time)").setTextInputComponent(textInput("reapply", TextInputStyle.Short, 4, String(s.reapplyDays)).setRequired(true)),
    );
  } else if (section === "questions") {
    modal.addLabelComponents(
      label("Questions", `One per line, up to ${LEMONADE_MOD_LIMITS.questions}, in the order they're asked`).setTextInputComponent(
        textInput("questions", TextInputStyle.Paragraph, LEMONADE_MOD_LIMITS.questions * (LEMONADE_MOD_LIMITS.question + 1), s.questions.join("\n")).setRequired(true),
      ),
    );
  } else if (section === "messages") {
    const message = (id, name, description, set, fallback) =>
      label(name, description).setTextInputComponent(textInput(id, TextInputStyle.Paragraph, LEMONADE_MOD_LIMITS.message, set, fallback));
    modal.addLabelComponents(
      message("intro", "DM intro", "Above Apply for QA when someone DMs it. Empty: the default", s.introMessage, LEMONADE_MOD_DEFAULT_TEXT.intro),
      message("deny", "Denied", "DMed when they're denied. Empty: the default", s.denyMessage, LEMONADE_MOD_DEFAULT_TEXT.deny),
      message("accept", "Accepted", "DMed when they're accepted. Empty: the default", s.acceptMessage, LEMONADE_MOD_DEFAULT_TEXT.accept),
      message("welcome", "Welcome post", "In the welcome channel; {user} mentions them. Empty: the default", s.welcomeMessage, LEMONADE_MOD_DEFAULT_TEXT.welcome),
    );
  } else if (section === "status") {
    const message = (id, name, description, set, fallback) =>
      label(name, description).setTextInputComponent(textInput(id, TextInputStyle.Paragraph, LEMONADE_MOD_LIMITS.message, set, fallback));
    modal.addLabelComponents(
      label("Status channel", "A message here always says whether applications are open. Empty: off").setChannelSelectMenuComponent(channelSelect("channel", s.statusChannelId)),
      message("open", "When open", "What it says while applications are open. Empty: the default", s.statusOpenMessage, LEMONADE_MOD_DEFAULT_TEXT.statusOpen),
      message("closed", "When closed", "What it says while they're closed. Empty: the default", s.statusClosedMessage, LEMONADE_MOD_DEFAULT_TEXT.statusClosed),
    );
  } else {
    modal.addLabelComponents(
      label("Log channel", "Where /timeout, /ban and /warn post each case").setChannelSelectMenuComponent(channelSelect("log", s.logChannelId)),
      label("SOTW role", "The role /sotw gives for 6 days and 20 hours").setRoleSelectMenuComponent(roleSelect("sotw", s.sotwRoleId ? [s.sotwRoleId] : [])),
    );
  }
  return modal;
}

export function importModal() {
  return new ModalBuilder()
    .setCustomId(CONFIG_IDS.importSubmit)
    .setTitle("Import settings")
    .addLabelComponents(
      label("Settings file", "A file from Export. Its settings replace these at once").setFileUploadComponent(new FileUploadBuilder().setCustomId(CONFIG_IDS.importFile).setMinValues(1).setMaxValues(1).setRequired(true)),
    );
}

/** A whole number from a form, or null. */
function wholeNumber(value) {
  const text = value.trim();
  return /^\d{1,7}$/.test(text) ? Number(text) : null;
}

/**
 * The settings a section's form changes, or what's wrong with it. `form` holds what was submitted:
 * text(id) for text inputs, picked(id) for the ids picked in a select. Pure, exported for tests.
 */
export function readSection(section, form) {
  const one = (id) => form.picked(id)[0] ?? null;
  if (section === "applications") return { checksChannelId: one("checks"), formChannelId: one("form"), welcomeChannelId: one("welcome"), roleId: one("role"), staffRoleIds: form.picked("staff") };
  if (section === "requirements") {
    const minMessages = wholeNumber(form.text("messages"));
    const minDays = wholeNumber(form.text("days"));
    const reapplyDays = wholeNumber(form.text("reapply"));
    if (minMessages === null || minDays === null || reapplyDays === null) return "Use whole numbers, like 150, 14 and 30.";
    return { minMessages, minDays, reapplyDays };
  }
  if (section === "questions") return { questions: form.text("questions").split("\n").map((q) => q.trim()).filter(Boolean) };
  if (section === "messages") return { introMessage: form.text("intro"), denyMessage: form.text("deny"), acceptMessage: form.text("accept"), welcomeMessage: form.text("welcome") };
  if (section === "status") return { statusChannelId: one("channel"), statusOpenMessage: form.text("open"), statusClosedMessage: form.text("closed") };
  return { logChannelId: one("log"), sotwRoleId: one("sotw") };
}

/** The settings with a change applied, checked against the settings schema (the server never changes), or what's wrong. Pure, exported for tests. */
export function mergeSettings(current, change) {
  const parsed = lemonadeModSettingsSchema.safeParse({ ...current, ...change, guildId: current.guildId });
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  return issue?.code === "invalid_type" || !issue ? `The ${String(issue?.path[0] ?? "settings")} setting isn't valid.` : issue.message;
}

// --- Export and import ---------------------------------------------------------

/** The export file: every setting but the server, so it can be imported back (or into the same server after a reset). Pure, exported for tests. */
export function exportSettings(s, now) {
  const { guildId, ...settings } = s;
  return `${JSON.stringify({ format: CONFIG_FILE_FORMAT, version: 1, exportedAt: now.toISOString(), serverId: guildId, settings }, null, 2)}\n`;
}

/**
 * An import file's settings, merged over what's set now (a setting it leaves out stays as it is) and checked
 * like any other change, or what's wrong with it. The ids are checked against the server afterwards. Pure, exported for tests.
 */
export function readSettingsFile(text, current) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return "That file isn't valid JSON. Use a file from Export.";
  }
  if (!data || typeof data !== "object" || data.format !== CONFIG_FILE_FORMAT) return "That isn't a Lemonade Moderator settings file. Use a file from Export.";
  const settings = data.settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return "That file has no settings in it.";
  return mergeSettings(current, settings);
}

// --- Roles it hands out ----------------------------------------------------------

/** Permissions a role it hands out (QA and SOTW) can't have: giving it would make someone a moderator. */
const RISKY_PERMISSIONS =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ManageNicknames |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.ModerateMembers |
  PermissionFlagsBits.MentionEveryone;

/**
 * Why someone can't pick these roles for it to hand out (a newly picked QA or SOTW role), or null.
 * Manage Server alone isn't enough: like handing a role out by hand, it takes Manage Roles and a
 * role below their own highest (the server owner can pick any), and never a role with moderator
 * permissions, which accepting an application or /sotw would then give. Pure, exported for tests.
 */
export function handedOutRoleBlocker(roles, member) {
  if (!roles.length) return null;
  if (!member.owner && !member.manageRoles) return `You need the Manage Roles permission to pick the ${roles[0].label}.`;
  for (const role of roles) {
    if (role.permissions & RISKY_PERMISSIONS) return `The ${role.label} can't have moderator permissions (like Administrator, Manage Roles or Ban Members), since it's handed out.`;
    if (!member.owner && role.position >= member.highestPosition) return `The ${role.label} has to be below your highest role.`;
  }
  return null;
}
