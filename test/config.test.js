import { beforeEach, afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ChannelType, Collection, PermissionFlagsBits } from "discord.js";
import { GUILD, assertMatch, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_DEFAULT_QUESTIONS } from "../src/constants.js";
import { CONFIG_COMMAND, CONFIG_SECTIONS, configPanel, exportSettings, mergeSettings, readSection, readSettingsFile, sectionModal } from "../src/config-text.js";
import { handleConfigInteraction } from "../src/config.js";
import { MODERATION_COMMAND_NAMES } from "../src/moderation-text.js";
import { withKeyedLock } from "../src/keyed-lock.js";

/** Waits for the status post syncs a save queued. */
const statusSynced = () => withKeyedLock("lemonade-mod-status", async () => undefined);

const settings = {
  open: true,
  guildId: GUILD,
  checksChannelId: "200000000000000001",
  formChannelId: "200000000000000002",
  roleId: "400000000000000001",
  welcomeChannelId: "200000000000000003",
  staffRoleIds: ["400000000000000002"],
  minMessages: 150,
  minDays: 14,
  reapplyDays: 1,
  questions: [...LEMONADE_MOD_DEFAULT_QUESTIONS],
  introMessage: null,
  denyMessage: "Not this time.",
  acceptMessage: null,
  welcomeMessage: null,
  logChannelId: "200000000000000004",
  sotwRoleId: "400000000000000003",
  statusChannelId: "200000000000000005",
  statusOpenMessage: null,
  statusClosedMessage: "Closed for now.",
};

const form = (text, picked = {}) => ({ text: (id) => text[id] ?? "", picked: (id) => picked[id] ?? [] });

