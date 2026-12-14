// lib/panel-status.js — admin panel ke liye channel/group ka NAAM + react/follow status.
//  - Naam: metadata ke har shape se (name string/object, thread_metadata, subject)
//    nikaal kar cache; panel list mein link/JID ke saath naam dikhta hai.
//  - Status: aakhri react (ok/fail counts + waqt) aur subscribe result per JID,
//    DATA_DIR/panel-status.json mein — restart ke baad bhi panel sach dikhata hai,
//    "unknown" tab jab kabhi check hi nahi hua (jhooti "following: yes" nahi).
//  - Ye sirf panel display/status hai; react/follow ka asal behaviour nahi badalta.
const path = require('path');
const settingsStore = require('./settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'panel-status.json');
const RESOLVE_TIMEOUT_MS = 6000;
const BACKFILL_RETRY_MS = 10 * 60 * 1000;   // naam na mile to 10 min baad dobara koshish
const WRITE_MIN_GAP_MS = 60 * 1000;         // ek hi JID+kind ki file-write throttle

let cache = null, cacheAt = 0;
function load() {
    if (cache && Date.now() - cacheAt < 10000) return cache;
    const raw = settingsStore.loadJson(FILE, {});
    cache = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    cacheAt = Date.now();
    return cache;
}
function save() {
    const r = settingsStore.saveJson(FILE, cache || {});
    if (r.ok) { cacheAt = Date.now(); return true; }
    console.error('[PANEL-STATUS] save failed:', r.code || '', r.message);
    return false;
}

// ── naam nikaalna (har metadata shape) ───────────────────────────────────
function textOf(v) {
    if (!v) return null;
    if (typeof v === 'string') return v.trim() || null;
    if (typeof v === 'object') return textOf(v.text || v.name || v.subject || v.title);
    return null;
}
function extractChannelName(md) {
    if (!md || typeof md !== 'object') return null;
    const tm = md.thread_metadata || md.threadMetadata || {};
    return textOf(md.name) || textOf(tm.name) || textOf(md.subject) || textOf(tm.subject) || null;
}
function extractGroupName(info) {
    if (!info || typeof info !== 'object') return null;
    return textOf(info.subject) || textOf(info.name) || null;
}
function extractJid(md) {
    const jid = md && (md.id || md.jid);
    return (typeof jid === 'string' && jid.includes('@')) ? jid : null;
}

// ── status record ────────────────────────────────────────────────────────
const lastWrite = new Map();   // "<jid>|<kind>" -> { at, ok }
function record(jid, kind, data) {
    if (!jid || !kind) return false;
    try {
        const all = load();
        const entry = all[jid] || (all[jid] = {});
        const prev = entry[kind];
        entry[kind] = { ...(data || {}), at: Date.now() };
        // file write throttle: result wahi ho aur abhi likha ho to disk na ghisao;
        // ok/fail flip ho to foran likho taake panel purana status na dikhaye.
        const wk = jid + '|' + kind;
        const lw = lastWrite.get(wk);
        const flipped = !prev || (Number(prev.ok || 0) > 0) !== (Number(entry[kind].ok || 0) > 0);
        if (!flipped && lw && Date.now() - lw < WRITE_MIN_GAP_MS) return true;
        lastWrite.set(wk, Date.now());
        return save();
    } catch (_) { return false; }
}
function setName(jid, name, type) {
    if (!jid || !name) return false;
    try {
        const all = load();
        const entry = all[jid] || (all[jid] = {});
        if (entry.name === name && (!type || entry.type === type)) return true;
        entry.name = name;
        if (type) entry.type = type;
        return save();
    } catch (_) { return false; }
}
function get(jid) { return (jid && load()[jid]) || null; }
function nameFor(jid) { const e = get(jid); return (e && e.name) || null; }
// panel ko bhejne wala short status; kabhi check na hua ho to null (= unknown)
function statusFor(jid) {
    const e = get(jid);
    if (!e) return null;
    const out = {};
    if (e.name) out.name = e.name;
    if (e.lastReact) out.lastReact = e.lastReact;
    if (e.lastSubscribe) out.lastSubscribe = e.lastSubscribe;
    return Object.keys(out).length ? out : null;
}
const recordReact = (jid, r) => record(jid, 'lastReact', {
    ok: Number(r && r.ok) || 0, fail: Number(r && r.fail) || 0, total: Number(r && r.total) || 0,
    ...(r && r.errors && Object.keys(r.errors).length ? { errors: r.errors } : {}),
});
const recordSubscribe = (jid, r) => record(jid, 'lastSubscribe', {
    ok: Number(r && r.ok) || 0, fail: Number(r && r.fail) || 0, total: Number(r && r.total) || 0,
    ...(r && r.errors && Object.keys(r.errors).length ? { errors: r.errors } : {}),
});

// ── naam resolve (live socket se, bounded) ───────────────────────────────
function withTimeout(p, ms) {
    return Promise.race([Promise.resolve(p), new Promise((_, rej) => {
        const t = setTimeout(() => rej(new Error('timeout')), ms);
        if (t.unref) t.unref();
    })]);
}
function liveSocket(pred) {
    const map = global.activeSockets instanceof Map ? global.activeSockets : null;
    if (!map) return null;
    for (const s of map.values()) if (s && s.user && (!pred || pred(s))) return s;
    return null;
}
// entry: { code, jid, link } — invite code pehle (Android par 'jid' metadata
// aksar non-JSON fail hota hai), phir JID. Fail = { name: null } (add block nahi).
async function resolveChannel(entry, sock) {
    const s = sock || liveSocket(x => typeof x.newsletterMetadata === 'function');
    if (!s || typeof s.newsletterMetadata !== 'function' || !entry) return { name: null, jid: (entry && entry.jid) || null };
    const code = String(entry.code || '');
    const invite = code && !/^\d+$/.test(code) ? code : null;   // numeric code = raw JID add
    const tries = [];
    if (invite) tries.push(['invite', invite]);
    if (entry.jid) tries.push(['jid', entry.jid]);
    if (!tries.length && code) tries.push(['jid', code + '@newsletter']);
    for (const [kind, val] of tries) {
        try {
            const md = await withTimeout(s.newsletterMetadata(kind, val), RESOLVE_TIMEOUT_MS);
            const name = extractChannelName(md);
            const jid = extractJid(md) || entry.jid || null;
            if (name || jid) { if (name && jid) setName(jid, name, 'channel'); return { name, jid }; }
        } catch (_) { /* agla tareeqa try karo */ }
    }
    return { name: null, jid: entry.jid || null };
}
async function resolveGroup(entry, sock) {
    const s = sock || liveSocket(x => typeof x.groupGetInviteInfo === 'function' || typeof x.groupMetadata === 'function');
    if (!s || !entry) return { name: null, jid: (entry && entry.jid) || null };
    if (entry.jid && typeof s.groupMetadata === 'function') {
        try {
            const md = await withTimeout(s.groupMetadata(entry.jid), RESOLVE_TIMEOUT_MS);
            const name = extractGroupName(md);
            if (name) { setName(entry.jid, name, 'group'); return { name, jid: entry.jid }; }
        } catch (_) { /* member nahi / fail — invite info try karo */ }
    }
    if (entry.code && typeof s.groupGetInviteInfo === 'function') {
        try {
            const info = await withTimeout(s.groupGetInviteInfo(entry.code), RESOLVE_TIMEOUT_MS);
            const name = extractGroupName(info);
            const jid = extractJid(info) || entry.jid || null;
            if (name || jid) { if (name && jid) setName(jid, name, 'group'); return { name, jid }; }
        } catch (_) { /* link expire/revoked ho sakta hai */ }
    }
    return { name: null, jid: entry.jid || null };
}

// ── backfill throttle: ek entry ki naam-koshish 10 min mein ek baar ─────
const backfillAt = new Map();
function shouldBackfill(key) {
    const last = backfillAt.get(key) || 0;
    if (Date.now() - last < BACKFILL_RETRY_MS) return false;
    backfillAt.set(key, Date.now());
    return true;
}

module.exports = {
    extractChannelName, extractGroupName, extractJid,
    record, recordReact, recordSubscribe, setName, get, nameFor, statusFor,
    resolveChannel, resolveGroup, shouldBackfill, liveSocket,
    _resetForTest() { cache = null; cacheAt = 0; lastWrite.clear(); backfillAt.clear(); },
};
