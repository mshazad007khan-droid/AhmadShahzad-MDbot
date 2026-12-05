'use strict';

/**
 * Clean view-once helper for AhmadShahzad-MDbot.
 * Uses ONLY the bot's existing official @whiskeysockets/baileys.
 * It does NOT contain code from qadeerxtechxbaileys (removed from npm
 * as malicious, GHSA-r2j9-vr45-qcx8) and must never be swapped for it.
 *
 * Honest limit: this can only reveal media WhatsApp actually delivered
 * to the linked device (message content + a non-empty mediaKey).
 * If WhatsApp sends an empty view_once envelope, there are no bytes
 * to download and no plugin code can recover them.
 */

const MEDIA_TYPES = [
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage',
];

const SEND_KIND = {
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
};

function unwrapMessage(message, depth) {
  let current = message || null;
  let guard = typeof depth === 'number' ? depth : 0;
  while (current && guard < 8) {
    const inner =
      (current.viewOnceMessage && current.viewOnceMessage.message) ||
      (current.viewOnceMessageV2 && current.viewOnceMessageV2.message) ||
      (current.viewOnceMessageV2Extension &&
        current.viewOnceMessageV2Extension.message) ||
      (current.ephemeralMessage && current.ephemeralMessage.message) ||
      (current.deviceSentMessage && current.deviceSentMessage.message) ||
      (current.documentWithCaptionMessage &&
        current.documentWithCaptionMessage.message);
    if (!inner) break;
    current = inner;
    guard += 1;
  }
  return current;
}

function extractViewOnce(msg) {
  if (!msg || !msg.message) return null;
  const unwrapped = unwrapMessage(msg.message);
  if (!unwrapped) return null;
  for (const mediaType of MEDIA_TYPES) {
    const media = unwrapped[mediaType];
    if (media) {
      return {
        mediaType,
        media,
        caption: media.caption || '',
        mimetype: media.mimetype || undefined,
        fileName: media.fileName || undefined,
        ptt: Boolean(media.ptt),
      };
    }
  }
  return null;
}

function isViewOnceUnavailable(msg) {
  if (!msg) return false;
  // Empty envelope: WhatsApp withheld the content from this device.
  if (!msg.message && msg.key && msg.key.isViewOnce) return true;
  const found = extractViewOnce(msg);
  if (!found) return false;
  const key = found.media && found.media.mediaKey;
  const emptyKey =
    !key ||
    (typeof key === 'string' && key.length === 0) ||
    (Buffer.isBuffer(key) && key.length === 0) ||
    (key instanceof Uint8Array && key.length === 0);
  return emptyKey;
}

async function revealViewOnce(sock, msg, targetJid, options) {
  const opts = options || {};
  if (!sock || typeof sock.sendMessage !== 'function') {
    throw new TypeError('revealViewOnce: sock.sendMessage is required');
  }
  const jid = targetJid || (msg && msg.key && msg.key.remoteJid);
  if (!jid) throw new TypeError('revealViewOnce: target Jid is required');

  if (isViewOnceUnavailable(msg)) {
    const err = new Error(
      'View-once media was not delivered to this linked device ' +
        '(empty envelope / empty mediaKey). It can only be opened on the phone.'
    );
    err.code = 'VIEW_ONCE_UNAVAILABLE';
    throw err;
  }

  const found = extractViewOnce(msg);
  if (!found) {
    const err = new Error('No view-once media found in this message.');
    err.code = 'VIEW_ONCE_NOT_FOUND';
    throw err;
  }

  const download =
    opts.downloadMediaMessage ||
    require('@whiskeysockets/baileys').downloadMediaMessage;
  if (typeof download !== 'function') {
    throw new TypeError('downloadMediaMessage is not available in Baileys');
  }

  const buffer = await download(
    { key: msg.key, message: { [found.mediaType]: found.media } },
    'buffer',
    {},
    {
      logger: opts.logger,
      reuploadRequest:
        sock.updateMediaMessage &&
        sock.updateMediaMessage.bind(sock),
    }
  );

  if (!buffer || buffer.length === 0) {
    const err = new Error('View-once download returned no data.');
    err.code = 'VIEW_ONCE_EMPTY_DOWNLOAD';
    throw err;
  }

  const kind = SEND_KIND[found.mediaType];
  const content = { [kind]: buffer };
  if (found.caption && kind !== 'audio' && kind !== 'sticker') {
    content.caption = found.caption;
  }
  if (found.mimetype) content.mimetype = found.mimetype;
  if (kind === 'document' && found.fileName) {
    content.fileName = found.fileName;
  }
  if (kind === 'audio') content.ptt = found.ptt;

  return sock.sendMessage(jid, content, opts.sendOptions || {});
}

module.exports = {
  unwrapMessage,
  extractViewOnce,
  isViewOnceUnavailable,
  revealViewOnce,
};
