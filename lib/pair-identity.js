'use strict';
// lib/pair-identity.js — v25: har number ki apni socket identity + "Android fail -> Web (compatible)" auto-fallback.
//
// MASLA (2026-12-12 logs):
//   Android-class registration (view-once ke liye) WhatsApp server har account par qabool nahi karta:
//     a) code milta hai, user dalta hai, phone "Logging in..." par atakta hai, phir "couldn't link device"
//        (server pair-success hi nahi bhejta  -> bot log: "pair-success 90s mein nahi aaya")
//     b) pair-success aata hai, turant stream:error 516, phir har login 401 (server device ko hata deta hai)
//   Ye server-side gate hai (Baileys #3010 mein bhi yehi dikha) — client se "theek" nahi hota. ~30% numbers par chalta hai.
//
// ILAAJ: pehle Android (jaisa ab hai — .vv ke liye). Agar kisi number par wo FAIL ho to us number ka AGLA code
//   WEB (Ubuntu/Chrome, "compatible") identity se banta hai — ye sab par link hota hai. Us number ki identity
//   creds.json ke andar (`ahmadIdentity`) likhi jati hai, is liye reconnect / restart / Mongo restore par
//   wahi identity use hoti hai (WhatsApp identity pairing par lock kar deta hai — badalna logout karata hai).
//   Purani (field-less) sessions bilkul pehle jaisi rehti hain: koi switch nahi.
//
// HONEST LIMIT: web-class device ko WhatsApp view-once media nahi deta (server khaali lifafa bhejta hai) —
//   compatible mode mein .vv kaam nahi karega; baqi saari commands chalti hain.
//
// Env:  PAIR_FALLBACK=0         fallback band (hamesha purani identity)
//       PAIR_ANDROID_TRIES=1    itni Android nakamiyon ke baad web (default 1)
//       PAIR_FALLBACK_TTL_H=720 web flag kitne ghante yaad rakhna hai (default 30 din)

const fs = require('fs');
const path = require('path');

const FIELD = 'ahmadIdentity';
const FRESH_WINDOW_MS = 30 * 60 * 1000;   // pair ke baad itni der tak "abhi tak open nahi hua" mana jata hai
const DEDUP_MS = 15 * 1000;               // ek hi nakami (90s timer + close event) do baar na gini jaye
const NOTICE_TTL_MS = 15 * 60 * 1000;

const num = (n) => String(n || '').replace(/[^0-9]/g, '');

let file = null;
let db = { fails: {}, fresh: {} };
let saveTimer = null;
const notices = new Map();   // number -> ts  (agle code ke saath user ko batane ke liye, sirf RAM)

function env(name, def) { const v = process.env[name]; return v === undefined || v === '' ? def : v; }
function tries() { return Math.max(1, parseInt(env('PAIR_ANDROID_TRIES', '1'), 10) || 1); }
function ttlMs() { return Math.max(1, parseFloat(env('PAIR_FALLBACK_TTL_H', '720')) || 720) * 3600 * 1000; }

function init(dir) {
    try {
        file = path.join(dir, 'pair-identity.json');
        if (fs.existsSync(file)) {
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            db = { fails: (j && j.fails) || {}, fresh: (j && j.fresh) || {} };
        }
    } catch (_) { db = { fails: {}, fresh: {} }; }
    prune();
    return module.exports;
}

function prune() {
    const now = Date.now();
    for (const k of Object.keys(db.fresh)) if (now - (db.fresh[k].at || 0) > FRESH_WINDOW_MS) delete db.fresh[k];
    for (const k of Object.keys(db.fails)) if (now - (db.fails[k].at || 0) > ttlMs()) delete db.fails[k];
}

function save() {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            prune();
            const tmp = `${file}.tmp-${process.pid}`;
            fs.writeFileSync(tmp, JSON.stringify(db));
            fs.renameSync(tmp, file);
        } catch (_) { /* volume full wagaira — memory mein rahega, agli save par dobara koshish */ }
    }, 400);
    if (saveTimer.unref) saveTimer.unref();
}

// Fallback tabhi mumkin hai jab default identity Android ho (WA_IDENTITY=ubuntu ho to pehle hi web hai).
function fallbackEnabled(defaultIdentity) {
    if (env('PAIR_FALLBACK', '1') === '0') return false;
    return String(defaultIdentity || 'android') === 'android';
}

const modeOfCreds = (creds) => (creds && (creds[FIELD] === 'web' || creds[FIELD] === 'android')) ? creds[FIELD] : null;

