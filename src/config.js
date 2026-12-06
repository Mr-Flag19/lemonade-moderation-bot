/**
 * Lemonade Moderator's /config, in the set server only, for people with
 * Manage Server (checked on every button and form, not only by Discord's
 * command permissions, which a server can change): a private panel with
 * every setting, an Edit form per section, Open/Close applications, Export
 * (the settings as a JSON file) and Import (that file back, all at once).
 * Every change is checked against the settings schema and the server, and saved at once (a
 * newly picked QA or SOTW role also needs Manage Roles, a role below theirs
 * and no moderator permissions: handedOutRoleBlocker);
 * a change the status post shows (open or closed, its channel or text) updates it at once.
 * The builders are in config-text.js.
 */
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { logger } from "./logger.js";
import { withKeyedLock } from "./keyed-lock.js";
import { checkSettingsIds, getLemonadeModSettings, saveLemonadeModSettings, savedSettingsGuildId, settingsIdsOf } from "./settings.js";
import { statusChannelProblem, statusKey, syncStatusPost } from "./status.js";
import { CONFIG_FILE_MAX_BYTES, CONFIG_IDS, configPanel, exportSettings, handedOutRoleBlocker, importModal, isConfigSection, mergeSettings, readSection, readSettingsFile, sectionModal } from "./config-text.js";

const NO_PINGS = { parse: [] };

/** An error whose message is meant for the person using /config. */
class ConfigError extends Error {}

/** The settings, when this is the set server and they have Manage Server. */
async function allowed(interaction) {
  const settings = await getLemonadeModSettings();
  if (!settings.guildId || interaction.guildId !== settings.guildId || !interaction.inCachedGuild()) throw new ConfigError("I'm not set up for this server.");
  if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new ConfigError("You need the Manage Server permission to change these settings.");
  return { settings, guild: interaction.guild, member: interaction.member };
}

/**
 * Applies a change to the settings saved now (not the ones the panel was opened with, so two people
 * editing different sections don't undo each other), checks it and saves it. Returns the saved settings.
 */
async function update(guild, member, change) {
  return withKeyedLock("lemonade-mod-settings", async () => {
    const current = await getLemonadeModSettings();
    if (current.guildId !== guild.id) throw new ConfigError("I'm not set up for this server any more.");
    const next = change(current);
    if (typeof next === "string") throw new ConfigError(`Nothing was saved: ${next}`);
    // The ids saved for another server (GUILD_ID changed since) are all checked again.
    const problem = checkSettingsIds(next, { ...current, guildId: savedSettingsGuildId() }, settingsIdsOf(guild));
    if (problem) throw new ConfigError(`Nothing was saved: ${problem}`);
    const picked = [
      ["roleId", "QA role"],
      ["sotwRoleId", "SOTW role"],
    ].flatMap(([key, label]) => {
      const role = next[key] && next[key] !== current[key] ? guild.roles.cache.get(next[key]) : undefined;
      return role ? [{ label, position: role.position, permissions: role.permissions.bitfield }] : [];
    });
    const blocker = handedOutRoleBlocker(picked, { owner: guild.ownerId === member.id, manageRoles: member.permissions.has(PermissionFlagsBits.ManageRoles), highestPosition: member.roles.highest.position });
    if (blocker) throw new ConfigError(`Nothing was saved: ${blocker}`);
    const statusProblem = next.statusChannelId && next.statusChannelId !== current.statusChannelId ? statusChannelProblem(guild, next.statusChannelId) : null;
    if (statusProblem) throw new ConfigError(`Nothing was saved: ${statusProblem}`);
    await saveLemonadeModSettings(next);
    const saved = await getLemonadeModSettings();
    if (statusKey(saved) !== statusKey(current)) void syncStatusPost(guild.client, "update");
    return saved;
  });
}

const panelMessage = (settings) => ({ components: [configPanel(settings)], allowedMentions: NO_PINGS });

