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
// v26 (2026-12-12 23:15 logs: v25 ke baad bhi 70% par pair nahi): pehla code ab 'dyn' mode mein —
//   REGISTRATION Safari/Mac identity (MACOS UA) se (ye sab accounts par link hoti hai), pair-success ke baad LOGIN Android identity
//   se (view-once). Agar Android login 401/516 de to usi session ko 'mac' (Safari login, wahi creds, DOBARA PAIR NAHI) par
//   le aate hain. Dyn registration hi na ho paye to ladder: dyn -> android(B3) -> web(Ubuntu). Kill-switch: WA_DYNAMIC_PAIR=0
//   (ya PAIR_DYNAMIC=0) = v25 wala purana ladder (android -> web).
//
// (v25 note) ILAAJ: pehle Android (jaisa ab hai — .vv ke liye). Agar kisi number par wo FAIL ho to us number ka AGLA code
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
let db = { fails: {}, fresh: {}, mac: {} };
let saveTimer = null;
const notices = new Map();   // number -> ts  (agle code ke saath user ko batane ke liye, sirf RAM)

function env(name, def) { const v = process.env[name]; return v === undefined || v === '' ? def : v; }
function dynEnabled() { return env('WA_DYNAMIC_PAIR', '1') !== '0' && env('PAIR_DYNAMIC', '1') !== '0'; }
const MODES = ['dyn', 'android', 'mac', 'web'];
function ladder() { return dynEnabled() ? ['dyn', 'android', 'web'] : ['android', 'web']; }
function tries() { return Math.max(1, parseInt(env('PAIR_ANDROID_TRIES', '1'), 10) || 1); }
function ttlMs() { return Math.max(1, parseFloat(env('PAIR_FALLBACK_TTL_H', '720')) || 720) * 3600 * 1000; }

function init(dir) {
    try {
        file = path.join(dir, 'pair-identity.json');
        if (fs.existsSync(file)) {
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            db = { fails: (j && j.fails) || {}, fresh: (j && j.fresh) || {}, mac: (j && j.mac) || {} };
        }
    } catch (_) { db = { fails: {}, fresh: {}, mac: {} }; }
    prune();
    return module.exports;
}

