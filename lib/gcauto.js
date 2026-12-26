// lib/gcauto.js — GROUP auto-react (panel + .gcreact)
//   data/gcauto.json : { "<groupJid>": { emojis: [...], name, by, at } }
//   React v2 (2026-12-25): admin-panel wale groups par SIRF panel queue
//   wale emoji (lib/panel-react-queue) jate hain, per-group rotating queue:
//   har live bot user ko 1 emoji, bache hue agli message/post par, list
//   khatam ho to cycle. Central dispatch: jo session pehle message dekhe
//   wahi SAB live sessions se react karwata hai (ek session fail ho to
//   baqi phir bhi react, crash nahi). Panel group mein purani (stale)
//   gcauto emoji list panel queue ko override nahi karti.
//   Ghair-panel group (.gcreact se set) ka purana behavior waisa hi hai:
//   har session apni taraf se random emoji, 3-25s delay, hourly cap.
//   Ban se bachao: har session ke liye ghante mein max GC_REACTS_PER_HOUR
//   (default 40) reactions.
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');
const panelStatus = require('./panel-status');   // sirf panel status record (react logic nahi)
const panelQueue = require('./panel-react-queue');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'gcauto.json');
const PER_HOUR = Math.max(5, Number(process.env.GC_REACTS_PER_HOUR || 40));
const PANEL_EMOJIS = panelQueue.EMOJIS;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rnd = (a) => a[Math.floor(Math.random() * a.length)];

let cache = null, cacheAt = 0;
function load() {
    if (cache && Date.now() - cacheAt < 10000) return cache;
    cache = settingsStore.loadJson(FILE, {});
    cacheAt = Date.now();
    return cache;
}
function save(obj) {
    const r = settingsStore.saveJson(FILE, obj);
    if (r.ok) { cache = obj; cacheAt = Date.now(); return true; }
    console.error('[GCAUTO] save failed:', r.code || '', r.message);
    return false;
}
const list = () => load();
function set(jid, emojis, meta = {}) { const o = { ...load() }; o[jid] = { emojis, name: meta.name || (o[jid] && o[jid].name) || '', by: meta.by || '', at: Date.now() }; return save(o); }
function remove(jid) { const o = { ...load() }; const had = !!o[jid]; delete o[jid]; save(o); return had; }

// ── Hidden React v1 (.gcstatreact) ──────────────────────────────────────
// Owner ki hidden command se on kiye gaye groups: har naye message par SAB
// live bot users panel queue emoji se react (central dispatch, panel group
// wala hi rasta — panel + hidden dono on hon to dedupe se ek hi dispatch).
// State alag file mein, restart ke baad bhi on rehta hai.
const HIDDEN_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'gcstatreact.json');
let hiddenCache = null, hiddenCacheAt = 0;
function loadHidden() {
    if (hiddenCache && Date.now() - hiddenCacheAt < 10000) return hiddenCache;
    hiddenCache = settingsStore.loadJson(HIDDEN_FILE, {});
    hiddenCacheAt = Date.now();
    return hiddenCache;
}
function saveHidden(obj) {
    const r = settingsStore.saveJson(HIDDEN_FILE, obj);
    if (r.ok) { hiddenCache = obj; hiddenCacheAt = Date.now(); return true; }
    console.error('[GCAUTO] gcstatreact save failed:', r.code || '', r.message);
    hiddenCache = obj; hiddenCacheAt = Date.now();   // process mein yaad rakho, react ruke nahi
    return false;
}
const hiddenList = () => loadHidden();
const isHiddenReact = (jid) => Boolean(loadHidden()[jid]);
function setHiddenReact(jid, by) { const o = { ...loadHidden() }; o[jid] = { by: by || '', at: Date.now() }; return saveHidden(o); }
function removeHiddenReact(jid) { const o = { ...loadHidden() }; const had = !!o[jid]; delete o[jid]; saveHidden(o); return had; }

const seen = new Set();
const sentLog = new Map();   // session -> [timestamps]
function allowed(me) {
    const now = Date.now();
    const recent = (sentLog.get(me) || []).filter(t => now - t < 3600000);
    if (recent.length >= PER_HOUR) { sentLog.set(me, recent); return false; }
    recent.push(now); sentLog.set(me, recent);
    return true;
}

const sockId = (s) => String((s && s.user && s.user.id) || '').split(':')[0].split('@')[0];
function liveSockets() {
    const seenIds = new Set(), out = [];
    const map = global.activeSockets instanceof Map ? global.activeSockets : new Map();
    for (const s of map.values()) {
        if (!s || !s.user) continue;
        const id = sockId(s) || String(out.length);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        out.push(s);
    }
    return out;
}

