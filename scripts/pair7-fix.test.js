// scripts/pair7-fix.test.js — PAIR7 mock tests (koi network / Baileys / Railway nahi).
//
// Kya test karta hai (44 assertions):
//  R1) isPairSocketDead: close-event ke baad band socket (ws readyState 3, ya
//      socket destroyed) ko mara hua pehchanna — 8s credsChain window mein bhi.
//      isCachedPairCodeLive: dead socket / purana code / ghalat socket ka cached
//      code kabhi reuse na ho; zinda socket + taaza code hi reuse ho.
//  R2) ipActiveNumbers + releaseIpSlot: 3 in-flight par 4th blocked; attempt
//      khatam hone par slot khaali ho to 4th allowed; stale/connected entries
//      na gini jayein; release sirf apni entry hataye.
//  R3) isGenuinelyPaired / isPairRestartPending / isResumableCreds: account-only
//      + kabhi-open-nahi creds paired NAHI (fresh pairing hogi); genuinely paired
//      (registered ya kabhi open hua) hamesha resumable; 515 marker sirf 5 min
//      tak account-only ko resume karne deta hai (pair-success restart mehfooz).
//
// Chalane ke liye:  node scripts/pair7-fix.test.js   (exit 0 = sab pass)
// NOTE: is turn mein tests LIKHE gaye hain, RUN nahi hue (execution-risk check) —
// user ki go-ahead milte hi run karne hain, phir push.
'use strict';

const assert = require('node:assert/strict');
const {
    isPairSocketDead,
    isCachedPairCodeLive,
    isGenuinelyPaired,
    isPairRestartPending,
    isResumableCreds,
    PAIR_RESTART_RESUME_MS,
} = require('../lib/pairing-timeout');
const { ipActiveNumbers, releaseIpSlot } = require('../lib/pairing-conn');

const N = '233538335009';   // 18:57 wala number — sirf mock data hai, koi asal number nahi
const T0 = 1700000000000;   // fixed "now" taake age-boundary tests deterministic hon
const MAX_PER_IP = 3;

let passed = 0;
function ok(name, cond) {
    assert.ok(cond, name);
    passed++;
    console.log(`PASS: ${name}`);
}

// --- mock socket helpers ---
function mockWs({ readyState = 1, isClosed, socket } = {}) {
    const w = { readyState };
    if (isClosed !== undefined) w.isClosed = isClosed;
    if (socket !== undefined) w.socket = socket;
    return w;
}
const liveWs = () => mockWs({ readyState: 1, socket: { readyState: 1, destroyed: false } });

// ================= R1: isPairSocketDead (8 assertions) =================
ok('R1-1 dead: conn null', isPairSocketDead(null, new Map(), N) === true);
{
    const conn = { ws: liveWs() };
    ok('R1-2 dead: conn activeSockets mein nahi', isPairSocketDead(conn, new Map(), N) === true);
}
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    ok('R1-3 alive: zinda socket (readyState 1) dead nahi', isPairSocketDead(conn, active, N) === false);
}
{
    // 8s-window repro: close event aa chuka, ws CLOSED, w.socket pehle hi null —
    // sirf w.socket.readyState check ye case pakadta hi nahi tha.
    const conn = { ws: mockWs({ readyState: 3, socket: null }) };
    const active = new Map([[N, conn]]);
    ok('R1-4 dead: ws.readyState 3 (close ke baad, socket null)', isPairSocketDead(conn, active, N) === true);
}
{
    const conn = { ws: mockWs({ readyState: 1, isClosed: true, socket: { readyState: 1 } }) };
    const active = new Map([[N, conn]]);
    ok('R1-5 dead: ws.isClosed true', isPairSocketDead(conn, active, N) === true);
}
{
    const conn = { ws: mockWs({ readyState: 1, socket: { readyState: 3, destroyed: false } }) };
    const active = new Map([[N, conn]]);
    ok('R1-6 dead: w.socket.readyState 3', isPairSocketDead(conn, active, N) === true);
}
{
    const conn = { ws: mockWs({ readyState: 1, socket: { readyState: 1, destroyed: true } }) };
    const active = new Map([[N, conn]]);
    ok('R1-7 dead: w.socket.destroyed true', isPairSocketDead(conn, active, N) === true);
}
{
    const conn = {};   // ws hi nahi — koi maut ki nishani nahi, conservative false
    const active = new Map([[N, conn]]);
    ok('R1-8 alive: ws missing (koi signal nahi) dead nahi', isPairSocketDead(conn, active, N) === false);
}

