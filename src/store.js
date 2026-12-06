/**
 * Where Lemonade Moderator keeps its data: one JSON file (data/store.json, or
 * DATA_FILE), read once at startup and kept in memory. Every change is made
 * in memory first (so a check and the change it guards happen together, with
 * nothing in between) and then saved: saves run one at a time, each writes
 * the whole file to a temporary file and renames it over the old one, so the
 * file is never half written. A save that's asked for while one runs is
 * folded into the next one, which has every change made until it starts.
 *
 * What it holds:
 *   settings      one object (settings.js reads it with the defaults filled in), with the status post's id
 *   applications  QA applications, by id
 *   cases         punishments from /timeout, /ban and /warn, by id (numbered per server)
 *   caseCounters  the last case number given in each server, so numbers never repeat
 *   timers        unbans and SOTW removals still to do, by "<type>:<guildId>:<userId>"
 *
 * Reads return copies, so a row someone holds doesn't change under them.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { dataFile } from "./env.js";

/** The settings a new store starts with (guildId is set from GUILD_ID). */
export const DEFAULT_SETTINGS = {
  open: true,
  guildId: null,
  checksChannelId: null,
  formChannelId: null,
  roleId: null,
  welcomeChannelId: null,
  staffRoleIds: null,
  minMessages: 150,
  minDays: 14,
  reapplyDays: 30,
  questions: null,
  introMessage: null,
  denyMessage: null,
  acceptMessage: null,
  welcomeMessage: null,
  logChannelId: null,
  sotwRoleId: null,
  statusChannelId: null,
  statusOpenMessage: null,
  statusClosedMessage: null,
  /** The status post it last posted, and where (status.js); not a setting. */
  statusPostId: null,
  statusPostChannelId: null,
};

const empty = () => ({ version: 1, settings: null, applications: {}, cases: {}, caseCounters: {}, timers: {} });

/** Fields saved as ISO text that are Dates in memory. */
const DATES = {
  settings: ["updatedAt"],
  applications: ["decidedAt", "createdAt", "updatedAt"],
  cases: ["createdAt"],
  timers: ["runAt", "createdAt"],
};

function reviveDates(row, fields) {
  if (!row || typeof row !== "object") return row;
  for (const field of fields) if (typeof row[field] === "string") row[field] = new Date(row[field]);
  return row;
}

const copy = (value) => (value === undefined || value === null ? null : structuredClone(value));

/** Newest first (createdAt, then the order they were added). */
function newest(rows) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.createdAt.getTime() - a.row.createdAt.getTime() || b.index - a.index)
    .map(({ row }) => row);
}

/**
 * A store saved to `file` (null: kept in memory only, for tests).
 * Call load() once before using it.
 */
