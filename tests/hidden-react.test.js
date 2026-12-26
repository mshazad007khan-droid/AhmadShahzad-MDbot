'use strict';
// tests/hidden-react.test.js — Hidden React v1 (.fakechreact/.gcreact/.gcstatreact)
// Dummy sockets only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-react-test-'));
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
const reactor = require('../lib/reactor');
const core = require('../ahmadcore');
require('../plugins/zzzz-hidden-react');

const CH = '120363111111111111@newsletter';
const GC = '120363333333333333@g.us';
const LINK = 'https://whatsapp.com/channel/0029VbTestCode/1673';

let groupMembers = [];
function fakeSock(num, opts = {}) {
    const s = {
        user: { id: `${num}:1@s.whatsapp.net` },
        reacts: [], groupReacts: [],
        async subscribeNewsletterUpdates() { return { duration: 3600 }; },
        async newsletterReactMessage(jid, serverId, emoji) {
            if (opts.reactFail) throw new Error(opts.reactFail);
            s.reacts.push({ jid, serverId, emoji });
        },
        async groupMetadata() {
            return { participants: groupMembers.map(n => ({ id: `${n}@s.whatsapp.net` })) };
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
function reset(active) {
    for (const f of ['panel-react-queue.json', 'chauto.json', 'gcauto.json', 'gcstatreact.json']) {
        try { fs.rmSync(path.join(process.env.DATA_DIR, f), { force: true }); } catch (_) {}
    }
    chauto._resetForTest(); gcauto._resetForTest(); queue._resetForTest();
    global.activeSockets = new Map(active.map(s => [s.user.id.split(':')[0], s]));
    global.__ownChannelJids = new Set();
    global.__panelGroupJids = new Set();
    groupMembers = active.map(s => s.user.id.split(':')[0]);
    reactor.resolveChannelLink = async () => ({ ok: true, channelJid: CH, serverId: '1673' });
}
async function run(pattern, args, opts = {}) {
    const replies = [];
    const mek = opts.mek || { key: { remoteJid: opts.from || GC, id: 'CMD1', fromMe: true }, message: { conversation: '.' + pattern } };
    const ctx = {
        args, from: opts.from || GC, isGroup: opts.isGroup !== false,
        isOwner: opts.owner !== false, isCreator: opts.owner !== false, isMe: opts.owner !== false,
        senderNumber: '9230000010000', sender: '9230000010000@s.whatsapp.net',
        reply: async (t) => { replies.push(String(t)); },
    };
    await core.findCommand(pattern).function(opts.conn || [...global.activeSockets.values()][0], mek, opts.m || {}, ctx);
    return replies.join('\n');
}
const groupMsg = (id) => ({
    key: { remoteJid: GC, id, fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'salam' },
});

test('hidden: teenon commands menu/cmdlist data mein nahi, desc khaali', () => {
    for (const name of ['fakechreact', 'gcreact', 'gcstatreact']) {
        const c = core.findCommand(name);
        assert.ok(c, name + ' registered');
        assert.equal(c.dontAddCommandList, true, name + ' hidden');
        assert.equal(c.desc, '', name + ' desc khaali');
    }
    // allmenu/carousel wala filter
    const visible = core.commands.filter(c => c.pattern && !c.dontAddCommandList).map(c => c.pattern);
    for (const name of ['fakechreact', 'gcreact', 'gcstatreact']) assert.ok(!visible.includes(name), name + ' visible list mein nahi');
});

test('fakechreact count 10, 33 users: sirf 10 react queue order se, pointer 10 aage', async () => {
    const active = socks(33);
    reset(active);
    global.__ownChannelJids.add(CH);
    const out = await run('fakechreact', [LINK, '10'], { from: '9230000010000@s.whatsapp.net', isGroup: false });
    assert.match(out, /10\* react ho gaye/);
    assert.deepEqual(active.slice(0, 10).map(s => s.reacts[0] && s.reacts[0].emoji), queue.EMOJIS.slice(0, 10));
    assert.equal(active.slice(10).reduce((a, s) => a + s.reacts.length, 0), 0);
    assert.equal(queue.offsetFor(CH), 10);
});

test('fakechreact count 100, 33 users: sab 33 react + honest reply, jhoota count nahi', async () => {
    const active = socks(33);
    reset(active);
    global.__ownChannelJids.add(CH);
    const out = await run('fakechreact', [LINK, '100'], { from: '9230000010000@s.whatsapp.net', isGroup: false });
    assert.match(out, /33\/100\* react ho gaye/);
    assert.match(out, /live bot users sirf \*33\*/);
    assert.equal(active.reduce((a, s) => a + s.reacts.length, 0), 33);
});

test('fakechreact custom emoji: wohi distribute, queue pointer nahi hilta', async () => {
    const active = socks(5);
    reset(active);
    global.__ownChannelJids.add(CH);
    await run('fakechreact', [LINK, '4', '❤️', '🔥'], { from: '9230000010000@s.whatsapp.net', isGroup: false });
    assert.deepEqual(active.slice(0, 4).map(s => s.reacts[0].emoji), ['❤️', '🔥', '❤️', '🔥']);
    assert.equal(queue.offsetFor(CH), 0);
});

test('fakechreact ghair-panel channel reject, react nahi jata', async () => {
    const active = socks(5);
    reset(active);
    const out = await run('fakechreact', [LINK, '5'], { from: '9230000010000@s.whatsapp.net', isGroup: false });
    assert.match(out, /admin panel mein nahi/);
    assert.equal(active.reduce((a, s) => a + s.reacts.length, 0), 0);
});

test('non-owner: teenon commands mana, kuch nahi hota', async () => {
    const active = socks(5);
    reset(active);
    global.__ownChannelJids.add(CH);
    for (const [p, a] of [['fakechreact', [LINK, '5']], ['gcreact', []], ['gcstatreact', ['on']]]) {
        const out = await run(p, a, { owner: false });
        assert.match(out, /Owner only/);
    }
    assert.equal(active.reduce((a, s) => a + s.reacts.length + s.groupReacts.length, 0), 0);
    assert.equal(gcauto.isHiddenReact(GC), false);
});

test('ek session fail: baqi react, crash nahi', async () => {
    const active = socks(10, { failIndex: 3 });
    reset(active);
    global.__ownChannelJids.add(CH);
    const out = await run('fakechreact', [LINK, '10'], { from: '9230000010000@s.whatsapp.net', isGroup: false });
    assert.match(out, /9\* react ho gaye, 1 fail/);
});

test('gcreact reply message: sab group users queue emoji se react', async () => {
    const active = socks(8);
    reset(active);
    const mek = {
        key: { remoteJid: GC, id: 'CMD2', fromMe: true },
        message: { extendedTextMessage: { text: '.gcreact', contextInfo: { stanzaId: 'TARGET1', participant: '923111111111@s.whatsapp.net' } } },
    };
    const out = await run('gcreact', [], { mek });
    assert.match(out, /8\* react ho gaye/);
    assert.deepEqual(active.map(s => s.groupReacts[0].emoji), queue.EMOJIS.slice(0, 8));
    assert.ok(active.every(s => s.groupReacts[0].id === 'TARGET1'));
    assert.equal(queue.offsetFor(GC), 8);
});

test('gcreact count cap + group mein na honay wala user skip count ke saath', async () => {
    const active = socks(6);
    reset(active);
    groupMembers = groupMembers.slice(0, 4);   // 2 bot users group mein nahi
    const mek = {
        key: { remoteJid: GC, id: 'CMD3', fromMe: true },
        message: { extendedTextMessage: { text: '.gcreact 100', contextInfo: { stanzaId: 'TARGET2', participant: '923111111111@s.whatsapp.net' } } },
    };
    const out = await run('gcreact', ['100'], { mek });
    assert.match(out, /4\/100\* react ho gaye/);
    assert.match(out, /2 bot users is group mein nahi/);
});

test('gcstatreact on: naya message sab react; off: nahi; status marker', async () => {
    const active = socks(6);
    reset(active);
    let out = await run('gcstatreact', ['status']);
    assert.match(out, /Hidden React v1/);
    assert.match(out, /OFF/);
    out = await run('gcstatreact', ['on']);
    assert.match(out, /GC AUTO-REACT ON/);
    const r1 = await gcauto.handle(active[0], groupMsg('H1'));
    assert.deepEqual({ ok: r1.ok, fail: r1.fail }, { ok: 6, fail: 0 });
    assert.deepEqual(active.map(s => s.groupReacts[0].emoji), queue.EMOJIS.slice(0, 6));
    await run('gcstatreact', ['off']);
    const r2 = await gcauto.handle(active[0], groupMsg('H2'));
    assert.equal(r2.skipped, 'not-registered');
    assert.equal(active.reduce((a, s) => a + s.groupReacts.length, 0), 6);
});

test('gcstatreact + panel group dono on: double react nahi', async () => {
    const active = socks(6);
    reset(active);
    global.__panelGroupJids.add(GC);
    await run('gcstatreact', ['on']);
    const r1 = await gcauto.handle(active[0], groupMsg('H3'));
    assert.equal(r1.ok, 6);
    assert.equal((await gcauto.handle(active[1], groupMsg('H3'))).skipped, 'duplicate');
    assert.equal(active.reduce((a, s) => a + s.groupReacts.length, 0), 6);
});
