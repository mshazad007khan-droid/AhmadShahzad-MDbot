'use strict';
// tests/chauto.test.js — .chstatreact central dispatch / renewal / freshness.
// Dummy sockets only, koi network nahi. Baileys module stub hai (reactor.js
// sirf delay/generateMessageID leta hai; asal react fake socket par jata hai).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chauto-test-'));
const origLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === '@whiskeysockets/baileys') {
        return { delay: (ms) => new Promise(r => setTimeout(r, ms)), generateMessageID: () => 'TESTID' };
    }
    return origLoad.call(this, req, ...rest);
};
const chauto = require('../lib/chauto');

const JID = '120363000000000000@newsletter';
const LINK = 'https://whatsapp.com/channel/0029VbTestCode';

function fakeSock(num, opts = {}) {
    const s = {
        user: { id: `${num}:1@s.whatsapp.net` },
        reacts: [], subscribes: 0, follows: 0,
        async subscribeNewsletterUpdates(jid) {
            s.subscribes++;
            if (opts.subFail) throw new Error(opts.subFail);
            return opts.duration !== undefined ? opts.duration : { duration: 3600 };
        },
        async newsletterReactMessage(jid, serverId, emoji) {
            if (opts.reactFail) throw new Error(opts.reactFail);
            if (opts.failFirstCalls && s.reacts.length + (s.failedCalls || 0) < opts.failFirstCalls) {
                s.failedCalls = (s.failedCalls || 0) + 1;
                throw new Error('503 unavailable');
            }
            s.reacts.push({ jid, serverId, emoji });
        },
        async newsletterFollow() { s.follows++; },
        async newsletterMetadata() {
            if (opts.metaFail) throw new Error(opts.metaFail);
            return { viewer_metadata: { role: opts.role || 'SUBSCRIBER' } };
        },
        async newsletterFetchMessages() {
            if (opts.fetchFail) throw new Error(opts.fetchFail);
            // rc14 raw BinaryNode shape
            return { tag: 'iq', content: [{ tag: 'message_updates', content: (opts.posts || [11, 12]).map(id => ({ tag: 'message', attrs: { server_id: String(id) } })) }] };
        },
    };
    return s;
}
const mek = (serverId, tsSec = Math.floor(Date.now() / 1000)) => ({
    key: { remoteJid: JID, id: 'MSG' + serverId },
    newsletterServerId: serverId,
    messageTimestamp: tsSec,
    message: { conversation: 'post' },
});
function setup(socks) {
    chauto._resetForTest();
    global.activeSockets = new Map(socks.map(s => [s.user.id.split(':')[0], s]));
    assert.equal(chauto.set(JID, ['❤️'], '923001234567@s.whatsapp.net', LINK), true);
}

test('registry: link/by save, restart (fresh require) par bhi rehta hai', () => {
    setup([fakeSock('923000000001')]);
    const cfg = chauto.list()[JID];
    assert.equal(cfg.link, LINK);
    assert.deepEqual(cfg.emojis, ['❤️']);
    delete require.cache[require.resolve('../lib/chauto')];
    const fresh = require('../lib/chauto');
    assert.equal(fresh.list()[JID].link, LINK);
});

test('ensureAll: asal subscribed X/Y counts, follow kabhi nahi', async () => {
    const socks = [fakeSock('923000000001'), fakeSock('923000000002'), fakeSock('923000000003', { subFail: '403 forbidden' })];
    setup(socks);
    const r = await chauto.ensureAll(JID);
    assert.deepEqual({ ok: r.ok, fail: r.fail, total: r.total }, { ok: 2, fail: 1, total: 3 });
    assert.equal(r.errors['403'], 1);
    assert.equal(socks.reduce((a, s) => a + s.follows, 0), 0);
});

