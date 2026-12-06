/**
 * What Lemonade Moderator posts (pure builders). Custom ids start with "lmod:":
 *   lmod:apply                    Apply for QA, under the DM intro
 *   lmod:fcancel:<app>            Cancel, under a form question
 *   lmod:fsend:<app>              Send application, under the answers
 *   lmod:cok|cno:<app>            Approve / Deny on the auto-check post
 *   lmod:fok|fno:<app>            Accept / Deny on the form post (Accept gives the QA role)
 * (lmod:tok, tno and tclose were the removed ticket's buttons: never reuse them.)
 * Every builder returns { content?, embeds, components?, allowedMentions }: it fits a new message, a reply and an edit alike.
 */
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

export const LMOD_COLORS = { brand: 0xf5c542, pending: 0x5865f2, good: 0x57f287, bad: 0xed4245, grey: 0x99aab5 };

const NO_PINGS = { parse: [] };

function cut(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function row(...buttons) {
  return new ActionRowBuilder().addComponents(...buttons);
}

function button(id, label, style) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

export function introMessage(text) {
  return {
    embeds: [new EmbedBuilder().setColor(LMOD_COLORS.brand).setTitle("Lemonade QA").setDescription(cut(text, 4000))],
    components: [row(button("lmod:apply", "Apply for QA", ButtonStyle.Success))],
    allowedMentions: NO_PINGS,
  };
}

export function questionMessage(appId, question, index, total) {
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(LMOD_COLORS.pending)
        .setAuthor({ name: `Question ${index + 1} of ${total}` })
        .setDescription(cut(question, 4000))
        .setFooter({ text: "Reply here with your answer." }),
    ],
    components: [row(button(`lmod:fcancel:${appId}`, "Cancel application", ButtonStyle.Danger))],
    allowedMentions: NO_PINGS,
  };
}

/** Room left for answer fields in one embed: Discord allows 6000 characters across a message's embeds. */
const ANSWER_BUDGET = 4500;

/** Question and answer pairs as embed fields that fit together in one embed (each answer cut evenly when they're long;
 *  answersFile has them in full). Pure, exported for tests. */
export function answerFields(qa, budget = ANSWER_BUDGET) {
  const pairs = qa.slice(0, 24).map((p, i) => ({ name: cut(`${i + 1}. ${p.question}`, 200), value: p.answer || "-" }));
  const names = pairs.reduce((n, p) => n + p.name.length, 0);
  let room = Math.max(0, budget - names);
  // Short answers stay whole; what's left is shared out between the long ones.
  const sorted = [...pairs].sort((a, b) => a.value.length - b.value.length);
  const limit = new Map();
  sorted.forEach((p, i) => {
    const share = Math.min(1024, Math.floor(room / (sorted.length - i)));
    const keep = Math.min(p.value.length, share);
    limit.set(p.name, keep);
    room -= keep;
  });
  return pairs.map((p) => ({ name: p.name, value: cut(p.value, Math.max(1, limit.get(p.name) ?? 1024)) }));
}

/** The full answers as a text file, when the embed had to cut any. Pure. */
export function answersFile(qa) {
  const cutAny = answerFields(qa).some((f, i) => f.value !== (qa[i]?.answer || "-"));
  if (!cutAny) return [];
  const text = qa.map((p, i) => `${i + 1}. ${p.question}\n${p.answer}`).join("\n\n");
  return [new AttachmentBuilder(Buffer.from(text, "utf8"), { name: "answers.txt" })];
}

export function confirmMessage(appId, qa) {
  return {
    embeds: [new EmbedBuilder().setColor(LMOD_COLORS.pending).setTitle("Your answers").setDescription("Check them, then send your application to staff.").addFields(answerFields(qa))],
    components: [row(button(`lmod:fsend:${appId}`, "Send application", ButtonStyle.Success), button(`lmod:fcancel:${appId}`, "Cancel application", ButtonStyle.Danger))],
    allowedMentions: NO_PINGS,
  };
}

function who(userId, userName) {
  return `<@${userId}> (${userName}, \`${userId}\`)`;
}

/** The checks as lines for staff: each one with ✅ or ❌. Pure, exported for tests. */
export function checkLines(checks, minMessages, minDays) {
  const days = checks.joinedAt ? Math.floor((Date.parse(checks.at) - Date.parse(checks.joinedAt)) / 86_400_000) : null;
  return [
    `${checks.inServer ? "✅" : "❌"} In the server`,
    `${checks.messages !== null && checks.messages >= minMessages ? "✅" : "❌"} Messages in the server: ${checks.messages ?? "couldn't count"} (needs ${minMessages}+)`,
    `${checks.inServer && days !== null && days >= minDays ? "✅" : "❌"} Time in the server: ${days === null ? "unknown" : `${days} days`}${checks.joinedAt ? `, joined <t:${Math.floor(Date.parse(checks.joinedAt) / 1000)}:D>` : ""} (needs ${minDays}+)`,
  ];
}

/** A staff decision shown on a post: { label, by, good }. */

function checksEmbed(input) {
  const { checks } = input;
  const embed = new EmbedBuilder()
    .setColor(input.decision ? (input.decision.good ? LMOD_COLORS.good : LMOD_COLORS.bad) : checks.passed ? LMOD_COLORS.good : LMOD_COLORS.bad)
    .setTitle(checks.passed ? "QA application: passed the auto-checks" : "QA application: failed the auto-checks")
    .setDescription(cut(`${who(input.userId, input.userName)}\n\n${checkLines(checks, input.minMessages, input.minDays).join("\n")}`, 4000))
    .setTimestamp(new Date(checks.at));
  if (checks.failures.length) embed.addFields({ name: "Why it failed", value: cut(checks.failures.map((f) => `- ${f}`).join("\n"), 1024) });
  if (input.decision) embed.addFields({ name: input.decision.label, value: `<@${input.decision.by}>` });
  return embed;
}

export function checksPost(input) {
  return {
    embeds: [checksEmbed(input)],
    components: input.decision ? [] : [row(button(`lmod:cok:${input.appId}`, "Approve", ButtonStyle.Success), button(`lmod:cno:${input.appId}`, "Deny", ButtonStyle.Danger))],
    allowedMentions: NO_PINGS,
  };
}

function answersEmbed(title, input) {
  const summary = input.checks ? (input.checks.passed ? "Passed the auto-checks." : `Failed the auto-checks: ${input.checks.failures.join(" ")}`) : "";
  const embed = new EmbedBuilder()
    .setColor(input.decision ? (input.decision.good ? LMOD_COLORS.good : LMOD_COLORS.bad) : LMOD_COLORS.pending)
    .setTitle(title)
    .setDescription(cut(`${who(input.userId, input.userName)}${summary ? `\n-# ${summary}` : ""}`, 1000))
    .addFields(answerFields(input.qa));
  if (input.decision) embed.addFields({ name: input.decision.label, value: `<@${input.decision.by}>` });
  return embed;
}

export function formPost(input) {
  return {
    embeds: [answersEmbed("QA application form", input)],
    components: input.decision ? [] : [row(button(`lmod:fok:${input.appId}`, "Accept", ButtonStyle.Success), button(`lmod:fno:${input.appId}`, "Deny", ButtonStyle.Danger))],
    allowedMentions: NO_PINGS,
  };
}

/** A plain message from the bot in their DMs. */
export function dmText(text) {
  return { embeds: [new EmbedBuilder().setColor(LMOD_COLORS.brand).setTitle("Lemonade QA").setDescription(cut(text, 4000))], allowedMentions: NO_PINGS };
}