export function createStore(file) {
  let data = empty();
  let writing = null;
  let queued = null;
  /** updatedAt only ever goes up, so two changes in the same millisecond still differ (flow.js compares it). */
  let lastStamp = 0;
  const stamp = () => {
    lastStamp = Math.max(Date.now(), lastStamp + 1);
    return new Date(lastStamp);
  };

  /** Reads the file (none yet: an empty store). A file that isn't valid JSON is an error, never overwritten. */
  function load() {
    data = empty();
    if (!file || !existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`${file} isn't valid JSON (${error.message}). Fix or move it; it was left as it is.`);
    }
    data = { ...empty(), ...parsed };
    reviveDates(data.settings, DATES.settings);
    for (const key of ["applications", "cases", "timers"]) {
      for (const row of Object.values(data[key] ?? {})) reviveDates(row, DATES[key]);
    }
  }

  async function writeNow() {
    const json = `${JSON.stringify(data, null, 2)}\n`;
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      const handle = await open(tmp, "w");
      try {
        await handle.writeFile(json, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** Saves everything changed so far. One write at a time; calls while one runs share the next write. */
  function save() {
    if (!file) return Promise.resolve();
    if (queued) return queued;
    const before = writing ? writing.catch(() => undefined) : Promise.resolve();
    const run = before
      .then(() => {
        queued = null;
        writing = run;
        return writeNow();
      })
      .finally(() => {
        if (writing === run) writing = null;
      });
    queued = run;
    return run;
  }

  /** Makes a new row and saves it; if the save fails, the row is taken back out and the error thrown. */
  async function insert(collection, key, row) {
    data[collection][key] = row;
    try {
      await save();
    } catch (error) {
      if (data[collection][key] === row) delete data[collection][key];
      throw error;
    }
  }

  return {
    file,
    load,
    save,

    // --- Settings ---------------------------------------------------------------
    getSettings() {
      return copy(data.settings);
    },
    /** Replaces the settings with these (anything left out keeps its saved value). */
    async putSettings(input) {
      data.settings = { ...DEFAULT_SETTINGS, ...data.settings, ...structuredClone(input), updatedAt: stamp() };
      await save();
    },
    /** The status post it last posted, and where (null: none). */
    getStatusPost() {
      return { id: data.settings?.statusPostId ?? null, channelId: data.settings?.statusPostChannelId ?? null };
    },
    /**
     * Saves the status post `next` (null: none) only if the saved one is still `previous`, like a guarded UPDATE.
     * False when it was changed meanwhile (or there are no settings yet).
     */
    async claimStatusPost(previous, next) {
      if (!data.settings || (data.settings.statusPostId ?? null) !== previous) return false;
      Object.assign(data.settings, { statusPostId: next?.id ?? null, statusPostChannelId: next?.channelId ?? null, updatedAt: stamp() });
      await save();
      return true;
    },
    /** A new store's settings: the defaults and this server. Saved settings are left as they are. */
    async ensureSettings(guildId) {
      if (data.settings) return;
      data.settings = { ...DEFAULT_SETTINGS, guildId, updatedAt: stamp() };
      await save();
    },

    // --- Applications -----------------------------------------------------------
    getApplication(id) {
      return copy(data.applications[id]);
    },
    /** Their newest application (only one with one of `statuses` when given). */
    latestApplication(userId, statuses = null) {
      const rows = Object.values(data.applications).filter((row) => row.userId === userId && (!statuses || statuses.includes(row.status)));
      return copy(newest(rows)[0]);
    },
    async createApplication(input) {
      if (data.applications[input.id]) throw new Error(`application ${input.id} already exists`);
      const now = stamp();
      const row = { id: input.id, userId: input.userId, status: input.status, checks: input.checks ?? null, answers: input.answers ?? null, questions: input.questions ?? null, checksMessageId: input.checksMessageId ?? null, formMessageId: input.formMessageId ?? null, decidedBy: input.decidedBy ?? null, decidedAt: input.decidedAt ?? null, createdAt: now, updatedAt: now };
      await insert("applications", row.id, row);
      return copy(row);
    },
    /**
     * Changes an application only if it still matches `where` (its status; its updatedAt; answers: null
     * for "no answers yet"), like a guarded UPDATE. Returns 1 when changed, 0 when not.
     */
    async updateApplicationIf(id, where, change) {
      const row = data.applications[id];
      if (!row) return 0;
      if ("status" in where && row.status !== where.status) return 0;
      if ("updatedAt" in where && row.updatedAt.getTime() !== where.updatedAt.getTime()) return 0;
      if ("answers" in where && where.answers === null && row.answers !== null) return 0;
      Object.assign(row, structuredClone(change), { updatedAt: stamp() });
      await save();
      return 1;
    },
    /** Changes an application whatever its status. Throws when there's no such application. */
    async updateApplication(id, change) {
      const row = data.applications[id];
      if (!row) throw new Error(`no application ${id}`);
      Object.assign(row, structuredClone(change), { updatedAt: stamp() });
      await save();
      return copy(row);
    },

    // --- Cases ------------------------------------------------------------------
    caseCounter(guildId) {
      return data.caseCounters[guildId] ?? 0;
    },
    /** The highest case number used in a server (0: none). */
    topCaseNumber(guildId) {
      let top = 0;
      for (const row of Object.values(data.cases)) if (row.guildId === guildId && row.number > top) top = row.number;
      return top;
    },
    async setCaseCounter(guildId, last) {
      data.caseCounters[guildId] = last;
      await save();
    },
    /** Saves a new case. Throws when that server already has a case with that number. */
    async createCase(input) {
      if (Object.values(data.cases).some((row) => row.guildId === input.guildId && row.number === input.number)) throw new Error(`case #${input.number} already exists in ${input.guildId}`);
      const row = { id: randomUUID(), guildId: input.guildId, number: input.number, type: input.type, userId: input.userId, userTag: input.userTag, moderatorId: input.moderatorId, punishment: input.punishment, reason: input.reason, reasonHistory: input.reasonHistory ?? [], logChannelId: null, logMessageId: null, createdAt: new Date() };
      await insert("cases", row.id, row);
      return copy(row);
    },
    getCase(guildId, number) {
      return copy(Object.values(data.cases).find((row) => row.guildId === guildId && row.number === number));
    },
    getCaseById(id) {
      return copy(data.cases[id]);
    },
    async updateCase(id, change) {
      const row = data.cases[id];
      if (!row) throw new Error(`no case ${id}`);
      Object.assign(row, structuredClone(change));
      await save();
      return copy(row);
    },
    /** Someone's cases in a server numbered below `number`, newest first. */
    previousCases(guildId, userId, number) {
      return Object.values(data.cases)
        .filter((row) => row.guildId === guildId && row.userId === userId && row.number < number)
        .sort((a, b) => b.number - a.number)
        .map(copy);
    },

    // --- Timers -----------------------------------------------------------------
    getTimer(id) {
      return copy(data.timers[id]);
    },
    /** Saves a timer, or deletes it when `timer` is null. */
    async putTimer(id, timer) {
      if (!timer) {
        if (!data.timers[id]) return;
        delete data.timers[id];
        await save();
        return;
      }
      const createdAt = data.timers[id]?.createdAt ?? new Date();
      data.timers[id] = { id, type: timer.type, guildId: timer.guildId, userId: timer.userId, roleId: timer.roleId ?? null, caseNumber: timer.caseNumber ?? null, runAt: new Date(timer.runAt), createdAt };
      await save();
    },
    /** Timers due by `now`, soonest first, at most `take`. */
    dueTimers(now, take = 100) {
      return Object.values(data.timers)
        .filter((row) => row.runAt.getTime() <= now.getTime())
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())
        .slice(0, take)
        .map(copy);
    },
  };
}

let current = null;

/** The store everything uses: DATA_FILE, loaded the first time it's asked for. */
export function getStore() {
  if (!current) {
    const store = createStore(dataFile());
    store.load();
    current = store;
  }
  return current;
}

/** Uses another store from now on (tests). */
export function setStore(store) {
  current = store;
}