test('central dispatch: ek session ki post par SAB react, doosri post par phir sab, duplicate nahi', async () => {
    const socks = [fakeSock('923000000001'), fakeSock('923000000002'), fakeSock('923000000003')];
    setup(socks);
    const t0 = Date.now();
    const r1 = await chauto.handlePost(socks[0], mek('101'), 'notify');
    assert.ok(Date.now() - t0 < 3000, 'sab react 3s ke andar');
    assert.deepEqual({ ok: r1.ok, fail: r1.fail, total: r1.total }, { ok: 3, fail: 0, total: 3 });
    // doosra session wahi post dekhe to duplicate react nahi
    const dup = await chauto.handlePost(socks[1], mek('101'), 'notify');
    assert.equal(dup.skipped, 'duplicate');
    assert.equal(socks[1].reacts.length, 1);
    // agli post par phir sab
    const r2 = await chauto.handlePost(socks[2], mek('102'), 'notify');
    assert.equal(r2.ok, 3);
    for (const s of socks) assert.deepEqual(s.reacts.map(x => x.serverId), ['101', '102']);
    assert.equal(socks.reduce((a, s) => a + s.follows, 0), 0);
});

test('freshness: append/history aur 10min se purani post skip', async () => {
    const socks = [fakeSock('923000000001')];
    setup(socks);
    assert.equal((await chauto.handlePost(socks[0], mek('201'), 'append')).skipped, 'not-notify');
    const old = Math.floor(Date.now() / 1000) - 11 * 60;
    assert.equal((await chauto.handlePost(socks[0], mek('202', old), 'notify')).skipped, 'stale');
    assert.equal(socks[0].reacts.length, 0);
});

test('emoji cycle: multi emoji baant kar, single emoji sab ka wahi', async () => {
    const socks = [fakeSock('923000000001'), fakeSock('923000000002'), fakeSock('923000000003'), fakeSock('923000000004')];
    setup(socks);
    chauto.set(JID, ['❤️', '🔥'], 'x', LINK);
    await chauto.handlePost(socks[0], mek('301'), 'notify');
    assert.deepEqual(socks.map(s => s.reacts[0].emoji), ['❤️', '🔥', '❤️', '🔥']);
    chauto.set(JID, ['😍'], 'x', LINK);
    await chauto.handlePost(socks[0], mek('302'), 'notify');
    assert.deepEqual(socks.map(s => s.reacts[1].emoji), ['😍', '😍', '😍', '😍']);
});

test('403 wala session: fail count + error code saaf, baqi react, follow nahi', async () => {
    const socks = [fakeSock('923000000001'), fakeSock('923000000002', { reactFail: '403 forbidden' })];
    setup(socks);
    const r = await chauto.handlePost(socks[0], mek('401'), 'notify');
    assert.deepEqual({ ok: r.ok, fail: r.fail }, { ok: 1, fail: 1 });
    assert.equal(r.errors['403'], 1);
    assert.equal(socks[1].follows, 0);
});

test('transient fail par ek retry se react ho jata hai', async () => {
    // reactor 3 emoji variants try karta hai — pehli poori attempt (3 calls) fail, retry kamyab
    const socks = [fakeSock('923000000001', { failFirstCalls: 3 })];
    setup(socks);
    const r = await chauto.massReact(JID, '501', ['❤️']);
    assert.equal(r.ok, 1);
    assert.equal(socks[0].reacts.length, 1);
});

test('duration parse + renewal delay (80%, fallback 10min)', () => {
    assert.equal(chauto._parseDurationMs(3600), 3600000);
    assert.equal(chauto._parseDurationMs('600'), 600000);
    assert.equal(chauto._parseDurationMs({ duration: 60 }), 60000);
    assert.equal(chauto._parseDurationMs({ attrs: { duration: '120' } }), 120000);
    assert.equal(chauto._parseDurationMs(3600000), 3600000);   // ms mein aaya
    assert.equal(chauto._parseDurationMs(undefined), null);
    assert.equal(chauto._parseDurationMs({}), null);
    assert.equal(chauto._renewalDelayMs(3600000), 2880000);
    assert.equal(chauto._renewalDelayMs(null), 600000);
});

