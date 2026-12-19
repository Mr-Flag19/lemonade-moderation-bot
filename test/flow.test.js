import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { PermissionFlagsBits } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_QUESTIONS, LEMONADE_MOD_TEXT } from "../src/constants.js";
import { handleApplyReaction, handleInteraction } from "../src/flow.js";
import { APPLY_CHANNEL_ID, APPLY_EMOJI, FORM_CHANNEL_ID, QA_ROLE_ID } from "../src/settings.js";

const APPLICANT = "500000000000000001";

const appRow = { id: "a1", userId: APPLICANT, status: "form_review", checks: null, questions: ["Roblox Username:"], answers: ["sam"] };

let store;

function setup(customId, { onAddRole } = {}) {
  const addRole = mock.fn(async () => {
    await onAddRole?.();
  });
  const removeRole = mock.fn(async () => undefined);
  const createChannel = mock.fn();
  const dmSend = mock.fn(async () => ({}));
  const interaction = {
    customId,
    deferred: false,
    replied: false,
    isButton: () => true,
    inCachedGuild: () => true,
    guildId: GUILD,
    user: { id: "600000000000000001", username: "staff" },
    member: { permissions: { has: (p) => p === PermissionFlagsBits.ManageGuild }, roles: { cache: new Map() } },
    guild: {
      name: "Lemonade",
      iconURL: () => "https://cdn.example/icon.png",
      members: { fetch: mock.fn(async () => ({ roles: { add: addRole, remove: removeRole } })) },
      // Accepting never posts in a channel: any channel it asked for would show here.
      channels: { fetch: mock.fn(async () => null), create: createChannel },
    },
    deferUpdate: mock.fn(async () => void (interaction.deferred = true)),
    editReply: mock.fn(async () => ({})),
    update: mock.fn(async () => ({})),
    reply: mock.fn(async () => ({})),
    followUp: mock.fn(async () => ({})),
  };
  const client = { users: { fetch: mock.fn(async () => ({ username: "sam", send: dmSend })) } };
  return { interaction, client, addRole, removeRole, createChannel, dmSend };
}

const contents = (fn) => fn.mock.calls.map((call) => call.arguments[0]?.content);

beforeEach(async () => {
  store = memoryStore();
  await store.createApplication(appRow);
});

describe("Lemonade Moderator form review", () => {
  it("Accept on the form gives the fixed QA role and DMs them, with no welcome post and no ticket channel", async () => {
    const { interaction, client, addRole, createChannel, dmSend } = setup("lmod:fok:a1");
    assert.equal(await handleInteraction(client, interaction), true);
    assert.equal(addRole.mock.calls[0].arguments[0], QA_ROLE_ID);
    assert.equal(QA_ROLE_ID, "1454082075891073034");
    assert.equal(typeof addRole.mock.calls[0].arguments[1], "string");
    const saved = store.getApplication("a1");
    assert.equal(saved.status, "accepted");
    assert.equal(saved.decidedBy, "600000000000000001");
    assert.equal(createChannel.mock.callCount(), 0);
    // Staff welcome them by hand: nothing is fetched or posted in any channel.
    assert.equal(interaction.guild.channels.fetch.mock.callCount(), 0);
    assert.equal(dmSend.mock.callCount(), 1);
    const dm = dmSend.mock.calls[0].arguments[0].embeds[0].toJSON();
    assert.equal(dm.title, "✈️ Alert");
    assert.equal(dm.description, LEMONADE_MOD_TEXT.accept);
    assert.ok(dm.description.includes("granted the **QA role in Lemonade!**"));
    assert.equal(dm.footer.text, "Lemonade Staff • QA Alert");
    assert.ok(contents(interaction.followUp).includes("Accepted: They got QA. Welcome them yourself."));
  });

  it("a second Accept at the same time leaves the role, but an Accept that lost to a Deny takes it back", async () => {
    for (const [now, removed] of [["accepted", false], ["denied", true]]) {
      store = memoryStore();
      await store.createApplication(appRow);
      // Someone else decides while the role is being given.
      const { interaction, client, removeRole, dmSend } = setup("lmod:fok:a1", { onAddRole: () => store.updateApplication("a1", { status: now }) });
      await handleInteraction(client, interaction);
      assert.equal(removeRole.mock.callCount(), removed ? 1 : 0, now);
      assert.equal(dmSend.mock.callCount(), 0);
      assert.ok(contents(interaction.followUp).includes("Someone already decided this one."));
      assert.equal(store.getApplication("a1").status, now);
    }
  });

  it("Deny on the form moves it on once, even pressed twice", async () => {
    const first = setup("lmod:fno:a1");
    await handleInteraction(first.client, first.interaction);
    assert.equal(store.getApplication("a1").status, "denied");
    assert.ok(contents(first.interaction.followUp).includes("Denied: they got the denial message."));
    const second = setup("lmod:fno:a1");
    await handleInteraction(second.client, second.interaction);
    assert.ok(contents(second.interaction.reply).includes("Someone already decided this one."));
    assert.equal(second.dmSend.mock.callCount(), 0);
  });

  it("answers an old ticket button without doing anything", async () => {
    for (const id of ["lmod:tok:a1", "lmod:tno:a1", "lmod:tclose:a1"]) {
      const before = store.getApplication("a1");
      const { interaction, client, addRole } = setup(id);
      assert.equal(await handleInteraction(client, interaction), true);
      assert.equal(addRole.mock.callCount(), 0);
      assert.deepEqual(store.getApplication("a1"), before);
      assert.ok(contents(interaction.reply).includes("This button doesn't do anything any more."));
    }
  });
});

