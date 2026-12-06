/**
 * A small console logger, called like pino: logger.warn({ err, guildId }, "what happened")
 * or logger.info("what happened"). One line per call: time, level, message and the
 * other fields as JSON; an err's stack follows on the next lines.
 */
import { logLevel } from "./env.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function errorText(err) {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function write(level, first, second) {
  if (LEVELS[level] < (LEVELS[logLevel()] ?? LEVELS.info)) return;
  const fields = first && typeof first === "object" ? first : null;
  const msg = typeof first === "string" ? first : typeof second === "string" ? second : "";
  const { err, ...rest } = fields ?? {};
  let line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${msg}`;
  if (Object.keys(rest).length) {
    try {
      line += ` ${JSON.stringify(rest, (_, value) => (typeof value === "bigint" ? value.toString() : value))}`;
    } catch {
      // Fields that can't be shown are left out.
    }
  }
  if (err !== undefined) line += `\n  ${errorText(err).replace(/\n/g, "\n  ")}`;
  (level === "warn" || level === "error" ? console.error : console.log)(line);
}

export const logger = {
  debug: (first, second) => write("debug", first, second),
  info: (first, second) => write("info", first, second),
  warn: (first, second) => write("warn", first, second),
  error: (first, second) => write("error", first, second),
};
