import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import { assertMatch } from "./helpers.js";
import { lemonadeModSettingsSchema } from "../src/schema.js";
import { LEMONADE_MOD_DEFAULT_QUESTIONS } from "../src/constants.js";
import { evaluateChecks } from "../src/checks.js";
import { applyBlocker, isLemonadeModStaff } from "../src/flow.js";
import { answerFields, answersFile, checksPost, formPost } from "../src/messages.js";
import { checkSettingsIds } from "../src/settings.js";

const now = new Date("2026-11-27T12:00:00Z");
const daysAgo = (n) => new Date(now.getTime() - n * 86_400_000);
const base = { inServer: true, messages: 200, joinedAt: daysAgo(30), minMessages: 150, minDays: 14, now };

describe("Lemonade Moderator auto-checks", () => {
  it("passes someone with 150+ messages in the server and 2+ weeks in", () => {
    assertMatch(evaluateChecks(base), { passed: true, failures: [] });
    assert.equal(evaluateChecks({ ...base, messages: 150, joinedAt: daysAgo(14) }).passed, true);
  });

  it("says each reason it failed", () => {
    const result = evaluateChecks({ ...base, messages: 149, joinedAt: daysAgo(13) });
    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ["Only 149 messages (needs 150+).", "In the server for 13 days (needs 14+)."]);
  });

  it("fails when it couldn't search or they aren't in the server, never passing by accident", () => {
    assert.equal(evaluateChecks({ ...base, messages: null }).passed, false);
    assert.ok(evaluateChecks({ ...base, inServer: false, joinedAt: null }).failures.includes("Not in the server."));
  });
});

