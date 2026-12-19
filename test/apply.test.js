import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MessageFlags } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_QUESTIONS, LEMONADE_MOD_TEXT } from "../src/constants.js";
import { ensureApplyPanel, handleDm, handleInteraction } from "../src/flow.js";
import { TEAM_NAME, LMOD_COLORS } from "../src/messages.js";
import { APPLY_CHANNEL_ID, getLemonadeModSettings } from "../src/settings.js";

const APPLICANT = "500000000000000001";
const PANEL_ID = "700000000000000001";
const DM_ID = "800000000000000001";
const YELLOW = 0xf5c542;

let store;

beforeEach(() => {
  store = memoryStore();
});

/** The applicant pressing Start application: a fake client, their DM (dmFails closes it) and the interaction. */
function press({ dmFails = false, hasRole = false } = {}) {
  const dmSend = mock.fn(async () => {
    if (dmFails) throw new Error("Cannot send messages to this user");
    return { id: "900000000000000001" };
  });
  const roles = new Map(hasRole ? [[getLemonadeModSettings().roleId, {}]] : []);
  const guild = { members: { fetch: mock.fn(async () => ({ roles: { cache: roles } })) } };
  const client = { guilds: { cache: new Map([[GUILD, guild]]) } };
  const interaction = {
    customId: "lmod:apply",
    deferred: false,
    replied: false,
    isButton: () => true,
    user: { id: APPLICANT, username: "sam", createDM: mock.fn(async () => ({ id: DM_ID, send: dmSend })) },
    deferReply: mock.fn(async () => void (interaction.deferred = true)),
    editReply: mock.fn(async () => ({})),
    reply: mock.fn(async () => ({})),
    followUp: mock.fn(async () => ({})),
  };
  return { client, interaction, dmSend, run: () => handleInteraction(client, interaction) };
}

