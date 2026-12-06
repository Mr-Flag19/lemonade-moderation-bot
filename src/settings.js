/** Lemonade Moderator's settings: one object in the store, read fresh each time (they change rarely, from /config in the set server). */
import { ChannelType } from "discord.js";
import { LEMONADE_MOD_DEFAULT_QUESTIONS, LEMONADE_MOD_DEFAULT_TEXT } from "./constants.js";
import { guildId as configuredGuildId } from "./env.js";
import { getStore } from "./store.js";

function strings(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}

/** The settings with the defaults filled in. The server is always GUILD_ID. */
export async function getLemonadeModSettings() {
  const row = getStore().getSettings();
  const questions = strings(row?.questions);
  return {
    open: row?.open ?? true,
    guildId: configuredGuildId(),
    checksChannelId: row?.checksChannelId ?? null,
    formChannelId: row?.formChannelId ?? null,
    roleId: row?.roleId ?? null,
    welcomeChannelId: row?.welcomeChannelId ?? null,
    staffRoleIds: strings(row?.staffRoleIds),
    minMessages: row?.minMessages ?? 150,
    minDays: row?.minDays ?? 14,
    reapplyDays: row?.reapplyDays ?? 30,
    questions: questions.length ? questions : [...LEMONADE_MOD_DEFAULT_QUESTIONS],
    introMessage: row?.introMessage ?? null,
    denyMessage: row?.denyMessage ?? null,
    acceptMessage: row?.acceptMessage ?? null,
    welcomeMessage: row?.welcomeMessage ?? null,
    logChannelId: row?.logChannelId ?? null,
    sotwRoleId: row?.sotwRoleId ?? null,
    statusChannelId: row?.statusChannelId ?? null,
    statusOpenMessage: row?.statusOpenMessage ?? null,
    statusClosedMessage: row?.statusClosedMessage ?? null,
  };
}

/**
 * The server the saved channels and roles were picked in (null: none saved yet). It's GUILD_ID
 * unless GUILD_ID was changed since the last save; then every id is checked again on the next save.
 */
export function savedSettingsGuildId() {
  return getStore().getSettings()?.guildId ?? null;
}

export async function saveLemonadeModSettings(input) {
  await getStore().putSettings(input);
  invalidateLemonadeModSettings();
}

// For every-message checks (status.js): building the settings on every message in a busy server is wasteful.
// Saving clears it; the TTL only covers a change made straight in the data file.
const CACHE_MS = 60_000;
let cached = null;

/** The settings, read at most once a minute (and fresh right after a save). */
export function getLemonadeModSettingsCached() {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const value = getLemonadeModSettings();
    cached = { at: Date.now(), value };
    // A failed read isn't kept.
    value.catch(() => {
      if (cached?.value === value) cached = null;
    });
  }
  return cached.value;
}

export function invalidateLemonadeModSettings() {
  cached = null;
}

/** A message's text: what's set with /config, or the default. */
export function textOf(settings, key) {
  const set = { intro: settings.introMessage, deny: settings.denyMessage, accept: settings.acceptMessage, welcome: settings.welcomeMessage, statusOpen: settings.statusOpenMessage, statusClosed: settings.statusClosedMessage }[key];
  return set ?? LEMONADE_MOD_DEFAULT_TEXT[key];
}

/** Whether DMs can apply now: open, and nothing it needs is missing (what flow.js's readyGuild also asks, bar the bot being in the server). Pure. */
export function takingApplications(settings) {
  return settings.open && missingSettings(settings).length === 0;
}

/** Settings it can't take applications without, as /config names them (the moderation ones aren't needed for applications). Pure. */
export function missingSettings(settings) {
  const needed = [
    ["Server", settings.guildId],
    ["Checks channel", settings.checksChannelId],
    ["Form review channel", settings.formChannelId],
    ["QA role", settings.roleId],
    ["Welcome channel", settings.welcomeChannelId],
  ];
  return needed.filter(([, value]) => !value).map(([name]) => name);
}

/**
 * Checks the channels and roles belong to the set server and are the right kind. Only ids that change
 * are checked, so a channel or role deleted since doesn't block saving something else.
 * Returns what's wrong, or null.
 */
export function checkSettingsIds(input, saved, guild) {
  const text = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
  const fields = [
    ["checksChannelId", "Checks channel", text],
    ["formChannelId", "Form review channel", text],
    ["welcomeChannelId", "Welcome channel", text],
    ["roleId", "QA role", "role"],
    ["logChannelId", "Log channel", text],
    ["sotwRoleId", "SOTW role", "role"],
    ["statusChannelId", "Status channel", text],
  ];
  // "Checks channel" becomes "checks channel", but "QA role" and "SOTW role" keep their capitals.
  const lower = (label) => label.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase());
  const sameServer = input.guildId === saved.guildId;
  for (const [key, label, kind] of fields) {
    const id = input[key];
    if (!id || (sameServer && id === saved[key])) continue;
    if (!guild) return `Add the bot to the server first, then pick the ${lower(label)}.`;
    if (kind === "role" ? !guild.roles.has(id) : !kind.includes(guild.channels.get(id)?.type)) return `The ${lower(label)} isn't ${kind === "role" ? "a role" : "a text channel"} in the set server.`;
  }
  const lists = [["staffRoleIds", "staff"]];
  for (const [key, label] of lists) {
    for (const id of input[key]) {
      if (sameServer && saved[key].includes(id)) continue;
      if (!guild) return `Add the bot to the server first, then pick the ${label} roles.`;
      if (!guild.roles.has(id)) return `A ${label} role isn't a role in the set server.`;
    }
  }
  return null;
}

/** A server's text channels and the roles it can hand out (not @everyone or a bot's own role), as checkSettingsIds reads them. */
export function settingsIdsOf(guild) {
  return {
    channels: new Map([...guild.channels.cache.values()].map((c) => [c.id, { type: c.type }])),
    roles: new Set([...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed).map((r) => r.id)),
  };
}
