// lib/chforward-registry.js — .chforwardall ke liye "proven" channels ki yaad.
// Android par mex argo wall ki wajah se subscribed-channels ki list milti hi
// nahi, is liye discovery panel/config/own declared channels par chalti hai.
// Ye registry us se ek qadam aage hai: jis channel par post DELIVERY-VERIFY
// ho jaye (ya mex role OWNER/ADMIN de de), wo yahan yaad ho jata hai — phir
// .chforwardall usay hamesha shamil karta hai, chahe panel/config mein ho ya
// na ho. Ek dafa .chforward <link> kamyab = channel auto-register.
// Ulta bhi: jis channel par post 2 dafa pakki taur par na pahunche (delivery
// FAIL verdict — admin nahi), wo config/own list se skip ho jata hai taake
// har .chforwardall par hamesha ek fail na dikhe. Panel wala channel user ne
// khud add kiya hota hai, wo kabhi skip nahi hota (adminChannels faisla karta
// hai). Kamyab post par fail count reset ho jata hai.
// Entries SESSION ke hisaab se hain ("<number>:<jid>"): ek paired user ka
// proven/fail dusre user ki list ko na bigaade. Bina session wali entry
// global samjhi jati hai (purani/test entries).
// File: DATA_DIR/chforward-channels.json (chauto.json wala hi pattern).
const path = require('path');
const settingsStore = require('./settings-store');

let fileOverride = null;
const file = () => fileOverride ||
    path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'chforward-channels.json');

const isNL = (jid) => /@newsletter$/.test(String(jid || ''));
const keyOf = (jid, session) => (session ? String(session) + ':' + jid : jid);

function load() {
    const d = settingsStore.loadJson(file(), {});
    if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
    return d;
}
function save(d) {
    try { settingsStore.saveJson(file(), d); } catch (_) {}
}

// session diya ho to sirf us session + global entries, jid -> entry shape mein.
function list(session) {
    const d = load();
    if (!session) return d;
    const out = {};
    for (const [k, v] of Object.entries(d)) {
        const i = k.indexOf(':');
        if (i === -1) out[k] = v;                                   // global entry
        else if (k.slice(0, i) === String(session)) out[k.slice(i + 1)] = v;
    }
    return out;
}

// Panel Tool v2: sirf is session ki entries — global (bina session) entry
// har user ke CH count mein gin jati thi, count galat hota tha.
function listSessionOnly(session) {
    const d = load();
    const out = {};
    if (!session) return out;
    for (const [k, v] of Object.entries(d)) {
        const i = k.indexOf(':');
        if (i !== -1 && k.slice(0, i) === String(session)) out[k.slice(i + 1)] = v;
    }
    return out;
}

function registerProven(jid, name, source, session) {
    if (!isNL(jid)) return false;
    try {
        const d = load();
        const k = keyOf(jid, session);
        const prev = d[k] || {};
        d[k] = {
            name: name || prev.name || null,
            source: source || prev.source || 'proven',
            provenAt: new Date().toISOString(),
            fails: 0,
            lastFailAt: prev.lastFailAt || null,
        };
        save(d);
        return true;
    } catch (_) { return false; }
}

// Sirf pakka delivery-FAIL verdict par bulao (post channel tak pahunchi hi
// nahi) — media reject / download fail admin hone ka saboot nahi hai.
function noteDeliveryFail(jid, session) {
    if (!isNL(jid)) return 0;
    try {
        const d = load();
        const k = keyOf(jid, session);
        const prev = d[k] || { name: null, source: null, provenAt: null, fails: 0 };
        prev.fails = (Number(prev.fails) || 0) + 1;
        prev.lastFailAt = new Date().toISOString();
        d[k] = prev;
        save(d);
        return prev.fails;
    } catch (_) { return 0; }
}

function failCount(jid, session) {
    const d = load();
    const e = d[keyOf(jid, session)] || d[jid];
    return e ? (Number(e.fails) || 0) : 0;
}

// Tests ke liye: asal data file ko haath na lage.
function _setPathForTest(p) { fileOverride = p || null; }
function _resetForTest() { save({}); }

module.exports = { list, listSessionOnly, registerProven, noteDeliveryFail, failCount, _setPathForTest, _resetForTest };
