// Status Broadcast v1 tests (mock, no WhatsApp)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sb = require('../lib/status-broadcast');

// caption: link + through bot owner
assert.ok(sb.buildCaption('https://ahmadshahzadmd.vercel.app', 'AhmadShahzad-MD').includes('https://ahmadshahzadmd.vercel.app'));
assert.ok(sb.buildCaption('hello', 'AhmadShahzad-MD').includes('through bot owner'));
assert.ok(sb.buildCaption('', 'AhmadShahzad-MD').includes('AhmadShahzad-MD'));

// content kinds
assert.strictEqual(sb.buildContent({ text: 'x' }).text.includes('through bot owner'), true);
const img = sb.buildContent({ text: 'cap', media: { kind: 'image', mimetype: 'image/jpeg', dataB64: Buffer.from('img').toString('base64') } });
assert.ok(Buffer.isBuffer(img.image) && img.caption.includes('cap'));
const vid = sb.buildContent({ media: { kind: 'video', dataB64: Buffer.from('vid').toString('base64') } });
assert.ok(Buffer.isBuffer(vid.video));

// audience: recent chats + status participants + own, groups/lid bahar
const chats = new Map([
  ['923001111111@s.whatsapp.net', [{}]],
  ['120363000000@g.us', [{}]],
  ['status@broadcast', [{ key: { participant: '923002222222@s.whatsapp.net' } }]],
]);
const sock = { user: { id: '923003333333:5@s.whatsapp.net' }, ahmadStore: { chats },
  sent: null, async sendMessage(jid, content, opts) { this.sent = { jid, content, opts }; return { key: { id: 'ST1' } }; } };
const aud = sb.audienceJids(sock);
assert.ok(aud.includes('923001111111@s.whatsapp.net'));
assert.ok(aud.includes('923002222222@s.whatsapp.net'));
assert.ok(aud.includes('923003333333@s.whatsapp.net'));
assert.ok(!aud.some(j => j.endsWith('@g.us')));

(async () => {
  const r = await sb.postStatus(sock, { text: 'https://ahmadshahzadmd.vercel.app', botName: 'AhmadShahzad-MD' });
  assert.strictEqual(sock.sent.jid, 'status@broadcast');
  assert.ok(sock.sent.content.text.includes('through bot owner'));
  assert.strictEqual(r.audience, aud.length);
  assert.deepStrictEqual(sock.sent.opts.statusJidList, aud);
  await assert.rejects(() => sb.postStatus(null, { text: 'x' }), /offline/);

  // main/panel/plugin wiring + marker
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(main.includes("statusBroadcast: 'Status Broadcast v1'"));
  assert.ok(main.includes("/api/panel/statusbroadcast"));
  assert.ok(!main.includes('global.__statusBroadcast'));   // Panel Tool v1: command band, sirf panel
  assert.ok(main.includes("it.kind === 'status'"));
  const panel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
  assert.ok(panel.includes('toolStatus') && panel.includes('/api/panel/tool'));
  const plug = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'botstatus.js'), 'utf8');
  assert.ok(!plug.includes("pattern: 'botstatus'"));   // .botstatus command nahi hai
  console.log('status-broadcast.test.js ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