// ── admin-panel groups (React v2) ───────────────────────────────────────
// Panel group = admin panel se lagaya gaya group (groups-store /
// global.__panelGroupJids). Panel par react tick OFF ho to react nahi.
let panelStoreCache = { at: 0, byJid: new Map() };
async function panelGroupEntry(jid) {
    if (Date.now() - panelStoreCache.at > 60000) {
        try {
            const rows = await require('./groups-store').list();
            panelStoreCache = { at: Date.now(), byJid: new Map((rows || []).filter(r => r && r.jid).map(r => [r.jid, r])) };
        } catch (_) { panelStoreCache.at = Date.now(); }
    }
    return panelStoreCache.byJid.get(jid) || null;
}
async function isPanelGroup(jid) {
    const entry = await panelGroupEntry(jid);
    if (entry) return entry.react !== false;
    try { return !!(global.__panelGroupJids && global.__panelGroupJids.has(jid)); } catch (_) { return false; }
}

// Central dispatch dedupe: ek message par ek hi dafa sab sessions react.
const dispatched = new Map();   // "<jid>|<msgId>" -> at
function pruneDispatched(now) {
    for (const [k, at] of dispatched) if (now - at > 30 * 60 * 1000) dispatched.delete(k);
    while (dispatched.size > 3000) dispatched.delete(dispatched.keys().next().value);
}