test('renewal timer: duration khatam hone se pehle dobara subscribe', async () => {
    const socks = [fakeSock('923000000001', { duration: { duration: 1 } })];   // 1s duration -> 800ms par renew
    setup(socks);
    await chauto.ensureAll(JID);
    assert.equal(socks[0].subscribes, 1);
    await new Promise(r => setTimeout(r, 1100));
    assert.ok(socks[0].subscribes >= 2, `renew hua, subscribes=${socks[0].subscribes}`);
});

test('off/remove: registry se gaya, renewal band, post par react nahi', async () => {
    const socks = [fakeSock('923000000001', { duration: { duration: 1 } })];
    setup(socks);
    await chauto.ensureAll(JID);
    assert.equal(chauto.remove(JID), true);
    assert.equal(chauto.list()[JID], undefined);
    const before = socks[0].subscribes;
    await new Promise(r => setTimeout(r, 1100));
    assert.equal(socks[0].subscribes, before);
    assert.equal((await chauto.handlePost(socks[0], mek('601'), 'notify')).skipped, 'not-registered');
    assert.equal(socks[0].reacts.length, 0);
});

test('ensureOne (reconnect/restart): registry ke sab channels subscribe', async () => {
    const sock = fakeSock('923000000009');
    setup([sock]);
    const r = await chauto.ensureOne(sock);
    assert.deepEqual({ ok: r.ok, total: r.total }, { ok: 1, total: 1 });
    assert.equal(sock.subscribes, 1);
});

const EMOJI19 = ['❤️', '🔥', '😍', '👍', '😂', '😮', '🥰', '🎉', '💯', '🙏', '😎', '✨', '🚀', '🌟', '💥', '👏', '🙌', '🤩', '😘'];

test('parseEmojis: saare 19 emoji, koi 4-cap nahi, duplicates bhi rehte hain', () => {
    assert.deepEqual(chauto.parseEmojis(EMOJI19.join(' ')), EMOJI19);
    assert.deepEqual(chauto.parseEmojis(EMOJI19.join('')), EMOJI19);
    assert.deepEqual(chauto.parseEmojis('❤️❤️ 🔥'), ['❤️', '❤️', '🔥']);
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'zz-chreact-all.js'), 'utf8');
    assert.ok(!/slice\(0,\s*4\)/.test(src), 'plugin mein 4-emoji cap nahi');
});

test('19 emoji + 20 user: 20 reactions, 19 types, pehla emoji 2 dafa (protocol 1/user)', async () => {
    const socks = Array.from({ length: 20 }, (_, i) => fakeSock('9230000000' + String(i + 10)));
    setup(socks);
    chauto.set(JID, EMOJI19, 'x', LINK);
    const r = await chauto.handlePost(socks[0], mek('701'), 'notify');
    assert.deepEqual({ ok: r.ok, fail: r.fail, total: r.total }, { ok: 20, fail: 0, total: 20 });
    assert.equal(r.shownTypes, 19);
    assert.equal(r.totalTypes, 19);
    assert.deepEqual(r.notShown, []);
    assert.equal(r.perEmoji['❤️'], 2);
    for (const e of EMOJI19.slice(1)) assert.equal(r.perEmoji[e], 1, e);
    // har user ka sirf EK final reaction (doosra pehla replace karta)
    for (const s of socks) assert.equal(s.reacts.length, 1);
    assert.deepEqual(socks.map(s => s.reacts[0].emoji), [...EMOJI19, '❤️']);
});

