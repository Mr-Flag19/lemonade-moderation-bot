import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { GUILD, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_QUESTIONS, LEMONADE_MOD_TEXT } from "../src/constants.js";
import { NOTICE_MS, ensureApplyPanel, fillText, handleApplyReaction, handleDm, handleInteraction } from "../src/flow.js";
import { APPLY_CHANNEL_ID, APPLY_EMOJI, getLemonadeModSettings } from "../src/settings.js";

const APPLICANT = "500000000000000001";
const PANEL_ID = "700000000000000001";
const DM_ID = "800000000000000001";

let store;

/** A fake client, apply channel, applicant and reaction. `dmFails` closes their DMs; `hasRole` puts them in QA already. */
function setup({ dmFails = false, hasRole = false, partialUser = false } = {}) {
  const dmSend = mock.fn(async () => {
    if (dmFails) throw new Error("Cannot send messages to this user");
    return {};
  });
  const notice = { delete: mock.fn(async () => undefined) };
  const channelSend = mock.fn(async () => notice);
  const channel = { id: APPLY_CHANNEL_ID, guildId: GUILD, isSendable: () => true, send: channelSend };
  const user = { id: APPLICANT, bot: false, partial: false, createDM: mock.fn(async () => ({ id: DM_ID, send: dmSend })) };
  const removeReaction = mock.fn(async () => undefined);
  const reaction = { emoji: { name: APPLY_EMOJI }, message: { id: PANEL_ID, channelId: APPLY_CHANNEL_ID, guildId: GUILD, channel }, users: { remove: removeReaction } };
  const roles = new Map(hasRole ? [[getLemonadeModSettings().roleId, {}]] : []);
  const guild = { members: { fetch: mock.fn(async () => ({ roles: { cache: roles } })) } };
  const client = { guilds: { cache: new Map([[GUILD, guild]]) }, channels: { fetch: mock.fn(async () => channel) } };
  const reactingUser = partialUser ? { id: APPLICANT, bot: false, partial: true, fetch: mock.fn(async () => user) } : user;
  return { client, channel, channelSend, notice, user: reactingUser, reaction, dmSend, removeReaction };
}

beforeEach(async () => {
  store = memoryStore();
  await store.setApplyPanel({ channelId: APPLY_CHANNEL_ID, messageId: PANEL_ID });
});

describe("Lemonade Moderator reaction applications", () => {
  it("reacting opens their DM with the first question, replies in the channel with a link to it, and clears their reaction", async () => {
    const { client, user, reaction, dmSend, channelSend, removeReaction } = setup();
    assert.equal(await handleApplyReaction(client, reaction, user), true);

    // The application is saved and the first question went to their DMs.
    const app = store.latestApplication(APPLICANT);
    assert.equal(app.status, "form");
    assert.deepEqual(app.answers, []);
    assert.deepEqual(app.questions, LEMONADE_MOD_QUESTIONS);
    assert.equal(dmSend.mock.callCount(), 1);
    const question = dmSend.mock.calls[0].arguments[0].embeds[0].toJSON();
    assert.equal(question.author.name, `Question 1 of ${LEMONADE_MOD_QUESTIONS.length}`);
    assert.equal(question.description, LEMONADE_MOD_QUESTIONS[0]);

    // The channel reply pings only them and links to their DM with the bot.
    assert.equal(channelSend.mock.callCount(), 1);
    const reply = channelSend.mock.calls[0].arguments[0];
    assert.ok(reply.content.startsWith(`<@${APPLICANT}> `));
    assert.ok(reply.content.includes(`https://discord.com/channels/@me/${DM_ID}`));
    assert.deepEqual(reply.allowedMentions, { parse: [], users: [APPLICANT] });

    // Their reaction is taken off so the message stays clean and they can react again.
    assert.deepEqual(removeReaction.mock.calls[0].arguments, [APPLICANT]);
  });

  it("deletes the channel reply after a while", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { client, user, reaction, notice } = setup();
      await handleApplyReaction(client, reaction, user);
      assert.equal(notice.delete.mock.callCount(), 0);
      mock.timers.tick(NOTICE_MS);
      assert.equal(notice.delete.mock.callCount(), 1);
    } finally {
      mock.timers.reset();
    }
  });

  it("still gives them the link when their DMs are closed, and the first question comes when they message the bot", async () => {
    const { client, user, reaction, channelSend } = setup({ dmFails: true });
    await handleApplyReaction(client, reaction, user);
    const reply = channelSend.mock.calls[0].arguments[0];
    assert.match(reply.content, /couldn't send you the first question/);
    assert.ok(reply.content.includes(`channels/@me/${DM_ID}`));
    // answers stays null, so answerQuestion sends question 1 on their next DM.
    assert.equal(store.latestApplication(APPLICANT).answers, null);
  });

  it("doesn't start a second application: they're told, with the link, and reacting twice quickly makes one", async () => {
    const first = setup();
    await Promise.all([handleApplyReaction(first.client, first.reaction, first.user), handleApplyReaction(first.client, first.reaction, first.user)]);
    assert.equal(first.dmSend.mock.callCount(), 1);
    assert.equal(first.channelSend.mock.callCount(), 2);
    assert.match(first.channelSend.mock.calls[1].arguments[0].content, /already started an application/);
    assert.equal(first.removeReaction.mock.callCount(), 2);
  });

  it("tells someone already in QA, and starts nothing", async () => {
    const { client, user, reaction, dmSend, channelSend } = setup({ hasRole: true });
    await store.createApplication({ id: "old", userId: APPLICANT, status: "accepted", questions: [], answers: [] });
    await handleApplyReaction(client, reaction, user);
    assert.equal(dmSend.mock.callCount(), 0);
    assert.match(channelSend.mock.calls[0].arguments[0].content, /already in Lemonade QA/);
    assert.equal(store.latestApplication(APPLICANT).id, "old");
  });

  it("fetches a partial user (after a restart) before starting", async () => {
    const { client, user, reaction, dmSend } = setup({ partialUser: true });
    assert.equal(await handleApplyReaction(client, reaction, user), true);
    assert.equal(user.fetch.mock.callCount(), 1);
    assert.equal(dmSend.mock.callCount(), 1);
  });

  it("ignores bots, other emoji, other messages, other channels and other servers", async () => {
    const cases = [
      (s) => (s.user.bot = true),
      (s) => (s.reaction.emoji.name = "👍"),
      (s) => (s.reaction.message.id = "700000000000000099"),
      (s) => (s.reaction.message.channelId = "1"),
      (s) => (s.reaction.message.guildId = "2"),
    ];
    for (const change of cases) {
      const s = setup();
      change(s);
      assert.equal(await handleApplyReaction(s.client, s.reaction, s.user), false);
      assert.equal(s.dmSend.mock.callCount() + s.channelSend.mock.callCount() + s.removeReaction.mock.callCount(), 0);
    }
    assert.equal(store.latestApplication(APPLICANT), null);
  });

  it("does nothing until the apply message has been posted", async () => {
    store = memoryStore();
    const { client, user, reaction, dmSend } = setup();
    assert.equal(await handleApplyReaction(client, reaction, user), false);
    assert.equal(dmSend.mock.callCount(), 0);
  });
});

