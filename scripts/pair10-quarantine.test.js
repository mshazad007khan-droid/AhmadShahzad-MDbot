// scripts/pair10-quarantine.test.js — PAIR10 mock tests (koi network / Baileys / Railway nahi).
//
// Kya test karta hai:
//  (a) Pehla ghair-conflict 401 -> quarantine NAHI, verify/reconnect
//      (shouldQuarantineOn401(1) false + classify401Close verify deta hai,
//      'logout-quarantine' kabhi nahi; main.js mein verify branch quarantine
//      se PEHLE hai).
//  (b) Lagatar doosra 401 -> quarantine (shouldQuarantineOn401(2/3) true).
//  (c) CB:failure 401 pehchana jaye (message 'Connection Failure',
//      data { reason: '401' }) -> 'failure401-verify'.
//  (d) stream:error ghair-conflict 401 pehchana jaye
//      ('Stream Errored (restart)' + child node) -> 'stream-error401-verify';
//      conflict ab bhi 'conflict-reconnect', pairing-401 ab bhi 'pairing-401'.
//  (e) Corrupt creds read par retry: transient partial read dobara parhne
//      par parse ho; hamesha-corrupt par retried=true + parsed=false; ghayab
//      file par retry nahi; .bak readable ho (restore source); main.js
//      ahmadPair localRegistered ke liye readCredsWithRetry use karta hai.
//  (f) resetNumberSession backup: folder rename `.reset-<ts>` hota hai,
//      seedha fs.remove nahi; 'reset' kind listQuarantineDirs mein aati hai.
//  (g) Diag mein quarantine dirs: listQuarantineDirs sirf quarantine dirs
//      deta hai (live dirs nahi), taaza pehle; main.js /api/diag mein
//      quarantinedSessions field listQuarantineDirs se banta hai.
//
// Chalane ke liye:  node scripts/pair10-quarantine.test.js   (exit 0 = sab pass)
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
    isConflictClose,
    classifyClose,
    classify401Close,
    describe401Close,
    shouldQuarantineOn401,
    verify401BackoffMs,
    listQuarantineDirs,
} = require('../lib/session-conflict');
const { readCredsWithRetry } = require('../lib/session-pairing');

let passed = 0;
function ok(name, cond) {
    assert.ok(cond, name);
    passed++;
    console.log(`PASS: ${name}`);
}

const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

// ── (a) Pehla 401 -> quarantine NAHI, verify ──────────────────────────
ok('PAIR10-a1 pehla 401: shouldQuarantineOn401(1) false', shouldQuarantineOn401(1) === false);
ok('PAIR10-a2 pehla 401: shouldQuarantineOn401(0) false', shouldQuarantineOn401(0) === false);
ok('PAIR10-a3 CB:failure 401 pehla: classify failure401-verify, quarantine nahi',
    classify401Close({ statusCode: 401, errorMessage: 'Connection Failure', errorData: { reason: '401' }, registered: true, everOpened: true }) === 'failure401-verify');
ok('PAIR10-a4 stream-error 401 pehla: classify stream-error401-verify, quarantine nahi',
    classify401Close({ statusCode: 401, errorMessage: 'Stream Errored (restart)', errorData: { tag: 'restart', attrs: { code: '401' } }, registered: true, everOpened: true }) === 'stream-error401-verify');
ok('PAIR10-a5 unknown 401 pehla: classify logout-verify, quarantine nahi',
    classify401Close({ statusCode: 401, errorMessage: 'Something else', errorData: null, registered: true, everOpened: true }) === 'logout-verify');
ok('PAIR10-a6 verify backoff 30s hai', verify401BackoffMs() === 30000);
// Static: main.js branch 1 mein verify branch quarantine se PEHLE hai.
const verifyIdx = mainSrc.indexOf("'401 verify (pehli baar)'");
const quarantineIdx = mainSrc.indexOf('quarantineRegisteredSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, \'loggedout\')');
ok('PAIR10-a7 main.js: verify branch maujood', verifyIdx > 0);
ok('PAIR10-a8 main.js: verify branch quarantine call se PEHLE hai', verifyIdx > 0 && quarantineIdx > 0 && verifyIdx < quarantineIdx);
ok('PAIR10-a9 main.js: pehle 401 par lastOpenAt delete NAHI hota (verify branch mein lastOpenAt.delete nahi)',
    mainSrc.slice(verifyIdx - 1200, verifyIdx).includes('lastOpenAt.delete') === false);
// Static: count401 counter maujood + 'open' par saaf hota hai.
ok('PAIR10-a10 main.js: count401 map maujood', mainSrc.includes('const count401 = new Map();'));
ok('PAIR10-a11 main.js: open par count401 saaf', mainSrc.includes('count401.delete(sanitizedNumber);'));

