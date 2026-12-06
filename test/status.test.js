import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { ChannelType } from "discord.js";
import { GUILD, assertMatch, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_DEFAULT_TEXT } from "../src/constants.js";
import { withKeyedLock } from "../src/keyed-lock.js";
import { QUIET_MAX_MS, QUIET_MS, handleStatusChannelMessage, handleStatusPostDelete, statusKey, statusPost, stopStatusPost, syncStatusPost } from "../src/status.js";
import { getLemonadeModSettings, invalidateLemonadeModSettings } from "../src/settings.js";

const STATUS = "200000000000000005";
const OTHER = "200000000000000006";

const baseRow = () => ({
  open: true,
  guildId: GUILD,
  checksChannelId: "200000000000000001",
  formChannelId: "200000000000000002",
  roleId: "400000000000000001",
  welcomeChannelId: "200000000000000003",
  statusChannelId: STATUS,
  statusOpenMessage: null,
  statusClosedMessage: null,
});

let store;
/** The status post as saved. */
const row = () => store.getSettings();
/** Changes saved settings straight in the store (as another tab of /config would). */
const change = async (fields) => {
  await store.putSettings(fields);
  invalidateLemonadeModSettings();
};
/** Waits for every status post sync queued so far. */
const synced = () => withKeyedLock("lemonade-mod-status", async () => undefined);

let nextId = 700000000000000001n;

/** A text channel whose messages are kept in order, newest last. */
function fakeChannel(id, guildId = GUILD) {
  const messages = [];
  const textOf = (payload) => payload.embeds?.[0]?.toJSON().description ?? "";
  const channel = {
    id,
    guildId,
    type: ChannelType.GuildText,
    messages: {
      list: messages,
      fetch: mock.fn(async () => ({ first: () => messages.at(-1) })),
      edit: mock.fn(async (messageId, payload) => {
        const found = messages.find((m) => m.id === messageId);
        if (!found) throw new Error("Unknown Message");
        found.text = textOf(payload);
      }),
      delete: mock.fn(async (messageId) => {
        const i = messages.findIndex((m) => m.id === messageId);
        if (i < 0) throw new Error("Unknown Message");
        messages.splice(i, 1);
      }),
    },
    send: mock.fn(async (payload) => {
      const sent = { id: String(nextId++), text: textOf(payload), bot: true };
      messages.push(sent);
      return { id: sent.id, delete: async () => void channel.messages.delete(sent.id) };
    }),
    /** Someone else writes in the channel. */
    say(bot = false) {
      const m = { id: String(nextId++), text: "hi", bot };
      messages.push(m);
      return m;
    },
  };
  return channel;
}

function fakeClient(channels) {
  const cache = new Map(channels.map((c) => [c.id, c]));
  const guilds = new Map([...new Set(channels.map((c) => c.guildId))].map((id) => [id, { id, channels: { cache: new Map(channels.filter((c) => c.guildId === id).map((c) => [c.id, c])) } }]));
  return { guilds: { cache: guilds }, channels: { cache } };
}

const posts = (channel) => channel.messages.list.filter((m) => m.bot && m.text !== "hi");

beforeEach(async () => {
  store = memoryStore();
  await store.putSettings(baseRow());
  invalidateLemonadeModSettings();
});

afterEach(() => {
  stopStatusPost();
  mock.timers.reset();
});

describe("Lemonade Moderator status post text", () => {
  it("says open only while DMs can really apply", async () => {
    const open = await getLemonadeModSettings();
    const description = (settings) => statusPost(settings).embeds[0].toJSON().description;
    assert.equal(description(open), LEMONADE_MOD_DEFAULT_TEXT.statusOpen);
    // Open, but missing the QA role: DMs are told it's closed, so the post says so too.
    assert.equal(description({ ...open, roleId: null }), LEMONADE_MOD_DEFAULT_TEXT.statusClosed);
    assert.equal(description({ ...open, open: false, statusClosedMessage: "Back soon." }), "Back soon.");
  });

  it("only needs a sync when something it shows changes", async () => {
    const s = await getLemonadeModSettings();
    assert.equal(statusKey({ ...s, minMessages: 1, questions: ["?"] }), statusKey(s));
    for (const changed of [{ open: false }, { statusChannelId: OTHER }, { statusOpenMessage: "Apply!" }, { roleId: null }]) assert.notEqual(statusKey({ ...s, ...changed }), statusKey(s), JSON.stringify(changed));
    // The closed text isn't shown while open.
    assert.equal(statusKey({ ...s, statusClosedMessage: "Closed." }), statusKey(s));
  });
});

