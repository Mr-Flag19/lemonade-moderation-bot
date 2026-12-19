import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { GUILD } from "./helpers.js";
import { LEMONADE_MOD_QUESTIONS, LEMONADE_MOD_TEXT } from "../src/constants.js";
import { APPLY_CHANNEL_ID, FORM_CHANNEL_ID, LOG_CHANNEL_ID, MANAGEMENT_ROLE_ID, QA_ROLE_ID, SLOWMODE_PURGE_ROLE_ID, getLemonadeModSettings } from "../src/settings.js";
import { registerModerationCommands } from "../src/moderation.js";
import { MODERATION_COMMANDS } from "../src/moderation-text.js";

describe("Lemonade Moderator fixed settings", () => {
  it("are the ones set in code, and only the server comes from GUILD_ID", () => {
    assert.deepEqual(getLemonadeModSettings(), {
      guildId: GUILD,
      applyChannelId: "1583925043749064844",
      applyEmoji: "🍋",
      formChannelId: "1578900664325767238",
      roleId: "1454082075891073034",
      managementRoleId: "1492939643841282148",
      slowmodePurgeRoleId: "1437154633674920026",
      minMessages: 150,
      minDays: 14,
      reapplyDays: 30,
      questions: LEMONADE_MOD_QUESTIONS,
      logChannelId: "1483899753124331710",
    });
    assert.equal(APPLY_CHANNEL_ID, "1583925043749064844");
    assert.equal(FORM_CHANNEL_ID, "1578900664325767238");
    assert.equal(LOG_CHANNEL_ID, "1483899753124331710");
    assert.equal(QA_ROLE_ID, "1454082075891073034");
    assert.equal(MANAGEMENT_ROLE_ID, "1492939643841282148");
    assert.equal(SLOWMODE_PURGE_ROLE_ID, "1437154633674920026");
  });

  it("hands out a copy of the questions, so nothing can change the fixed ones", () => {
    getLemonadeModSettings().questions.push("extra");
    assert.equal(getLemonadeModSettings().questions.length, 6);
  });

  it("have no welcome message and no self-punishment option", () => {
    assert.deepEqual(Object.keys(LEMONADE_MOD_TEXT), ["intro", "panel", "deny", "accept"]);
    const settings = getLemonadeModSettings();
    for (const key of ["welcomeChannelId", "welcomeMessage", "allowSelfPunish"]) assert.equal(key in settings, false, key);
  });

  it("have no /config: only the moderation commands are registered, which also clears the old one", async () => {
    assert.equal(MODERATION_COMMANDS.some((command) => command.name === "config"), false);
    const set = mock.fn(async () => undefined);
    await registerModerationCommands({ guilds: { cache: new Map([[GUILD, { commands: { set } }]]) } });
    assert.equal(set.mock.callCount(), 1);
    assert.deepEqual(set.mock.calls[0].arguments[0].map((command) => command.name), ["timeout", "ban", "tempban", "warn", "slowmode", "purge"]);
  });
});