// ── (b) Lagatar doosra 401 -> quarantine ─────────────────────────────
ok('PAIR10-b1 doosra 401 (2026-12-03): shouldQuarantineOn401(2) ab bhi false — 3 lagatar chahiye', shouldQuarantineOn401(2) === false);
ok('PAIR10-b2 teesra 401: shouldQuarantineOn401(3) true', shouldQuarantineOn401(3) === true);
ok('PAIR10-b3 main.js: teesre 401 par counter saaf karke quarantine rasta chalta hai',
    mainSrc.includes('count401.delete(sanitizedNumber);   // lagatar teesra 401'));

// ── (c) CB:failure 401 pehchana jaye ──────────────────────────────────
ok('PAIR10-c1 failure shape: describe -> failure, reason 401',
    (() => { const d = describe401Close(401, 'Connection Failure', { reason: '401' }); return d.shape === 'failure' && d.reason === '401'; })());
ok('PAIR10-c2 failure shape: numeric reason 401 bhi failure',
    describe401Close(401, 'Connection Failure', { reason: 401 }).shape === 'failure');
ok('PAIR10-c3 failure shape: attrs.reason wali shakl bhi failure',
    describe401Close(401, 'Connection Failure', { attrs: { reason: '401' } }).shape === 'failure');
ok('PAIR10-c4 failure 401: classify failure401-verify (logout-quarantine nahi)',
    classify401Close({ statusCode: 401, errorMessage: 'Connection Failure', errorData: { reason: '401' }, registered: true, everOpened: false }) === 'failure401-verify');

// ── (d) stream:error ghair-conflict 401 pehchana jaye ─────────────────
ok('PAIR10-d1 stream-error shape: describe -> stream-error, reason restart',
    (() => { const d = describe401Close(401, 'Stream Errored (restart)', { tag: 'restart', attrs: { code: '401' } }); return d.shape === 'stream-error' && d.reason === 'restart'; })());
ok('PAIR10-d2 stream-error shape: poora node (children) se reason nikalta hai',
    (() => { const d = describe401Close(401, 'Stream Errored (weird)', { tag: 'stream:error', attrs: { code: '401' }, children: [{ tag: 'weird' }] }); return d.shape === 'stream-error' && d.reason === 'weird'; })());
ok('PAIR10-d3 stream-error 401: classify stream-error401-verify',
    classify401Close({ statusCode: 401, errorMessage: 'Stream Errored (restart)', errorData: { tag: 'restart' }, registered: false, everOpened: true }) === 'stream-error401-verify');
// Regression: conflict + pairing + purana classifyClose unchanged.
ok('PAIR10-d4 conflict ab bhi conflict-reconnect',
    classify401Close({ statusCode: 401, errorMessage: 'Stream Errored (conflict)', errorData: { tag: 'conflict' }, registered: true, everOpened: true }) === 'conflict-reconnect');
ok('PAIR10-d5 conflict: isConflictClose + purana classifyClose unchanged',
    isConflictClose(401, 'Stream Errored (conflict)', { tag: 'conflict' }) === true
    && classifyClose({ statusCode: 401, errorMessage: 'Stream Errored (conflict)', errorData: { tag: 'conflict' }, registered: true, everOpened: true }) === 'conflict-reconnect');
ok('PAIR10-d6 pairing-phase 401 ab bhi pairing-401 (PAIR4/PAIR7 guard untouched)',
    classify401Close({ statusCode: 401, errorMessage: 'Connection Failure', errorData: { reason: '401' }, registered: false, everOpened: false }) === 'pairing-401');
ok('PAIR10-d7 401 nahi to other', classify401Close({ statusCode: 515, errorMessage: 'x', errorData: null, registered: true, everOpened: true }) === 'other');
ok('PAIR10-d8 describe non-401 -> not-401', describe401Close(515, 'x', null).shape === 'not-401');

// ── (e) Corrupt read par retry + .bak ──────────────────────────────────
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pair10-'));
try {
    // e1: transient partial read — fixer child 100ms baad file theek karta hai.
    const transientPath = path.join(tmpRoot, 'creds.json');
    fs.writeFileSync(transientPath, '{"registered":true,"me":'); // aadhi likhi hui
    const fixer = spawn(process.execPath, ['-e',
        'setTimeout(()=>{require("fs").writeFileSync(process.argv[1], JSON.stringify({registered:true,me:{id:"1@test"}}))},100)',
        transientPath], { stdio: 'ignore', detached: true });
    fixer.unref();
    const r1 = readCredsWithRetry(transientPath, { retryMs: 500 });
    ok('PAIR10-e1 transient partial read: retry par parse ho (parsed+registered)', r1.parsed === true && r1.registered === true);
    ok('PAIR10-e2 transient partial read: retried=true', r1.retried === true);

    // e3: hamesha-corrupt — retry ke baad bhi parsed=false, lekin exists=true.
    const corruptPath = path.join(tmpRoot, 'creds-bad.json');
    fs.writeFileSync(corruptPath, '{"registered":true,,,');
    const r3 = readCredsWithRetry(corruptPath, { retryMs: 50 });
    ok('PAIR10-e3 hamesha-corrupt: parsed=false, retried=true, exists=true',
        r3.parsed === false && r3.retried === true && r3.exists === true);

    // e4: ghayab file — retry nahi, exists=false.
    const r4 = readCredsWithRetry(path.join(tmpRoot, 'nope.json'), { retryMs: 50 });
    ok('PAIR10-e4 ghayab file: exists=false, retried=false', r4.exists === false && r4.retried === false);

    // e5: .bak readable ho (restore source) — paired .bak parse hota hai.
    const bakPath = path.join(tmpRoot, 'creds.json.bak');
    fs.writeFileSync(bakPath, JSON.stringify({ registered: true, me: { id: '1@test' } }));
    const r5 = readCredsWithRetry(bakPath);
    ok('PAIR10-e5 .bak: paired backup parse hota hai (restore source theek)', r5.parsed === true && r5.paired === true);
} finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
}
// Static: ahmadPair localRegistered ke liye readCredsWithRetry use karta hai.
ok('PAIR10-e6 main.js: ahmadPair localRegistered readCredsWithRetry se hota hai',
    mainSrc.includes('readCredsWithRetry(localCredsPath)'));
