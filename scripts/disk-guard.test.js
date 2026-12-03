// scripts/disk-guard.test.js — volume full (ENOSPC) fixes ke mock tests. Koi network / Baileys / Railway nahi.
//
// Chalane ke liye:  node scripts/disk-guard.test.js   (exit 0 = sab pass)
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DG = require('../lib/disk-guard');
const { useSafeAuthState, atomicWrite } = require('../lib/safe-auth-state');
const SC = require('../lib/session-conflict');

let passed = 0;
function ok(name, cond) { assert.ok(cond, name); passed++; console.log(`PASS: ${name}`); }

const DAY = 86400000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dgtest-'));
function write(p, text, ageMs) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(p, t, t); }
}
function setAge(p, ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(p, t, t); }
const exists = (p) => fs.existsSync(p);

(async () => {
    try {
        // ───────── A) key-file prune (live paired session) ─────────
        const root = path.join(tmp, 'session');
        const data = path.join(tmp, 'db');
        fs.mkdirSync(data, { recursive: true });
        const live = path.join(root, 'session_111');
        write(path.join(live, 'creds.json'), JSON.stringify({ registered: true, me: { id: '111@s' } }), 400 * DAY);
        write(path.join(live, 'creds.json.bak'), JSON.stringify({ registered: true }), 400 * DAY);
        write(path.join(live, 'pre-key-1.json'), '{"a":1}', 400 * DAY);
        write(path.join(live, 'app-state-sync-key-AAA.json'), '{"a":1}', 400 * DAY);
        write(path.join(live, 'app-state-sync-version-regular.json'), '{"a":1}', 400 * DAY);
        write(path.join(live, 'sender-key-memory-g1.json'), '{}', 10 * DAY);      // purani skm
        write(path.join(live, 'sender-key-memory-g2.json'), '{}', 1 * 3600000);   // taaza skm
        write(path.join(live, 'sender-key-g1--p1.json'), '{}', 20 * DAY);        // purani sk
        write(path.join(live, 'sender-key-g2--p1.json'), '{}', 1 * DAY);         // taaza sk
        write(path.join(live, 'session-p1.0.json'), '{}', 90 * DAY);             // purani session
        write(path.join(live, 'session-p2.0.json'), '{}', 2 * DAY);              // taaza session
        write(path.join(live, 'creds.json.tmp-1-abcd'), 'x', 2 * 3600000);       // purana tmp

        const opts = { sessionRoot: root, dataDir: data, isActive: () => false, log: () => {} };
        DG.cleanup(opts, 1);
        ok('L1: creds.json kabhi delete nahi', exists(path.join(live, 'creds.json')));
        ok('L1: creds.json.bak kabhi delete nahi', exists(path.join(live, 'creds.json.bak')));
        ok('L1: pre-key kabhi delete nahi', exists(path.join(live, 'pre-key-1.json')));
        ok('L1: app-state-sync-key kabhi delete nahi', exists(path.join(live, 'app-state-sync-key-AAA.json')) && exists(path.join(live, 'app-state-sync-version-regular.json')));
        ok('L1: purani sender-key-memory delete', !exists(path.join(live, 'sender-key-memory-g1.json')));
        ok('L1: taaza sender-key-memory rahi', exists(path.join(live, 'sender-key-memory-g2.json')));
        ok('L1: purani sender-key L1 par nahi hatti', exists(path.join(live, 'sender-key-g1--p1.json')));
        ok('L1: purani session-* L1 par nahi hatti', exists(path.join(live, 'session-p1.0.json')));
        ok('L1: purana tmp file delete', !exists(path.join(live, 'creds.json.tmp-1-abcd')));

        DG.cleanup(opts, 2);
        ok('L2: purani sender-key (>14d) delete', !exists(path.join(live, 'sender-key-g1--p1.json')));
        ok('L2: taaza sender-key rahi', exists(path.join(live, 'sender-key-g2--p1.json')));
        ok('L2: purani session (>60d) delete', !exists(path.join(live, 'session-p1.0.json')));
        ok('L2: taaza session rahi', exists(path.join(live, 'session-p2.0.json')));
        ok('L2: creds + pre-key ab bhi salamat', exists(path.join(live, 'creds.json')) && exists(path.join(live, 'pre-key-1.json')));

        DG.cleanup(opts, 3);
        ok('L3: sender-key (1 din) ab bhi rahi (3d se chhoti)', exists(path.join(live, 'sender-key-g2--p1.json')));
        ok('L3: creds + pre-key + app-state ab bhi salamat',
            exists(path.join(live, 'creds.json')) && exists(path.join(live, 'creds.json.bak')) && exists(path.join(live, 'pre-key-1.json')) && exists(path.join(live, 'app-state-sync-key-AAA.json')));

        // ───────── B) per-session cap (1000+ groups ke sender-keys) ─────────
        const big = path.join(root, 'session_222');
        write(path.join(big, 'creds.json'), JSON.stringify({ registered: true }));
        for (let i = 0; i < 300; i++) {
            const f = path.join(big, `sender-key-g${i}--p.json`);
            write(f, 'x'.repeat(2000));
            setAge(f, (300 - i) * 3600000 / 10);   // i chhota = purana
        }
        write(path.join(big, 'pre-key-9.json'), '{"k":1}');
        const before = fs.readdirSync(big).length;
        const prevCap = process.env.SESSION_MAX_MB;
        process.env.SESSION_MAX_MB = '1';          // 1 MB cap (block-size ke saath ~ 250 files)
        DG.cleanup(opts, 1);
        if (prevCap === undefined) delete process.env.SESSION_MAX_MB; else process.env.SESSION_MAX_MB = prevCap;
        const afterFiles = fs.readdirSync(big);
        ok('CAP: cap se upar sender-key files kam hui', afterFiles.length < before);
        ok('CAP: sab se PURANI pehle gayi, naye bachay', !afterFiles.includes('sender-key-g0--p.json') && afterFiles.includes('sender-key-g299--p.json'));
        ok('CAP: creds + pre-key cap mein bhi salamat', afterFiles.includes('creds.json') && afterFiles.includes('pre-key-9.json'));

        // ───────── C) quarantine / orphan / junk ─────────
        const lo = path.join(root, 'session_333.loggedout-1700000000000');
        write(path.join(lo, 'creds.json'), JSON.stringify({ registered: true }));
        write(path.join(lo, 'creds.json.bak'), JSON.stringify({ registered: true }));
        write(path.join(lo, 'pre-key-1.json'), '{}');
        write(path.join(lo, 'sender-key-x.json'), '{}');
        const corruptOld = path.join(root, 'session_444.corrupt-1700000000000');
        write(path.join(corruptOld, 'creds.json'), 'garbage', 3 * DAY);
        setAge(corruptOld, 3 * DAY);
        const corruptNew = path.join(root, `session_555.stale-${Date.now()}`);
        write(path.join(corruptNew, 'creds.json'), '{"registered":false}');
        write(path.join(corruptNew, 'pre-key-1.json'), '{}');
        const orphanOld = path.join(root, 'session_666');
        write(path.join(orphanOld, 'creds.json'), '{"registered":false}', 2 * DAY);
        setAge(orphanOld, 2 * DAY);
        const orphanActive = path.join(root, 'session_777');
        write(path.join(orphanActive, 'creds.json'), '{"registered":false}', 2 * DAY);
        setAge(orphanActive, 2 * DAY);
        const orphanRestorable = path.join(root, 'session_888');   // creds corrupt lekin .bak paired — restore ho sakta hai
        write(path.join(orphanRestorable, 'creds.json'), '{broken', 2 * DAY);
        write(path.join(orphanRestorable, 'creds.json.bak'), JSON.stringify({ registered: true }), 2 * DAY);
        setAge(orphanRestorable, 2 * DAY);
        write(path.join(root, 'creds-backup-999.suspect.json'), '{}', 3 * DAY);
        write(path.join(root, 'creds-backup-999.json'), '{"registered":true}', 3 * DAY);
        write(path.join(data, 'x.json.corrupt-123'), '{}', 3 * DAY);
        write(path.join(data, 'sr-capture.log'), 'y'.repeat(2 * 1048576));

        const optsA = { ...opts, isActive: (n) => n === '777' };
        DG.cleanup(optsA, 1);
        ok('Q: loggedout dir slim — creds.json + .bak bache', exists(path.join(lo, 'creds.json')) && exists(path.join(lo, 'creds.json.bak')) && !exists(path.join(lo, 'pre-key-1.json')) && !exists(path.join(lo, 'sender-key-x.json')));
        ok('Q: loggedout dir (mark) hamesha rehti hai', exists(lo) && SC.hasLoggedOutQuarantine(root, '333'));
        ok('Q: purani corrupt quarantine dir delete', !exists(corruptOld));
        ok('Q: taaza stale quarantine dir (L1) abhi rahi, slim hui', exists(corruptNew) && !exists(path.join(corruptNew, 'pre-key-1.json')));
        ok('ORPHAN: purani unpaired dir (6h+) delete', !exists(orphanOld));
        ok('ORPHAN: active socket wali dir nahi hati', exists(orphanActive));
        ok('ORPHAN: paired .bak wali (restorable) dir nahi hati', exists(orphanRestorable));
        ok('JUNK: suspect backup delete, asli creds-backup nahi', !exists(path.join(root, 'creds-backup-999.suspect.json')) && exists(path.join(root, 'creds-backup-999.json')));
        ok('JUNK: DATA_DIR ki .corrupt-* file delete', !exists(path.join(data, 'x.json.corrupt-123')));
        ok('JUNK: bada sr-capture.log delete', !exists(path.join(data, 'sr-capture.log')));
        DG.cleanup(opts, 2);
        ok('Q: L2 par taaza stale quarantine bhi (1h+? nahi — abhi banai) rehti hai', exists(corruptNew));
        DG.cleanup(opts, 3);
        ok('Q: L3 par (age 0) stale quarantine delete', !exists(corruptNew));
        ok('Q: L3 par bhi loggedout mark salamat', exists(lo));

        // ───────── D) ensureSpace + report ─────────
        const es = DG.ensureSpace(opts, 1);
        ok('ensureSpace: jagah kaafi ho to ok:true', es.ok === true);
        const rep = DG.report({ ...opts, volRoot: tmp });
        ok('report: freeMB number, live list, volumeTop maujood', typeof rep.freeMB === 'number' && Array.isArray(rep.live) && rep.volumeTop.length > 0);
        ok('report: reportLine string', typeof DG.reportLine(rep) === 'string' && DG.reportLine(rep).includes('Volume'));
        ok('freeMB(nonexistent) null', DG.freeMB(path.join(tmp, 'nope', 'nada')) === null);

        // ───────── E) session-conflict helpers ─────────
        ok('device_removed: attrs.type se pehchan', SC.isDeviceRemoved({ tag: 'conflict', attrs: { type: 'device_removed' } }, 'Stream Errored (conflict)') === true);
        ok('device_removed: nested children se pehchan', SC.isDeviceRemoved({ tag: 'stream:error', attrs: { code: '401' }, content: [{ tag: 'conflict', attrs: { type: 'device_removed' } }] }, '') === true);
        ok('device_removed: replaced (takrao) ko logout nahi samajhta', SC.isDeviceRemoved({ tag: 'conflict', attrs: { type: 'replaced' } }, 'Stream Errored (conflict)') === false);
        ok('device_removed: Connection Failure 401 logout nahi', SC.isDeviceRemoved({ reason: '401' }, 'Connection Failure') === false);
        ok('device_removed: null safe', SC.isDeviceRemoved(null, undefined) === false);
        ok('threshold: 1 aur 2 lagatar 401 par quarantine NAHI', SC.shouldQuarantineOn401(1) === false && SC.shouldQuarantineOn401(2) === false);
        ok('threshold: 3 lagatar 401 par quarantine', SC.shouldQuarantineOn401(3) === true);
        ok('verify backoff: 30s phir 60s', SC.verify401BackoffForAttempt(1) === 30000 && SC.verify401BackoffForAttempt(2) === 60000);
        // quarantineRegisteredSession ab slim karti hai
        const qs = path.join(root, 'session_1212');
        write(path.join(qs, 'creds.json'), JSON.stringify({ registered: true }));
        write(path.join(qs, 'creds.json.bak'), JSON.stringify({ registered: true }));
        write(path.join(qs, 'pre-key-1.json'), '{}');
        write(path.join(qs, 'sender-key-a.json'), '{}');
        const qr = SC.quarantineRegisteredSession(qs, '1212', () => {}, 'loggedout');
        ok('quarantineRegisteredSession: rename hua, keys slim, creds + bak bache',
            qr.quarantined === true && exists(path.join(qr.dest, 'creds.json')) && exists(path.join(qr.dest, 'creds.json.bak')) && !exists(path.join(qr.dest, 'pre-key-1.json')) && !exists(qs));

        // ───────── F) safe-auth-state ─────────
        const fakeBaileys = {
            BufferJSON: { replacer: (k, v) => v, reviver: (k, v) => v },
            proto: { Message: { AppStateSyncKeyData: { create: (v) => ({ ...v, converted: true }) } } },
            useMultiFileAuthState: async (folder) => {
                fs.mkdirSync(folder, { recursive: true });
                const rd = (f) => { try { return JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')); } catch (_) { return null; } };
                return {
                    state: {
                        creds: rd('creds.json') || { fresh: true },
                        keys: {
                            get: async (type, ids) => { const d = {}; for (const id of ids) d[id] = rd(`${type}-${id}.json`.replace(/\//g, '__').replace(/:/g, '-')); return d; },
                            set: async () => { throw new Error('asli set() nahi bulana chahiye'); },
                        },
                    },
                    saveCreds: async () => { throw new Error('asli saveCreds() nahi bulana chahiye'); },
                };
            },
        };
        const af = path.join(tmp, 'auth1');
        let enospcCalls = 0;
        const auth = await useSafeAuthState(af, { baileys: fakeBaileys, log: () => {}, onEnospc: () => { enospcCalls++; } });
        auth.state.creds.registered = true; auth.state.creds.me = { id: '1@s' };
        await auth.saveCreds();
        ok('safe: creds.json atomic likhi gayi aur parse hoti hai', JSON.parse(fs.readFileSync(path.join(af, 'creds.json'), 'utf8')).registered === true);
        await auth.state.keys.set({ 'pre-key': { 5: { a: 1 } }, 'sender-key': { 'g@g.us::p@s.whatsapp.net::0': { b: 2 } } });
        ok('safe: key file likhi gayi (naam Baileys jaisa, : -> -)', exists(path.join(af, 'pre-key-5.json')) && exists(path.join(af, 'sender-key-g@g.us--p@s.whatsapp.net--0.json')));
        const got = await auth.state.keys.get('pre-key', ['5', '6']);
        ok('safe: get() disk se padhta hai, ghayab key null', got['5'].a === 1 && got['6'] === null);
        await auth.state.keys.set({ 'pre-key': { 5: null } });
        ok('safe: null value = key file delete', !exists(path.join(af, 'pre-key-5.json')));
        ok('safe: koi tmp file nahi bachi', fs.readdirSync(af).every((f) => !/\.tmp-/.test(f)));

        // ENOSPC simulate: fs.promises.open fail (jaise volume full)
        const realOpen = fs.promises.open;
        let full = true;
        fs.promises.open = async function (p, ...rest) {
            if (full && /\.tmp-/.test(String(p))) { const e = new Error('ENOSPC: no space left on device, open'); e.code = 'ENOSPC'; throw e; }
            return realOpen.call(this, p, ...rest);
        };
        const goodCreds = fs.readFileSync(path.join(af, 'creds.json'), 'utf8');
        auth.state.creds.nextPreKeyId = 99;
        let credsErr = null;
        try { await auth.saveCreds(); } catch (e) { credsErr = e; }
        ok('ENOSPC: saveCreds throw karti hai (main.js log karta hai)', credsErr && credsErr.code === 'ENOSPC');
        ok('ENOSPC: onEnospc (safai) bulayi gayi', enospcCalls >= 1);
        ok('ENOSPC: purani creds.json SALAMAT (truncate nahi hui)', fs.readFileSync(path.join(af, 'creds.json'), 'utf8') === goodCreds);
        await auth.state.keys.set({ 'pre-key': { 7: { z: 9 } } });   // throw nahi karna chahiye
        ok('ENOSPC: key set throw nahi karta, RAM mein pending', auth.pendingCount() >= 1 && !exists(path.join(af, 'pre-key-7.json')));
        const got2 = await auth.state.keys.get('pre-key', ['7']);
        ok('ENOSPC: pending key get() se mil jati hai (decrypt na toote)', got2['7'] && got2['7'].z === 9);
        const got3 = await auth.state.keys.get('app-state-sync-key', ['K']);
        ok('safe: ghayab app-state-sync-key null', got3['K'] === null);
        full = false;
        const flushed = await auth.flushPending();
        ok('flush: jagah milte hi pending keys + creds disk par', flushed >= 2 && exists(path.join(af, 'pre-key-7.json')) && auth.pendingCount() === 0);
        ok('flush: creds.json nayi value ke saath', JSON.parse(fs.readFileSync(path.join(af, 'creds.json'), 'utf8')).nextPreKeyId === 99);
        fs.promises.open = realOpen;

        let emptyErr = null;
        try { await atomicWrite(path.join(af, 'x.json'), '', false); } catch (e) { emptyErr = e; }
        ok('atomicWrite: khaali text refuse (file zero-byte na ho)', !!emptyErr);

        // ───────── G) main.js static checks ─────────
        const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
        ok('main.js: useSafeAuthState istemal', mainSrc.includes('await useSafeAuthState(sessionPath'));
        ok('main.js: asli useMultiFileAuthState(sessionPath) call nahi', !mainSrc.includes('await useMultiFileAuthState(sessionPath)'));
        ok('main.js: 401 verify (3 lagatar) + device_removed', mainSrc.includes('shouldQuarantineOn401(_c401)') && mainSrc.includes('isDeviceRemoved(_errData, errorMessage)'));
        ok('main.js: keeper confirmed-logout wale number skip karta hai', mainSrc.includes('if (logoutConfirmed.has(n)) continue;'));
        ok('main.js: ahmadPair se pehle disk space ensure', mainSrc.includes('DG.ensureSpace(diskOpts, 25)'));
        ok('main.js: disk guard start + panel endpoints', mainSrc.includes('DG.start(diskOpts)') && mainSrc.includes("'/api/panel/disk/clean'"));
        ok('bootstrap-storage.js: boot par disk-guard', fs.readFileSync(path.join(__dirname, '..', 'bootstrap-storage.js'), 'utf8').includes("require('./lib/disk-guard')"));

        console.log(`\nDISK-GUARD: ${passed} assertions passed`);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
})().catch((e) => { console.error(e); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} process.exit(1); });