/** A submitted form's values as readSection reads them. */
function formValues(interaction) {
  return {
    text: (id) => {
      try {
        return interaction.fields.getTextInputValue(id);
      } catch {
        return "";
      }
    },
    picked: (id) => {
      try {
        const field = interaction.fields.getField(id);
        return "values" in field ? [...field.values] : [];
      } catch {
        return [];
      }
    },
  };
}

/** The uploaded file's text, or a ConfigError saying why it can't be read. */
async function uploadedText(interaction) {
  const file = interaction.fields.getUploadedFiles(CONFIG_IDS.importFile, true).first();
  if (!file) throw new ConfigError("Add the settings file from Export.");
  if (file.size > CONFIG_FILE_MAX_BYTES) throw new ConfigError("That file is too big to be a settings file. Use a file from Export.");
  const response = await fetch(file.url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!response?.ok) throw new ConfigError("I couldn't download that file. Try again in a moment.");
  return { name: file.name, text: await response.text() };
}

async function run(interaction) {
  if (interaction.isChatInputCommand()) {
    const { settings } = await allowed(interaction);
    await interaction.reply({ ...panelMessage(settings), flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
    return;
  }
  // "lmod:cfg-edit:status" is the action "lmod:cfg-edit" for the section "status".
  const [prefix, name, section] = interaction.customId.split(":");
  const action = `${prefix}:${name}`;
  const { settings, guild, member } = await allowed(interaction);
  if (interaction.isButton()) {
    if (action === CONFIG_IDS.open || action === CONFIG_IDS.close) {
      await interaction.deferUpdate();
      const saved = await update(guild, member, (current) => mergeSettings(current, { open: action === CONFIG_IDS.open }));
      await interaction.editReply(panelMessage(saved));
    } else if (action === CONFIG_IDS.edit && isConfigSection(section)) await interaction.showModal(sectionModal(section, settings));
    else if (action === CONFIG_IDS.export) {
      await interaction.reply({
        content: "Here are the settings as they are now. Import this file with /config to put them back.",
        files: [{ attachment: Buffer.from(exportSettings(settings, new Date())), name: "lemonade-moderator-settings.json" }],
        flags: MessageFlags.Ephemeral,
      });
    } else if (action === CONFIG_IDS.import) await interaction.showModal(importModal());
    else throw new ConfigError("This button doesn't do anything any more. Run /config again.");
    return;
  }
  // A form from the panel: the panel is updated in place, and anything wrong is a private line under it.
  await interaction.deferUpdate();
  if (action === CONFIG_IDS.save && isConfigSection(section)) {
    const change = readSection(section, formValues(interaction));
    if (typeof change === "string") throw new ConfigError(`Nothing was saved: ${change}`);
    const saved = await update(guild, member, (current) => mergeSettings(current, change));
    await interaction.editReply(panelMessage(saved));
  } else if (action === CONFIG_IDS.importSubmit) {
    const file = await uploadedText(interaction);
    const saved = await update(guild, member, (current) => readSettingsFile(file.text, current));
    await interaction.editReply(panelMessage(saved));
    await interaction.followUp({ content: `Imported the settings from ${file.name}.`, flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS });
  } else throw new ConfigError("This form doesn't do anything any more. Run /config again.");
}

/** /config, its panel's buttons and its forms. True when it was one of them. */
export async function handleConfigInteraction(interaction) {
  const mine = interaction.isChatInputCommand() ? interaction.commandName === "config" : (interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith("lmod:cfg-");
  if (!mine) return false;
  try {
    await run(interaction);
  } catch (error) {
    if (!(error instanceof ConfigError)) logger.warn({ err: error, customId: "customId" in interaction ? interaction.customId : "config" }, "lemonade moderator: /config failed");
    const content = error instanceof ConfigError ? error.message : "Something went wrong. Try again in a moment.";
    const payload = { content, allowedMentions: NO_PINGS, flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => undefined);
    else await interaction.reply(payload).catch(() => undefined);
  }
  return true;
}