// ================= R1: isCachedPairCodeLive (8 assertions) =================
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    const fresh = { code: 'ABCD-1234', at: T0 - 10000, conn };
    ok('R1-9 live: zinda socket + 10s purana code reuse ho', isCachedPairCodeLive(fresh, active, N, T0) === true);
}
{
    const deadConn = { ws: mockWs({ readyState: 3, socket: null }) };
    const active = new Map([[N, deadConn]]);
    const fresh = { code: 'ABCD-1234', at: T0 - 10000, conn: deadConn };
    ok('R1-10 NOT live: mari hui socket ka taaza code bhi reuse NA ho (asal bug)', isCachedPairCodeLive(fresh, active, N, T0) === false);
}
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    const old = { code: 'ABCD-1234', at: T0 - 56000, conn };
    ok('R1-11 NOT live: 56s purana code reuse NA ho', isCachedPairCodeLive(old, active, N, T0) === false);
}
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    const edge = { code: 'ABCD-1234', at: T0 - 54999, conn };
    ok('R1-12 live: 54999ms purana code (boundary se neeche) reuse ho', isCachedPairCodeLive(edge, active, N, T0) === true);
}
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    const edge = { code: 'ABCD-1234', at: T0 - 55000, conn };
    ok('R1-13 NOT live: 55000ms purana code (boundary par) reuse NA ho', isCachedPairCodeLive(edge, active, N, T0) === false);
}
{
    const conn = { ws: liveWs() };
    const other = { ws: liveWs() };
    const active = new Map([[N, other]]);
    const pc = { code: 'ABCD-1234', at: T0 - 10000, conn };
    ok('R1-14 NOT live: pc.conn activeSockets wali socket nahi', isCachedPairCodeLive(pc, active, N, T0) === false);
}
ok('R1-15 NOT live: pc null', isCachedPairCodeLive(null, new Map(), N, T0) === false);
{
    const conn = { ws: liveWs() };
    const active = new Map([[N, conn]]);
    ok('R1-16 NOT live: pc.conn missing', isCachedPairCodeLive({ code: 'ABCD-1234', at: T0 - 1000 }, active, N, T0) === false);
}

// ================= R2: ipActiveNumbers + releaseIpSlot (10 assertions) =================
const IP = '203.0.113.7';   // TEST-NET-3 — sirf mock IP hai
function ipMapWith(entries, now) {   // entries: [[number, ageMs]]
    const inner = new Map(entries.map(([n, ageMs]) => [n, now - ageMs]));
    return new Map([[IP, inner]]);
}
const A = '923000000001', B = '923000000002', C = '923000000003', D = '923000000004';
{
    const m = ipMapWith([[A, 1000], [B, 1000], [C, 1000]], T0);
    const active = ipActiveNumbers(m, IP, T0, () => false);
    ok('R2-1 in-flight: 3 numbers ginay jayein', active.length === 3);
    ok('R2-2 blocked: 3 in-flight par 4th ko 429 (length >= MAX_PER_IP)', active.length >= MAX_PER_IP);
    ok('R2-3 release: entry thi to true', releaseIpSlot(m, IP, B) === true);
    const after = ipActiveNumbers(m, IP, T0, () => false);
    ok('R2-4 allowed: attempt khatam hone par 4th ko 429 NA mile (length < MAX_PER_IP)', after.length < MAX_PER_IP);
    ok('R2-5 release: released number list mein nahi', after.includes(B) === false);
}
{
    const m = ipMapWith([[A, 1000]], T0);
    const first = releaseIpSlot(m, IP, A);
    const second = releaseIpSlot(m, IP, A);
    ok('R2-6 release: pehli baar true, dobara false (entry nahi)', first === true && second === false);
}
ok('R2-7 release: ghalat IP par false, crash nahi', releaseIpSlot(ipMapWith([[A, 1000]], T0), '198.51.100.1', A) === false);
{
    const m = ipMapWith([[A, 1000], ['923000000099', 11 * 60 * 1000]], T0);
    const active = ipActiveNumbers(m, IP, T0, () => false);
    ok('R2-8 stale: 11 min purani entry gini na jaye + prune ho', active.length === 1 && m.get(IP).has('923000000099') === false);
}
{
    const m = ipMapWith([[A, 1000], [C, 1000]], T0);
    const active = ipActiveNumbers(m, IP, T0, (n) => n === C);
    ok('R2-9 connected: connected number slot na khaye + prune ho', active.length === 1 && active[0] === A && m.get(IP).has(C) === false);
}
{
    const m = ipMapWith([[A, 1000]], T0);
    releaseIpSlot(m, IP, A);
    ok('R2-10 release: aakhri number hatne par IP key bhi saaf', m.has(IP) === false);
}