test('emoji users se zyada: rotation se agle post par baqi emoji, sab bari bari', async () => {
    const socks = [fakeSock('923000000001'), fakeSock('923000000002'), fakeSock('923000000003')];
    setup(socks);
    const five = ['❤️', '🔥', '😍', '👍', '😂'];
    chauto.set(JID, five, 'x', LINK);
    const r1 = await chauto.handlePost(socks[0], mek('801'), 'notify');
    assert.deepEqual(socks.map(s => s.reacts[0].emoji), ['❤️', '🔥', '😍']);
    assert.deepEqual(r1.notShown, ['👍', '😂']);
    assert.equal(r1.shownTypes, 3);
    const r2 = await chauto.handlePost(socks[0], mek('802'), 'notify');
    assert.deepEqual(socks.map(s => s.reacts[1].emoji), ['👍', '😂', '❤️']);
    assert.deepEqual(r2.notShown, ['🔥', '😍']);
    // do posts mein saare 5 types aa gaye; offset registry mein save hai
    assert.equal(chauto.list()[JID].rotateOffset, 1);
});

test('missing type rescue: ek emoji ke saare user fail hon to redundant user switch', async () => {
    // 3 emoji, 4 user: ❤️ 🔥 😍 ❤️ — 🔥 wala 403, to doosra ❤️ wala 🔥 par switch
    const socks = [fakeSock('923000000001'), fakeSock('923000000002', { reactFail: '403 forbidden' }), fakeSock('923000000003'), fakeSock('923000000004')];
    setup(socks);
    chauto.set(JID, ['❤️', '🔥', '😍'], 'x', LINK);
    const r = await chauto.handlePost(socks[0], mek('901'), 'notify');
    assert.equal(r.ok, 3);
    assert.equal(r.fail, 1);
    assert.equal(r.shownTypes, 3);
    assert.deepEqual(r.notShown, []);
    assert.equal(r.rescued, 1);
    assert.deepEqual(r.perEmoji, { '❤️': 1, '😍': 1, '🔥': 1 });
});

test('reactNow: post number na ho to latest post fetch kar ke abhi react + dedupe', async () => {
    const socks = [fakeSock('923000000001', { posts: [41, 42, 43] }), fakeSock('923000000002')];
    setup(socks);
    chauto.set(JID, ['❤️', '🔥'], 'x', LINK);
    const r = await chauto.reactNow(socks[0], JID, ['❤️', '🔥'], null);
    assert.equal(r.serverId, 43);
    assert.equal(r.ok, 2);
    assert.deepEqual(socks.map(s => s.reacts[0].serverId), ['43', '43']);
    // wahi post event se aaye to dobara react nahi
    assert.equal((await chauto.handlePost(socks[1], mek('43'), 'notify')).skipped, 'duplicate');
});

test('reactNow: latest na mile to honest latestMissing, auto ON rehta hai', async () => {
    const socks = [fakeSock('923000000001', { fetchFail: 'timeout' })];
    setup(socks);
    const r = await chauto.reactNow(socks[0], JID, ['❤️'], null);
    assert.equal(r.latestMissing, true);
    assert.equal(r.ok, 0);
    assert.ok(chauto.list()[JID], 'registry mein ab bhi hai');
});

test('verifyFollow: following/notFollowing/unknown asal counts, follow force nahi', async () => {
    const socks = [
        fakeSock('923000000001', { role: 'SUBSCRIBER' }),
        fakeSock('923000000002', { role: 'GUEST' }),
        fakeSock('923000000003', { metaFail: '500' }),
    ];
    setup(socks);
    const r = await chauto.verifyFollow(JID);
    assert.deepEqual({ f: r.following, n: r.notFollowing, u: r.unknown, t: r.total }, { f: 1, n: 1, u: 1, t: 3 });
    assert.equal(socks.reduce((a, s) => a + s.follows, 0), 0);
});

test('sirf ek chstatreact registration (zz-chreact-all)', () => {
    const root = path.join(__dirname, '..');
    const hits = [];
    for (const dir of ['plugins', 'plugins2', 'plugins3']) {
        for (const f of fs.readdirSync(path.join(root, dir))) {
            if (!f.endsWith('.js')) continue;
            const src = fs.readFileSync(path.join(root, dir, f), 'utf8');
            if (/pattern:\s*'chstatreact'/.test(src)) hits.push(`${dir}/${f}`);
        }
    }
    assert.deepEqual(hits, ['plugins3/zz-chreact-all.js']);
});
