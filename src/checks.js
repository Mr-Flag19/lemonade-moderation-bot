/**
 * Lemonade Moderator's auto-checks: how many messages someone has in the
 * whole set server and how long they've been in it. Counting uses Discord's guild message search (it needs Read Message
 * History and the Message Content intent), so it only sees channels the bot
 * can read. The results only ever go to staff, with the answers, never to the applicant.
 */
import { DiscordAPIError } from "discord.js";
import { logger } from "./logger.js";

const DAY_MS = 86_400_000;

/** One search request, waiting out "index not ready yet" (202, code 110000) a few times. Null: Discord couldn't answer. */
function searcher(client, guildId) {
  return async (query) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const body = await client.rest.get(`/guilds/${guildId}/messages/search`, { query });
        if (typeof body.total_results === "number") return body.total_results;
        await new Promise((resolve) => setTimeout(resolve, Math.min(10, Math.max(1, body.retry_after ?? 2)) * 1000));
      } catch (error) {
        logger.warn({ err: error, guildId, status: error instanceof DiscordAPIError ? error.status : undefined }, "lemonade moderator: message search failed");
        return null;
      }
    }
    return null;
  };
}

/** Messages they sent anywhere in the server (that the bot can read). */
function countMessages(search, userId) {
  return search(new URLSearchParams({ author_id: userId, include_nsfw: "true", limit: "1" }));
}

/** Pure: turns what was found into pass/fail with the reasons staff see. Exported for tests. */
export function evaluateChecks(input) {
  const failures = [];
  if (!input.inServer) failures.push("Not in the server.");
  if (input.messages === null) failures.push("Couldn't count their messages (Discord's search didn't answer).");
  else if (input.messages < input.minMessages) failures.push(`Only ${input.messages} messages (needs ${input.minMessages}+).`);
  if (input.inServer) {
    const days = input.joinedAt ? (input.now.getTime() - input.joinedAt.getTime()) / DAY_MS : 0;
    if (!input.joinedAt) failures.push("Couldn't tell when they joined.");
    else if (days < input.minDays) failures.push(`In the server for ${Math.floor(days)} days (needs ${input.minDays}+).`);
  }
  return {
    at: input.now.toISOString(),
    inServer: input.inServer,
    messages: input.messages,
    joinedAt: input.joinedAt?.toISOString() ?? null,
    failures,
    passed: failures.length === 0,
  };
}

/** Runs every check on them in the set server. */
export async function runChecks(client, guild, userId, settings) {
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  const search = searcher(client, guild.id);
  const messages = await countMessages(search, userId);
  return evaluateChecks({ inServer: Boolean(member), messages, joinedAt: member?.joinedAt ?? null, minMessages: settings.minMessages, minDays: settings.minDays, now: new Date() });
}
