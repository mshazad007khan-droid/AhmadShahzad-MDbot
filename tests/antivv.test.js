'use strict';
// tests/antivv.test.js — .antivv on/off end-to-end (upsert path).
// Android identity par WhatsApp view-once media bhejta hai (mediaKey bhari hui):
// is test mein wahi shakal bhejte hain aur check karte hain ke
//   1) view-once cache bharti hai (.vv ka rasta), aur
//   2) .antivv on ho to media owner ke DM mein khud aa jati hai,
//   3) .antivv off ho to kuch nahi bheja jata.
// Baileys stub hai (Module._load); DATA_DIR temp hai — asli data ko haath nahi.
// NOTE: ye test node_modules wali copy (bot-audit / Railway) mein chalta hai,
// kyunke extras-hooks ke saath bgmusic/voicechanger/chauto waghera load hote hain.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('module');
const { EventEmitter } = require('node:events');

// DATA_DIR sab se pehle — botsettings + extras-hooks require ke waqt padhte hain
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'antivv-test-'));

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@whiskeysockets/baileys') {
    return {
      downloadContentFromMessage: async () => (async function* () { yield Buffer.from('vo-bytes'); })(),
      downloadMediaMessage: async () => Buffer.from('vo-bytes'),
      getContentType: (m) => (m && Object.keys(m)[0]) || 'conversation',
      generateMessageID: () => '3EB0TESTID123',
    };
  }
  return origLoad.call(this, req, ...rest);
};

const extras = require('../lib/extras-hooks');
const settings = require('../lib/botsettings');
Module._load = origLoad;

const OWNER = '923264931117';
const SENDER = '923001234567';

function fakeConn() {
  const sent = [];
  const conn = {
    user: { id: `${OWNER}@s.whatsapp.net` },
    ev: new EventEmitter(),
    sendMessage: async (jid, content) => {
      sent.push({ jid, content });
      return { key: { id: 'SENT1' } };
    },
    updateMediaMessage: async () => ({}),
  };
  return { conn, sent };
}

function viewOnceMek(id) {
  return {
    key: {
      remoteJid: `${SENDER}@s.whatsapp.net`,
      id,
      fromMe: false,
      participant: `${SENDER}@s.whatsapp.net`,
    },
    message: {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            mediaKey: Buffer.from([9, 9, 9]),
            mimetype: 'image/jpeg',
            caption: 'test-vo',
            viewOnce: true,
          },
        },
      },
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('.antivv on: view-once aate hi owner DM mein image aati hai + cache bharta hai', async () => {
  const { conn, sent } = fakeConn();
  settings.set(conn, 'antivv', true);
  extras.attach(conn, { loadMessage: async () => null });
  conn.ev.emit('messages.upsert', { messages: [viewOnceMek('VO-ON-1')], type: 'notify' });
  await sleep(1200);

  // 1) cache (.vv ka rasta)
  const found = extras.findViewOnce({ id: 'VO-ON-1' });
  assert.ok(found && found.item && found.item.buffer, 'view-once cache mein honi chahiye');
  assert.equal(found.item.buffer.toString(), 'vo-bytes');
  assert.equal(found.item.kind, 'image');

  // 2) owner DM mein auto-forward
  const dm = sent.filter((s) => s.jid === `${OWNER}@s.whatsapp.net` && s.content && s.content.image);
  assert.equal(dm.length, 1, 'owner DM mein ek image jani chahiye, mili: ' + sent.length);
  assert.equal(dm[0].content.image.toString(), 'vo-bytes');
});

test('.antivv off: view-once cache hoti hai, DM mein kuch nahi jata', async () => {
  const { conn, sent } = fakeConn();
  settings.set(conn, 'antivv', false);
  extras.attach(conn, { loadMessage: async () => null });
  conn.ev.emit('messages.upsert', { messages: [viewOnceMek('VO-OFF-1')], type: 'notify' });
  await sleep(1200);

  const found = extras.findViewOnce({ id: 'VO-OFF-1' });
  assert.ok(found && found.item && found.item.buffer, 'cache off par bhi bharni chahiye');
  const dm = sent.filter((s) => s.jid === `${OWNER}@s.whatsapp.net` && s.content && s.content.image);
  assert.equal(dm.length, 0, 'antivv off par DM mein kuch nahi jana chahiye');
});
