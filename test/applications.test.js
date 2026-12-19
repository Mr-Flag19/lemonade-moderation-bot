import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PermissionFlagsBits } from "discord.js";
import { assertMatch } from "./helpers.js";
import { evaluateChecks } from "../src/checks.js";
import { applyBlocker, isLemonadeModManagement } from "../src/flow.js";
import { answerFields, answersFile, formPost } from "../src/messages.js";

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

describe("Lemonade Moderator review post", () => {
  it("shows staff the checks with the answers and takes the buttons away once decided", () => {
    const input = { appId: "a1", userId: "500000000000000001", userName: "sam", qa: [{ question: "Roblox Username:", answer: "sam" }], checks: evaluateChecks({ ...base, messages: 10 }), minMessages: 150, minDays: 14 };
    const json = JSON.stringify(formPost(input));
    assert.ok(json.includes("Auto-checks: failed"));
    assert.ok(json.includes("Messages in the server: 10 (needs 150+)"));
    assert.ok(json.includes("lmod:fok:a1"));
    assert.deepEqual(formPost({ ...input, decision: { label: "Denied by", by: "1", good: false } }).components, []);
  });

  it("fits ten long answers in one embed under Discord's 6000, with the full answers in a file", () => {
    const qa = Array.from({ length: 10 }, (_, i) => ({ question: `${"Q".repeat(290)} ${i}`, answer: "a".repeat(1000) }));
    const post = formPost({ appId: "a1", userId: "500000000000000001", userName: "sam", qa, checks: evaluateChecks({ ...base, messages: 1 }), minMessages: 150, minDays: 14, decision: { label: "Accepted by", by: "1", good: true } });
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
    assert.match(applyBlocker({ latest: app("form"), hasRole: false, reapplyDays: 30, now }), /already started/);
    assert.match(applyBlocker({ latest: app("form_review"), hasRole: false, reapplyDays: 30, now }), /with staff/);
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

  it("only lets the management role or Manage Server press Accept and Deny", () => {
    const member = (perms, roles) => ({ permissions: { has: (p) => perms.includes(p) }, roles: { cache: new Map(roles.map((r) => [r, {}])) } });
    assert.equal(isLemonadeModManagement(member([], []), "900000000000000001"), false);
    assert.equal(isLemonadeModManagement(member([], ["900000000000000002"]), "900000000000000001"), false);
    assert.equal(isLemonadeModManagement(member([], ["900000000000000001"]), "900000000000000001"), true);
    assert.equal(isLemonadeModManagement(member([PermissionFlagsBits.ManageGuild], []), "900000000000000001"), true);
  });
});
