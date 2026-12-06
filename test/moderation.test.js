import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { DiscordAPIError, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { parseDuration, formatDuration, parseSlowmode, parseBanDuration, caseLogPost, caseHistoryPost, casePermission, MODERATION_COMMANDS, auditReason, banMarker, pickPurgeMessages, purgeReply, nicknameBlocker, resetNickReply } from "../src/moderation-text.js";
import { moderationBlocker, describeModerationError, ModerationError, runDueTimers, handleBanRemove, reserveCaseNumber, timerKey } from "../src/moderation.js";

const USER = "500000000000000001";

const apiError = (code, message, status, method) => new DiscordAPIError({ code, message }, code, status, method, "/", {});

describe("Lemonade Moderator durations", () => {
  it("reads 10m, 2h, 1d12h and words, and nothing it doesn't fully understand", () => {
    assert.equal(parseDuration("10m"), 600_000);
    assert.equal(parseDuration("1d12h"), 36 * 3_600_000);
    assert.equal(parseDuration("1 week 2 days"), 9 * 86_400_000);
    for (const bad of ["10", "1h banana", "", "0m", "-5m"]) assert.equal(parseDuration(bad), null, bad);
  });

  it("shows them short", () => {
    assert.equal(formatDuration(36 * 3_600_000), "1d 12h");
    assert.equal(formatDuration((6 * 24 + 20) * 3_600_000), "6d 20h");
    assert.equal(formatDuration(0), "0s");
  });

  it("takes slowmode in seconds up to 6 hours, or off", () => {
    assert.equal(parseSlowmode("off"), 0);
    assert.equal(parseSlowmode("30"), 30);
    assert.equal(parseSlowmode("2m"), 120);
    assert.equal(parseSlowmode("6h"), 21_600);
    assert.equal(parseSlowmode("7h"), null);
    assert.equal(parseSlowmode("21601"), null);
    assert.equal(parseSlowmode("soon"), null);
  });

  it("bans for 1 minute to 365 days, or permanently", () => {
    assert.equal(parseBanDuration("permanent"), null);
    assert.equal(parseBanDuration("Forever"), null);
    assert.equal(parseBanDuration("7d"), 7 * 86_400_000);
    for (const bad of ["30s", "366d", "soon"]) assert.equal(parseBanDuration(bad), "invalid", bad);
  });
});

describe("Lemonade Moderator who can be punished", () => {
  const base = { targetId: "2", moderatorId: "1", botId: "9", ownerId: "8", targetTop: 5, moderatorTop: 10 };
  it("refuses themselves, the bot, the owner and anyone at or above their top role", () => {
    assert.equal(moderationBlocker(base), null);
    assert.match(moderationBlocker({ ...base, targetId: "1" }), /yourself/);
    assert.match(moderationBlocker({ ...base, targetId: "9" }), /myself/);
    assert.match(moderationBlocker({ ...base, targetId: "8" }), /server owner/);
    assert.match(moderationBlocker({ ...base, targetTop: 10 }), /equal to or higher/);
  });

  it("lets the owner punish anyone else, and anyone ban someone who already left", () => {
    assert.equal(moderationBlocker({ ...base, moderatorId: "8", moderatorTop: 0 }), null);
    assert.equal(moderationBlocker({ ...base, targetTop: null }), null);
  });

  it("tells the moderator plainly when it's missing permissions", () => {
    const denied = apiError(RESTJSONErrorCodes.MissingPermissions, "Missing Permissions", 403, "PUT");
    assert.match(describeModerationError(denied), /don't have permission/);
    assert.equal(describeModerationError(new ModerationError("Please give a reason.")), "Please give a reason.");
    assert.match(describeModerationError(new Error("boom")), /Something went wrong/);
  });
});

describe("Lemonade Moderator case posts", () => {
  const record = { number: 7, type: "ban", userId: USER, userTag: "sam", moderatorId: "600000000000000001", punishment: "Ban (7d)", reason: "spam <@&1>", edited: false, createdAt: new Date("2026-11-27T12:00:00Z") };

  it("shows the user, punishment and reason, with buttons that keep the case number, and never pings", () => {
    const json = JSON.stringify(caseLogPost(record));
    assert.ok(json.includes("**Punishment:** Ban (7d)"));
    assert.ok(json.includes("**Moderator:**"));
    assert.ok(json.includes("lmod:case-history:7"));
    assert.ok(json.includes("lmod:case-reason:7"));
    assert.deepEqual(caseLogPost(record).allowedMentions, { parse: [] });
  });

  it("pages someone's earlier cases five at a time and clamps a bad page", () => {
    const previous = Array.from({ length: 7 }, (_, i) => ({ ...record, number: 6 - i, edited: i === 0 }));
    const first = JSON.stringify(caseHistoryPost(record, previous, 0));
    assert.ok(first.includes("Case #6"));
    assert.ok(first.includes("(edited)"));
    assert.ok(!first.includes("Case #1**"));
    assert.ok(first.includes("Page 1 of 2 · 7 total"));
    assert.ok(JSON.stringify(caseHistoryPost(record, previous, 99)).includes("Page 2 of 2"));
    assert.ok(JSON.stringify(caseHistoryPost(record, [], 0)).includes("No previous punishments."));
  });

  it("needs Ban Members for ban cases and Timeout Members for the rest", () => {
    assert.equal(casePermission("ban"), PermissionFlagsBits.BanMembers);
    assert.equal(casePermission("warn"), PermissionFlagsBits.ModerateMembers);
  });

  it("registers its seven commands, each needing a moderation permission by default", () => {
    assert.deepEqual(MODERATION_COMMANDS.map((c) => c.name).sort(), ["ban", "purge", "resetnick", "slowmode", "sotw", "timeout", "warn"]);
    for (const c of MODERATION_COMMANDS) assert.ok(c.default_member_permissions, c.name);
  });

  it("marks its own bans so the timer only lifts those", () => {
    assert.equal(auditReason(3, "mod", "x".repeat(600)).length, 512);
    assert.equal(auditReason(3, "mod", "spam").startsWith(banMarker(3)), true);
  });
});

describe("Lemonade Moderator /purge", () => {
  const DAY = 86_400_000;
  const now = 100 * DAY;
  const msg = (id, over = {}) => ({ id, authorId: over.authorId ?? "a", pinned: over.pinned ?? false, createdTimestamp: now - (over.age ?? 1000) });

  it("takes up to the amount, newest first, skipping pinned messages", () => {
    const messages = [msg("5"), msg("4", { pinned: true }), msg("3"), msg("2"), msg("1")];
    assert.deepEqual(pickPurgeMessages(messages, { amount: 3, userId: null, now }), { ids: ["5", "3", "2"], reachedOld: false });
  });

  it("only takes the given user's messages", () => {
    const messages = [msg("4", { authorId: "b" }), msg("3"), msg("2", { authorId: "b" }), msg("1", { authorId: "b", pinned: true })];
    assert.deepEqual(pickPurgeMessages(messages, { amount: 10, userId: "b", now }), { ids: ["4", "2"], reachedOld: false });
  });

  it("stops at the first message Discord won't bulk delete (14 days old)", () => {
    const messages = [msg("3"), msg("2", { age: 14 * DAY }), msg("1")];
    assert.deepEqual(pickPurgeMessages(messages, { amount: 10, userId: null, now }), { ids: ["3"], reachedOld: true });
  });

  it("says how many it deleted and why it's fewer than asked", () => {
    assert.equal(purgeReply({ deleted: 10, amount: 10, userId: null, reachedOld: false }), "Deleted 10 messages.");
    assert.equal(purgeReply({ deleted: 1, amount: 1, userId: USER, reachedOld: false }), `Deleted 1 message from <@${USER}>.`);
    assert.ok(purgeReply({ deleted: 2, amount: 10, userId: null, reachedOld: true }).includes("last 14 days"));
    assert.match(purgeReply({ deleted: 0, amount: 5, userId: USER, reachedOld: false }), /^Nothing to delete from <@\d+>\. That's all of theirs in the last 500 messages/);
    assert.equal(purgeReply({ deleted: 3, amount: 5, userId: null, reachedOld: false }), "Deleted 3 messages. There weren't more (pinned ones are kept).");
  });
});

describe("Lemonade Moderator /resetnick", () => {
  const base = { targetId: "t", moderatorId: "m", botId: "b", ownerId: "o", targetTop: 3, moderatorTop: 5 };

  it("lets moderators reset members below them, themselves and the bot", () => {
    assert.equal(nicknameBlocker(base), null);
    assert.equal(nicknameBlocker({ ...base, targetId: "m", targetTop: 5 }), null);
    assert.equal(nicknameBlocker({ ...base, targetId: "b", targetTop: 9 }), null);
    assert.equal(nicknameBlocker({ ...base, moderatorId: "o", moderatorTop: 0, targetTop: 9 }), null);
  });

  it("refuses members at or above them, and the server owner's", () => {
    assert.ok(nicknameBlocker({ ...base, targetTop: 5 }).includes("equal to or higher"));
    assert.ok(nicknameBlocker({ ...base, targetId: "o", targetTop: 0 }).includes("server owner"));
  });

  it("says what it changed the nickname to", () => {
    assert.equal(resetNickReply(USER, "**bold**"), `Changed <@${USER}>'s nickname to "Nickname Reset" (was "\\*\\*bold\\*\\*").`);
    assert.equal(resetNickReply(USER, null), `Changed <@${USER}>'s nickname to "Nickname Reset".`);
  });
});

describe("Lemonade Moderator timers", () => {
  let store;
  beforeEach(() => {
    store = memoryStore();
  });

  const due = (over = {}) => ({ type: "unban", guildId: GUILD, userId: USER, roleId: null, caseNumber: 4, runAt: new Date(1000), ...over });
  const timerCount = () => store.dueTimers(new Date(8.64e15)).length;

  function fakeClient(ban, extra = {}) {
    const unban = mock.fn(async () => undefined);
    const removeRole = mock.fn(extra.removeRole ?? (async () => undefined));
    const guild = {
      bans: {
        fetch: async () => {
          if (!ban) throw apiError(RESTJSONErrorCodes.UnknownBan, "Unknown Ban", 404, "GET");
          return ban;
        },
      },
      members: { unban, removeRole },
    };
    return { client: { guilds: { fetch: async () => guild } }, unban, removeRole };
  }

  it("lifts its own temporary ban when it's due, then forgets the timer", async () => {
    await store.putTimer(timerKey("unban", GUILD, USER), due());
    const { client, unban } = fakeClient({ reason: `${banMarker(4)} by mod: spam` });
    await runDueTimers(client, 2000);
    assert.equal(unban.mock.calls[0].arguments[0], USER);
    assert.ok(unban.mock.calls[0].arguments[1].includes("case #4"));
    assert.equal(timerCount(), 0);
  });

  it("leaves a ban someone else gave after unbanning, and waits for ones not due yet", async () => {
    await store.putTimer(timerKey("unban", GUILD, USER), due());
    const { client, unban } = fakeClient({ reason: "banned by hand" });
    await runDueTimers(client, 2000);
    assert.equal(unban.mock.callCount(), 0);
    assert.equal(timerCount(), 0);

    await store.putTimer(timerKey("unban", GUILD, USER), due({ runAt: new Date(5000) }));
    await runDueTimers(client, 2000);
    assert.equal(timerCount(), 1);
  });

  it("runs a timer that came due while it was offline as soon as it checks", async () => {
    await store.putTimer(timerKey("unban", GUILD, USER), due({ runAt: new Date(Date.now() - 7 * 86_400_000) }));
    const { client, unban } = fakeClient({ reason: `${banMarker(4)} by mod: spam` });
    await runDueTimers(client);
    assert.equal(unban.mock.callCount(), 1);
    assert.equal(timerCount(), 0);
  });

  it("takes the SOTW role away when due, and drops the timer if they left", async () => {
    await store.putTimer(timerKey("sotw", GUILD, USER), due({ type: "sotw", roleId: "400000000000000001", caseNumber: null }));
    const left = fakeClient(null, { removeRole: async () => Promise.reject(apiError(RESTJSONErrorCodes.UnknownMember, "Unknown Member", 404, "DELETE")) });
    await runDueTimers(left.client, 2000);
    const args = left.removeRole.mock.calls[0].arguments[0];
    assert.equal(args.user, USER);
    assert.equal(args.role, "400000000000000001");
    assert.equal(timerCount(), 0);
  });

  it("keeps a timer to try again when Discord fails for another reason", async () => {
    await store.putTimer(timerKey("sotw", GUILD, USER), due({ type: "sotw", roleId: "400000000000000001", caseNumber: null }));
    const { client } = fakeClient(null, { removeRole: async () => Promise.reject(new Error("network")) });
    await runDueTimers(client, 2000);
    assert.equal(timerCount(), 1);
  });

  it("drops a temporary ban's unban when someone unbans them by hand", async () => {
    await store.putTimer(timerKey("unban", GUILD, USER), due({ runAt: new Date(Date.now() + 86_400_000) }));
    await handleBanRemove(GUILD, USER);
    assert.equal(timerCount(), 0);
  });

  it("numbers cases one after another and never reuses one, even if the counter was lost", async () => {
    assert.equal(await reserveCaseNumber(GUILD), 1);
    assert.equal(await reserveCaseNumber(GUILD), 2);
    // The counter lost, with case #12 saved: the next is 13.
    await store.setCaseCounter(GUILD, 0);
    await store.createCase({ guildId: GUILD, number: 12, type: "warn", userId: USER, userTag: "sam", moderatorId: "600000000000000001", punishment: "Warn", reason: "spam" });
    assert.equal(await reserveCaseNumber(GUILD), 13);
  });

  it("gives every case its own number when several are reserved at once", async () => {
    const numbers = await Promise.all(Array.from({ length: 20 }, () => reserveCaseNumber(GUILD)));
    assert.deepEqual([...numbers].sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
  });
});
