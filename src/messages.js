/**
 * What Lemonade Moderator posts (pure builders). Custom ids start with "lmod:":
 *   lmod:apply                    Start application, under the apply message in the apply channel (older DM intros have the same button)
 *   lmod:fcancel:<app>            Cancel, under a form question
 *   lmod:fsend:<app>              Send application, under the answers
 *   lmod:fok|fno:<app>            Accept / Deny on the form post (Accept gives the QA role)
 * (lmod:tok, tno, tclose, cok and cno were removed steps' buttons: never reuse them.)
 * Every builder returns { content?, embeds, components?, allowedMentions }: it fits a new message, a reply and an edit alike.
 */
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

export const LMOD_COLORS = { brand: 0xf5c542, pending: 0xf5c542, good: 0x57f287, bad: 0xed4245, grey: 0x99aab5 };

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

/** Who the apply message and its replies come from. */
export const TEAM_NAME = "Lemonade Administration Team";

/** The Lemonade emoji shown on the Start application button (the same one as in the apply message's text). */
const APPLY_BUTTON_EMOJI = { id: "1515133940321616005", name: "Lemonade" };

/** The message in the apply channel with the Start application button. */
export function applyPanelMessage(text) {
  return {
    embeds: [new EmbedBuilder().setColor(LMOD_COLORS.brand).setTitle("Lemonade QA Applications").setDescription(cut(text, 4000)).setFooter({ text: `${TEAM_NAME} • QA Applications` })],
    components: [row(button("lmod:apply", "Start application", ButtonStyle.Success).setEmoji(APPLY_BUTTON_EMOJI))],
    allowedMentions: NO_PINGS,
  };
}

/** A link that opens someone's DM with the bot. */
export function dmLink(dmChannelId) {
  return `https://discord.com/channels/@me/${dmChannelId}`;
}

/** The private (ephemeral) reply to Start application: what happened, with a link button to the application in their DMs when there is one. */
export function applyReply(text, dmChannelId) {
  const components = dmChannelId ? [row(new ButtonBuilder().setLabel("Open application").setStyle(ButtonStyle.Link).setURL(dmLink(dmChannelId)))] : [];
  return { content: text, components, allowedMentions: NO_PINGS };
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

/** `decision` is a staff decision shown on the post: { label, by, good }. */
function answersEmbed(title, input) {
  const { checks } = input;
  const summary = checks ? `**Auto-checks: ${checks.passed ? "passed" : "failed"}**\n${checkLines(checks, input.minMessages, input.minDays).join("\n")}` : "";
  const embed = new EmbedBuilder()
    .setColor(input.decision ? (input.decision.good ? LMOD_COLORS.good : LMOD_COLORS.bad) : LMOD_COLORS.pending)
    .setTitle(title)
    .setDescription(cut(`${who(input.userId, input.userName)}${summary ? `\n\n${summary}` : ""}`, 1000))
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

/** The DM an accepted applicant gets: an alert with the server's icon, the accept text from /config as its body. */
export function acceptDm(text, guild) {
  const name = guild?.name ?? "Lemonade";
  const embed = new EmbedBuilder().setColor(LMOD_COLORS.brand).setTitle("✈️ Alert").setDescription(cut(text, 4000)).setFooter({ text: `${name} Staff • QA Alert` });
  const icon = guild?.iconURL?.({ size: 256 });
  if (icon) embed.setThumbnail(icon);
  return { embeds: [embed], allowedMentions: NO_PINGS };
}

/** A plain message from the bot in their DMs. */
export function dmText(text) {
  return { embeds: [new EmbedBuilder().setColor(LMOD_COLORS.brand).setTitle("Lemonade QA").setDescription(cut(text, 4000))], allowedMentions: NO_PINGS };
}