describe("Lemonade Moderator applying", () => {
  const NEW = "500000000000000002";

  /** The applicant pressing a button in their DMs: what they were told and DMed, and what staff got. */
  function applicant(customId, { messages = 1, dmFails = false, reviewChannelGone = false } = {}) {
    const told = [];
    const dms = [];
    const posts = [];
    const asked = [];
    const say = async (payload) => void told.push(payload.content);
    const interaction = {
      customId,
      deferred: false,
      replied: false,
      isButton: () => true,
      user: { id: NEW, username: "newbie" },
      deferReply: async () => void (interaction.deferred = true),
      deferUpdate: async () => void (interaction.deferred = true),
      editReply: async (payload) => (payload.content ? say(payload) : undefined),
      followUp: say,
    };
    const guild = {
      id: GUILD,
      members: { fetch: async () => ({ joinedAt: new Date(), roles: { cache: new Map() } }) },
      channels: {
        fetch: async (id) => {
          asked.push(id);
          return id === FORM_CHANNEL_ID && !reviewChannelGone ? { isSendable: () => true, send: async (payload) => (posts.push(payload), { id: "700000000000000001" }) } : null;
        },
      },
    };
    const client = {
      guilds: { cache: new Map([[GUILD, guild]]) },
      users: {
        fetch: async () => ({
          send: async (payload) => {
            if (dmFails) throw new Error("closed");
            dms.push(JSON.stringify(payload));
          },
        }),
      },
      rest: { get: async () => ({ total_results: messages }) },
    };
    return { run: () => handleInteraction(client, interaction), told, dms, posts, asked };
  }

  /** The applicant reacting on the apply message: what the bot said in the channel (told), what it DMed, and what staff got. */
  async function react({ dmFails = false } = {}) {
    await store.setApplyPanel({ channelId: APPLY_CHANNEL_ID, messageId: "700000000000000001" });
    const told = [];
    const dms = [];
    const posts = [];
    const channel = { isSendable: () => true, send: async (payload) => (told.push(payload.content), { delete: async () => undefined }) };
    const user = {
      id: NEW,
      bot: false,
      partial: false,
      createDM: async () => ({
        id: "800000000000000002",
        send: async (payload) => {
          if (dmFails) throw new Error("closed");
          dms.push(JSON.stringify(payload));
        },
      }),
    };
    const reaction = { emoji: { name: APPLY_EMOJI }, message: { id: "700000000000000001", channelId: APPLY_CHANNEL_ID, guildId: GUILD, channel }, users: { remove: async () => undefined } };
    const guild = { members: { fetch: async () => ({ roles: { cache: new Map() } }) } };
    const client = { guilds: { cache: new Map([[GUILD, guild]]) } };
    return { run: () => handleApplyReaction(client, reaction, user), told, dms, posts };
  }

  it("reacting goes straight to the first question, with nothing for staff yet", async () => {
    const press = await react();
    await press.run();
    const app = store.latestApplication(NEW);
    assert.equal(app.status, "form");
    assert.deepEqual(app.answers, []);
    assert.equal(press.dms.length, 1);
    assert.ok(press.dms[0].includes("Roblox Username:"));
    assert.equal(press.posts.length, 0);
    const again = await react();
    await again.run();
    assert.ok(again.told[0].includes("already started"));
  });

  it("asks the fixed questions, in order", async () => {
    assert.equal(LEMONADE_MOD_QUESTIONS.length, 6);
    assert.equal(LEMONADE_MOD_QUESTIONS[0], "Roblox Username:");
    const press = await react();
    await press.run();
    assert.deepEqual(store.latestApplication(NEW).questions, LEMONADE_MOD_QUESTIONS);
  });

  it("Send keeps the form open, telling them to try again, when the review channel can't be reached", async () => {
    await store.createApplication({ id: "n2", userId: NEW, status: "form", questions: ["Roblox Username:"], answers: ["sam"] });
    const send = applicant("lmod:fsend:n2", { reviewChannelGone: true });
    await send.run();
    assert.equal(send.posts.length, 0);
    assert.equal(store.getApplication("n2").status, "form");
    assert.ok(send.told.some((text) => text.includes("couldn't be sent to staff")));
  });

  it("keeps the first question for later when the DM fails", async () => {
    const press = await react({ dmFails: true });
    await press.run();
    assert.equal(store.latestApplication(NEW).answers, null);
    assert.match(press.told.at(-1), /send me any message/);
  });

  it("Send application posts one review with the checks, even when they fail", async () => {
    await store.createApplication({ id: "n1", userId: NEW, status: "form", questions: ["Roblox Username:"], answers: ["newbie"] });
    const press = applicant("lmod:fsend:n1");
    await press.run();
    assert.equal(store.getApplication("n1").status, "form_review");
    assert.equal(store.getApplication("n1").checks.passed, false);
    assert.equal(press.posts.length, 1);
    assert.deepEqual(press.asked, [FORM_CHANNEL_ID]);
    assert.equal(FORM_CHANNEL_ID, "1578900664325767238");
    const json = JSON.stringify(press.posts[0]);
    assert.ok(json.includes("Auto-checks: failed"));
    assert.ok(json.includes("Messages in the server: 1 (needs 150+)"));
    assert.ok(json.includes("lmod:fok:n1"));
    assert.ok(!JSON.stringify(press.told).includes("failed"));
  });

  it("lets someone left waiting on the removed first review apply again, its buttons doing nothing", async () => {
    await store.createApplication({ id: "old", userId: NEW, status: "checks" });
    for (const id of ["lmod:cok:old", "lmod:cno:old"]) {
      const { interaction, client } = setup(id);
      await handleInteraction(client, interaction);
      assert.ok(contents(interaction.reply).includes("This button doesn't do anything any more."));
    }
    assert.equal(store.getApplication("old").status, "checks");
    const press = await react();
    await press.run();
    assert.equal(press.dms.length, 1);
  });
});
