'use strict';
// tests/panel-react-queue.test.js — React v2 admin-panel emoji queue.
// Dummy sockets only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-react-test-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === '@whiskeysockets/baileys') {
        return { delay: (ms) => new Promise(r => setTimeout(r, ms)), generateMessageID: () => 'TESTID' };
    }
    return origLoad.call(this, req, ...rest);
};
const queue = require('../lib/panel-react-queue');
const chauto = require('../lib/chauto');
const gcauto = require('../lib/gcauto');

const CH = '120363111111111111@newsletter';
const CH2 = '120363222222222222@newsletter';
const GC = '120363333333333333@g.us';
const LINK = 'https://whatsapp.com/channel/0029VbTestCode';

function fakeSock(num, opts = {}) {
    const s = {
        user: { id: `${num}:1@s.whatsapp.net` },
        reacts: [], groupReacts: [], subscribes: 0,
        async subscribeNewsletterUpdates() { s.subscribes++; return { duration: 3600 }; },
        async newsletterReactMessage(jid, serverId, emoji) {
            if (opts.reactFail) throw new Error(opts.reactFail);
            s.reacts.push({ jid, serverId, emoji });
        },
        async sendMessage(jid, content) {
            if (opts.groupFail) throw new Error(opts.groupFail);
            if (content && content.react) s.groupReacts.push({ jid, emoji: content.react.text, id: content.react.key.id });
            return {};
        },
    };
    return s;
}
const socks = (n, opts = {}) => Array.from({ length: n }, (_, i) =>
    fakeSock('92300000' + String(10000 + i), i === (opts.failIndex ?? -1) ? { reactFail: '403 forbidden', groupFail: '403 forbidden' } : {}));
const post = (jid, serverId) => ({
    key: { remoteJid: jid, id: 'MSG' + serverId },
    newsletterServerId: serverId,
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'post' },
});
const groupMsg = (id) => ({
    key: { remoteJid: GC, id, fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'salam' },
});
function reset(active) {
    chauto._resetForTest();
    gcauto._resetForTest();
    global.activeSockets = new Map(active.map(s => [s.user.id.split(':')[0], s]));
    global.__ownChannelJids = new Set();
    global.__panelGroupJids = new Set();
    // queue state saaf: naya DATA_DIR file hata kar
    for (const f of ['panel-react-queue.json', 'chauto.json', 'gcauto.json']) {
        try { fs.rmSync(path.join(process.env.DATA_DIR, f), { force: true }); } catch (_) {}
    }
    chauto._resetForTest(); gcauto._resetForTest();
    queue._resetForTest();
}

test('queue list: 66 slots, 👀 do dafa, order user wala', () => {
    assert.equal(queue.EMOJIS.length, 66);
    assert.equal(new Set(queue.EMOJIS).size, 65);
    assert.equal(queue.EMOJIS[0], '🥂');
    assert.equal(queue.EMOJIS[3], '👀');
    assert.equal(queue.EMOJIS[12], '👀');
    assert.equal(queue.EMOJIS[65], '💀');
    assert.equal(queue.VERSION, 'React v2');
});

test('33 users: post1 pehle 33, post2 agle 33, post3 bache hue + cycle shuru', async () => {
    const active = socks(33);
    reset(active);
    global.__ownChannelJids.add(CH);
    // stale purani registry (4 emoji) — panel queue jeetegi
    chauto.set(CH, ['❤️', '🔥', '😍', '😂'], 'x', LINK);

    const r1 = await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    assert.deepEqual({ ok: r1.ok, fail: r1.fail, total: r1.total }, { ok: 33, fail: 0, total: 33 });
    assert.equal(r1.panelQueue, true);
    assert.deepEqual(active.map(s => s.reacts[0].emoji), queue.EMOJIS.slice(0, 33));

    const r2 = await chauto.handlePost(active[0], post(CH, '2'), 'notify');
    assert.equal(r2.ok, 33);
    assert.deepEqual(active.map(s => s.reacts[1].emoji), queue.EMOJIS.slice(33, 66));

    const r3 = await chauto.handlePost(active[0], post(CH, '3'), 'notify');
    assert.equal(r3.ok, 33);
    assert.deepEqual(active.map(s => s.reacts[2].emoji), queue.EMOJIS.slice(0, 33));
    assert.equal(queue.offsetFor(CH), 33);
});

