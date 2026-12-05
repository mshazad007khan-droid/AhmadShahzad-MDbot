'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractViewOnce,
  isViewOnceUnavailable,
  revealViewOnce,
} = require('../lib/viewonce-clean');

const imageMsg = {
  key: { remoteJid: '123@s.whatsapp.net', id: 'ABC' },
  message: {
    viewOnceMessageV2: {
      message: {
        imageMessage: {
          mediaKey: Buffer.from([1, 2, 3]),
          caption: 'hello',
          mimetype: 'image/jpeg',
          viewOnce: true,
        },
      },
    },
  },
};

test('extracts viewOnceMessageV2 image', () => {
  const found = extractViewOnce(imageMsg);
  assert.equal(found.mediaType, 'imageMessage');
  assert.equal(found.caption, 'hello');
});

test('empty envelope is unavailable', () => {
  assert.equal(
    isViewOnceUnavailable({ key: { isViewOnce: true } }),
    true
  );
});

test('empty mediaKey is unavailable', () => {
  const msg = JSON.parse(JSON.stringify(imageMsg));
  msg.message.viewOnceMessageV2.message.imageMessage.mediaKey = '';
  assert.equal(isViewOnceUnavailable(msg), true);
});

test('reveal downloads and resends as normal image', async () => {
  let sent = null;
  const sock = {
    sendMessage: async (jid, content) => {
      sent = { jid, content };
      return { ok: true };
    },
  };
  const result = await revealViewOnce(sock, imageMsg, null, {
    downloadMediaMessage: async () => Buffer.from('img-bytes'),
  });
  assert.equal(result.ok, true);
  assert.equal(sent.jid, '123@s.whatsapp.net');
  assert.equal(sent.content.caption, 'hello');
  assert.equal(sent.content.image.toString(), 'img-bytes');
});

test('reveal refuses empty envelope with clear code', async () => {
  const sock = { sendMessage: async () => ({}) };
  await assert.rejects(
    revealViewOnce(sock, { key: { remoteJid: '1@s.whatsapp.net', isViewOnce: true } }),
    (err) => err.code === 'VIEW_ONCE_UNAVAILABLE'
  );
});
