// Channel Group Broadcast v1 tests (mock, no WhatsApp)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cg = require('../lib/channel-group-broadcast');

const me = '923003333333';
function mkSock(groups) {
  return {
    user: { id: me + ':5@s.whatsapp.net' },
    sent: [],
    async groupFetchAllParticipating() { return groups; },
    async sendMessage(jid, content) { this.sent.push({ jid, content }); return { key: { id: 'x' } }; },
    // Group Status v1: groups par asal group status relay hota hai
    async relayMessage(jid, message, opts) {
      const inner = message.groupStatusMessageV2.message;
      const content = inner.extendedTextMessage ? { text: inner.extendedTextMessage.text }
        : inner.videoMessage ? { video: Buffer.from('vid'), caption: inner.videoMessage.caption || 'through bot owner' }
        : { text: '' };
      this.sent.push({ jid, content, groupStatus: true, opts });
    }
  };
}
const groups = {
  '111@g.us': { subject: 'Admin Group', participants: [{ id: me + '@s.whatsapp.net', admin: 'admin' }] },
  '222@g.us': { subject: 'Member Group', participants: [{ id: me + '@s.whatsapp.net' }] },
  '333@g.us': { subject: 'Announce Member', announce: true, participants: [{ id: me + '@s.whatsapp.net' }] },
  '444@g.us': { subject: 'Announce Admin', announce: true, participants: [{ id: me + '@s.whatsapp.net', admin: 'superadmin' }] },
};
const adminChannels = async () => new Map([
  ['120363111@newsletter', 'Mera Channel'],
  ['120363222@newsletter', 'Dusra Channel'],
]);

(async () => {
  // discover: announce-only member group bahar, baqi sab groups andar
  const sock = mkSock(groups);
  const d = await cg.discoverTargets(sock, { adminChannels });
  assert.strictEqual(d.channels.length, 2);
  assert.deepStrictEqual(d.groups.map(g => g.jid).sort(), ['111@g.us', '222@g.us', '444@g.us']);
  assert.strictEqual(d.skippedAnnounce, 1);
  assert.strictEqual(d.groups.find(g => g.jid === '111@g.us').admin, true);
  assert.strictEqual(d.groups.find(g => g.jid === '222@g.us').admin, false);

  // post: channels + groups, caption through bot owner, counts
  const claimed = new Set();
  const sentCh = [];
  const stats = await cg.postToTargets(sock,
    { text: 'https://ahmadshahzadmd.vercel.app', botName: 'AhmadShahzad-MD' },
    { adminChannels, claimed, gapMs: 0, sendChannel: async (jid, c) => { sentCh.push({ jid, c }); } });
  assert.strictEqual(stats.channels.ok, 2);
  assert.strictEqual(stats.groups.ok, 3);
  assert.strictEqual(stats.groups.skippedAnnounce, 1);
  assert.ok(sentCh[0].c.text.includes('through bot owner'));
  assert.ok(sock.sent.every(x => x.content.text.includes('ahmadshahzadmd.vercel.app')));

  // duplicate: dusra user same channel/group admin ho to dobara post nahi
  const sock2 = mkSock(groups);
  const stats2 = await cg.postToTargets(sock2, { text: 'x' },
    { adminChannels, claimed, gapMs: 0, sendChannel: async () => { throw new Error('dup channel par send nahi hona chahiye'); } });
  assert.strictEqual(stats2.channels.dup, 2);
  assert.strictEqual(stats2.groups.dup, 3);
  assert.strictEqual(sock2.sent.length, 0);

  // fail ginna: ek channel fail, baqi ok
  const sock3 = mkSock({});
  const stats3 = await cg.postToTargets(sock3, { text: 'x' },
    { adminChannels, claimed: new Set(), gapMs: 0,
      sendChannel: async (jid) => { if (jid.includes('111')) throw new Error('not authorized 403'); } });
  assert.strictEqual(stats3.channels.ok, 1);
  assert.strictEqual(stats3.channels.fail, 1);
  assert.strictEqual(stats3.fails.length, 1);

  // media content
  const sock4 = mkSock({ '111@g.us': groups['111@g.us'] });
  await cg.postToTargets(sock4,
    { media: { kind: 'video', mimetype: 'video/mp4', dataB64: Buffer.from('vid').toString('base64') } },
    { adminChannels: async () => new Map(), claimed: new Set(), gapMs: 0,
      groupStatusDeps: { baileys: { prepareWAMessageMedia: async (c) => ({ videoMessage: { caption: c.caption } }) } } });
  assert.ok(Buffer.isBuffer(sock4.sent[0].content.video));
  assert.ok(sock4.sent[0].content.caption.includes('through bot owner'));

  await assert.rejects(() => cg.postToTargets(null, { text: 'x' }), /offline/);

  // notify summary channel/group counts
  const notify = require('../lib/notify');
  const it = { id: 't1', kind: 'chgr', text: 'x', createdAt: new Date().toISOString(), targets: ['1', '2'], delivered: { 1: 1 }, failed: {} };
  notify.markResult(it, '1', { channels: { ok: 2, fail: 1 }, groups: { ok: 5, fail: 0 } });
  notify.markResult(it, '2', { channels: { ok: 1, fail: 0 }, groups: { ok: 3, fail: 2 } });
  const sum = notify.summary(it);
  assert.strictEqual(sum.chOk, 3); assert.strictEqual(sum.chFail, 1);
  assert.strictEqual(sum.grOk, 8); assert.strictEqual(sum.grFail, 2);

  // main/panel/plugin wiring + marker
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(main.includes("channelGroupBroadcast: 'Channel Group Broadcast v1'"));
  assert.ok(main.includes('/api/panel/channelgroupbroadcast'));
  assert.ok(main.includes('global.__channelGroupBroadcast = createChannelGroupBroadcast'));
  assert.ok(main.includes("it.kind === 'chgr'"));
  assert.ok(main.includes("statusBroadcast: 'Status Broadcast v1'"));   // purana status waisa hi
  const panel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
  assert.ok(panel.includes('ntChGr') && panel.includes('/api/panel/channelgroupbroadcast'));
  assert.ok(panel.includes('ntStatus'));   // status button bhi raha
  const plug = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'botchgr.js'), 'utf8');
  assert.ok(plug.includes("pattern: 'botchgr'") && plug.includes('isCreator'));
  console.log('channel-group-broadcast.test.js ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
