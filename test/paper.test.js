import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { ApplicationCommandType, Collection, InteractionContextType } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_PAPER_COMMAND } from "../src/constants.js";
import { PAPER_COMMAND, fitLinks, handlePaperInteraction, isPaperStaff, paperBlocker } from "../src/paper.js";

const PAPER = "200000000000000009";
const CHANNEL = "200000000000000001";
const STAFF_ROLE = "400000000000000001";
const MESSAGE = "600000000000000001";
const settingsRow = { guildId: GUILD, paperChannelId: PAPER, paperRoleIds: [STAFF_ROLE], staffRoleIds: [], questions: null };

let store;

/** A "Send user feedback" use on a message in CHANNEL: what the person was told is in `replies`, what was posted in `send`. */
function setup(opts = {}) {
  const send = mock.fn(opts.send ?? (async () => ({})));
  const author = { id: "500000000000000001", username: "sam", displayName: "Sam", bot: false, displayAvatarURL: () => "https://cdn.discordapp.com/a.png" };
  const message = {
    id: MESSAGE,
    guildId: GUILD,
    channelId: opts.channelId ?? CHANNEL,
    url: `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}`,
    content: "the bug happens when you jump",
    attachments: new Collection(),
    embeds: [],
    stickers: new Collection(),
    messageSnapshots: new Collection(),
    createdAt: new Date("2026-12-01T10:00:00Z"),
    author,
    member: null,
    guild: { id: GUILD, premiumTier: 0 },
  };
  const paperChannel = opts.paperChannel === undefined ? { isSendable: () => true, send } : opts.paperChannel;
  const replies = [];
  const interaction = {
    commandName: opts.commandName ?? LEMONADE_MOD_PAPER_COMMAND,
    guildId: opts.guildId ?? GUILD,
    targetId: MESSAGE,
    targetMessage: message,
    user: { id: "500000000000000002", bot: false, displayName: "Flag", username: "flagmas", displayAvatarURL: () => "https://cdn.discordapp.com/b.png" },
    member: { displayName: "Flagmas", roles: { cache: new Map((opts.roles ?? [STAFF_ROLE]).map((id) => [id, {}])) } },
    guild: { id: GUILD, channels: { fetch: mock.fn(async () => paperChannel) } },
    deferred: false,
    isMessageContextMenuCommand: () => opts.kind !== "other",
    inCachedGuild: () => true,
    deferReply: async (payload) => {
      interaction.deferred = payload;
    },
    editReply: async (payload) => void replies.push(payload),
  };
  return { send, interaction, replies };
}

beforeEach(async () => {
  store = memoryStore();
  await store.putSettings(settingsRow);
});

