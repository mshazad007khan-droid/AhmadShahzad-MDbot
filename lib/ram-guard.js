// lib/ram-guard.js — Fast v3 RAM Guard (user shart: bot band na ho,
// RAM full na ho, volume/RAM safai per-user set rahe).
//
// Sach pehle: 512MB hadd par koi code "bot kabhi band nahi hoga" ki
// guarantee nahi de sakta — Railway OOM par process maar sakta hai.
// Ye guard mitigation mazboot karta hai, jhooti guarantee nahi deta:
//  - Har 20s RSS dekho. Soft hadd (460MB) paar ho to janitor safai
//    (caches + GC). Hard hadd (485MB) par dobara safai + log.
//  - Process RESTART kabhi nahi karta — restart matlab sab sessions
//    girna, wahi cheez jo user nahi chahta. Media job ke doran bhi
//    job ko nahi rokta/marta, sirf peeche caches saaf karta hai.
//  - Boot ke doran bhi yahi: pool RAM dekh kar slow hota hai
//    (boot-pool), guard caches saaf rakhta hai.
// Per-user 10-min download cleanup (lib/download-cleanup.js) waisa hi
// rehta hai — ye us ke upar ki hifazati teh hai, uski jagah nahi.
'use strict';

const janitor = require('./ram-janitor');

const SOFT_MB = Math.max(300, Number(process.env.RAM_GUARD_SOFT_MB) || 460);
const HARD_MB = Math.max(SOFT_MB + 10, Number(process.env.RAM_GUARD_HARD_MB) || 485);
const EVERY_MS = 20 * 1000;

let timer = null;
let state = { runs: 0, softHits: 0, hardHits: 0, lastAt: 0, lastRssMB: 0, peakMB: 0, started: false };

function rssMB() { return janitor.rssMB(); }

// Ek check. opts test ke liye: { rssFn, cleanFn, log }
// Return { rssMB, action: 'ok'|'soft-clean'|'hard-clean' }
function checkOnce(opts) {
    const o = opts || {};
    const rss = typeof o.rssFn === 'function' ? o.rssFn() : rssMB();
    const clean = typeof o.cleanFn === 'function' ? o.cleanFn : (r) => janitor.clean(r, { force: true });
    const log = typeof o.log === 'function' ? o.log : () => {};
    state.runs++;
    state.lastAt = Date.now();
    state.lastRssMB = rss;
    if (rss > state.peakMB) state.peakMB = rss;
    if (rss >= HARD_MB) {
        state.hardHits++;
        try { clean('ram-guard-hard'); } catch (_) {}
        log(`RAM Guard: RSS ${rss}MB hard hadd (${HARD_MB}MB) paar — caches saaf kiye, bot restart NAHI kar raha (sessions mehfooz)`, 'warning');
        return { rssMB: rss, action: 'hard-clean' };
    }
    if (rss >= SOFT_MB) {
        state.softHits++;
        try { clean('ram-guard-soft'); } catch (_) {}
        return { rssMB: rss, action: 'soft-clean' };
    }
    return { rssMB: rss, action: 'ok' };
}

function startRamGuard(log) {
    if (timer) return state;
    state.started = true;
    timer = setInterval(() => { try { checkOnce({ log }); } catch (_) {} }, EVERY_MS);
    if (timer.unref) timer.unref();
    return state;
}

function ramGuardStatus() {
    return { ...state, softMB: SOFT_MB, hardMB: HARD_MB, rssMB: rssMB() };
}

module.exports = { checkOnce, startRamGuard, ramGuardStatus, SOFT_MB, HARD_MB };