// Nayi pairing ke liye mode: is number ki Android nakamiyan tries() se zyada/barabar ho to 'web'.
function chooseMode(number, defaultIdentity) {
    if (!fallbackEnabled(defaultIdentity)) return 'android';
    const f = db.fails[num(number)];
    if (f && f.count >= tries() && Date.now() - (f.at || 0) <= ttlMs()) return 'web';
    return 'android';
}

// ahmadPair ke liye single faisla.
//   creds mein field ho -> wahi (session ki identity kabhi nahi badalti)
//   field nahi + genuinely paired (purani session) -> 'android' (jaisa pehle tha), stamp NAHI
//   field nahi + nayi pairing -> chooseMode, aur creds par stamp
function pickMode(number, creds, genuinelyPaired, defaultIdentity) {
    const have = modeOfCreds(creds);
    if (have) return { mode: have, stamped: false, reason: 'creds' };
    if (genuinelyPaired) return { mode: 'android', stamped: false, reason: 'legacy' };
    const mode = chooseMode(number, defaultIdentity);
    if (creds && fallbackEnabled(defaultIdentity)) creds[FIELD] = mode;
    return { mode, stamped: !!(creds && creds[FIELD]), reason: mode === 'web' ? 'fallback' : 'default' };
}

function notePaired(number) {
    const n = num(number);
    if (!n) return;
    db.fresh[n] = { at: Date.now(), failed: false };
    save();
}

function noteOpen(number, creds) {
    const n = num(number);
    let dirty = false;
    if (db.fresh[n]) { delete db.fresh[n]; dirty = true; }
    // Android ne kaam kar diya — purani nakamiyan bekaar. (Web par aaye numbers ka flag rehne do.)
    if (db.fails[n] && modeOfCreds(creds) !== 'web') { delete db.fails[n]; dirty = true; }
    if (dirty) save();
}

function isFreshUnopened(number) {
    const e = db.fresh[num(number)];
    return !!e && Date.now() - e.at <= FRESH_WINDOW_MS;
}

// Android pairing ki nakami record karo. Sirf tab gini jati hai jab socket ki identity web NAHI thi.
// Returns { counted, count, fallback }
function noteFailure(number, creds, why) {
    const n = num(number);
    if (!n) return { counted: false, count: 0, fallback: false };
    if (modeOfCreds(creds) === 'web') return { counted: false, count: 0, fallback: false };
    const prev = db.fails[n];
    if (prev && Date.now() - (prev.lastAt || 0) < DEDUP_MS) return { counted: false, count: prev.count, fallback: prev.count >= tries() };
    const count = (prev && Date.now() - (prev.at || 0) <= ttlMs() ? prev.count : 0) + 1;
    db.fails[n] = { count, at: Date.now(), lastAt: Date.now(), why: String(why || '').slice(0, 120) };
    if (db.fresh[n]) db.fresh[n].failed = true;
    const fallback = count >= tries() && fallbackEnabled('android');
    if (fallback) notices.set(n, Date.now());
    save();
    return { counted: true, count, fallback };
}

// Pehle se paired Android session par pehli 401 ke baad "ye session bekaar hai" ka flag.
function shouldAbandonFresh(number) {
    const n = num(number);
    const e = db.fresh[n];
    if (!e || !e.failed || Date.now() - e.at > FRESH_WINDOW_MS) return false;
    const f = db.fails[n];
    return !!(f && f.count >= tries());
}

function clearFresh(number) { const n = num(number); if (db.fresh[n]) { delete db.fresh[n]; save(); } }

// Agle code ke response ke saath user ko batane ke liye (ek baar).
function takeNotice(number) {
    const n = num(number);
    const t = notices.get(n);
    if (!t) return false;
    notices.delete(n);
    return Date.now() - t <= NOTICE_TTL_MS;
}

// Bina consume kiye dekho (site ka /code-status poll isay istemal karta hai).
function peekNotice(number) {
    const t = notices.get(num(number));
    return !!t && Date.now() - t <= NOTICE_TTL_MS;
}

function summary() {
    prune();
    const webNumbers = Object.keys(db.fails).filter((k) => db.fails[k].count >= tries()).length;
    return { androidFailedNumbers: Object.keys(db.fails).length, webFallbackNumbers: webNumbers, freshUnopened: Object.keys(db.fresh).length, tries: tries(), enabled: env('PAIR_FALLBACK', '1') !== '0' };
}

function _reset() { db = { fails: {}, fresh: {} }; notices.clear(); file = null; if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } }

module.exports = { FIELD, init, chooseMode, pickMode, modeOfCreds, notePaired, noteOpen, isFreshUnopened, noteFailure, shouldAbandonFresh, clearFresh, takeNotice, peekNotice, summary, fallbackEnabled, _reset };