describe("Lemonade Moderator status post", () => {
  it("posts it, edits it in place when applications close, and moves it down on a bump", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    assert.equal(posts(channel).length, 1);
    assert.equal(posts(channel)[0].text, LEMONADE_MOD_DEFAULT_TEXT.statusOpen);
    const first = posts(channel)[0].id;
    assertMatch(row(), { statusPostId: first, statusPostChannelId: STATUS });

    await change({ open: false });
    await syncStatusPost(client, "update");
    assert.equal(channel.send.mock.callCount(), 1);
    assert.deepEqual(posts(channel), [{ id: first, text: LEMONADE_MOD_DEFAULT_TEXT.statusClosed, bot: true }]);

    channel.say();
    await syncStatusPost(client, "bump");
    assert.deepEqual(channel.messages.list.map((m) => m.text), ["hi", LEMONADE_MOD_DEFAULT_TEXT.statusClosed]);
    assert.equal(row().statusPostId, channel.messages.list.at(-1).id);
  });

  it("posts a new one when the old one was deleted by hand", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    channel.messages.list.length = 0;
    await syncStatusPost(client, "update");
    assert.equal(posts(channel).length, 1);
    assert.equal(row().statusPostId, posts(channel)[0].id);
  });

  it("moves to a new channel and deletes the old post; clearing the channel deletes it", async () => {
    const status = fakeChannel(STATUS);
    const other = fakeChannel(OTHER);
    const client = fakeClient([status, other]);
    await syncStatusPost(client, "update");
    await change({ statusChannelId: OTHER });
    await syncStatusPost(client, "update");
    assert.equal(posts(status).length, 0);
    assert.equal(posts(other).length, 1);
    await change({ statusChannelId: null });
    await syncStatusPost(client, "update");
    assert.equal(posts(other).length, 0);
    assertMatch(row(), { statusPostId: null, statusPostChannelId: null });
  });

  it("deletes the old server's post when the server changes, before it leaves", async () => {
    const old = fakeChannel(STATUS);
    const next = fakeChannel(OTHER, "100000000000000002");
    const client = fakeClient([old, next]);
    await syncStatusPost(client, "update");
    // GUILD_ID changed between runs.
    process.env.GUILD_ID = "100000000000000002";
    try {
      await syncStatusPost(client, "update");
      assert.equal(posts(old).length, 0);
      // The status channel is still the old server's: nothing in the new one until it's picked there.
      assert.equal(row().statusPostId, null);
      await change({ statusChannelId: OTHER });
      await syncStatusPost(client, "update");
      assert.equal(posts(next).length, 1);
    } finally {
      process.env.GUILD_ID = GUILD;
    }
  });

  it("posts it again at once when it's deleted by hand, not for other deletes", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    const said = channel.say();
    await channel.messages.delete(said.id);
    handleStatusPostDelete(client, { id: said.id });
    await syncStatusPost(client, "update");
    assert.equal(channel.send.mock.callCount(), 1);
    const first = row().statusPostId;
    await channel.messages.delete(first);
    handleStatusPostDelete(client, { id: first });
    // Runs after the sync it queued.
    await syncStatusPost(client, "update");
    assert.equal(channel.send.mock.callCount(), 2);
    assert.equal(posts(channel).length, 1);
  });

  it("leaves things alone when the channel is gone or it can't post", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    const saved = row().statusPostId;
    await change({ statusChannelId: "299999999999999999" });
    await syncStatusPost(client, "update");
    assert.equal(row().statusPostId, saved);
    await change({ statusChannelId: STATUS });
    channel.send.mock.mockImplementationOnce(async () => {
      throw new Error("Missing Permissions");
    });
    await syncStatusPost(client, "bump");
    assert.equal(row().statusPostId, saved);
    assert.equal(posts(channel).length, 1);
  });

  it("keeps one post when two copies of the bot move it at once", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    const first = row().statusPostId;
    // The other copy posts and saves its post after this one read the saved post (it deletes the first one itself).
    let theirs = "";
    const claim = store.claimStatusPost;
    store.claimStatusPost = async (previous, next) => {
      store.claimStatusPost = claim;
      const copy = channel.say(true);
      copy.text = LEMONADE_MOD_DEFAULT_TEXT.statusOpen;
      theirs = copy.id;
      assert.equal(await claim(first, { id: theirs, channelId: STATUS }), true);
      return claim(previous, next);
    };
    await syncStatusPost(client, "bump");
    // This copy's post is gone and theirs is the saved one.
    assert.deepEqual(posts(channel).map((m) => m.id), [first, theirs]);
    assert.equal(row().statusPostId, theirs);
  });

  it("on startup moves it down only if something was posted while it was off", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "startup");
    const first = row().statusPostId;
    await syncStatusPost(client, "startup");
    assert.equal(channel.send.mock.callCount(), 1);
    assert.equal(row().statusPostId, first);
    channel.say();
    await syncStatusPost(client, "startup");
    assert.equal(channel.send.mock.callCount(), 2);
    assert.equal(channel.messages.list.at(-1).id, row().statusPostId);
  });

  it("keeps the saved post across a restart (it's in the data file)", async () => {
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await syncStatusPost(client, "update");
    assertMatch(store.getStatusPost(), { id: row().statusPostId, channelId: STATUS });
  });
});

describe("Lemonade Moderator status channel messages", () => {
  const message = (channelId, bot = false) => ({ guildId: GUILD, channelId, author: { bot } });
  /** Moves the fake clock on, then waits for any sync that set off. */
  const advance = async (ms) => {
    mock.timers.tick(ms);
    await synced();
  };

  it("moves it down once after a burst, and ignores bots and other channels", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    await handleStatusChannelMessage(client, message(OTHER));
    await handleStatusChannelMessage(client, message(STATUS, true));
    await advance(QUIET_MS * 2);
    assert.equal(channel.send.mock.callCount(), 0);
    for (let i = 0; i < 3; i++) {
      await handleStatusChannelMessage(client, message(STATUS));
      await advance(500);
    }
    assert.equal(channel.send.mock.callCount(), 0);
    await advance(QUIET_MS);
    assert.equal(channel.send.mock.callCount(), 1);
  });

  it("still moves it down in a channel that never goes quiet", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const channel = fakeChannel(STATUS);
    const client = fakeClient([channel]);
    for (let t = 0; t <= QUIET_MAX_MS; t += 1_000) {
      await handleStatusChannelMessage(client, message(STATUS));
      await advance(1_000);
    }
    assert.equal(channel.send.mock.callCount(), 1);
  });
});
