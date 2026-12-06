/**
 * How the paper command's copy shows a message's text and attachments
 * (paper.js): its own parts plus those of a message forwarded into it, and
 * the attachments re-uploaded so they keep working after the original is deleted.
 */
import { AttachmentBuilder } from "discord.js";

/** The server's upload limit by boost tier. Exported for tests. */
export function uploadLimitBytes(message) {
  const tier = message.guild?.premiumTier ?? 0;
  return tier >= 3 ? 100 * 1024 * 1024 : tier === 2 ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
}

/** Safe file name for attachment:// references. Exported for tests. */
export function fileName(name, index) {
  const clean = name.replace(/[^\w.-]/g, "_").slice(-80);
  return `${index}_${clean || "file"}`;
}

/**
 * What a post shows of a message: its own text, files, link previews and
 * sticker, plus those of a message forwarded into it. A forward's own text
 * and attachments are empty; Discord keeps the forwarded message in a
 * snapshot, so without this a forwarded photo or video showed nothing.
 * Exported for tests.
 */
export function shownParts(message) {
  const forwarded = message.messageSnapshots.first();
  return {
    content: message.content || forwarded?.content || "",
    attachments: [...message.attachments.values(), ...(forwarded?.attachments.values() ?? [])],
    embeds: [...message.embeds, ...(forwarded?.embeds ?? [])],
    sticker: message.stickers.first() ?? forwarded?.stickers.first(),
  };
}

/**
 * A message's attachments to re-upload with a post (up to the server's
 * upload limit and 10 files) so they show just like the original and keep
 * working after it's deleted: images go in the embed via attachment://
 * (up to 4), videos and other files play/download below it. Anything too
 * big is linked instead. Exported for tests.
 */
export function reuploads(message, attachments) {
  let budget = uploadLimitBytes(message);
  const files = [];
  const images = [];
  const linked = [];
  attachments.forEach((attachment, index) => {
    if (files.length < 10 && attachment.size <= budget) {
      budget -= attachment.size;
      const name = fileName(attachment.name, index);
      files.push(new AttachmentBuilder(attachment.url, { name, description: attachment.description ?? undefined }));
      if (attachment.contentType?.startsWith("image/") && images.length < 4) images.push(`attachment://${name}`);
    } else {
      linked.push(`[${attachment.name.replace(/[[\]]/g, "")}](${attachment.url})`);
    }
  });
  return { files, images, linked };
}