describe("Lemonade Moderator Start application button", () => {
  it("answers only the person (ephemeral) with a link to their DM, and sends the first question there", async () => {
    const { interaction, dmSend, run } = press();
    assert.equal(await run(), true);
    assert.equal(interaction.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
    // Nothing is said in the channel: the only reply is the private one.
    assert.equal(interaction.reply.mock.callCount() + interaction.followUp.mock.callCount(), 0);
    const reply = interaction.editReply.mock.calls[0].arguments[0];
    assert.match(reply.content, /Your application has been created/);
    assert.doesNotMatch(reply.content, /\b(I|I'll|me)\b/);
    const button = reply.components[0].toJSON().components[0];
    assert.equal(button.url, `https://discord.com/channels/@me/${DM_ID}`);
    assert.equal(button.label, "Open application");

    const app = store.latestApplication(APPLICANT);
    assert.equal(app.status, "form");
    assert.deepEqual(app.answers, []);
    assert.equal(app.questionMessageId, "900000000000000001");
    assert.equal(dmSend.mock.callCount(), 1);
    const question = dmSend.mock.calls[0].arguments[0].embeds[0].toJSON();
    assert.equal(question.author.name, `Question 1 of ${LEMONADE_MOD_QUESTIONS.length}`);
    assert.equal(question.description, LEMONADE_MOD_QUESTIONS[0]);
  });

  it("makes the application embeds the same yellow as the rest of the bot", async () => {
    assert.equal(LMOD_COLORS.pending, YELLOW);
    assert.equal(LMOD_COLORS.brand, YELLOW);
    const { dmSend, run } = press();
    await run();
    assert.equal(dmSend.mock.calls[0].arguments[0].embeds[0].toJSON().color, YELLOW);
  });

  it("still gives them the link when their DMs are closed, and the first question comes when they message the bot", async () => {
    const { interaction, run } = press({ dmFails: true });
    await run();
    const reply = interaction.editReply.mock.calls[0].arguments[0];
    assert.match(reply.content, /first question couldn't be sent/);
    assert.equal(reply.components[0].toJSON().components[0].url, `https://discord.com/channels/@me/${DM_ID}`);
    assert.equal(store.latestApplication(APPLICANT).answers, null);
  });

  it("doesn't start a second application: pressing twice quickly makes one, and the second press is told", async () => {
    const first = press();
    const second = press();
    await Promise.all([first.run(), second.run()]);
    assert.equal(first.dmSend.mock.callCount() + second.dmSend.mock.callCount(), 1);
    const told = [first, second].map((p) => p.interaction.editReply.mock.calls[0].arguments[0].content);
    assert.ok(told.some((text) => /already started an application/.test(text)));
  });

  it("tells someone already in QA, and starts nothing", async () => {
    await store.createApplication({ id: "old", userId: APPLICANT, status: "accepted", questions: [], answers: [] });
    const { interaction, dmSend, run } = press({ hasRole: true });
    await run();
    assert.equal(dmSend.mock.callCount(), 0);
    assert.match(interaction.editReply.mock.calls[0].arguments[0].content, /already in Lemonade QA/);
    assert.equal(store.latestApplication(APPLICANT).id, "old");
  });
});

describe("Lemonade Moderator answering edits the question", () => {
  const app = { id: "a1", userId: APPLICANT, status: "form", questions: ["Roblox Username:", "How old are you?"], answers: [], questionMessageId: "900000000000000001" };

  /** A DM from the applicant, in a DM channel whose question message is `existing` (null: it's gone). */
  function answer(content, existing) {
    const send = mock.fn(async () => ({ id: "900000000000000002", channel: { messages: { fetch: async () => new Map() } }, client: { user: { id: "1" } } }));
    const channel = { isSendable: () => true, send, messages: { fetch: mock.fn(async () => existing ?? Promise.reject(new Error("Unknown Message"))) } };
    const reply = mock.fn(async () => ({}));
    return { channel, send, reply, message: { author: { id: APPLICANT }, content, attachments: new Map(), channel, reply } };
  }

  it("turns the same message into the next question instead of sending a new embed", async () => {
    await store.createApplication(app);
    await store.updateApplication("a1", { answers: [], questionMessageId: app.questionMessageId });
    const existing = { edit: mock.fn(async () => undefined) };
    const { channel, send, message } = answer("sam", existing);
    await handleDm({}, message);
    assert.deepEqual(store.getApplication("a1").answers, ["sam"]);
    assert.equal(send.mock.callCount(), 0);
    assert.equal(channel.messages.fetch.mock.calls[0].arguments[0], "900000000000000001");
    const embed = existing.edit.mock.calls[0].arguments[0].embeds[0].toJSON();
    assert.equal(embed.author.name, "Question 2 of 2");
    assert.equal(embed.description, "How old are you?");
    assert.equal(embed.color, YELLOW);
  });

  it("edits that message into the answers to send after the last question", async () => {
    await store.createApplication({ ...app, answers: ["sam"] });
    await store.updateApplication("a1", { questionMessageId: app.questionMessageId });
    const existing = { edit: mock.fn(async () => undefined) };
    const { send, message } = answer("14", existing);
    await handleDm({}, message);
    assert.equal(send.mock.callCount(), 0);
    const payload = existing.edit.mock.calls[0].arguments[0];
    assert.equal(payload.embeds[0].toJSON().title, "Your answers");
    assert.ok(JSON.stringify(payload.components).includes("lmod:fsend:a1"));
  });

  it("sends a new message, and remembers it, only when the old one is gone", async () => {
    await store.createApplication(app);
    await store.updateApplication("a1", { answers: [], questionMessageId: app.questionMessageId });
    const { send, message } = answer("sam", null);
    await handleDm({}, message);
    assert.equal(send.mock.callCount(), 1);
    assert.equal(store.getApplication("a1").questionMessageId, "900000000000000002");
    // An edit that fails the same way falls back too.
    const failing = { edit: mock.fn(async () => Promise.reject(new Error("nope"))) };
    const next = answer("14", failing);
    await handleDm({}, next.message);
    assert.equal(next.send.mock.callCount(), 1);
  });

  it("sends the first question when they message after a closed DM, and remembers its message", async () => {
    await store.createApplication({ ...app, answers: null, questionMessageId: null });
    const { send, message } = answer("hello", null);
    await handleDm({}, message);
    assert.equal(send.mock.callCount(), 1);
    const saved = store.getApplication("a1");
    assert.deepEqual(saved.answers, []);
    assert.equal(saved.questionMessageId, "900000000000000002");
  });
});

describe("Lemonade Moderator apply message", () => {
  const fakeChannel = (existing = null) => {
    const sent = { id: PANEL_ID, edit: mock.fn(async () => undefined) };
    const channel = { id: APPLY_CHANNEL_ID, guildId: GUILD, isSendable: () => true, send: mock.fn(async () => sent), messages: { fetch: mock.fn(async () => existing ?? Promise.reject(new Error("Unknown Message"))) } };
    return { channel, sent, client: { channels: { fetch: mock.fn(async () => channel) } } };
  };

  it("posts it in the apply channel the first time, from the administration team, with a Start application button", async () => {
    const { client, channel, sent } = fakeChannel();
    assert.equal(await ensureApplyPanel(client), sent);
    assert.equal(channel.send.mock.callCount(), 1);
    const payload = channel.send.mock.calls[0].arguments[0];
    const embed = payload.embeds[0].toJSON();
    assert.equal(embed.color, YELLOW);
    assert.equal(embed.description, LEMONADE_MOD_TEXT.panel);
    assert.equal(embed.description, "Applications for  <:Lemonade:1515133940321616005>  QA Insider are open!\n\nApply below, you'll be given a link to start your application. The questions are answered in your DMs, so make sure direct messages from server members are turned on.\n\nEvery application is reviewed by the admin team.");
    assert.doesNotMatch(embed.description, /\b(I|I'll|me)\b/);
    assert.equal(embed.footer.text, `${TEAM_NAME} • QA Applications`);
    const button = payload.components[0].toJSON().components[0];
    assert.equal(button.custom_id, "lmod:apply");
    assert.equal(button.label, "Start application");
    assert.deepEqual(button.emoji, { id: "1515133940321616005", name: "Lemonade" });
    assert.deepEqual(store.getApplyPanel(), { channelId: APPLY_CHANNEL_ID, messageId: PANEL_ID });
  });

  it("keeps the same message on a restart (editing it to match the code), and posts a new one when it was deleted", async () => {
    await store.setApplyPanel({ channelId: APPLY_CHANNEL_ID, messageId: PANEL_ID });
    const existing = { id: PANEL_ID, edit: mock.fn(async () => undefined) };
    const kept = fakeChannel(existing);
    assert.equal(await ensureApplyPanel(kept.client), existing);
    assert.equal(kept.channel.send.mock.callCount(), 0);
    assert.equal(existing.edit.mock.callCount(), 1);

    store = memoryStore();
    await store.setApplyPanel({ channelId: APPLY_CHANNEL_ID, messageId: "700000000000000050" });
    const gone = fakeChannel();
    await ensureApplyPanel(gone.client);
    assert.equal(gone.channel.send.mock.callCount(), 1);
    assert.equal(store.getApplyPanel().messageId, PANEL_ID);
  });

  it("gives up quietly when it can't reach the channel or it's in another server", async () => {
    assert.equal(await ensureApplyPanel({ channels: { fetch: async () => null } }), null);
    const other = fakeChannel();
    other.channel.guildId = "2";
    assert.equal(await ensureApplyPanel(other.client), null);
    assert.equal(other.channel.send.mock.callCount(), 0);
  });
});

describe("Lemonade Moderator DMs point to the channel", () => {
  it("answers a DM with no application with where to apply, in the team's voice, and not on every message", async () => {
    const reply = mock.fn(async () => ({}));
    const dm = { author: { id: "500000000000000077" }, reply };
    await handleDm({}, dm);
    await handleDm({}, dm);
    assert.equal(reply.mock.callCount(), 1);
    const description = reply.mock.calls[0].arguments[0].embeds[0].toJSON().description;
    assert.ok(description.includes(`<#${APPLY_CHANNEL_ID}>`));
    assert.match(description, /^If you want to apply for \*\*Lemonade QA\*\*/);
    assert.match(description, /Start application/);
    assert.doesNotMatch(description, /\b(I|I'll|me)\b/);
  });
});
