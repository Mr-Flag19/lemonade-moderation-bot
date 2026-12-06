/**
 * Its settings from the environment, with a .env file in the project folder
 * read first when there is one (a variable already set in the environment wins):
 *   DISCORD_TOKEN  the bot's token (required to start)
 *   GUILD_ID       the one server it works in (it leaves any other)
 *   DATA_FILE      where it keeps its data (default: data/store.json in the project folder)
 *   LOG_LEVEL      debug, info (default), warn or error
 * Read on each call, so nothing is read until it's needed.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/** The server it's for when GUILD_ID isn't set. */
export const DEFAULT_GUILD_ID = "1324506639289548840";

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** KEY=value lines; # comments and blank lines skipped; one pair of surrounding quotes removed. Pure, exported for tests. */
export function parseEnvFile(text) {
  const values = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2];
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, "").trim();
    values[match[1]] = value;
  }
  return values;
}

let loaded = false;

/** Reads .env once (variables already in the environment are kept). */
export function loadEnvFile(file = path.join(PROJECT_DIR, ".env")) {
  if (loaded) return;
  loaded = true;
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnvFile(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function read(name) {
  loadEnvFile();
  const value = process.env[name]?.trim();
  return value ? value : null;
}

export function discordToken() {
  return read("DISCORD_TOKEN");
}

export function guildId() {
  return read("GUILD_ID") ?? DEFAULT_GUILD_ID;
}

export function dataFile() {
  const set = read("DATA_FILE");
  return set ? path.resolve(set) : path.join(PROJECT_DIR, "data", "store.json");
}

export function logLevel() {
  return read("LOG_LEVEL") ?? "info";
}
