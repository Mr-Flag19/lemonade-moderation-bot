/**
 * Starts Lemonade Moderator: reads .env, loads the data file, logs in.
 * `npm start` runs this file; everything else is in bot.js and the modules it imports.
 */
import { dataFile, discordToken, guildId } from "./env.js";
import { logger } from "./logger.js";
import { getStore } from "./store.js";
import { startLemonadeModBot, stopLemonadeModBot } from "./bot.js";

async function main() {
  process.on("unhandledRejection", (reason) => {
    logger.error({ err: reason }, "unhandled promise rejection");
  });
  let crashing = false;
  process.on("uncaughtException", (error) => {
    logger.error({ err: error }, "uncaught exception: saving and exiting");
    if (crashing) return;
    crashing = true;
    setTimeout(() => process.exit(1), 3_000).unref();
    void Promise.allSettled([getStore().save(), stopLemonadeModBot()]).then(() => process.exit(1));
  });

  const token = discordToken();
  if (!token) {
    logger.error("DISCORD_TOKEN isn't set. Copy .env.example to .env and put the bot's token in it (see README.md).");
    process.exitCode = 1;
    return;
  }

  let store;
  try {
    store = getStore();
    // A new data file starts with the default settings and this server; the rest is set with /config.
    await store.ensureSettings(guildId());
  } catch (error) {
    logger.error({ err: error, file: dataFile() }, "couldn't read or write the data file");
    process.exitCode = 1;
    return;
  }
  logger.info({ guildId: guildId(), dataFile: dataFile() }, "lemonade moderator starting");

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, "lemonade moderator stopping");
    await stopLemonadeModBot();
    await store.save().catch((error) => logger.error({ err: error }, "couldn't save the data file while stopping"));
    process.exit(0);
  };
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));

  if (!(await startLemonadeModBot(token))) process.exitCode = 1;
}

void main();
