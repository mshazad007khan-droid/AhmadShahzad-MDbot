// scripts/pair6-conn.test.js — PAIR6 mock tests (koi network / Baileys / Railway nahi).
//
// Kya test karta hai:
//  1) isSocketConnected: pairing socket (creds.me set, registered nahi, openAt
//     nahi) FALSE hai — yehi asal bug tha (sirf s.user check karne se code milte
//     hi pairing socket "connected" mani jati thi, cached-code reuse kabhi nahi
//     chalti thi, retry par 'already_connected' milta tha).
//  2) isSocketConnected: paired creds (registered / account) ya openAt ho to TRUE
//     (live connected sessions pehle jaisi hi true rehti hain).
//  3) shouldDropSocket: nayi socket ho to purani wali ka drop no-op (false);
//     wahi socket / koi socket nahi / koi expected nahi ho to drop allowed (true).
//  4) pairFailureBackoffMs: streak ke saath badhta hai (60s, 120s, 240s, 300s cap);
//     1 failure ya purana record ho to 0.
//  5) getPairCodeStatus: live / dead (close record ya expiry) / connected / none.
//
// Chalane ke liye:  node scripts/pair6-conn.test.js   (exit 0 = sab pass)
'use strict';

const assert = require('node:assert/strict');
const { isSocketConnected, shouldDropSocket } = require('../lib/pairing-conn');
const {
    pairFailureBackoffMs,
    PAIR_FAIL_BACKOFF_MAX_MS,
    getPairCodeStatus,
} = require('../lib/pairing-timeout');

// main.js:41 wala isPairedCreds, byte-identical logic (test mein local copy).
const isPairedCreds = (c) => !!(c && (c.registered === true || c.account));

const N = '233538335009';   // 18:57 wala number — sirf mock data hai, koi asal number nahi

let passed = 0;
function ok(name, cond) {
    assert.ok(cond, name);
    passed++;
    console.log(`PASS: ${name}`);
}
function inRange(name, v, lo, hi) {
    assert.ok(v >= lo && v <= hi, `${name}: got ${v}, expected ${lo}..${hi}`);
    passed++;
    console.log(`PASS: ${name} (${v}ms)`);
}

// --- 1) pairing socket = NOT connected (asal bug ka repro) ---
const pairingSock = {
    user: { id: `${N}:1@lid` },   // Baileys requestPairingCode creds.me set karta hai -> user bhar jata hai
    authState: { creds: { me: { id: `${N}:1@lid` }, registered: false } },
};
ok('pairing socket (creds.me only, registered false, no openAt) is NOT connected',
    isSocketConnected(pairingSock, isPairedCreds, false) === false);

// --- 2) live / paired sockets = connected ---
ok('paired creds (registered true) is connected',
    isSocketConnected({ user: { id: 'x' }, authState: { creds: { registered: true } } }, isPairedCreds, false) === true);
ok('account-only creds (pair-success, abhi open hona hai) is connected',
    isSocketConnected({ user: { id: 'x' }, authState: { creds: { account: { pushname: 'A' } } } }, isPairedCreds, false) === true);
ok('unregistered creds + openAt (live session) is connected',
    isSocketConnected({ user: { id: 'x' }, authState: { creds: {} } }, isPairedCreds, true) === true);
ok('no socket is NOT connected', isSocketConnected(null, isPairedCreds, false) === false);
ok('socket without user is NOT connected',
    isSocketConnected({ authState: { creds: { registered: true } } }, isPairedCreds, false) === false);
ok('socket with user, no authState, no openAt is NOT connected',
    isSocketConnected({ user: { id: 'x' } }, isPairedCreds, false) === false);

// --- 3) dropSocket conn-identity guard ---
const oldSock = { id: 'old' }, newSock = { id: 'new' };
ok('drop refused when a NEWER socket owns the number',
    shouldDropSocket(newSock, oldSock) === false);
ok('drop allowed for the SAME socket',
    shouldDropSocket(oldSock, oldSock) === true);
ok('drop allowed when no socket is registered',
    shouldDropSocket(undefined, oldSock) === true);
ok('drop allowed when caller names no specific socket (old behavior)',
    shouldDropSocket(newSock, undefined) === true);
ok('drop allowed when neither is given',
    shouldDropSocket(undefined, undefined) === true);

// --- 4) escalating failure backoff ---
global.__pairFailStreak = {};
ok('backoff: no record -> 0', pairFailureBackoffMs(N) === 0);
global.__pairFailStreak[N] = { count: 1, lastAt: Date.now() };
ok('backoff: 1 failure -> 0 (pehli retry foran allowed)', pairFailureBackoffMs(N) === 0);
global.__pairFailStreak[N] = { count: 2, lastAt: Date.now() };
inRange('backoff: 2 failures -> 60s', pairFailureBackoffMs(N), 59000, 60000);
global.__pairFailStreak[N] = { count: 3, lastAt: Date.now() };
inRange('backoff: 3 failures -> 120s', pairFailureBackoffMs(N), 119000, 120000);
global.__pairFailStreak[N] = { count: 5, lastAt: Date.now() };
inRange('backoff: 5 failures -> 240s', pairFailureBackoffMs(N), 239000, 240000);
global.__pairFailStreak[N] = { count: 9, lastAt: Date.now() };
inRange('backoff: 9 failures -> 300s cap', pairFailureBackoffMs(N), 299000, 300000);
ok('backoff cap is 300s', PAIR_FAIL_BACKOFF_MAX_MS === 300000);
global.__pairFailStreak[N] = { count: 5, lastAt: Date.now() - 11 * 60 * 1000 };
ok('backoff: stale record (11 min) -> 0', pairFailureBackoffMs(N) === 0);
delete global.__pairFailStreak;

// --- 5) code-status ---
const now = Date.now();
ok('status: connected -> connected',
    getPairCodeStatus(N, { connected: true, codeAt: now - 5000, socketAlive: true, close: null, now }).status === 'connected');
const live = getPairCodeStatus(N, { connected: false, codeAt: now - 5000, socketAlive: true, close: null, now });
ok('status: live code (5s old, socket alive) -> live, expiresInSec 55',
    live.status === 'live' && live.expiresInSec === 55);
const deadClose = getPairCodeStatus(N, { connected: false, codeAt: 0, socketAlive: false, close: { at: now - 1000, code: 401, msg: 'WS 1006' }, now });
ok('status: dead via close record (401/WS 1006) -> dead, reason mentions 401',
    deadClose.status === 'dead' && /401/.test(deadClose.reason || ''));
ok('status: code issued but socket gone, no close record -> dead',
    getPairCodeStatus(N, { connected: false, codeAt: now - 10000, socketAlive: false, close: null, now }).status === 'dead');
ok('status: live socket but code 61s old -> dead (expired)',
    getPairCodeStatus(N, { connected: false, codeAt: now - 61000, socketAlive: true, close: null, now }).status === 'dead');
ok('status: no code, no close -> none',
    getPairCodeStatus(N, { connected: false, codeAt: 0, socketAlive: false, close: null, now }).status === 'none');
ok('status: empty number -> none',
    getPairCodeStatus('', { connected: false, codeAt: 0, socketAlive: false, close: null, now }).status === 'none');

console.log(`\nPAIR6: ${passed} assertions passed, 0 failed.`);