describe("Lemonade Moderator apply message", () => {
  const fakeChannel = (existing = null) => {
    const sent = { id: PANEL_ID, edit: mock.fn(async () => undefined), react: mock.fn(async () => undefined) };
    const channel = { id: APPLY_CHANNEL_ID, guildId: GUILD, isSendable: () => true, send: mock.fn(async () => sent), messages: { fetch: mock.fn(async () => existing ?? Promise.reject(new Error("Unknown Message"))) } };
    return { channel, sent, client: { channels: { fetch: mock.fn(async () => channel) } } };
  };

  it("posts it in the apply channel the first time, adds the reaction and remembers where it is", async () => {
    store = memoryStore();
    const { client, channel, sent } = fakeChannel();
    assert.equal(await ensureApplyPanel(client), sent);
    assert.equal(channel.send.mock.callCount(), 1);
    const embed = channel.send.mock.calls[0].arguments[0].embeds[0].toJSON();
    assert.equal(embed.description, fillText(LEMONADE_MOD_TEXT.panel, getLemonadeModSettings()));
    assert.ok(embed.description.includes(APPLY_EMOJI));
    assert.deepEqual(sent.react.mock.calls[0].arguments, [APPLY_EMOJI]);
    assert.deepEqual(store.getApplyPanel(), { channelId: APPLY_CHANNEL_ID, messageId: PANEL_ID });
  });

  it("keeps the same message on a restart (no second post), and posts a new one when it was deleted", async () => {
    const existing = { id: PANEL_ID, edit: mock.fn(async () => undefined), react: mock.fn(async () => undefined) };
    const kept = fakeChannel(existing);
    assert.equal(await ensureApplyPanel(kept.client), existing);
    assert.equal(kept.channel.send.mock.callCount(), 0);
    assert.equal(existing.react.mock.callCount(), 1);

    store = memoryStore();
    await store.setApplyPanel({ channelId: APPLY_CHANNEL_ID, messageId: "700000000000000050" });
    const gone = fakeChannel();
    await ensureApplyPanel(gone.client);
    assert.equal(gone.channel.send.mock.callCount(), 1);
    assert.equal(store.getApplyPanel().messageId, PANEL_ID);
  });

  it("gives up quietly when it can't reach the channel or it's in another server", async () => {
    store = memoryStore();
    assert.equal(await ensureApplyPanel({ channels: { fetch: async () => null } }), null);
    const other = fakeChannel();
    other.channel.guildId = "2";
    assert.equal(await ensureApplyPanel(other.client), null);
    assert.equal(other.channel.send.mock.callCount(), 0);
  });
});

describe("Lemonade Moderator DMs now point to the channel", () => {
  it("answers a DM with no application with where to apply, not an Apply button, and not on every message", async () => {
    store = memoryStore();
    const reply = mock.fn(async () => ({}));
    const dm = { author: { id: "500000000000000077" }, reply };
    await handleDm({}, dm);
    await handleDm({}, dm);
    assert.equal(reply.mock.callCount(), 1);
    const payload = reply.mock.calls[0].arguments[0];
    assert.ok(payload.embeds[0].toJSON().description.includes(`<#${APPLY_CHANNEL_ID}>`));
    assert.equal(payload.components, undefined);
  });

  it("answers an old Apply for QA button with where to apply", async () => {
    const reply = mock.fn(async () => ({}));
    const interaction = { customId: "lmod:apply", isButton: () => true, deferred: false, replied: false, reply };
    assert.equal(await handleInteraction({}, interaction), true);
    assert.ok(reply.mock.calls[0].arguments[0].content.includes(`<#${APPLY_CHANNEL_ID}>`));
  });
});
