// lib/boot-order.js — Fast v3: boot par sessions ki tarteeb + slot timeout.
//
// Masla (live 2026-12-29): keeper 2.2s par shuru, pehla live 67.6s,
// 44 known / 20 local / 11 live. Wajah code mein thi:
//  - knownNumbers DB wale numbers PEHLE, local (zinda) sessions AAKHIR
//    mein deta tha — queue ulti thi.
//  - Mongo mein pari adhoori/unregistered creds bhi keeper-known thin:
//    ahmadPair un par fresh pairing kholta tha aur pairing-code deadline
//    (40s) tak pool slot roke rakhta tha. Chand dead number = poori
//    queue band, zinda users peeche khare.
//  - Local side ka usool pehle se sakht tha (registered+account hi
//    keeper-known, PAIR-STAGE FIX) — Mongo side par wahi usool nahi tha.
//
// Fast v3 tarteeb (tier):
//  0: local registered, haal ki activity (creds mtime taaza) — zinda pehle
//  1: local registered, purani activity
//  2: Mongo-only registered creds (volume par nahi, Mongo se restore)
//      — registered maloom na ho (purani row/projection miss) to bhi
//        yahi tier: fail-open, koi user phanse nahi
//  3: Mongo-only UNregistered creds = adhoori/mari pairing. Keeper inhe
//     launch NAHI karta (bin bulaya pairing code + 40s slot block dono
//     khatam). User dobara code mange to /code fresh pairing karega —
//     bilkul local side wala usool. Creds delete nahi hotin yahan se.
// Identity/pairing/view-once bilkul nahi chhuti — sirf launch order.
'use strict';

const RECENT_MS = 7 * 24 * 3600 * 1000; // 7 din ke andar activity = recent

function tierOf(e, now) {
    const t = now || Date.now();
    if (!e) return 3;
    if (e.local) {
        return (e.localMtime && t - e.localMtime < RECENT_MS) ? 0 : 1;
    }
    if (e.mongoRegistered === false) return 3;
    return 2;
}

// entries: [{ n, local, localMtime, mongoRegistered, mongoUpdatedAt }]
// Return nayi sorted copy, har entry par tier laga kar.
function sortBootEntries(entries, now) {
    const t = now || Date.now();
    return (Array.isArray(entries) ? entries : [])
        .map(e => ({ ...e, tier: tierOf(e, t) }))
        .sort((a, b) => {
            if (a.tier !== b.tier) return a.tier - b.tier;
            const at = a.localMtime || a.mongoUpdatedAt || 0;
            const bt = b.localMtime || b.mongoUpdatedAt || 0;
            return bt - at; // tier ke andar taaza pehle
        });
}

// Pool slot timeout: ahmadPair setup atke (Mongo slow, WA version fetch,
// adhoori pairing) to SLOT khali kar do taake peeche wale zinda sessions
// na ruken. Asli kaam background mein chalta rehta hai — socket/creds
// ko haath nahi lagta, lock duplicate socket rokta hai. Slot sirf
// queue ki jagah hai, session ki zindagi nahi.
function withSlotTimeout(fn, ms, onTimeout) {
    const limit = Math.max(1000, Number(ms) || 12000);
    let timer = null;
    const work = Promise.resolve().then(fn);
    work.catch(() => {}); // background fail ho to unhandled na bane; caller apna catch rakhta hai
    return Promise.race([
        work.then(v => ({ timedOut: false, value: v })),
        new Promise(res => {
            timer = setTimeout(() => {
                try { if (typeof onTimeout === 'function') onTimeout(); } catch (_) {}
                res({ timedOut: true, value: null });
            }, limit);
            if (timer.unref) timer.unref();
        }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
}

module.exports = { tierOf, sortBootEntries, withSlotTimeout, RECENT_MS };
