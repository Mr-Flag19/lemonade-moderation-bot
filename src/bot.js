/**
 * Lemonade Moderator: a Discord bot that takes Lemonade QA applications in one
 * server, GUILD_ID (the flow is in flow.js), set up there with /config by
 * anyone with Manage Server (config.js).
 *
 * It leaves any other server it's added to. It reads DMs (the application
 * form), so it needs the Message Content intent, which Discord's message
 * search also needs.
 *
 * It also moderates the set server (moderation.js): /timeout, /ban, /warn,
 * /slowmode, /sotw, /purge and /resetnick, registered there only (with /config), with a case log
 * and timers for temporary bans and the SOTW role (GuildModeration tells it
 * about unbans by hand).
 *
 * A status post in the status channel says whether applications are open,
 * kept as the newest message there (status.js; GuildMessages).
 */
import { ChannelType, Client, Events, GatewayIntentBits, Partials } from "discord.js";
import { logger } from "./logger.js";
import { getLemonadeModSettings } from "./settings.js";
import { handleDm, handleInteraction } from "./flow.js";
import { handleBanRemove, handleModerationInteraction, registerModerationCommands, startModerationTimers, stopModerationTimers } from "./moderation.js";
import { handleConfigInteraction } from "./config.js";
import { handleStatusChannelMessage, handleStatusPostDelete, stopStatusPost, syncStatusPost } from "./status.js";

let bot = null;

export function getLemonadeModBot() {
  return bot?.isReady() ? bot : null;
}

/** The set server, as the bot sees it (null when it isn't in it). */
export function lemonadeModGuild(guildId) {
  return guildId ? (getLemonadeModBot()?.guilds.cache.get(guildId) ?? null) : null;
}

/** Leaves every server but the set one (it's only ever meant to be there), and puts its commands in the set one. */
export async function leaveOtherServers() {
  const client = getLemonadeModBot();
  const { guildId } = await getLemonadeModSettings();
  if (!client || !guildId) return;
  for (const guild of client.guilds.cache.values()) {
    if (guild.id === guildId) continue;
    await guild.leave().catch((error) => logger.warn({ err: error, guildId: guild.id }, "lemonade moderator: couldn't leave a server that isn't the set one"));
    logger.info({ guildId: guild.id }, "lemonade moderator: left a server that isn't the set one");
  }
  if (!client.guilds.cache.has(guildId)) logger.warn({ guildId }, "lemonade moderator: it isn't in the set server yet (GUILD_ID): add it with the invite link in the README");
  await registerModerationCommands(client);
}

/** Logs in with this token. Never throws: false when it couldn't log in. */
export async function startLemonadeModBot(token) {
  if (!token || bot) return false;
  const client = new Client({
    // Every message it sends gets a nonce Discord checks, so a request discord.js retries after a slow answer can't post it twice.
    enforceNonce: true,
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildModeration, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages, GatewayIntentBits.GuildMessages],
    // discord.js needs Partials.Channel to emit DMs at all; Message lets a delete of an uncached message (the status post after a restart) through.
    partials: [Partials.Channel, Partials.Message],
  });
  const failed = (what) => (error) => logger.warn({ err: error }, `lemonade moderator: ${what} failed`);
  client.on(Events.MessageCreate, (message) => {
    // Bots' messages don't move the status post either (status.js).
    if (message.author.bot) return;
    if (message.channel.type === ChannelType.DM) void handleDm(client, message).catch(failed("a DM"));
    else if (message.inGuild()) void handleStatusChannelMessage(client, message).catch(failed("a status channel message"));
  });
  client.on(Events.InteractionCreate, (interaction) => {
    void (async () => (await handleConfigInteraction(interaction)) || (await handleModerationInteraction(interaction)) || (await handleInteraction(client, interaction)))().catch(async (error) => {
      failed("a button")(error);
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) await interaction.reply({ content: "Something went wrong. Try again in a moment.", flags: 64 }).catch(() => undefined);
    });
  });
  client.on(Events.MessageDelete, (message) => handleStatusPostDelete(client, message));
  client.on(Events.GuildBanRemove, (ban) => void handleBanRemove(ban.guild.id, ban.user.id).catch(failed("an unban")));
  // Only the set server's invite should add it: anywhere else, it leaves.
  client.on(Events.GuildCreate, (guild) => {
    void (async () => {
      const { guildId } = await getLemonadeModSettings();
      if (guild.id !== guildId) {
        await guild.leave().catch(() => undefined);
        logger.info({ guildId: guild.id }, "lemonade moderator: added to a server that isn't the set one, left");
      } else {
        await registerModerationCommands(client);
        void syncStatusPost(client, "startup");
      }
    })().catch(failed("joining a server"));
  });
  client.once(Events.ClientReady, () => {
    logger.info({ tag: client.user?.tag, guilds: client.guilds.cache.size }, "lemonade moderator ready");
    if (bot !== client) return;
    startModerationTimers(client);
    // Before leaving other servers: a server changed while it was off still has the old post, which it can only delete while there.
    void syncStatusPost(client, "startup").then(() => leaveOtherServers().catch(failed("leaving other servers")));
  });
  client.on(Events.Error, (error) => logger.warn({ err: error }, "lemonade moderator client error"));
  bot = client;
  try {
    await client.login(token);
    return true;
  } catch (error) {
    logger.error({ err: error }, "lemonade moderator couldn't log in: check DISCORD_TOKEN (and that the Message Content intent is on)");
    bot = null;
    await client.destroy().catch(() => undefined);
    return false;
  }
}

export async function stopLemonadeModBot() {
  stopModerationTimers();
  stopStatusPost();
  await bot?.destroy().catch(() => undefined);
  bot = null;
}