// ================= R3: genuinely paired / restart marker / resumable (22 assertions) =================
// PAIR-STAGE (2026-12-11): mukammal pairing = registered + account dono.
// Sirf registered (companion_finish hua, pair-success/account abhi nahi) bhi
// adhoora hai — aisi creds se LOGIN primary identity ka login ban kar 401 khata hai.
const registeredCreds = { registered: true, account: {}, me: { id: '923401571917:5@s.whatsapp.net' } };   // mukammal pairing
const registeredOnly = { registered: true, me: { id: '923401571917@s.whatsapp.net' } };   // companion_finish hua, pair-success nahi aaya
const accountOnly = { registered: false, account: {} };   // pair-success mila, registered abhi false
const noAccount = { registered: false };
const stringRegistered = { registered: 'true', account: {} };   // sakht === true, string nahi
ok('R3-1 genuinely paired: registered+account', isGenuinelyPaired(registeredCreds, false) === true);
ok('R3-2 NOT paired: registered false, kabhi open nahi', isGenuinelyPaired(noAccount, false) === false);
ok('R3-3 NOT paired: account-only, kabhi open nahi (asal bug)', isGenuinelyPaired(accountOnly, false) === false);
ok('R3-4 genuinely paired: account-only + kabhi open hua', isGenuinelyPaired(accountOnly, true) === true);
ok('R3-5 genuinely paired: registered + kabhi open hua', isGenuinelyPaired(registeredCreds, true) === true);
ok('R3-6 NOT paired: creds null', isGenuinelyPaired(null, false) === false);
ok('R3-7 NOT paired: registered string "true" (sakht check)', isGenuinelyPaired(stringRegistered, false) === false);
ok('R3-8 marker: 0 = koi marker nahi', isPairRestartPending(0, T0) === false);
ok('R3-9 marker: 60s purana marker fresh', isPairRestartPending(T0 - 60 * 1000, T0) === true);
ok('R3-10 marker: TTL (5 min) par bhi fresh', isPairRestartPending(T0 - PAIR_RESTART_RESUME_MS, T0) === true);
ok('R3-11 marker: TTL + 1s purana marker stale', isPairRestartPending(T0 - PAIR_RESTART_RESUME_MS - 1000, T0) === false);
ok('R3-12 resumable: account-only + taaza 515 marker (restart mehfooz)', isResumableCreds(accountOnly, false, T0 - 60 * 1000, T0) === true);
ok('R3-13 NOT resumable: account-only + 6 min purana marker (asal bug — fresh pairing hogi)', isResumableCreds(accountOnly, false, T0 - 6 * 60 * 1000, T0) === false);
ok('R3-14 NOT resumable: account-only + koi marker nahi', isResumableCreds(accountOnly, false, 0, T0) === false);
ok('R3-15 resumable: registered+account + koi marker nahi (genuine reconnect mehfooz)', isResumableCreds(registeredCreds, false, 0, T0) === true);
ok('R3-16 resumable: account-only + kabhi open hua + koi marker nahi', isResumableCreds(accountOnly, true, 0, T0) === true);
ok('R3-17 NOT resumable: creds null', isResumableCreds(null, false, T0 - 1000, T0) === false);
ok('R3-18 NOT resumable: account nahi + taaza marker (marker sirf account-only ko bachata hai)', isResumableCreds(noAccount, false, T0 - 1000, T0) === false);
ok('R3-19 NOT paired: registered-only, kabhi open nahi (PAIR-STAGE asal bug)', isGenuinelyPaired(registeredOnly, false) === false);
ok('R3-20 NOT resumable: registered-only + koi marker nahi (fresh pairing hogi)', isResumableCreds(registeredOnly, false, 0, T0) === false);
ok('R3-21 NOT resumable: registered-only + taaza marker (marker account ke baghair nahi bachata)', isResumableCreds(registeredOnly, false, T0 - 1000, T0) === false);
ok('R3-22 genuinely paired: registered-only + kabhi open hua', isGenuinelyPaired(registeredOnly, true) === true);

console.log(`\nPAIR7: ${passed}/48 assertions passed`);
