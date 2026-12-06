import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GUILD, memoryStore } from "./helpers.js";
import { createStore, DEFAULT_SETTINGS } from "../src/store.js";
import { reserveCaseNumber } from "../src/moderation.js";
import { getLemonadeModSettings } from "../src/settings.js";

const dir = mkdtempSync(path.join(tmpdir(), "lemonade-moderator-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
const fileStore = () => {
  const store = createStore(path.join(dir, `sub-${++n}`, "store.json"));
  store.load();
  return store;
};
const reload = (store) => {
  const again = createStore(store.file);
  again.load();
  return again;
};

describe("store: saving", () => {
  it("starts empty when there's no file yet, and writes nothing until something changes", () => {
    const store = fileStore();
    assert.equal(store.getSettings(), null);
    assert.deepEqual(readdirSync(dir).filter((name) => name === `sub-${n}`), []);
  });

  it("saves through a temporary file and renames it, leaving no temporary files behind", async () => {
    const store = fileStore();
    await store.ensureSettings(GUILD);
    const files = readdirSync(path.dirname(store.file));
    assert.deepEqual(files, ["store.json"]);
    const saved = JSON.parse(readFileSync(store.file, "utf8"));
    assert.equal(saved.settings.guildId, GUILD);
    assert.equal(saved.settings.minMessages, 150);
  });

  it("reloads exactly what was saved, Dates included", async () => {
    const store = fileStore();
    await store.ensureSettings(GUILD);
    await store.createApplication({ id: "a1", userId: "500000000000000001", status: "checks", checks: { passed: true, failures: [] }, checksMessageId: "700000000000000001" });
    await store.updateApplicationIf("a1", { status: "checks" }, { status: "form", questions: ["Q?"], answers: null, decidedBy: "600000000000000001", decidedAt: new Date("2026-12-01T00:00:00Z") });
    await store.createCase({ guildId: GUILD, number: 1, type: "warn", userId: "500000000000000001", userTag: "sam", moderatorId: "600000000000000001", punishment: "Warn", reason: "spam" });
    await store.putTimer("sotw:x:y", { type: "sotw", guildId: GUILD, userId: "500000000000000001", roleId: "400000000000000001", runAt: new Date("2026-12-10T00:00:00Z") });
    await store.claimPaper({ messageId: "800000000000000001", guildId: GUILD, channelId: "200000000000000001" });

    const again = reload(store);
    assert.deepEqual(again.getSettings(), store.getSettings());
    assert.deepEqual(again.getApplication("a1"), store.getApplication("a1"));
    assert.ok(again.getApplication("a1").decidedAt instanceof Date);
    assert.ok(again.getApplication("a1").updatedAt instanceof Date);
    assert.deepEqual(again.getCase(GUILD, 1), store.getCase(GUILD, 1));
    assert.ok(again.getCase(GUILD, 1).createdAt instanceof Date);
    assert.deepEqual(again.getTimer("sotw:x:y"), store.getTimer("sotw:x:y"));
    assert.ok(again.getTimer("sotw:x:y").runAt instanceof Date);
    assert.ok(again.getPaper("800000000000000001"));
  });

  it("keeps every change when many are made at once (saves run one at a time)", async () => {
    const store = fileStore();
    await Promise.all(Array.from({ length: 50 }, (_, i) => store.createApplication({ id: `a${i}`, userId: `5000000000000000${String(i).padStart(2, "0")}`, status: "checks" })));
    const again = reload(store);
    for (let i = 0; i < 50; i++) assert.ok(again.getApplication(`a${i}`), `a${i}`);
    assert.deepEqual(readdirSync(path.dirname(store.file)), ["store.json"]);
  });

  it("never overwrites a data file it can't read", () => {
    const file = path.join(dir, "broken.json");
    writeFileSync(file, "{ not json");
    const store = createStore(file);
    assert.throws(() => store.load(), /isn't valid JSON/);
    assert.equal(readFileSync(file, "utf8"), "{ not json");
  });

  it("starts new settings with the defaults and the server, and leaves saved ones alone", async () => {
    const store = fileStore();
    await store.ensureSettings(GUILD);
    assert.deepEqual({ ...store.getSettings(), updatedAt: undefined }, { ...DEFAULT_SETTINGS, guildId: GUILD, updatedAt: undefined });
    await store.putSettings({ minMessages: 5 });
    await store.ensureSettings("100000000000000002");
    assert.equal(store.getSettings().guildId, GUILD);
    assert.equal(store.getSettings().minMessages, 5);
  });

  it("reads hand back copies, so a row someone holds doesn't change under them", async () => {
    const store = memoryStore();
    await store.createApplication({ id: "a1", userId: "500000000000000001", status: "form", answers: [] });
    const held = store.getApplication("a1");
    await store.updateApplication("a1", { answers: ["x"] });
    assert.deepEqual(held.answers, []);
  });
});

describe("store: what the bot relies on", () => {
  it("never repeats a case number, across a reload too", async () => {
    const store = fileStore();
    const { setStore } = await import("../src/store.js");
    setStore(store);
    const first = await Promise.all(Array.from({ length: 10 }, () => reserveCaseNumber(GUILD)));
    assert.deepEqual([...first].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    setStore(reload(store));
    assert.equal(await reserveCaseNumber(GUILD), 11);
    // Numbers are per server.
    assert.equal(await reserveCaseNumber("100000000000000002"), 1);
  });

  it("refuses a second case with the same number in a server", async () => {
    const store = memoryStore();
    const input = { guildId: GUILD, number: 3, type: "warn", userId: "500000000000000001", userTag: "sam", moderatorId: "600000000000000001", punishment: "Warn", reason: "spam" };
    await store.createCase(input);
    await assert.rejects(() => store.createCase(input), /already exists/);
    await store.createCase({ ...input, guildId: "100000000000000002" });
  });

  it("claims a paper copy once, and frees it for a retry", async () => {
    const store = fileStore();
    const paper = { messageId: "800000000000000001", guildId: GUILD, channelId: "200000000000000001" };
    const results = await Promise.all([store.claimPaper(paper), store.claimPaper(paper), store.claimPaper(paper)]);
    assert.deepEqual(results.sort(), [false, false, true]);
    assert.ok(reload(store).getPaper(paper.messageId));
    await store.freePaper(paper.messageId);
    assert.equal(reload(store).getPaper(paper.messageId), null);
    assert.equal(await store.claimPaper(paper), true);
  });

  it("moves an application only from the status it expects", async () => {
    const store = memoryStore();
    await store.createApplication({ id: "a1", userId: "500000000000000001", status: "form_review" });
    const moves = await Promise.all([store.updateApplicationIf("a1", { status: "form_review" }, { status: "accepted" }), store.updateApplicationIf("a1", { status: "form_review" }, { status: "denied" })]);
    assert.deepEqual(moves, [1, 0]);
    assert.equal(store.getApplication("a1").status, "accepted");
    assert.equal(await store.updateApplicationIf("missing", { status: "form" }, { status: "cancelled" }), 0);
  });

  it("saves an answer only on the version it read (two quick DMs can't both answer one question)", async () => {
    const store = memoryStore();
    await store.createApplication({ id: "a1", userId: "500000000000000001", status: "form", answers: [] });
    const read = store.getApplication("a1");
    assert.equal(await store.updateApplicationIf("a1", { status: "form", updatedAt: read.updatedAt }, { answers: ["one"] }), 1);
    assert.equal(await store.updateApplicationIf("a1", { status: "form", updatedAt: read.updatedAt }, { answers: ["two"] }), 0);
    assert.deepEqual(store.getApplication("a1").answers, ["one"]);
  });

  it("only fills in answers that are still empty", async () => {
    const store = memoryStore();
    await store.createApplication({ id: "a1", userId: "500000000000000001", status: "form", answers: null });
    assert.equal(await store.updateApplicationIf("a1", { status: "form", answers: null }, { answers: [] }), 1);
    assert.equal(await store.updateApplicationIf("a1", { status: "form", answers: null }, { answers: [] }), 0);
  });

  it("finds someone's newest application, and their newest active one", async () => {
    const store = memoryStore();
    await store.createApplication({ id: "old", userId: "500000000000000001", status: "denied" });
    await store.createApplication({ id: "new", userId: "500000000000000001", status: "cancelled" });
    assert.equal(store.latestApplication("500000000000000001").id, "new");
    assert.equal(store.latestApplication("500000000000000001", ["checks", "form", "form_review"]), null);
    assert.equal(store.latestApplication("500000000000000009"), null);
  });

  it("returns due timers soonest first, including ones long overdue", async () => {
    const store = memoryStore();
    const timer = (runAt) => ({ type: "sotw", guildId: GUILD, userId: "500000000000000001", roleId: "400000000000000001", runAt });
    await store.putTimer("b", timer(new Date(5000)));
    await store.putTimer("a", timer(new Date(1000)));
    await store.putTimer("c", timer(new Date(9_000_000_000_000)));
    assert.deepEqual(store.dueTimers(new Date(6000)).map((t) => t.id), ["a", "b"]);
    await store.putTimer("a", null);
    assert.deepEqual(store.dueTimers(new Date(6000)).map((t) => t.id), ["b"]);
  });

  it("reads the settings' server from GUILD_ID, with the defaults filled in", async () => {
    const store = memoryStore();
    await store.putSettings({ guildId: "100000000000000099", reapplyDays: 2 });
    const settings = await getLemonadeModSettings();
    assert.equal(settings.guildId, GUILD);
    assert.equal(settings.reapplyDays, 2);
    assert.equal(settings.minMessages, 150);
    assert.equal(settings.questions.length, 6);
  });
});