describe("Lemonade Moderator check post", () => {
  it("shows why it failed to staff and takes the buttons away once decided", () => {
    const checks = evaluateChecks({ ...base, messages: 10 });
    const post = checksPost({ appId: "a1", userId: "500000000000000001", userName: "sam", checks, minMessages: 150, minDays: 14 });
    const json = JSON.stringify(post);
    assert.ok(json.includes("Only 10 messages"));
    assert.ok(json.includes("lmod:cok:a1"));
    const decided = checksPost({ appId: "a1", userId: "500000000000000001", userName: "sam", checks, minMessages: 150, minDays: 14, decision: { label: "Denied by", by: "1", good: false } });
    assert.deepEqual(decided.components, []);
  });

  it("fits ten long answers in one embed under Discord's 6000, with the full answers in a file", () => {
    const qa = Array.from({ length: 10 }, (_, i) => ({ question: `${"Q".repeat(290)} ${i}`, answer: "a".repeat(1000) }));
    const post = formPost({ appId: "a1", userId: "500000000000000001", userName: "sam", qa, checks: evaluateChecks({ ...base, messages: 1 }), decision: { label: "Accepted by", by: "1", good: true } });
    const embed = post.embeds[0].toJSON();
    const total = (embed.title ?? "").length + (embed.description ?? "").length + (embed.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
    assert.ok(total <= 6000, `total ${total}`);
    assert.equal(answersFile(qa).length, 1);
    // Short answers aren't cut, and need no file.
    const short = [{ question: "Roblox Username:", answer: "sam" }];
    assert.deepEqual(answerFields(short), [{ name: "1. Roblox Username:", value: "sam" }]);
    assert.deepEqual(answersFile(short), []);
  });
});

describe("Lemonade Moderator apply rules", () => {
  const app = (status, decidedAt = daysAgo(1)) => ({ status, decidedAt, updatedAt: decidedAt ?? now });

  it("lets a first-timer apply, but not twice at once or while in QA", () => {
    assert.equal(applyBlocker({ latest: null, hasRole: false, reapplyDays: 30, now }), null);
    for (const status of ["checks", "form", "form_review"]) assert.match(applyBlocker({ latest: app(status), hasRole: false, reapplyDays: 30, now }), /in progress/);
    assert.match(applyBlocker({ latest: app("accepted"), hasRole: true, reapplyDays: 30, now }), /already in Lemonade QA/);
    // Removed for being inactive: the role's gone, so they can apply again.
    assert.equal(applyBlocker({ latest: app("accepted"), hasRole: false, reapplyDays: 30, now }), null);
  });

  it("makes a denied person wait the reapply days", () => {
    assert.match(applyBlocker({ latest: app("denied", daysAgo(10)), hasRole: false, reapplyDays: 30, now }), /apply again <t:\d+:R>/);
    assert.equal(applyBlocker({ latest: app("denied", daysAgo(31)), hasRole: false, reapplyDays: 30, now }), null);
    assert.equal(applyBlocker({ latest: app("denied", daysAgo(0)), hasRole: false, reapplyDays: 0, now }), null);
    assert.equal(applyBlocker({ latest: app("cancelled"), hasRole: false, reapplyDays: 30, now }), null);
  });

  it("only lets staff roles or Manage Server press the staff buttons", () => {
    const member = (perms, roles) => ({ permissions: { has: (p) => perms.includes(p) }, roles: { cache: new Map(roles.map((r) => [r, {}])) } });
    assert.equal(isLemonadeModStaff(member([], []), ["900000000000000001"]), false);
    assert.equal(isLemonadeModStaff(member([], ["900000000000000001"]), ["900000000000000001"]), true);
    assert.equal(isLemonadeModStaff(member([PermissionFlagsBits.ManageGuild], []), []), true);
  });
});

describe("Lemonade Moderator settings on the server", () => {
  const valid = {
    open: true,
    guildId: "100000000000000001",
    checksChannelId: "200000000000000002",
    formChannelId: "200000000000000003",
    roleId: "400000000000000001",
    welcomeChannelId: "200000000000000004",
    staffRoleIds: ["400000000000000002"],
    minMessages: 150,
    minDays: 14,
    reapplyDays: 30,
    questions: [...LEMONADE_MOD_DEFAULT_QUESTIONS],
    introMessage: "  ",
    denyMessage: null,
    acceptMessage: null,
    welcomeMessage: "Welcome {user}",
    logChannelId: "200000000000000004",
    sotwRoleId: "400000000000000002",
  };

  it("refuses bad input and treats empty messages as the default", () => {
    for (const bad of [{ guildId: "abc" }, { minMessages: -1 }, { questions: [] }, { questions: Array(11).fill("q") }, { denyMessage: "x".repeat(2001) }, { staffRoleIds: ["nope"] }, { open: "yes" }, { logChannelId: "abc" }, { sotwRoleId: 5 }, { statusChannelId: "abc" }, { statusOpenMessage: "x".repeat(2001) }, { statusClosedMessage: 5 }]) {
      assert.equal(lemonadeModSettingsSchema.safeParse({ ...valid, ...bad }).success, false, JSON.stringify(bad));
    }
    assert.equal(lemonadeModSettingsSchema.parse(valid).introMessage, null);
    // The status post came later: an older file without it means off and the default text.
    assertMatch(lemonadeModSettingsSchema.parse(valid), { statusChannelId: null, statusOpenMessage: null, statusClosedMessage: null });
    assertMatch(lemonadeModSettingsSchema.parse({ ...valid, statusChannelId: "200000000000000001", statusOpenMessage: " Open! " }), { statusChannelId: "200000000000000001", statusOpenMessage: "Open!" });
  });

  const guild = {
    channels: new Map([
      ["200000000000000001", { type: ChannelType.GuildText }],
      ["200000000000000002", { type: ChannelType.GuildText }],
      ["200000000000000003", { type: ChannelType.GuildText }],
      ["200000000000000004", { type: ChannelType.GuildText }],
      ["300000000000000001", { type: ChannelType.GuildCategory }],
    ]),
    roles: new Set(["400000000000000001", "400000000000000002"]),
  };
  const empty = { guildId: null, checksChannelId: null, formChannelId: null, roleId: null, welcomeChannelId: null, logChannelId: null, sotwRoleId: null, statusChannelId: null, staffRoleIds: [] };

  it("only takes channels and roles from the set server, of the right kind", () => {
    const input = lemonadeModSettingsSchema.parse(valid);
    assert.equal(checkSettingsIds(input, empty, guild), null);
    assert.match(checkSettingsIds({ ...input, checksChannelId: "999999999999999999" }, empty, guild), /checks channel isn't a text channel/);
    assert.match(checkSettingsIds({ ...input, staffRoleIds: ["999999999999999999"] }, empty, guild), /staff role/);
    assert.match(checkSettingsIds({ ...input, logChannelId: "300000000000000001" }, empty, guild), /log channel isn't a text channel/);
    assert.equal(checkSettingsIds({ ...input, sotwRoleId: "999999999999999999" }, empty, guild), "The SOTW role isn't a role in the set server.");
    assert.equal(checkSettingsIds({ ...input, statusChannelId: "300000000000000001" }, empty, guild), "The status channel isn't a text channel in the set server.");
    assert.equal(checkSettingsIds({ ...input, statusChannelId: "200000000000000001" }, empty, guild), null);
    // Short names stay in capitals ("QA", not "qa").
    assert.equal(checkSettingsIds({ ...input, roleId: "999999999999999999" }, empty, guild), "The QA role isn't a role in the set server.");
  });

  it("lets the server be set before the bot is added, but no new channels until it is", () => {
    const input = lemonadeModSettingsSchema.parse(valid);
    const onlyServer = { ...input, checksChannelId: null, formChannelId: null, roleId: null, welcomeChannelId: null, logChannelId: null, sotwRoleId: null, statusChannelId: null, staffRoleIds: [] };
    assert.equal(checkSettingsIds(onlyServer, empty, null), null);
    assert.match(checkSettingsIds(input, empty, null), /Add the bot to the server first/);
    assert.equal(checkSettingsIds({ ...onlyServer, staffRoleIds: ["400000000000000001"] }, empty, null), "Add the bot to the server first, then pick the staff roles.");
    // Already saved for this server: kept while the bot is away.
    assert.equal(checkSettingsIds(input, { ...input }, null), null);
    // A saved channel deleted since doesn't block saving something else.
    const stale = { ...input, logChannelId: "299999999999999999" };
    assert.equal(checkSettingsIds({ ...stale, minMessages: 10 }, stale, guild), null);
  });
});