// Static: _readCreds (quarantine/ensureCredsBackup ka rasta) retry use karta hai.
const pairingSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'session-pairing.js'), 'utf8');
ok('PAIR10-e7 session-pairing.js: _readCreds readCredsWithRetry use karta hai',
    pairingSrc.includes('readCredsWithRetry(credsPath)'));

// ── (f) resetNumberSession backup banaye ──────────────────────────────
const resetFnIdx = mainSrc.indexOf('async function resetNumberSession');
const resetFnEnd = mainSrc.indexOf('\n}\n', resetFnIdx);
const resetFn = mainSrc.slice(resetFnIdx, resetFnEnd);
ok('PAIR10-f1 resetNumberSession: rename `.reset-<ts>` backup banta hai',
    resetFn.includes('session_${n}.reset-${Date.now()}') && resetFn.includes('fs.renameSync(_sp, _dest)'));
ok('PAIR10-f2 resetNumberSession: session dir seedha fs.remove NAHI hota',
    resetFn.includes('fs.remove(path.join(SESSION_ROOT, `session_${n}`))') === false);
ok('PAIR10-f3 reset kind listQuarantineDirs mein aati hai',
    (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pair10f-')); fs.mkdirSync(path.join(d, 'session_111.reset-1700000000001')); const out = listQuarantineDirs(d); fs.rmSync(d, { recursive: true, force: true }); return out.length === 1 && out[0].kind === 'reset' && out[0].number === '111'; })());
ok('PAIR10-f4 QUARANTINE_KINDS mein reset shamil', require('../lib/session-conflict').QUARANTINE_KINDS.includes('reset'));

// ── (g) Diag mein quarantine dirs ─────────────────────────────────────
const qRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pair10q-'));
try {
    for (const d of [
        'session_111.loggedout-1700000000001',
        'session_111.corrupt-1700000000002',
        'session_222.stale-1700000000003',
        'session_333.reset-1700000000004',
        'session_444.conflict-1700000000005',
        'session_111',                 // live dir — list mein NAHI aani chahiye
        'session_555',                 // live dir — NAHI
    ]) fs.mkdirSync(path.join(qRoot, d));
    fs.writeFileSync(path.join(qRoot, 'random.txt'), 'x');
    fs.mkdirSync(path.join(qRoot, 'session_abc.loggedout-1700000000006')); // number numeric nahi — NAHI
    const listed = listQuarantineDirs(qRoot);
    ok('PAIR10-g1 listQuarantineDirs: sirf 5 quarantine dirs', listed.length === 5);
    ok('PAIR10-g2 listQuarantineDirs: live dirs nahi aatein',
        listed.every((q) => q.dir !== 'session_111' && q.dir !== 'session_555'));
    ok('PAIR10-g3 listQuarantineDirs: reset kind maujood',
        listed.some((q) => q.kind === 'reset' && q.number === '333'));
    ok('PAIR10-g4 listQuarantineDirs: number + kind sahi',
        listed.some((q) => q.number === '111' && q.kind === 'loggedout')
        && listed.some((q) => q.number === '444' && q.kind === 'conflict'));
    ok('PAIR10-g5 listQuarantineDirs: taaza pehle (ts desc)',
        listed[0].ts === 1700000000005 && listed[listed.length - 1].ts === 1700000000001);
    ok('PAIR10-g6 listQuarantineDirs: ghayab root par khaali fehrist',
        listQuarantineDirs(path.join(qRoot, 'nope')).length === 0);
} finally {
    try { fs.rmSync(qRoot, { recursive: true, force: true }); } catch (_) {}
}
ok('PAIR10-g7 main.js diag: quarantinedSessions field maujood', mainSrc.includes('quarantinedSessions:'));
ok('PAIR10-g8 main.js diag: quarantinedSessions listQuarantineDirs(SESSION_ROOT) se banta hai',
    mainSrc.includes('listQuarantineDirs(SESSION_ROOT)'));

console.log(`\nPAIR10: ${passed} assertions passed`);
