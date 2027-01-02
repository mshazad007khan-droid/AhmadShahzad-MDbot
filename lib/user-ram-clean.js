// lib/user-ram-clean.js — har user ki RAM safai har 30 minute (alag alag timer).
// Sirf wo cheez saaf hoti hai jo dobara ban sakti hai (purane cached messages, group info cache).
// Session / login / settings / creds ko kabhi haath nahi lagta, socket band nahi hota.
// Env: USER_RAM_CLEAN_MIN (default 30).
'use strict';
const janitor = require('./ram-janitor');

const EVERY_MS = Math.max(5, Number(process.env.USER_RAM_CLEAN_MIN) || 30) * 60 * 1000;
const CHECK_MS = 60 * 1000;
const KEEP_PER_CHAT = 5;               // har chat ke aakhri 5 messages hamesha rehte hain
const KEEP_RECENT_SEC = 30 * 60;       // aur pichle 30 minute ke sab (antidelete / vv ke liye)
const KEEP_STATUS_SEC = 24 * 3600;     // status 24 ghante zinda rehta hai (status save)

const since = new Map();               // number -> aakhri safai (ya pehli dafa dekha) — reconnect par reset nahi hota
const status = new Map();              // number -> { at, removed, runs }
let timer = null;

function tsOf(msg) {
    let t = msg && msg.messageTimestamp;
    if (t && typeof t === 'object') t = typeof t.toNumber === 'function' ? t.toNumber() : Number(t.low || 0);
    return Number(t || 0);
}

function trimStore(store, now) {
    let removed = 0;
    const chats = store && store.chats;
    if (!chats || typeof chats.forEach !== 'function') return 0;
    const nowSec = Math.floor((now || Date.now()) / 1000);
    for (const [jid, arr] of chats) {
        const isStatus = jid === 'status@broadcast';
        const maxAge = isStatus ? KEEP_STATUS_SEC : KEEP_RECENT_SEC;
        const firstKept = isStatus ? arr.length : arr.length - KEEP_PER_CHAT;
        const next = arr.filter((m, i) => i >= firstKept || nowSec - tsOf(m) <= maxAge);
        removed += arr.length - next.length;
        if (!next.length) chats.delete(jid); else if (next.length !== arr.length) chats.set(jid, next);
    }
    return removed;
}

function cleanUser(number, conn, extra, now) {
    const t = now || Date.now();
    let removed = 0;
    try { removed += trimStore(conn && conn.ahmadStore, t); } catch (_) {}
    try { if (typeof extra === 'function') removed += extra(number) || 0; } catch (_) {}
    const prev = status.get(number) || { runs: 0 };
    status.set(number, { at: t, removed, runs: prev.runs + 1 });
    since.set(number, t);
    return removed;
}

// ek chakkar: jis user ke 30 minute poore hue sirf uski safai
function tick(sockets, extra, now) {
    const t = now || Date.now();
    let cleaned = 0;
    for (const [number, conn] of sockets) {
        if (!since.has(number)) { since.set(number, t); continue; }
        if (t - since.get(number) < EVERY_MS) continue;
        cleanUser(number, conn, extra, t);
        cleaned++;
    }
    for (const n of since.keys()) if (!sockets.has(n)) { since.delete(n); status.delete(n); }
    if (cleaned) janitor.clean(`user-ram (${cleaned} user)`);
    return cleaned;
}

function start(sockets, extra) {
    if (timer) return;
    timer = setInterval(() => { try { tick(sockets, extra); } catch (_) {} }, CHECK_MS);
    if (timer.unref) timer.unref();
}

const statusOf = (number) => status.get(number) || null;

module.exports = { start, tick, cleanUser, trimStore, statusOf, EVERY_MS };