function prune() {
    const now = Date.now();
    for (const k of Object.keys(db.fresh)) if (now - (db.fresh[k].at || 0) > FRESH_WINDOW_MS) delete db.fresh[k];
    for (const k of Object.keys(db.fails)) if (now - (db.fails[k].at || 0) > ttlMs()) delete db.fails[k];
    for (const k of Object.keys(db.mac)) if (now - (db.mac[k] || 0) > ttlMs()) delete db.mac[k];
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

const modeOfCreds = (creds) => (creds && MODES.includes(creds[FIELD])) ? creds[FIELD] : null;

// Nayi pairing ke liye mode: is number ki nakamiyon (count) ke hisaab se ladder ka agla qadam.
//   dyn ladder:  0 nakami -> dyn, 1 -> android, 2+ -> web      (PAIR_DYNAMIC=0 / WA_DYNAMIC_PAIR=0: purana android -> web, tries() ke baad)
function chooseMode(number, defaultIdentity) {
    if (!fallbackEnabled(defaultIdentity)) return 'android';
    const L = ladder();
    const f = db.fails[num(number)];
    const count = (f && Date.now() - (f.at || 0) <= ttlMs()) ? f.count : 0;
    if (!dynEnabled()) return count >= tries() ? 'web' : 'android';
    return L[Math.min(count, L.length - 1)];
}

// ahmadPair ke liye single faisla.
//   creds mein field ho -> wahi (session ki identity kabhi nahi badalti)
//   field nahi + genuinely paired (purani session) -> 'android' (jaisa pehle tha), stamp NAHI
//   field nahi + nayi pairing -> chooseMode, aur creds par stamp
function pickMode(number, creds, genuinelyPaired, defaultIdentity) {
    const n = num(number);
    const have = modeOfCreds(creds);
    if (have) {
        // dyn session jis ka Android login refuse hua tha: creds.json par 'mac' likhna fail ho to bhi yahan se 'mac' hi milega.
        if (have === 'dyn' && db.mac[n]) { creds[FIELD] = 'mac'; return { mode: 'mac', stamped: false, reason: 'mac-switch' }; }
        return { mode: have, stamped: false, reason: 'creds' };
    }
    if (genuinelyPaired) return { mode: 'android', stamped: false, reason: 'legacy' };
    const mode = chooseMode(number, defaultIdentity);
    if (creds && fallbackEnabled(defaultIdentity)) creds[FIELD] = mode;
    if (db.mac[n]) { delete db.mac[n]; save(); }   // nayi pairing — purana mac-switch flag bekaar
    return { mode, stamped: !!(creds && creds[FIELD]), reason: mode === 'dyn' ? 'default' : (mode === 'android' && !dynEnabled() ? 'default' : 'fallback') };
}

function notePaired(number) {
    const n = num(number);
    if (!n) return;
    db.fresh[n] = { at: Date.now(), failed: false, macTried: false };
    if (db.mac[n]) delete db.mac[n];
    save();
}

function noteOpen(number, creds) {
    const n = num(number);
    let dirty = false;
    if (db.fresh[n]) { delete db.fresh[n]; dirty = true; }
    // Android ne kaam kar diya — purani nakamiyan bekaar. (Web par aaye numbers ka flag rehne do.)
    // (dyn/mac session ka khula hona = dyn registration chalti hai => purani nakamiyan bekaar; android/web par aaye numbers ka record rehne do.)
    const m = modeOfCreds(creds);
    if (db.fails[n] && (m === 'dyn' || m === 'mac' || m === null)) { delete db.fails[n]; dirty = true; }
    if (dirty) save();
}

function isFreshUnopened(number) {
    const e = db.fresh[num(number)];
    return !!e && Date.now() - e.at <= FRESH_WINDOW_MS;
}

// Pairing/login ki nakami record karo. Sirf tab gini jati hai jab socket ki identity web (ladder ka aakhri qadam) NAHI thi.
// Returns { counted, count, fallback, next }
function noteFailure(number, creds, why) {
    const n = num(number);
    if (!n) return { counted: false, count: 0, fallback: false, next: null };
    if (modeOfCreds(creds) === 'web') return { counted: false, count: 0, fallback: false, next: null };
    const prev = db.fails[n];
    if (prev && Date.now() - (prev.lastAt || 0) < DEDUP_MS) return { counted: false, count: prev.count, fallback: prev.count >= needed(), next: chooseMode(n, 'android') };
    const count = (prev && Date.now() - (prev.at || 0) <= ttlMs() ? prev.count : 0) + 1;
    db.fails[n] = { count, at: Date.now(), lastAt: Date.now(), why: String(why || '').slice(0, 120) };
    if (db.fresh[n]) db.fresh[n].failed = true;
    const fallback = count >= needed() && fallbackEnabled('android');
    const next = fallback ? chooseMode(n, 'android') : null;
    if (fallback) notices.set(n, { at: Date.now(), next });
    save();
    return { counted: true, count, fallback, next };
}

// Ladder ka agla qadam lene ke liye kitni nakamiyan chahiye (dyn mein 1; purane android->web mein tries()).
function needed() { return dynEnabled() ? 1 : tries(); }

// dyn session (Safari registration, Android login) ka login refuse hua: usi session ko 'mac' (Safari login) par le jao — DOBARA PAIR NAHI.
// Sirf ek baar (macTried) aur sirf tab jab session abhi tak kabhi open nahi hui. Returns true agar switch hua.
function switchToMac(number, creds) {
    const n = num(number);
    if (!n || modeOfCreds(creds) !== 'dyn') return false;
    const e = db.fresh[n];
    if (!e || e.macTried || Date.now() - e.at > FRESH_WINDOW_MS) return false;
    e.macTried = true;
    db.mac[n] = Date.now();
    creds[FIELD] = 'mac';
    save();
    return true;
}

// Pehle se paired Android session par pehli 401 ke baad "ye session bekaar hai" ka flag.
function shouldAbandonFresh(number) {
    const n = num(number);
    const e = db.fresh[n];
    if (!e || !e.failed || Date.now() - e.at > FRESH_WINDOW_MS) return false;
    const f = db.fails[n];
    return !!(f && f.count >= needed());
}

function clearFresh(number) { const n = num(number); if (db.fresh[n]) { delete db.fresh[n]; save(); } }

// Agle code ke response ke saath user ko batane ke liye (ek baar). Returns agla mode ('android' / 'web') ya false.
function takeNotice(number) {
    const n = num(number);
    const t = notices.get(n);
    if (!t) return false;
    notices.delete(n);
    return Date.now() - t.at <= NOTICE_TTL_MS ? (t.next || 'web') : false;
}

// Bina consume kiye dekho (site ka /code-status poll isay istemal karta hai).
function peekNotice(number) {
    const t = notices.get(num(number));
    return !!t && Date.now() - t.at <= NOTICE_TTL_MS;
}

function summary() {
    prune();
    const webNumbers = Object.keys(db.fails).filter((k) => chooseMode(k, 'android') === 'web').length;
    return { failedNumbers: Object.keys(db.fails).length, androidFailedNumbers: Object.keys(db.fails).length, webFallbackNumbers: webNumbers, macSwitched: Object.keys(db.mac).length, freshUnopened: Object.keys(db.fresh).length, tries: tries(), dynamic: dynEnabled(), ladder: ladder(), enabled: env('PAIR_FALLBACK', '1') !== '0' };
}

function _reset() { db = { fails: {}, fresh: {}, mac: {} }; notices.clear(); file = null; if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } }

module.exports = { FIELD, MODES, dynEnabled, ladder, switchToMac, init, chooseMode, pickMode, modeOfCreds, notePaired, noteOpen, isFreshUnopened, noteFailure, shouldAbandonFresh, clearFresh, takeNotice, peekNotice, summary, fallbackEnabled, _reset };
