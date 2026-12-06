/** Shared by the tests: an in-memory store and a deep partial match. */
import assert from "node:assert/strict";
import { createStore, setStore } from "../src/store.js";

export const GUILD = "100000000000000001";

/** Every test file runs in its own process: the set server is GUILD, and nothing reads or writes data/store.json. */
process.env.GUILD_ID = GUILD;

/** A fresh store kept in memory only, used by everything from now on. */
export function memoryStore() {
  const store = createStore(null);
  store.load();
  setStore(store);
  return store;
}

/** Fails unless `actual` has every field of `expected` (nested objects compared the same way, arrays and the rest exactly). */
export function assertMatch(actual, expected, message) {
  for (const [key, value] of Object.entries(expected)) {
    if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) assertMatch(actual?.[key], value, message ?? key);
    else assert.deepStrictEqual(actual?.[key], value, message ?? key);
  }
}