describe("/config command and panel", () => {
  it("is /config for Manage Server, beside the moderation commands without clashing", () => {
    assert.equal(CONFIG_COMMAND.name, "config");
    assert.equal(CONFIG_COMMAND.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
    assert.equal(MODERATION_COMMAND_NAMES.has("config"), false);
  });

  it("shows every section with its Edit button, and Close applications while they're open", () => {
    const json = JSON.stringify(configPanel(settings).toJSON());
    for (const section of CONFIG_SECTIONS) assert.ok(json.includes(`lmod:cfg-edit:${section}`), section);
    assert.ok(json.includes("lmod:cfg-close"));
    assert.ok(json.includes("lmod:cfg-export"));
    assert.ok(json.includes("lmod:cfg-import"));
    assert.ok(json.includes("<#200000000000000001>"));
    assert.ok(json.includes('\\"Not this time.\\"'));
    assert.ok(!json.includes("lmod:cfg-open"));
    const closed = JSON.stringify(configPanel({ ...settings, open: false, checksChannelId: null }).toJSON());
    assert.ok(closed.includes("lmod:cfg-open"));
    assert.ok(closed.includes("until these are set: Checks channel."));
  });

  it("stays under Discord's 4000 characters of text with the longest settings", () => {
    // Markdown characters are escaped, which doubles them.
    const long = { ...settings, questions: Array.from({ length: 10 }, () => "*_".repeat(150)), introMessage: "*".repeat(2000), denyMessage: "_".repeat(2000), acceptMessage: "~".repeat(2000), welcomeMessage: "`".repeat(2000), statusOpenMessage: "*".repeat(2000), statusClosedMessage: "_".repeat(2000), staffRoleIds: Array.from({ length: 20 }, (_, i) => `4000000000000001${String(i).padStart(2, "0")}`) };
    // Every text display's content, as Discord counts it.
    let total = 0;
    JSON.stringify(configPanel(long).toJSON(), (key, value) => {
      if (key === "content" && typeof value === "string") total += value.length;
      return value;
    });
    assert.ok(total > 2000, `total ${total}`);
    assert.ok(total < 4000, `total ${total}`);
  });

  it("builds a valid form for every section, filled in with what's set", () => {
    for (const section of CONFIG_SECTIONS) {
      const modal = sectionModal(section, settings).toJSON();
      assert.ok(modal.components.length <= 5);
      assert.ok(modal.title.length <= 45);
    }
    const apps = JSON.stringify(sectionModal("applications", settings).toJSON());
    assert.ok(apps.includes('"id":"200000000000000001"'));
    assert.ok(JSON.stringify(sectionModal("questions", settings).toJSON()).includes("Roblox Username:\\nHow old are you?"));
    const statusForm = JSON.stringify(sectionModal("status", settings).toJSON());
    assert.ok(statusForm.includes('"id":"200000000000000005"'));
    assert.ok(statusForm.includes("Closed for now."));
  });
});

describe("/config forms", () => {
  it("reads each section's form", () => {
    assert.deepEqual(readSection("applications", form({}, { checks: ["200000000000000009"], staff: ["400000000000000001", "400000000000000002"] })), { checksChannelId: "200000000000000009", formChannelId: null, welcomeChannelId: null, roleId: null, staffRoleIds: ["400000000000000001", "400000000000000002"] });
    assert.deepEqual(readSection("requirements", form({ messages: "200", days: " 7 ", reapply: "0" })), { minMessages: 200, minDays: 7, reapplyDays: 0 });
    assert.deepEqual(readSection("questions", form({ questions: "One?\n\n  Two?  \n" })), { questions: ["One?", "Two?"] });
    assert.deepEqual(readSection("status", form({ open: "Apply now!", closed: "" }, { channel: ["200000000000000005"] })), { statusChannelId: "200000000000000005", statusOpenMessage: "Apply now!", statusClosedMessage: "" });
    assert.deepEqual(readSection("moderation", form({}, { log: ["200000000000000004"], sotw: ["400000000000000003"] })), { logChannelId: "200000000000000004", sotwRoleId: "400000000000000003" });
  });

  it("refuses what isn't a whole number, and settings the schema refuses", () => {
    for (const bad of ["-1", "1.5", "lots", ""]) assert.equal(readSection("requirements", form({ messages: bad, days: "1", reapply: "1" })), "Use whole numbers, like 150, 14 and 30.");
    assert.equal(mergeSettings(settings, { reapplyDays: 9999 }), "Days before applying again can be up to 3650.");
    assert.equal(mergeSettings(settings, { questions: [] }), "The form needs at least one question.");
    assert.equal(mergeSettings(settings, { questions: Array(11).fill("q") }), "Up to 10 questions.");
  });

  it("never changes the server, and empty messages go back to the default", () => {
    const merged = mergeSettings(settings, { guildId: "999999999999999999", denyMessage: "  " });
    assertMatch(merged, { guildId: GUILD, denyMessage: null, minMessages: 150 });
  });
});

describe("/config export and import", () => {
  it("imports its own export back unchanged, minus nothing but the server", () => {
    const file = exportSettings(settings, new Date("2026-12-04T00:00:00Z"));
    assertMatch(JSON.parse(file), { format: "lemonade-moderator-settings", version: 1, serverId: GUILD });
    assert.equal(JSON.parse(file).settings.guildId, undefined);
    assert.deepEqual(readSettingsFile(file, { ...settings, minMessages: 1, questions: ["Changed?"] }), settings);
  });

  it("refuses files that aren't its exports, or whose settings are invalid", () => {
    assert.match(readSettingsFile("not json", settings), /isn't valid JSON/);
    assert.match(readSettingsFile(JSON.stringify({ open: true }), settings), /isn't a Lemonade Moderator settings file/);
    assert.equal(readSettingsFile(JSON.stringify({ format: "lemonade-moderator-settings", settings: [] }), settings), "That file has no settings in it.");
    assert.equal(readSettingsFile(JSON.stringify({ format: "lemonade-moderator-settings", settings: { minMessages: "lots" } }), settings), "The minMessages setting isn't valid.");
  });

  it("keeps what a hand-edited file leaves out", () => {
    assert.deepEqual(readSettingsFile(JSON.stringify({ format: "lemonade-moderator-settings", settings: { minMessages: 10 } }), settings), { ...settings, minMessages: 10 });
  });

  it("imports the example export (examples/settings-export.json)", () => {
    const text = readFileSync(new URL("../examples/settings-export.json", import.meta.url), "utf8");
    const imported = readSettingsFile(text, { ...settings, guildId: "1324506639289548840" });
    assertMatch(imported, { guildId: "1324506639289548840", checksChannelId: null, reapplyDays: 1, logChannelId: null, staffRoleIds: [], questions: [...LEMONADE_MOD_DEFAULT_QUESTIONS] });
  });
});

// --- The handler, with fake interactions ---------------------------------------------

/** What the status post sync sent to each channel. */
const sent = new Map();
const channelOf = (id) => ({
  id,
  guildId: GUILD,
  type: ChannelType.GuildText,
  // The bot can't embed links in the welcome channel (…003).
  permissionsFor: () => ({ has: (bit) => id !== "200000000000000003" || bit !== PermissionFlagsBits.EmbedLinks }),
  send: async (payload) => {
    sent.set(id, [...(sent.get(id) ?? []), payload]);
    return { id: `7000000000000000${String(sent.get(id).length).padStart(2, "0")}`, delete: async () => undefined };
  },
  messages: { fetch: async () => ({ first: () => undefined }), edit: async () => undefined, delete: async () => undefined },
});
const channels = new Map(["200000000000000001", "200000000000000002", "200000000000000003", "200000000000000004", "200000000000000005"].map((id) => [id, channelOf(id)]));
const guild = {
  id: GUILD,
  channels: { cache: channels },
  members: { me: { id: "900000000000000009" } },
  ownerId: "900000000000000001",
  roles: {
    cache: new Map(
      [
        [GUILD, 0n],
        ["400000000000000001", 0n],
        ["400000000000000002", 0n],
        ["400000000000000003", 0n],
        // A moderator role, and one above the member's highest.
        ["400000000000000008", PermissionFlagsBits.BanMembers],
        ["400000000000000009", 0n],
      ].map(([id, bits], i) => [id, { id, managed: false, position: id === "400000000000000009" ? 50 : i, permissions: { bitfield: bits } }]),
    ),
  },
};
guild.client = { guilds: { cache: new Map([[GUILD, guild]]) }, channels: { cache: channels } };

/** The channels the status post was posted in since the test started, in order. */
const statusPostsIn = () => [...sent.entries()].flatMap(([id, payloads]) => payloads.map(() => id));

function fakeInteraction(kind, input) {
  const calls = { reply: [], editReply: [], followUp: [], showModal: [] };
  const interaction = {
    commandName: "config",
    customId: input.customId ?? "",
    guildId: input.guildId ?? GUILD,
    guild,
    deferred: false,
    replied: false,
    fields: input.fields,
    memberPermissions: { has: (perm) => perm === PermissionFlagsBits.ManageGuild && input.manageGuild !== false },
    member: { id: "900000000000000002", permissions: { has: (perm) => perm === PermissionFlagsBits.ManageRoles && input.manageRoles !== false }, roles: { highest: { position: 20 } } },
    isChatInputCommand: () => kind === "command",
    isButton: () => kind === "button",
    isModalSubmit: () => kind === "modal",
    inCachedGuild: () => true,
    reply: async (payload) => {
      interaction.replied = true;
      calls.reply.push(payload);
    },
    deferUpdate: async () => {
      interaction.deferred = true;
    },
    editReply: async (payload) => void calls.editReply.push(payload),
    followUp: async (payload) => void calls.followUp.push(payload),
    showModal: async (payload) => void calls.showModal.push(payload),
  };
  return { interaction, calls };
}

const uploadFields = (name) => ({ getUploadedFiles: () => new Collection([["a", { name, size: 500, url: `https://cdn.example/${name}` }]]) });

describe("/config handler", () => {
  let store;
  let saved;
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    store = memoryStore();
    await store.putSettings({ ...settings });
    saved = [];
    sent.clear();
    const put = store.putSettings;
    store.putSettings = async (input) => {
      saved.push(input);
      return put(input);
    };
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("opens the panel privately for Manage Server", async () => {
    const { interaction, calls } = fakeInteraction("command", {});
    assert.equal(await handleConfigInteraction(interaction), true);
    assert.ok(JSON.stringify(calls.reply[0]).includes("lmod:cfg-edit:applications"));
  });

  it("refuses anyone without Manage Server on every button and form, saving nothing", async () => {
    for (const [kind, customId] of [["command", ""], ["button", "lmod:cfg-close"], ["button", "lmod:cfg-export"], ["modal", "lmod:cfg-save:requirements"]]) {
      const { interaction, calls } = fakeInteraction(kind, { customId, manageGuild: false, fields: { getTextInputValue: () => "1" } });
      await handleConfigInteraction(interaction);
      assert.ok(JSON.stringify([...calls.reply, ...calls.followUp]).includes("You need the Manage Server permission"), customId);
      assert.equal(calls.showModal.length, 0);
    }
    assert.equal(saved.length, 0);
  });

  it("only answers in the set server", async () => {
    const { interaction, calls } = fakeInteraction("button", { customId: "lmod:cfg-export", guildId: "999999999999999999" });
    await handleConfigInteraction(interaction);
    assert.ok(JSON.stringify(calls.reply).includes("I'm not set up for this server."));
  });

  it("closes applications and updates the panel", async () => {
    const { interaction, calls } = fakeInteraction("button", { customId: "lmod:cfg-close" });
    await handleConfigInteraction(interaction);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].open, false);
    assert.equal(store.getSettings().open, false);
    assert.ok(JSON.stringify(calls.editReply[0]).includes("lmod:cfg-open"));
    // The status post says so at once.
    await statusSynced();
    assert.deepEqual(statusPostsIn(), ["200000000000000005"]);
    assert.equal(sent.get("200000000000000005")[0].embeds[0].toJSON().description, "Closed for now.");
  });

  it("only touches the status post when something it shows changed", async () => {
    const getTextInputValue = (id) => ({ messages: "10", days: "1", reapply: "1" })[id] ?? "";
    const requirements = fakeInteraction("modal", { customId: "lmod:cfg-save:requirements", fields: { getTextInputValue } });
    await handleConfigInteraction(requirements.interaction);
    await statusSynced();
    assert.equal(saved.length, 1);
    assert.deepEqual(statusPostsIn(), []);
    const getField = (id) => ({ values: id === "channel" ? ["200000000000000004"] : [] });
    const moved = fakeInteraction("modal", { customId: "lmod:cfg-save:status", fields: { getField, getTextInputValue: () => "" } });
    await handleConfigInteraction(moved.interaction);
    await statusSynced();
    assertMatch(saved[1], { statusChannelId: "200000000000000004", statusClosedMessage: null });
    assert.deepEqual(statusPostsIn(), ["200000000000000004"]);
  });

  it("refuses a status channel that isn't in the server, saving nothing", async () => {
    const getField = (id) => ({ values: id === "channel" ? ["299999999999999999"] : [] });
    const { interaction, calls } = fakeInteraction("modal", { customId: "lmod:cfg-save:status", fields: { getField, getTextInputValue: () => "" } });
    await handleConfigInteraction(interaction);
    assert.ok(JSON.stringify(calls.followUp).includes("Nothing was saved: The status channel isn't a text channel in the set server."));
    // One it can't post in.
    const noEmbeds = fakeInteraction("modal", { customId: "lmod:cfg-save:status", fields: { getField: (id) => ({ values: id === "channel" ? ["200000000000000003"] : [] }), getTextInputValue: () => "" } });
    await handleConfigInteraction(noEmbeds.interaction);
    assert.ok(JSON.stringify(noEmbeds.calls.followUp).includes("Nothing was saved: I need Embed Links in the status channel to post there."));
    await statusSynced();
    assert.equal(saved.length, 0);
    assert.deepEqual(statusPostsIn(), []);
  });

  it("refuses a channel or role that isn't in the server, saving nothing", async () => {
    const getField = (id) => ({ values: id === "log" ? ["299999999999999999"] : [] });
    const { interaction, calls } = fakeInteraction("modal", { customId: "lmod:cfg-save:moderation", fields: { getField, getTextInputValue: () => "" } });
    await handleConfigInteraction(interaction);
    assert.ok(JSON.stringify(calls.followUp).includes("Nothing was saved: The log channel isn't a text channel in the set server."));
    assert.equal(saved.length, 0);
    // Not @everyone either.
    const everyone = fakeInteraction("modal", { customId: "lmod:cfg-save:moderation", fields: { getField: (id) => ({ values: id === "sotw" ? [GUILD] : [] }), getTextInputValue: () => "" } });
    await handleConfigInteraction(everyone.interaction);
    assert.ok(JSON.stringify(everyone.calls.followUp).includes("The SOTW role isn't a role in the set server."));
  });

  it("exports a file that imports back", async () => {
    const exported = fakeInteraction("button", { customId: "lmod:cfg-export" });
    await handleConfigInteraction(exported.interaction);
    const file = exported.calls.reply[0].files[0];
    assert.equal(file.name, "lemonade-moderator-settings.json");

    await store.putSettings({ ...settings, minMessages: 1, open: false });
    saved.length = 0;
    globalThis.fetch = mock.fn(async () => new Response(file.attachment.toString()));
    const imported = fakeInteraction("modal", { customId: "lmod:cfg-import-submit", fields: uploadFields("lemonade-moderator-settings.json") });
    await handleConfigInteraction(imported.interaction);
    assert.deepEqual(saved, [settings]);
    assert.ok(JSON.stringify(imported.calls.followUp).includes("Imported the settings from lemonade-moderator-settings.json."));
  });

  it("refuses an import from another server's ids, saving nothing", async () => {
    const other = exportSettings({ ...settings, checksChannelId: "299999999999999999" }, new Date());
    globalThis.fetch = mock.fn(async () => new Response(other));
    const { interaction, calls } = fakeInteraction("modal", { customId: "lmod:cfg-import-submit", fields: uploadFields("other.json") });
    await handleConfigInteraction(interaction);
    assert.ok(JSON.stringify(calls.followUp).includes("Nothing was saved: The checks channel isn't a text channel in the set server."));
    assert.equal(saved.length, 0);
  });

  it("checks every id again when the saved ones were picked in another server (GUILD_ID changed)", async () => {
    await store.putSettings({ ...settings, guildId: "100000000000000099", checksChannelId: "299999999999999999" });
    saved.length = 0;
    const { interaction, calls } = fakeInteraction("button", { customId: "lmod:cfg-close" });
    await handleConfigInteraction(interaction);
    assert.ok(JSON.stringify(calls.followUp).includes("Nothing was saved: The checks channel isn't a text channel in the set server."));
    assert.equal(saved.length, 0);
  });

  it("only lets someone with Manage Roles pick a QA or SOTW role below theirs, never a moderator role", async () => {
    const pick = async (role, manageRoles = true) => {
      const { interaction, calls } = fakeInteraction("modal", { customId: "lmod:cfg-save:moderation", manageRoles, fields: { getField: (id) => ({ values: id === "sotw" ? [role] : id === "log" ? ["200000000000000004"] : [] }), getTextInputValue: () => "" } });
      await handleConfigInteraction(interaction);
      return JSON.stringify(calls.followUp);
    };
    assert.ok((await pick("400000000000000001", false)).includes("Nothing was saved: You need the Manage Roles permission to pick the SOTW role."));
    assert.ok((await pick("400000000000000008")).includes("The SOTW role can't have moderator permissions"));
    assert.ok((await pick("400000000000000009")).includes("The SOTW role has to be below your highest role."));
    assert.equal(saved.length, 0);
    // The role already set needs nothing, so editing other things still works without Manage Roles.
    assert.equal(await pick("400000000000000003", false), "[]");
    assert.equal(await pick("400000000000000001"), "[]");
    assert.equal(saved.length, 2);
  });

  it("leaves other features' interactions alone", async () => {
    const { interaction } = fakeInteraction("button", { customId: "lmod:case-history:1" });
    assert.equal(await handleConfigInteraction(interaction), false);
    const timeout = fakeInteraction("command", {});
    timeout.interaction.commandName = "timeout";
    assert.equal(await handleConfigInteraction(timeout.interaction), false);
  });
});
