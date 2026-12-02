// scripts/pair5-settle.test.js — PAIR5 mock tests (koi network / Baileys / Railway nahi).
//
// Kya test karta hai:
//  1) waitPairSocketSettled: zinda socket par alive:true (settle window poori).
//  2) waitPairSocketSettled: beech mein socket activeSockets se nikle (setupAutoRestart
//     ka pairing-close drop) to alive:false, foran (poora settle wait nahi karta).
//  3) waitPairSocketSettled: ws.isClosed true ho jaye to alive:false.
//  4) waitPairSocketSettled: pehle se mara hua socket to foran alive:false.
//  5) pair403BackoffMs: 1-2 -> 5 min, 3-4 -> 15 min, 5-6 -> 30 min, 7+ -> 1 ghanta (cap).
//  6) PAIR_SETTLE_MS default 4000, PAIR403_REPAIR_AFTER 8.
//
// Chalane ke liye:  node scripts/pair5-settle.test.js   (exit 0 = sab pass)
'use strict';

const assert = require('node:assert/strict');
const {
    waitPairSocketSettled,
    pair403BackoffMs,
    PAIR_SETTLE_MS,
    PAIR403_REPAIR_AFTER,
} = require('../lib/pairing-timeout');

const N = '923452897557';   // 18:09:39 wala number — sirf mock data hai, koi asal number nahi

function fakeConn() {
    // Baileys WebSocketClient jaisa: isClosed getter + inner socket readyState.
    // isPairSocketDead: ws.isClosed===true ya ws.socket.readyState===3 => dead.
    const ws = { isClosed: false, socket: { readyState: 1 } };
    return { ws };
}

let passed = 0;
function ok(name, cond) {
    assert.ok(cond, name);
    passed++;
    console.log(`PASS: ${name}`);
}

(async () => {
    // 6) defaults
    ok('PAIR_SETTLE_MS default 4000', PAIR_SETTLE_MS === 4000);
    ok('PAIR403_REPAIR_AFTER 8', PAIR403_REPAIR_AFTER === 8);

    // 5) 403 backoff table
    ok('403 backoff: 1 -> 5 min', pair403BackoffMs(1) === 300000);
    ok('403 backoff: 2 -> 5 min', pair403BackoffMs(2) === 300000);
    ok('403 backoff: 3 -> 15 min', pair403BackoffMs(3) === 900000);
    ok('403 backoff: 4 -> 15 min', pair403BackoffMs(4) === 900000);
    ok('403 backoff: 5 -> 30 min', pair403BackoffMs(5) === 1800000);
    ok('403 backoff: 6 -> 30 min', pair403BackoffMs(6) === 1800000);
    ok('403 backoff: 7 -> 1h (cap)', pair403BackoffMs(7) === 3600000);
    ok('403 backoff: 8 -> 1h (cap)', pair403BackoffMs(8) === 3600000);
    ok('403 backoff: 100 -> 1h (cap)', pair403BackoffMs(100) === 3600000);
    ok('403 backoff: 0/NaN -> 5 min', pair403BackoffMs(0) === 300000 && pair403BackoffMs(NaN) === 300000);

    // 1) zinda socket — poora settle window guzarta hai, alive:true
    {
        const conn = fakeConn();
        const sockets = new Map([[N, conn]]);
        const t0 = Date.now();
        const r = await waitPairSocketSettled(conn, sockets, N, 120);
        ok('settle: zinda socket alive:true', r.alive === true);
        ok('settle: zinda socket poora window ruka (>=120ms)', Date.now() - t0 >= 120);
    }

    // 4) pehle se mara hua socket — foran alive:false
    {
        const conn = fakeConn();
        const sockets = new Map(); // socket activeSockets mein hai hi nahi
        const t0 = Date.now();
        const r = await waitPairSocketSettled(conn, sockets, N, 5000);
        ok('settle: ghayab socket alive:false', r.alive === false);
        ok('settle: ghayab socket foran (poora wait nahi)', Date.now() - t0 < 1000);
        ok('settle: ghayab socket why mein wajah hai', typeof r.why === 'string' && r.why.length > 0);
    }

    // 2) beech mein drop — setupAutoRestart jaisa: 100ms baad activeSockets se nikalo
    {
        const conn = fakeConn();
        const sockets = new Map([[N, conn]]);
        setTimeout(() => { sockets.delete(N); }, 100);
        const t0 = Date.now();
        const r = await waitPairSocketSettled(conn, sockets, N, 5000);
        const took = Date.now() - t0;
        ok('settle: beech mein drop alive:false', r.alive === false);
        ok('settle: beech mein drop jaldi pata chala (<1000ms)', took < 1000);
        ok('settle: beech mein drop afterMs ~100ms', r.afterMs >= 50 && r.afterMs < 1000);
    }

    // 3) beech mein ws band — 100ms baad isClosed=true
    {
        const conn = fakeConn();
        const sockets = new Map([[N, conn]]);
        setTimeout(() => { conn.ws.isClosed = true; }, 100);
        const t0 = Date.now();
        const r = await waitPairSocketSettled(conn, sockets, N, 5000);
        ok('settle: beech mein ws band alive:false', r.alive === false);
        ok('settle: beech mein ws band jaldi pata chala (<1000ms)', Date.now() - t0 < 1000);
    }

    // 1b) settleMs=0 — foran alive (env se band karne ka rasta)
    {
        const conn = fakeConn();
        const sockets = new Map([[N, conn]]);
        const r = await waitPairSocketSettled(conn, sockets, N, 0);
        ok('settle: 0ms par foran alive:true', r.alive === true);
    }

    console.log(`\nPAIR5 settle tests: ${passed} passed, 0 failed`);
})().catch((e) => {
    console.error(`FAIL: ${e && e.message ? e.message : e}`);
    process.exit(1);
});
