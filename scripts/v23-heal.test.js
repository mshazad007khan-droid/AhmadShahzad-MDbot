// node scripts/v23-heal.test.js — v23 tests: signal-noise, decrypt-heal, supervisor
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const assert = require('assert');

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '\n     ', e && e.stack || e); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    // ---------- signal-noise ----------
    console.log('signal-noise');
    const SN = require('../lib/signal-noise');
    await t('libsignal lines filter hoti hain, baqi console chalti hai', async () => {
        const seen = [];
        const o = { log: console.log, info: console.info, warn: console.warn, error: console.error };
        console.log = console.info = console.warn = console.error = (...a) => seen.push(a.join(' '));
        try {
            SN.install({ summaryMs: 100000 });
            console.error('Session error:Error: Bad MAC', 'Error: Bad MAC\n at x');
            console.error('Failed to decrypt message with any known session...');
            console.info('Closing session:', { a: 1 });
            console.log('Hello asli log');
            console.error('Uncaught exception: real bug');
        } finally { SN.uninstall(); Object.assign(console, o); }
        assert.deepStrictEqual(seen, ['Hello asli log', 'Uncaught exception: real bug']);
        const st = SN.stats();
        assert.strictEqual(st.suppressed, 3); assert.strictEqual(st.badMacLines, 1); assert.strictEqual(st.decryptFails, 1);
        assert.strictEqual(SN.recentDecryptFails(60000), 1);
    });
    await t('non-string / khali args par crash nahi', async () => {
        assert.strictEqual(SN.isNoisy([]), false); assert.strictEqual(SN.isNoisy([{}]), false); assert.strictEqual(SN.isNoisy(['Session error: x']), true);
    });

    // ---------- decrypt-heal ----------
    console.log('decrypt-heal');
    const DH = require('../lib/decrypt-heal');
    const mkdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'v23-'));
    const touch = (d, names) => names.forEach((n) => fs.writeFileSync(path.join(d, n), '{}'));
    const mkConn = (me) => {
        const ev = new EventEmitter(); const setCalls = [];
        return { ev, user: me || { id: '923001111111:7@s.whatsapp.net', lid: '999888777666:7@lid' }, setCalls, authState: { keys: { set: async (d) => { setCalls.push(d); } } } };
    };
    const failMsg = (jid, extra) => Object.assign({ key: { remoteJid: jid, id: 'X' + Math.random(), fromMe: false }, messageStubType: 2, messageStubParameters: ['Bad MAC Error: Bad MAC'] }, extra || {});
    const okMsg = (jid) => ({ key: { remoteJid: jid, id: 'O' + Math.random(), fromMe: false }, message: { conversation: '.menu' } });
    const emit = (c, ...msgs) => c.ev.emit('messages.upsert', { messages: msgs, type: 'notify' });

    await t('findSessionIds sirf usi user ke sessions deta hai', async () => {
        const d = mkdir();
        touch(d, ['session-280457841262821_1.0.json', 'session-280457841262821_1.3.json', 'session-2804578412628219_1.0.json', 'session-923001234567.0.json', 'creds.json', 'sender-key-x.json', 'pre-key-1.json']);
        assert.deepStrictEqual(DH.findSessionIds(d, '280457841262821').sort(), ['280457841262821_1.0', '280457841262821_1.3']);
        assert.deepStrictEqual(DH.findSessionIds(d, '923001234567'), ['923001234567.0']);
        assert.deepStrictEqual(DH.findSessionIds(d, '../etc'), []);
    });
    await t('3 lagatar decrypt fail => sirf us contact ka session reset', async () => {
        const d = mkdir(); const c = mkConn(); const logs = [];
        touch(d, ['session-923005550000.0.json', 'session-923006660000.0.json', 'creds.json']);
        DH.attach(c, '92300', { log: (m) => logs.push(m), sessionDir: d, reconnect: () => { throw new Error('reconnect na ho'); } });
        const jid = '923005550000@s.whatsapp.net';
        emit(c, failMsg(jid)); emit(c, failMsg(jid)); await sleep(5);
        assert.strictEqual(c.setCalls.length, 0, '2 fail par kuch nahi');
        emit(c, failMsg(jid)); await sleep(10);
        assert.strictEqual(c.setCalls.length, 1);
        assert.deepStrictEqual(c.setCalls[0], { session: { '923005550000.0': null } });
        assert.ok(logs.some((l) => /HEAL/.test(l)));
    });
    await t('beech mein kamyab message aaye to ginti reset', async () => {
        const d = mkdir(); const c = mkConn(); touch(d, ['session-923005550000.0.json']);
        DH.attach(c, '92300', { log() {}, sessionDir: d });
        const jid = '923005550000@s.whatsapp.net';
        emit(c, failMsg(jid)); emit(c, failMsg(jid)); emit(c, okMsg(jid)); emit(c, failMsg(jid)); emit(c, failMsg(jid)); await sleep(10);
        assert.strictEqual(c.setCalls.length, 0);
    });
    await t('cooldown: ek hi contact ko 30 min mein dobara reset nahi', async () => {
        const d = mkdir(); const c = mkConn(); touch(d, ['session-923005550000.0.json']);
        let clock = 1000000; DH.attach(c, 'n', { log() {}, sessionDir: d, now: () => clock });
        const jid = '923005550000@s.whatsapp.net';
        for (let i = 0; i < 3; i++) emit(c, failMsg(jid)); await sleep(10);
        assert.strictEqual(c.setCalls.length, 1);
        clock += 60000; for (let i = 0; i < 6; i++) emit(c, failMsg(jid)); await sleep(10);
        assert.strictEqual(c.setCalls.length, 1, 'cooldown ke andar dobara nahi');
        clock += 31 * 60000; for (let i = 0; i < 3; i++) emit(c, failMsg(jid)); await sleep(10);
        assert.strictEqual(c.setCalls.length, 2);
    });
    await t('apne phone (fromMe) se aaye fail par apne account ka session reset', async () => {
        const d = mkdir(); const c = mkConn(); touch(d, ['session-999888777666_1.0.json', 'session-923009990000.0.json']);
        DH.attach(c, 'n', { log() {}, sessionDir: d });
        const m = () => failMsg('923009990000@s.whatsapp.net', { key: { remoteJid: '923009990000@s.whatsapp.net', id: 'Z' + Math.random(), fromMe: true } });
        emit(c, m(), m(), m()); await sleep(10);
        const ids = c.setCalls.flatMap((x) => Object.keys(x.session)).sort();
        assert.ok(ids.includes('999888777666_1.0'), 'apna lid session reset hona chahiye: ' + ids);
    });
    await t('group failures kuch delete nahi karte', async () => {
        const d = mkdir(); const c = mkConn(); touch(d, ['session-923005550000.0.json']);
        DH.attach(c, 'n', { log() {}, sessionDir: d });
        const g = () => failMsg('120363@g.us', { key: { remoteJid: '120363@g.us', participant: '923005550000@s.whatsapp.net', id: 'G' + Math.random() } });
        emit(c, g(), g(), g(), g(), g()); await sleep(10);
        assert.strictEqual(c.setCalls.length, 0);
    });
    await t('non-decrypt stub (mas. "Message absent") ignore', async () => {
        const d = mkdir(); const c = mkConn(); touch(d, ['session-923005550000.0.json']);
        DH.attach(c, 'n', { log() {}, sessionDir: d });
        const jid = '923005550000@s.whatsapp.net';
        for (let i = 0; i < 5; i++) emit(c, failMsg(jid, { messageStubParameters: ['Message absent from node'] })); await sleep(10);
        assert.strictEqual(c.setCalls.length, 0);
    });
    await t('storm: bohat contacts fail + koi kamyab nahi => reconnect (cooldown ke saath)', async () => {
        const d = mkdir(); const c = mkConn(); const rec = [];
        let clock = 5000000; DH.attach(c, 'n', { log() {}, sessionDir: d, now: () => clock, reconnect: (n, why) => rec.push(why), stormN: 6, stormPeers: 3 });
        for (let i = 0; i < 6; i++) emit(c, failMsg(`92300000000${i % 3}@s.whatsapp.net`));
        await sleep(5);
        assert.strictEqual(rec.length, 1);
        for (let i = 0; i < 6; i++) emit(c, failMsg(`92300000000${i % 3}@s.whatsapp.net`));
        assert.strictEqual(rec.length, 1, 'cooldown');
    });
    await t('storm nahi agar kamyab messages bhi aa rahe hon', async () => {
        const d = mkdir(); const c = mkConn(); const rec = [];
        let clock = 5000000; DH.attach(c, 'n', { log() {}, sessionDir: d, now: () => clock, reconnect: () => rec.push(1), stormN: 6, stormPeers: 3 });
        emit(c, okMsg('923007770000@s.whatsapp.net'));
        for (let i = 0; i < 8; i++) emit(c, failMsg(`92300000000${i % 3}@s.whatsapp.net`));
        assert.strictEqual(rec.length, 0);
    });
    await t('keys.set na ho to file seedha hat jati hai', async () => {
        const d = mkdir(); const c = mkConn(); c.authState = {}; touch(d, ['session-923005550000.0.json', 'session-923006660000.0.json']);
        DH.attach(c, 'n', { log() {}, sessionDir: d });
        for (let i = 0; i < 3; i++) emit(c, failMsg('923005550000@s.whatsapp.net')); await sleep(20);
        assert.ok(!fs.existsSync(path.join(d, 'session-923005550000.0.json')));
        assert.ok(fs.existsSync(path.join(d, 'session-923006660000.0.json')));
    });

    // ---------- supervisor ----------
    console.log('supervisor');
    const { startSupervisor } = require('../lib/supervisor');
    const tmp = mkdir();
    const exit0 = path.join(tmp, 'exit0.js'); fs.writeFileSync(exit0, 'setTimeout(()=>process.exit(0),80)');
    const sleeper = path.join(tmp, 'sleeper.js'); fs.writeFileSync(sleeper, 'setInterval(()=>{},1000); process.on("SIGTERM",()=>process.exit(0));');
    const stubborn = path.join(tmp, 'stubborn.js'); fs.writeFileSync(stubborn, 'setInterval(()=>{},1000); process.on("SIGTERM",()=>{});');
    await t('child exit(0) par bhi supervisor dobara start karta hai', async () => {
        const logs = []; const s = startSupervisor({ script: exit0, log: (m) => logs.push(m), minDelayMs: 30, maxDelayMs: 60 });
        await sleep(900);
        const n = s.getRestarts(); s.stop('SIGTERM'); await s.finished;
        assert.ok(n >= 3, 'restarts=' + n);
        assert.ok(logs.some((l) => /dobara start/.test(l)));
    });
    await t('SIGTERM par child band aur supervisor finish (restart nahi)', async () => {
        const s = startSupervisor({ script: sleeper, log() {}, minDelayMs: 30 });
        await sleep(300); const pid = s.getChild().pid;
        s.stop('SIGTERM'); const r = await s.finished;
        assert.strictEqual(r.code, 0);
        let alive = true; try { process.kill(pid, 0); } catch (_) { alive = false; }
        assert.strictEqual(alive, false);
        assert.strictEqual(s.getRestarts(), 0);
    });
    await t('SIGTERM na sunne wala child killGrace ke baad SIGKILL hota hai', async () => {
        const s = startSupervisor({ script: stubborn, log() {}, killGraceMs: 300 });
        await sleep(300); s.stop('SIGTERM'); const t0 = Date.now(); await s.finished;
        assert.ok(Date.now() - t0 < 3000);
    });
    await t('hung child (ping jawab nahi) restart hota hai', async () => {
        const s = startSupervisor({ script: sleeper, log() {}, minDelayMs: 30, killGraceMs: 500, health: { port: 1, path: '/ping', graceMs: 0, everyMs: 80, timeoutMs: 200, maxFails: 2 } });
        await sleep(1500);
        const n = s.getRestarts(); s.stop('SIGTERM'); await s.finished;
        assert.ok(n >= 1, 'hang par restart hona chahiye, restarts=' + n);
    });

    console.log(`\nv23: ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
