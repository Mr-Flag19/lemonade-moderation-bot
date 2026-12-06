import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { PermissionFlagsBits } from "discord.js";
import { GUILD, memoryStore } from "./helpers.js";
import { LEMONADE_MOD_DEFAULT_QUESTIONS } from "../src/constants.js";
import { handleInteraction } from "../src/flow.js";
import { getLemonadeModSettings, missingSettings } from "../src/settings.js";

const ROLE = "400000000000000001";
const WELCOME = "200000000000000004";
const APPLICANT = "500000000000000001";

const settingsRow = { open: true, guildId: GUILD, checksChannelId: "200000000000000002", formChannelId: "200000000000000003", roleId: ROLE, welcomeChannelId: WELCOME, staffRoleIds: [], questions: [...LEMONADE_MOD_DEFAULT_QUESTIONS] };
const appRow = { id: "a1", userId: APPLICANT, status: "form_review", checks: null, questions: ["Roblox Username:"], answers: ["sam"] };

let store;

function setup(customId, { onAddRole } = {}) {
  const addRole = mock.fn(async () => {
    await onAddRole?.();
  });
  const removeRole = mock.fn(async () => undefined);
  const welcomeSend = mock.fn(async () => ({}));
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
      members: { fetch: mock.fn(async () => ({ roles: { add: addRole, remove: removeRole } })) },
      channels: { fetch: mock.fn(async (id) => (id === WELCOME ? { isSendable: () => true, send: welcomeSend } : null)), create: createChannel },
    },
    deferUpdate: mock.fn(async () => void (interaction.deferred = true)),
    editReply: mock.fn(async () => ({})),
    update: mock.fn(async () => ({})),
    reply: mock.fn(async () => ({})),
    followUp: mock.fn(async () => ({})),
  };
  const client = { users: { fetch: mock.fn(async () => ({ username: "sam", send: dmSend })) } };
  return { interaction, client, addRole, removeRole, welcomeSend, createChannel, dmSend };
}

const contents = (fn) => fn.mock.calls.map((call) => call.arguments[0]?.content);

beforeEach(async () => {
  store = memoryStore();
  await store.putSettings(settingsRow);
  await store.createApplication(appRow);
});

describe("Lemonade Moderator form review", () => {
  it("Accept on the form gives the QA role and the welcome straight away, with no ticket channel", async () => {
    const { interaction, client, addRole, welcomeSend, createChannel, dmSend } = setup("lmod:fok:a1");
    assert.equal(await handleInteraction(client, interaction), true);
    assert.equal(addRole.mock.calls[0].arguments[0], ROLE);
    assert.equal(typeof addRole.mock.calls[0].arguments[1], "string");
    const saved = store.getApplication("a1");
    assert.equal(saved.status, "accepted");
    assert.equal(saved.decidedBy, "600000000000000001");
    assert.equal(createChannel.mock.callCount(), 0);
    assert.equal(welcomeSend.mock.calls[0].arguments[0].content, `Welcome to QA, <@${APPLICANT}>!`);
    assert.equal(dmSend.mock.callCount(), 1);
    assert.ok(contents(interaction.followUp).includes(`Accepted: they got the QA role and a welcome in <#${WELCOME}>.`));
  });

  it("a second Accept at the same time leaves the role, but an Accept that lost to a Deny takes it back", async () => {
    for (const [now, removed] of [["accepted", false], ["denied", true]]) {
      store = memoryStore();
      await store.putSettings(settingsRow);
      await store.createApplication(appRow);
      // Someone else decides while the role is being given.
      const { interaction, client, removeRole, welcomeSend } = setup("lmod:fok:a1", { onAddRole: () => store.updateApplication("a1", { status: now }) });
      await handleInteraction(client, interaction);
      assert.equal(removeRole.mock.callCount(), removed ? 1 : 0, now);
      assert.equal(welcomeSend.mock.callCount(), 0);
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

  it("takes applications without a ticket category set", async () => {
    assert.deepEqual(missingSettings(await getLemonadeModSettings()), []);
  });
});