test('per-channel pointer: dusra channel apni queue shuru se chalata hai', async () => {
    const active = socks(5);
    reset(active);
    global.__ownChannelJids.add(CH); global.__ownChannelJids.add(CH2);
    await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    await chauto.handlePost(active[0], post(CH2, '1'), 'notify');
    assert.deepEqual(active.map(s => s.reacts[1].emoji), queue.EMOJIS.slice(0, 5));
    assert.equal(queue.offsetFor(CH), 5);
    assert.equal(queue.offsetFor(CH2), 5);
});

test('100 users: sab react, 66 emoji cycle/divide', async () => {
    const active = socks(100);
    reset(active);
    global.__ownChannelJids.add(CH);
    const r = await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    assert.deepEqual({ ok: r.ok, fail: r.fail, total: r.total }, { ok: 100, fail: 0, total: 100 });
    assert.deepEqual(active.map(s => s.reacts[0].emoji),
        Array.from({ length: 100 }, (_, i) => queue.EMOJIS[i % 66]));
    assert.equal(queue.offsetFor(CH), 34);
});

test('ek session fail: baqi sab react, crash nahi, queue aage badhti hai', async () => {
    const active = socks(10, { failIndex: 3 });
    reset(active);
    global.__ownChannelJids.add(CH);
    const r = await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    assert.equal(r.ok, 9);
    assert.equal(r.fail, 1);
    assert.equal(queue.offsetFor(CH), 10);
});

test('ghair-panel channel: registry na ho to react nahi; command emoji wese hi', async () => {
    const active = socks(3);
    reset(active);
    assert.equal((await chauto.handlePost(active[0], post(CH, '1'), 'notify')).skipped, 'not-registered');
    assert.equal(active.reduce((a, s) => a + s.reacts.length, 0), 0);
    chauto.set(CH, ['❤️', '🔥'], 'x', LINK);
    const r = await chauto.handlePost(active[0], post(CH, '2'), 'notify');
    assert.equal(r.panelQueue, false);
    assert.deepEqual(active.map(s => s.reacts[0].emoji), ['❤️', '🔥', '❤️']);
});

test('panel channel registry mein na bhi ho to react jata hai', async () => {
    const active = socks(4);
    reset(active);
    global.__ownChannelJids.add(CH);
    const r = await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    assert.equal(r.ok, 4);
    assert.deepEqual(active.map(s => s.reacts[0].emoji), queue.EMOJIS.slice(0, 4));
});

test('panel group: sab users queue se react, duplicate dispatch nahi, agli message par bache emoji', async () => {
    const active = socks(33);
    reset(active);
    global.__panelGroupJids.add(GC);
    gcauto.set(GC, ['❤️', '🔥'], { name: 'stale' });   // stale list panel queue se haaregi
    const r1 = await gcauto.handle(active[0], groupMsg('G1'));
    assert.deepEqual({ ok: r1.ok, fail: r1.fail, total: r1.total }, { ok: 33, fail: 0, total: 33 });
    assert.deepEqual(active.map(s => s.groupReacts[0].emoji), queue.EMOJIS.slice(0, 33));
    // doosra session wahi message dekhe to dobara nahi
    assert.equal((await gcauto.handle(active[1], groupMsg('G1'))).skipped, 'duplicate');
    const r2 = await gcauto.handle(active[0], groupMsg('G2'));
    assert.equal(r2.ok, 33);
    assert.deepEqual(active.map(s => s.groupReacts[1].emoji), queue.EMOJIS.slice(33, 66));
});

test('panel group ek fail: baqi react; ghair-panel group par queue nahi', async () => {
    const active = socks(6, { failIndex: 2 });
    reset(active);
    global.__panelGroupJids.add(GC);
    const r = await gcauto.handle(active[0], groupMsg('G1'));
    assert.deepEqual({ ok: r.ok, fail: r.fail }, { ok: 5, fail: 1 });

    const before = active.reduce((a, s) => a + s.groupReacts.length, 0);
    reset(active);
    const r2 = await gcauto.handle(active[0], groupMsg('G2'));
    assert.equal(r2.skipped, 'not-registered');
    assert.equal(active.reduce((a, s) => a + s.groupReacts.length, 0), before);
});

test('queue pointer restart (fresh require) par bhi rehta hai', async () => {
    const active = socks(7);
    reset(active);
    global.__ownChannelJids.add(CH);
    await chauto.handlePost(active[0], post(CH, '1'), 'notify');
    delete require.cache[require.resolve('../lib/panel-react-queue')];
    const fresh = require('../lib/panel-react-queue');
    assert.equal(fresh.offsetFor(CH), 7);
});
