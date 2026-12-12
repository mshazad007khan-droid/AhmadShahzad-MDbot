// lib/nlresolve.js — v27: channel (newsletter) invite code -> JID, bina crash ke.
//
// MASLA (logs): WhatsApp ne channel metadata ka jawab JSON ki jagah binary/non-JSON bheja:
//   "newsletter metadata: server returned non-JSON result: \u0000z120363407571099651@newsletter1793..."
// Is jawab ke andar channel ka asli JID (120363xxxxxxxxxxxxx@newsletter) maujood hota hai, lekin bot usay
// error samajh kar follow/react skip kar deta tha. Ye helper:
//   1) pehle normal newsletterMetadata('invite', code) try karta hai,
//   2) fail hone par error ke payload (message / data.preview) se JID nikal leta hai,
//   3) JID ko memory cache + (optional) disk cache mein rakhta hai taake dobara lookup na ho.
const fs = require('fs');
const path = require('path');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db'), 'newsletter-jids.json');
const cache = new Map();          // inviteCode -> jid
let diskLoaded = false;

const JID_RE = /(120363\d{6,20})@newsletter/;          // newsletter JID hamesha 120363... se shuru hoti hai (pehle ka binary length-byte chipak nahi sakta)
const JID_RE_ANY = /(\d{12,25})@newsletter/;

function loadDisk() {
    if (diskLoaded) return;
    diskLoaded = true;
    try {
        const o = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        for (const [k, v] of Object.entries(o || {})) if (/@newsletter$/.test(String(v))) cache.set(k, v);
    } catch (_) { /* pehli baar file nahi hoti */ }
}
function saveDisk() {
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(cache)));
    } catch (_) { /* disk full / read-only — memory cache kaafi hai */ }
}

// error ya string ke andar se "120363...@newsletter" nikalo
function jidFromPayload(x) {
    try {
        const parts = [];
        if (x == null) return null;
        if (typeof x === 'string') parts.push(x);
        else {
            parts.push(String(x.message || ''));
            if (x.data && x.data.preview) parts.push(String(x.data.preview));
            if (x.output && x.output.payload) parts.push(JSON.stringify(x.output.payload));
        }
        for (const s of parts) {
            const m = s.match(JID_RE) || s.match(JID_RE_ANY);
            if (m) return `${m[1]}@newsletter`;
        }
    } catch (_) {}
    return null;
}

const withTimeout = (p, ms) => Promise.race([Promise.resolve(p), new Promise((_, rej) => setTimeout(() => rej(new Error('channel lookup timeout')), ms))]);

// returns { jid, name } — jid null ho sakta hai agar kuch bhi na mila (tab original error throw hota hai)
async function resolveInvite(socket, code, opts = {}) {
    loadDisk();
    code = String(code || '').trim();
    if (!code) throw new Error('empty channel code');
    if (cache.has(code)) return { jid: cache.get(code), name: null, cached: true };
    if (!socket || typeof socket.newsletterMetadata !== 'function') throw new Error('newsletterMetadata not supported');
    let lastErr = null;
    for (let i = 0; i < (opts.tries || 2); i++) {
        try {
            const md = await withTimeout(socket.newsletterMetadata('invite', code), opts.timeoutMs || 12000);
            const jid = md && (md.id || md.jid);
            if (jid && /@newsletter$/.test(String(jid))) {
                cache.set(code, jid); saveDisk();
                return { jid, name: (md && (md.name || (md.thread_metadata && md.thread_metadata.name && md.thread_metadata.name.text))) || null };
            }
            lastErr = new Error('metadata had no jid');
        } catch (e) {
            lastErr = e;
            // non-JSON jawab: payload mein JID mil gayi to wahi kaafi hai
            const jid = jidFromPayload(e);
            if (jid) { cache.set(code, jid); saveDisk(); return { jid, name: null, recovered: true }; }
            if (/connection closed|connection failure|stream errored|not open|timed out|precondition/i.test(String(e && e.message))) break;
        }
        await new Promise(r => setTimeout(r, 700));
    }
    throw lastErr || new Error('channel not resolved');
}

const peek = (code) => { loadDisk(); return cache.get(String(code || '')) || null; };
const remember = (code, jid) => { if (code && /@newsletter$/.test(String(jid || ''))) { loadDisk(); cache.set(code, jid); saveDisk(); } };

module.exports = { resolveInvite, jidFromPayload, peek, remember };
