import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { DiscordAPIError, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { LOG_CHANNEL_ID, SLOWMODE_PURGE_ROLE_ID } from "../src/settings.js";
import { parseDuration, formatDuration, parseSlowmode, parseBanDuration, caseLogPost, caseHistoryPost, casePermission, MODERATION_COMMANDS, auditReason, banMarker, pickPurgeMessages, punishmentDm, purgeReply } from "../src/moderation-text.js";
import { moderationBlocker, describeModerationError, ModerationError, handleModerationInteraction, runDueTimers, handleBanRemove, reserveCaseNumber, timerKey } from "../src/moderation.js";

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
    // Yourself is refused whatever your role, and nothing can turn that off.
    assert.match(moderationBlocker({ ...base, targetId: "1", targetTop: 0, moderatorTop: 99 }), /yourself/);
    assert.match(moderationBlocker({ ...base, targetId: "1", allowSelf: true }), /yourself/);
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
  const record = { number: 7, type: "ban", userId: USER, userTag: "sam", moderatorId: "600000000000000001", moderatorName: "alex_mod", punishment: "Ban (7d)", reason: "spam <@&1>", edited: false, createdAt: new Date("2026-11-27T12:00:00Z") };

  it("shows the user, punishment and reason, with buttons that keep the case number, and never pings", () => {
    const json = JSON.stringify(caseLogPost(record));
    assert.ok(json.includes("**Punishment:** Ban (7d)"));
    assert.ok(!json.includes("**Moderator:**"));
    const embed = caseLogPost(record).embeds[0].toJSON();
    assert.equal(embed.footer.text, "Case #7 · alex_mod");
    assert.equal(embed.timestamp, undefined);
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

  it("registers its six commands: four need a moderation permission by default, /slowmode and /purge check their role in code instead", () => {
    assert.deepEqual(MODERATION_COMMANDS.map((c) => c.name).sort(), ["ban", "purge", "slowmode", "tempban", "timeout", "warn"]);
    for (const c of MODERATION_COMMANDS) assert.equal(Boolean(c.default_member_permissions), !["slowmode", "purge"].includes(c.name), c.name);
  });

  it("marks its own bans so the timer only lifts those", () => {
    assert.equal(auditReason(3, "mod", "x".repeat(600)).length, 512);
    assert.equal(auditReason(3, "mod", "spam").startsWith(banMarker(3)), true);
  });
});

describe("Lemonade Moderator Reason change", () => {
  async function changeReason(fetchUser) {
    const store = memoryStore();
    // Saved before the moderator's username was kept.
    await store.createCase({ guildId: GUILD, number: 1, type: "warn", userId: USER, userTag: "sam", moderatorId: "600000000000000001", punishment: "Warn", reason: "spam" });
    const edit = mock.fn(async () => undefined);
    await handleModerationInteraction({
      customId: "lmod:case-reason-submit:1",
      guildId: GUILD,
      user: { id: "600000000000000002", username: "other_mod" },
      client: { users: { fetch: fetchUser } },
      memberPermissions: { has: () => true },
      fields: { getTextInputValue: () => "flooding" },
      message: { edit },
      isChatInputCommand: () => false,
      isButton: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      inCachedGuild: () => true,
      deferReply: async () => undefined,
      editReply: async () => undefined,
    });
    return edit.mock.calls[0].arguments[0].embeds[0].toJSON().footer.text;
  }

  it("keeps the moderator who punished in the footer of an older case, not whoever edits it", async () => {
    assert.equal(await changeReason(async (id) => ({ id, username: "alex_mod" })), "Case #1 · alex_mod");
  });

  it("shows their ID when their username can't be looked up", async () => {
    assert.equal(await changeReason(async () => Promise.reject(new Error("unknown user"))), "Case #1 · 600000000000000001");
  });
});

/** Runs /warn, /timeout or /ban with fakes: the reply, and what happened in what order. */
async function punish(commandName, { options = {}, targetId = USER, dmFails = false, banFails = false } = {}) {
  memoryStore();
  const events = [];
  const logPosts = [];
  let dm;
  let reply;
  let banOptions;
  const user = {
    id: targetId,
    tag: "sam",
    bot: false,
    displayAvatarURL: () => "https://cdn.discordapp.com/avatars/sam.png",
    send: async (payload) => {
      if (dmFails) throw new Error("Cannot send messages to this user");
      dm = payload.embeds[0].toJSON();
      events.push("dm");
      return { delete: async () => void events.push("dm deleted") };
    },
  };
  const member = { id: targetId, moderatable: true, bannable: true, roles: { highest: { position: 5 } }, timeout: async () => void events.push("timeout") };
  const guild = {
    id: GUILD,
    name: "Lemonade",
    ownerId: "900000000000000001",
    // The case log: whatever channel is asked for, as discord.js does.
    channels: {
      fetch: async (id) => ({ id, isTextBased: () => true, send: async (payload) => (logPosts.push({ id, payload }), { id: "800000000000000001" }) }),
    },
    bans: {
      fetch: async () => {
        throw apiError(RESTJSONErrorCodes.UnknownBan, "Unknown Ban", 404, "GET");
      },
    },
    members: {
      fetch: async () => member,
      ban: async (id, input) => {
        if (banFails) throw new Error("no");
        banOptions = input;
        events.push("ban");
      },
    },
  };
  const values = { reason: "spam", ...options };
  await handleModerationInteraction({
    commandName,
    guildId: GUILD,
    guild,
    user: { id: "600000000000000001", username: "alex_mod", tag: "alex_mod" },
    member: { id: "600000000000000001", roles: { highest: { position: 10 } } },
    client: { user: { id: "900000000000000009" } },
    options: { getUser: () => user, getString: (name) => values[name] },
    isChatInputCommand: () => true,
    inCachedGuild: () => true,
    deferReply: async () => undefined,
    editReply: async (payload) => void (reply = payload.content),
  });
  return { reply, dm, events, banOptions, logPosts };
}

describe("Lemonade Moderator punishment DMs", () => {
  const avatarURL = "https://cdn.discordapp.com/avatars/sam.png";
  const dmOf = (input) => punishmentDm({ server: "Lemonade", avatarURL, reason: "spam", number: 7, moderatorName: "alex_mod", ...input }).embeds[0].toJSON();

  it("shows the server, their avatar, the reason, case number and moderator", () => {
    const warn = dmOf({ type: "warn" });
    assert.equal(warn.title, "You've been warned in Lemonade");
    assert.equal(warn.thumbnail.url, avatarURL);
    assert.equal(warn.description, "**Reason:** spam\n\nFurther rule breaks may lead to a timeout or ban.");
    assert.equal(warn.footer.text, "Case #7 · alex_mod");
  });

  it("says when a timeout or temporary ban ends", () => {
    const endsAt = new Date("2026-12-10T00:00:00Z");
    const timeout = dmOf({ type: "timeout", length: "2h", endsAt });
    assert.equal(timeout.title, "You've been timed out in Lemonade for 2h");
    assert.equal(timeout.description, `**Reason:** spam\n\n**Ends:** <t:${endsAt.getTime() / 1000}:R>`);
    assert.equal(dmOf({ type: "ban", length: "7d", endsAt }).title, "You've been banned from Lemonade for 7d");
    const permanent = dmOf({ type: "ban" });
    assert.equal(permanent.title, "You've been permanently banned from Lemonade");
    assert.equal(permanent.description, "**Reason:** spam");
  });

  it("is sent for a warn, a timeout and a ban (before the ban)", async () => {
    assert.deepEqual((await punish("warn")).events, ["dm"]);
    assert.deepEqual((await punish("timeout", { options: { duration: "10m" } })).events, ["timeout", "dm"]);
    const ban = await punish("ban");
    assert.deepEqual(ban.events, ["dm", "ban"]);
    assert.equal(ban.dm.title, "You've been permanently banned from Lemonade");
    const temporary = await punish("tempban", { options: { duration: "7d" } });
    assert.match(temporary.dm.description, /\*\*Ends:\*\* <t:\d+:R>/);
    assert.equal(temporary.dm.thumbnail.url, "https://cdn.discordapp.com/avatars/sam.png");
  });

  it("still punishes when the DM can't be sent, and tells the moderator", async () => {
    const { reply, events } = await punish("tempban", { options: { duration: "7d" }, dmFails: true });
    assert.deepEqual(events, ["ban"]);
    assert.ok(reply.includes("I couldn't DM them"));
  });

  it("takes the ban DM back when the ban fails", async () => {
    const { events } = await punish("tempban", { options: { duration: "7d" }, banFails: true });
    assert.deepEqual(events, ["dm", "dm deleted"]);
  });
});

describe("Lemonade Moderator /ban and /tempban", () => {
  it("only deletes messages (the past 7 days) when delete_messages is Yes", async () => {
    for (const [command, options] of [["ban", {}], ["tempban", { duration: "7d" }]]) {
      const yes = await punish(command, { options: { ...options, delete_messages: "yes" } });
      assert.equal(yes.banOptions.deleteMessageSeconds, 604_800);
      assert.ok(yes.reply.includes("past 7 days were deleted"));
      for (const delete_messages of ["no", undefined]) {
        const no = await punish(command, { options: { ...options, delete_messages } });
        assert.equal(no.banOptions.deleteMessageSeconds, 0);
        assert.ok(!no.reply.includes("were deleted"));
      }
    }
  });

  it("offers Yes and No, optionally, after the required options", () => {
    for (const name of ["ban", "tempban"]) {
      const { options } = MODERATION_COMMANDS.find((c) => c.name === name);
      const last = options.at(-1);
      assert.equal(last.name, "delete_messages");
      assert.equal(Boolean(last.required), false);
      assert.deepEqual(last.choices.map((c) => c.name), ["Yes", "No"]);
      assert.equal(options.some((o) => o.name === "duration"), name === "tempban");
    }
  });

  it("sends /tempban users to /ban for a permanent ban", async () => {
    const { reply, events } = await punish("tempban", { options: { duration: "permanent" } });
    assert.deepEqual(events, []);
    assert.ok(reply.includes("use /ban"));
  });
});

describe("Lemonade Moderator self-punishment", () => {
  const self = "600000000000000001";

  it("is always refused, for every punishment", async () => {
    for (const [command, options] of [["warn", {}], ["timeout", { duration: "1m" }], ["ban", {}], ["tempban", { duration: "1m" }]]) {
      const { reply, events } = await punish(command, { targetId: self, options });
      assert.deepEqual(events, [], command);
      assert.ok(reply.includes("You can't punish yourself."), command);
    }
  });
});

describe("Lemonade Moderator case log channel", () => {
  it("posts every case in the fixed log channel", async () => {
    const { logPosts, reply } = await punish("warn");
    assert.equal(logPosts.length, 1);
    assert.equal(logPosts[0].id, LOG_CHANNEL_ID);
    assert.ok(!reply.includes("⚠️"), reply);
  });
});

/** Runs /slowmode or /purge as someone with these roles: the reply, and what it did to the channel. */
async function channelCommand(commandName, { roles = [], channel = {}, values = {} } = {}) {
  memoryStore();
  let reply;
  await handleModerationInteraction({
    commandName,
    guildId: GUILD,
    guild: {},
    channel,
    user: { id: "600000000000000001", username: "alex_mod", tag: "alex_mod" },
    member: { id: "600000000000000001", roles: { cache: new Map(roles.map((id) => [id, {}])) } },
    options: { getString: () => values.time ?? "5m", getInteger: () => values.amount ?? 5, getUser: () => null },
    isChatInputCommand: () => true,
    inCachedGuild: () => true,
    deferReply: async () => undefined,
    editReply: async (payload) => void (reply = payload.content),
  });
  return reply;
}

describe("Lemonade Moderator /slowmode and /purge role", () => {
  it("/slowmode and /purge refuse anyone without the role, even with every permission, and touch nothing", async () => {
    const setRateLimitPerUser = mock.fn(async () => undefined);
    const bulkDelete = mock.fn(async () => undefined);
    const channel = { setRateLimitPerUser, bulkDelete, messages: { fetch: mock.fn(async () => new Map()) } };
    for (const command of ["slowmode", "purge"]) {
      const reply = await channelCommand(command, { roles: ["1"], channel });
      assert.equal(reply, `You need the <@&${SLOWMODE_PURGE_ROLE_ID}> role to use /${command}.`, command);
    }
    assert.equal(setRateLimitPerUser.mock.callCount(), 0);
    assert.equal(bulkDelete.mock.callCount(), 0);
    assert.equal(channel.messages.fetch.mock.callCount(), 0);
  });

  it("/slowmode works for someone with the role", async () => {
    const setRateLimitPerUser = mock.fn(async () => undefined);
    const reply = await channelCommand("slowmode", { roles: [SLOWMODE_PURGE_ROLE_ID], channel: { setRateLimitPerUser } });
    assert.equal(reply, "Slowmode set to 5m.");
    assert.equal(setRateLimitPerUser.mock.calls[0].arguments[0], 300);
  });

  it("/purge gets past the role check for someone with it", async () => {
    // A channel it can't purge in proves the role check was passed without needing the whole message scan.
    const reply = await channelCommand("purge", { roles: [SLOWMODE_PURGE_ROLE_ID], channel: {} });
    assert.equal(reply, "Messages can't be purged in this channel.");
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

describe("Lemonade Moderator timers", () => {
  let store;
  beforeEach(() => {
    store = memoryStore();
  });

  const due = (over = {}) => ({ type: "unban", guildId: GUILD, userId: USER, caseNumber: 4, runAt: new Date(1000), ...over });
  const timerCount = () => store.dueTimers(new Date(8.64e15)).length;

  function fakeClient(ban, extra = {}) {
    const unban = mock.fn(extra.unban ?? (async () => undefined));
    const guild = {
      bans: {
        fetch: async () => {
          if (!ban) throw apiError(RESTJSONErrorCodes.UnknownBan, "Unknown Ban", 404, "GET");
          return ban;
        },
      },
      members: { unban },
    };
    return { client: { guilds: { fetch: async () => guild } }, unban };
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

  it("drops the timer if the ban is gone by the time it unbans", async () => {
    await store.putTimer(timerKey("unban", GUILD, USER), due());
    const { client } = fakeClient({ reason: `${banMarker(4)} by mod: spam` }, { unban: async () => Promise.reject(apiError(RESTJSONErrorCodes.UnknownBan, "Unknown Ban", 404, "DELETE")) });
    await runDueTimers(client, 2000);
    assert.equal(timerCount(), 0);
  });

  it("keeps a timer to try again when Discord fails for another reason", async () => {
    // Its own key: a failed timer waits 5 minutes, which would hold back a later test's.
    await store.putTimer("unban:retry", due());
    const { client } = fakeClient({ reason: `${banMarker(4)} by mod: spam` }, { unban: async () => Promise.reject(new Error("network")) });
    await runDueTimers(client, 2000);
    assert.equal(timerCount(), 1);
  });

  it("drops a SOTW timer saved by an older version without calling Discord", async () => {
    await store.putTimer("sotw:old", due({ type: "sotw", caseNumber: null }));
    const fetch = mock.fn();
    await runDueTimers({ guilds: { fetch } }, 2000);
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(timerCount(), 0);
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