describe("Lemonade Moderator paper command", () => {
  it("is a message command for servers, named Send user feedback", () => {
    assert.equal(PAPER_COMMAND.name, "Send user feedback");
    assert.equal(PAPER_COMMAND.type, ApplicationCommandType.Message);
    assert.deepEqual(PAPER_COMMAND.contexts, [InteractionContextType.Guild]);
  });

  it("copies the message to the paper channel when a paper role uses it, and tells only them", async () => {
    const { send, interaction, replies } = setup();
    assert.equal(await handlePaperInteraction(interaction), true);
    assert.deepEqual(interaction.deferred, { flags: 64 });
    assert.equal(store.getPaper(MESSAGE).channelId, CHANNEL);
    assert.equal(store.getPaper(MESSAGE).guildId, GUILD);
    assert.equal(send.mock.callCount(), 1);
    const payload = send.mock.calls[0].arguments[0];
    const json = JSON.stringify(payload);
    assert.ok(json.includes("the bug happens when you jump"));
    // The writer is at the top and whoever sent it is in the footer; there are no Author, Channel or Sent here by fields.
    const embed = payload.embeds[0].toJSON();
    assert.equal(embed.author.name, "Sam");
    assert.deepEqual(embed.footer, { text: "Forwarded by Flagmas", icon_url: "https://cdn.discordapp.com/b.png" });
    assert.ok(!embed.fields?.length);
    assert.ok(!json.includes("Sent here by"));
    assert.ok(json.includes("Go to message"));
    assert.deepEqual(payload.allowedMentions, { parse: [] });
    assert.match(replies[0].content, /^Sent to <#200000000000000009>\.$/);
    assert.deepEqual(replies[0].allowedMentions, { parse: [] });
  });

  it("leaves other commands and interactions alone", async () => {
    for (const opts of [{ commandName: "ban" }, { kind: "other" }]) {
      const { send, interaction } = setup(opts);
      assert.equal(await handlePaperInteraction(interaction), false, JSON.stringify(opts));
      assert.equal(send.mock.callCount(), 0);
      assert.equal(interaction.deferred, false);
    }
  });

  it("copies nothing for someone without a paper role, or from the paper channel, and says why", async () => {
    for (const [opts, said] of [
      [{ roles: ["499999999999999999"] }, /need a paper role/],
      [{ channelId: PAPER }, /already in the paper channel/],
      [{ guildId: "100000000000000002" }, /not set up for this server/],
    ]) {
      const { send, interaction, replies } = setup(opts);
      await handlePaperInteraction(interaction);
      assert.equal(send.mock.callCount(), 0, JSON.stringify(opts));
      assert.match(replies[0].content, said);
    }
    assert.equal(store.getPaper(MESSAGE), null);
  });

  it("does nothing until a channel and roles are set", async () => {
    for (const change of [{ paperChannelId: null }, { paperRoleIds: [] }]) {
      await store.putSettings({ ...settingsRow, ...change });
      const { send, interaction, replies } = setup();
      await handlePaperInteraction(interaction);
      assert.equal(send.mock.callCount(), 0);
      assert.match(replies[0].content, /Paper isn't set up yet/);
    }
  });

  it("copies a message once, however many staff use it", async () => {
    const first = setup();
    // Already copied.
    await store.claimPaper({ messageId: MESSAGE, guildId: GUILD, channelId: CHANNEL });
    await handlePaperInteraction(first.interaction);
    assert.equal(first.send.mock.callCount(), 0);
    assert.match(first.replies[0].content, /already sent to paper/);
    // Several at once: only one wins the claim.
    await store.freePaper(MESSAGE);
    const sends = mock.fn(async () => ({}));
    const uses = Array.from({ length: 3 }, () => setup({ paperChannel: { isSendable: () => true, send: sends } }));
    await Promise.all(uses.map((use) => handlePaperInteraction(use.interaction)));
    assert.equal(sends.mock.callCount(), 1);
    assert.equal(uses.filter((use) => /^Sent to/.test(use.replies[0].content)).length, 1);
  });

  it("frees the claim when posting fails, so it can be tried again", async () => {
    const failing = setup({ send: async () => Promise.reject(new Error("Missing Permissions")) });
    await handlePaperInteraction(failing.interaction);
    assert.equal(store.getPaper(MESSAGE), null);
    assert.match(failing.replies[0].content, /couldn't post it in the paper channel/);
    const working = setup();
    await handlePaperInteraction(working.interaction);
    assert.equal(working.send.mock.callCount(), 1);
  });

  it("says so when the paper channel is gone", async () => {
    const { interaction, replies } = setup({ paperChannel: null });
    await handlePaperInteraction(interaction);
    assert.equal(store.getPaper(MESSAGE), null);
    assert.match(replies[0].content, /can't post in the paper channel/);
  });

  it("only the paper roles count, and a copy is never copied", () => {
    assert.equal(isPaperStaff([STAFF_ROLE, "1"], [STAFF_ROLE]), true);
    assert.equal(isPaperStaff(["1"], [STAFF_ROLE]), false);
    const at = { guildId: GUILD, channelId: CHANNEL };
    assert.equal(paperBlocker({ ...settingsRow }, at), null);
    assert.notEqual(paperBlocker({ ...settingsRow }, { ...at, channelId: PAPER }), null);
  });

  it("lists whole attachment links only, saying how many more there were", () => {
    const links = Array.from({ length: 30 }, (_, i) => `[file${i}.zip](https://cdn.discordapp.com/attachments/1/2/file${i}.zip)`);
    const value = fitLinks(links);
    assert.ok(value.length <= 1024);
    const lines = value.split("\n");
    assert.ok(lines.slice(0, -1).every((line) => links.includes(line)));
    assert.equal(lines.at(-1), `+${30 - (lines.length - 1)} more`);
    assert.equal(fitLinks(links.slice(0, 2)), links.slice(0, 2).join("\n"));
  });
});