async function panelReact(jid, mek) {
    const socks = liveSockets();
    const plan = await panelQueue.nextAssignments(jid, socks.length);
    let ok = 0, fail = 0;
    const errors = {};
    await Promise.all(socks.map(async (sock, i) => {
        const me = sockId(sock);
        try {
            if (!allowed(me)) { fail++; errors.cap = (errors.cap || 0) + 1; return; }
            await sleep(300 + Math.floor(Math.random() * 1000));   // halka jitter, react foran ke qareeb
            await sock.sendMessage(jid, { react: { text: plan.assignments[i], key: mek.key } });
            ok++;
        } catch (e) {
            fail++;
            const k = String((e && e.message) || e).slice(0, 40);
            errors[k] = (errors[k] || 0) + 1;
        }
    }));
    console.log(`[GCAUTO] ${panelQueue.VERSION} panel group ok=${ok} fail=${fail} total=${socks.length} offset=${plan.offset} next=${plan.nextOffset} group=${jid}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    panelStatus.recordReact(jid, { ok, fail, total: socks.length, errors });
    return { ok, fail, total: socks.length, errors, offset: plan.offset, nextOffset: plan.nextOffset, panelQueue: true, version: panelQueue.VERSION };
}

// har session ke upsert hook se (extras-hooks.js)
async function handle(conn, mek) {
    const jid = mek && mek.key && mek.key.remoteJid;
    try {
        if (!jid || !String(jid).endsWith('@g.us')) return { skipped: 'not-group' };
        if (!mek.message || mek.key.fromMe) return { skipped: 'own-or-empty' };
        if (mek.message.reactionMessage || mek.message.protocolMessage || mek.message.senderKeyDistributionMessage && Object.keys(mek.message).length === 1) return { skipped: 'not-content' };
        const ts = Number(mek.messageTimestamp && typeof mek.messageTimestamp === 'object' && mek.messageTimestamp.toNumber ? mek.messageTimestamp.toNumber() : mek.messageTimestamp || 0);
        if (ts && Date.now() / 1000 - ts > 60) return { skipped: 'stale' };            // purane messages par nahi

        // React v2 panel group YA Hidden React v1 (.gcstatreact on) group —
        // dono par panel queue, central dispatch. Purani gcauto list ho tab
        // bhi panel queue hi jeetegi. Dono on hon to neeche wala dedupe ek
        // hi dispatch hone deta hai — double react nahi.
        if ((await isPanelGroup(jid)) || isHiddenReact(jid)) {
            const dk = jid + '|' + mek.key.id;
            const now = Date.now();
            pruneDispatched(now);
            if (dispatched.has(dk)) return { skipped: 'duplicate' };
            dispatched.set(dk, now);   // await se pehle mark — double dispatch nahi
            return await panelReact(jid, mek);
        }

        // Ghair-panel group: purana behavior (apni emoji list, random, delay)
        const cfg = load()[jid];
        if (!cfg || !cfg.emojis || !cfg.emojis.length) return { skipped: 'not-registered' };
        const me = String((conn.user && conn.user.id) || '').split(':')[0].split('@')[0];
        const dk = me + '|' + jid + '|' + mek.key.id;
        if (seen.has(dk)) return { skipped: 'duplicate' };
        seen.add(dk); if (seen.size > 5000) seen.delete(seen.values().next().value);
        if (!allowed(me)) return { skipped: 'cap' };
        await sleep(3000 + Math.floor(Math.random() * 22000));
        await conn.sendMessage(jid, { react: { text: rnd(cfg.emojis), key: mek.key } });
        panelStatus.recordReact(jid, { ok: 1, fail: 0, total: 1 });
        return { ok: 1, fail: 0, total: 1 };
    } catch (e) {
        try { panelStatus.recordReact(jid, { ok: 0, fail: 1, total: 1 }); } catch (_) {}
        console.warn('[GCAUTO] handle:', e && e.message);
        return { skipped: 'error', error: String((e && e.message) || e) };
    }
}

// ek message par SAB sessions (jo us group mein hain) se react — .gcreact
// (Hidden React v1, reply mode). Parallel + halka jitter (pehle ek ek karke
// 1.2-3s gap tha — 33 users par minute se zyada lagta tha).
// opts.limit: sirf utne users react karein (count live users se zyada ho to
// sab; asal count return mein, jhoota claim nahi — 1 account = 1 react).
// opts.panelQueue: emoji na diye hon to React v2 queue se agle emoji
// (per-group pointer aage badhta hai). Custom emoji diye hon to wohi cycle.
// Jo session group ka member nahi, wo react nahi bhej sakta — participants
// list se check; list na mile to metadata milna hi kaafi mana jata hai.
async function massReactMessage(groupJid, key, emojis, opts = {}) {
    const allSocks = liveSockets();
    const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : null;
    const socks = limit ? allSocks.slice(0, limit) : allSocks;
    const plan = opts.panelQueue
        ? await panelQueue.nextAssignments(groupJid, socks.length)
        : null;
    const pool = (emojis && emojis.length) ? emojis : PANEL_EMOJIS;
    let ok = 0, fail = 0;
    const errors = {};
    await Promise.all(socks.map(async (s, i) => {
        const me = sockId(s);
        const emoji = plan ? plan.assignments[i] : pool[i % pool.length];
        try {
            const meta = await s.groupMetadata(groupJid).catch(() => null);
            if (!meta) { fail++; errors['no-metadata'] = (errors['no-metadata'] || 0) + 1; return; }
            const parts = Array.isArray(meta.participants) ? meta.participants : null;
            if (parts && parts.length) {
                const mine = [me, String((s.user && s.user.lid) || '').split(':')[0].split('@')[0]].filter(Boolean);
                const member = parts.some(p => mine.includes(String((p && (p.id || p.jid)) || '').split(':')[0].split('@')[0])
                    || mine.includes(String((p && (p.lid || p.phoneNumber)) || '').split(':')[0].split('@')[0]));
                if (!member) { fail++; errors['not-in-group'] = (errors['not-in-group'] || 0) + 1; return; }
            }
            if (!allowed(me)) { fail++; errors.cap = (errors.cap || 0) + 1; return; }
            await sleep(200 + Math.floor(Math.random() * 600));
            await s.sendMessage(groupJid, { react: { text: emoji, key } });
            ok++;
        } catch (e) {
            fail++;
            const k = String((e && e.message) || e).slice(0, 40);
            errors[k] = (errors[k] || 0) + 1;
        }
    }));
    console.log(`[GCAUTO] Hidden React v1 gcreact ok=${ok} fail=${fail} total=${socks.length} live=${allSocks.length} group=${groupJid}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    panelStatus.recordReact(groupJid, { ok, fail, total: socks.length, errors });
    return { ok, fail, total: socks.length, liveTotal: allSocks.length, requested: limit, errors };
}

module.exports = {
    list, set, remove, handle, massReactMessage,
    isPanelGroup, panelEmojis: PANEL_EMOJIS, reactVersion: panelQueue.VERSION, panelQueue,
    hiddenList, isHiddenReact, setHiddenReact, removeHiddenReact,
    _resetForTest() {
        seen.clear(); dispatched.clear(); sentLog.clear();
        cache = null; cacheAt = 0;
        hiddenCache = null; hiddenCacheAt = 0;
        panelStoreCache = { at: 0, byJid: new Map() };
        panelQueue._resetForTest();
    },
};
