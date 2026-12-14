// lib/chauto.js — channel auto-react (.chstatreact) + mass-react
//  - data/chauto.json : { "<channelJid>": { emojis: [...], by: "<owner>", link: "<channel link>", at } }
//  - Central dispatch: jo session pehle nayi post dekhe, wahi SAB live sessions
//    (global.activeSockets) se react karwata hai. Pehle har session sirf apne
//    hook par react karta tha — jis session ko post na mile (subscription khatam /
//    follow nahi) wo chup-chaap reh jata tha, isliye "sirf ek user react hua".
//  - subscribeNewsletterUpdates TEMPORARY hai (duration return karta hai):
//    har session+channel ki subscription expiry se pehle (80% duration par,
//    duration na mile to 10 min par) khud renew hoti hai. Pehle renewal nahi
//    tha — kuch der baad auto-react chup-chaap mar jata tha.
//  - FOLLOW kabhi nahi karwate (bot users zabardasti channel follow nahi honge).
//    Jis session ko react ki ijazat na ho (403) wo fail count + log mein saaf
//    dikhta hai, chupaya nahi jata.
const path = require('path');
const reactor = require('./reactor');
const settingsStore = require('./settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'chauto.json');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const FRESH_MS = 10 * 60 * 1000;          // 10 min se purani post par auto-react nahi
const FALLBACK_RENEW_MS = 10 * 60 * 1000; // duration na mile to 10 min par renew
const DEDUPE_TTL_MS = 30 * 60 * 1000;

let cache = null, cacheAt = 0;
function load() {
    if (cache && Date.now() - cacheAt < 15000) return cache;
    cache = settingsStore.loadJson(FILE, {});
    cacheAt = Date.now();
    return cache;
}
function save(obj) {
    const r = settingsStore.saveJson(FILE, obj);
    if (r.ok) { cache = obj; cacheAt = Date.now(); return true; }
    console.error('[CHAUTO] save failed:', r.code || '', r.message);
    return false;
}
const list = () => load();
function set(jid, emojis, by, link) {
    const o = { ...load() };
    o[jid] = { emojis, by: by || '', link: link || (o[jid] && o[jid].link) || '', at: Date.now() };
    return save(o);
}
function remove(jid) {
    const o = { ...load() };
    const had = !!o[jid];
    delete o[jid];
    const ok = save(o);
    clearSubscriptions(jid);   // renewal timers bhi band — off ke baad subscribe nahi hoga
    return had && ok;
}

const sockId = (s) => String((s && s.user && s.user.id) || '').split(':')[0].split('@')[0];
function liveSockets() {
    const seen = new Set(), out = [];
    const map = global.activeSockets instanceof Map ? global.activeSockets : new Map();
    for (const s of map.values()) {
        if (!s || !s.user) continue;
        const id = sockId(s) || String(out.length);
        if (seen.has(id)) continue;   // ek hi number ki do socket = ek hi react
        seen.add(id);
        out.push(s);
    }
    return out;
}

// ── subscription + renewal ──────────────────────────────────────────────
// subscribeNewsletterUpdates ka return har Baileys version mein alag shape ka
// ho sakta hai: number, numeric string, { duration }, { attrs: { duration } }.
// Duration seconds mein mana jata hai; bohat bari value (>7 din) ms samjhi jati hai.
function parseDurationMs(res) {
    let d = null;
    if (typeof res === 'number' || typeof res === 'string') d = Number(res);
    else if (res && typeof res === 'object') {
        const raw = res.duration ?? res.durationSeconds ?? res.expiresIn
            ?? (res.attrs && res.attrs.duration)
            ?? (Array.isArray(res.content) && res.content[0] && res.content[0].attrs && res.content[0].attrs.duration);
        if (raw !== undefined && raw !== null) d = Number(raw);
    }
    if (!Number.isFinite(d) || d <= 0) return null;
    if (d > 7 * 24 * 3600) d = d / 1000;   // ms mein aaya tha
    return Math.round(d * 1000);
}
function renewalDelayMs(durationMs) {
    if (!durationMs) return FALLBACK_RENEW_MS;
    // expiry se pehle renew (80%), lekin hot-loop bhi nahi aur bohat lamba bhi nahi
    return Math.max(250, Math.min(Math.round(durationMs * 0.8), 12 * 3600 * 1000));
}

const subscriptions = new Map();   // "<sockId>|<jid>" -> { sock, jid, timer }
function clearSubscriptions(jid) {
    for (const [k, sub] of subscriptions) {
        if (sub.jid !== jid) continue;
        if (sub.timer) clearTimeout(sub.timer);
        subscriptions.delete(k);
    }
}
function scheduleRenewal(sock, jid, delayMs) {
    const k = sockId(sock) + '|' + jid;
    const old = subscriptions.get(k);
    if (old && old.timer) clearTimeout(old.timer);
    const timer = setTimeout(() => {
        subscriptions.delete(k);
        if (!load()[jid]) return;                       // off ho gaya — renew nahi
        if (!liveSockets().includes(sock)) return;      // session band — reconnect par ensureOne karega
        subscribeOne(sock, jid).then(r => {
            if (!r.ok) console.warn(`[CHAUTO] renew fail ${sockId(sock)} ${jid}: ${r.error}`);
        }).catch(() => {});
    }, delayMs);
    if (timer.unref) timer.unref();
    subscriptions.set(k, { sock, jid, timer });
}

// ek session ko ek channel ke live updates subscribe karwao (follow NAHI)
async function subscribeOne(sock, jid) {
    if (!sock || typeof sock.subscribeNewsletterUpdates !== 'function') {
        return { ok: false, error: 'subscribeNewsletterUpdates missing' };
    }
    try {
        const res = await sock.subscribeNewsletterUpdates(jid);
        scheduleRenewal(sock, jid, renewalDelayMs(parseDurationMs(res)));
        return { ok: true };
    } catch (e) {
        // fail par 60s baad ek retry timer — subscription chup-chaap mari na rahe
        if (load()[jid]) scheduleRenewal(sock, jid, 60000);
        return { ok: false, error: String((e && e.message) || e) };
    }
}

const errKey = (msg) => {
    const m = String(msg || '').match(/\b(401|403|404|406|408|429|500|502|503)\b/);
    return m ? m[1] : String(msg || 'error').slice(0, 40);
};
function tally(errors, msg) { const k = errKey(msg); errors[k] = (errors[k] || 0) + 1; }

// ek channel ke live-updates saare sessions subscribe karwao (follow nahi)
// Return asal counts: { ok, fail, total, errors } — pehle sirf total return hota tha.
async function ensureAll(jid) {
    const socks = liveSockets();
    const errors = {};
    let ok = 0, fail = 0;
    await Promise.all(socks.map(async (s, i) => {
        await sleep(i * 50);   // halka stagger, lekin reply slow nahi
        const r = await subscribeOne(s, jid);
        if (r.ok) ok++; else { fail++; tally(errors, r.error); }
    }));
    console.log(`[CHAUTO] subscribe ok=${ok} fail=${fail} total=${socks.length} channel=${jid}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    return { ok, fail, total: socks.length, errors };
}
// ek session ke liye (connect/reconnect hone par — registry disk se, restart ke baad bhi)
async function ensureOne(conn) {
    const jids = Object.keys(load());
    const errors = {};
    let ok = 0, fail = 0;
    for (const jid of jids) {
        const r = await subscribeOne(conn, jid);
        if (r.ok) ok++; else { fail++; tally(errors, r.error); }
    }
    if (jids.length) console.log(`[CHAUTO] ensureOne ${sockId(conn)} ok=${ok} fail=${fail} total=${jids.length}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    return { ok, fail, total: jids.length, errors };
}

// ── mass react ──────────────────────────────────────────────────────────
// SAB bot users se ek post par react: sab parallel, 200-500ms jitter,
// emoji cycle (ek emoji = sab ka wahi), permanent error (403/400/404...) ke
// ilawa ek retry. Asal ok/fail counts + error codes return + log.
const PERMANENT = /\b(400|401|403|404|406)\b|forbidden|not-authorized|not-acceptable|bad-request|not-found/i;
async function massReact(channelJid, serverId, emojis) {
    const socks = liveSockets();
    const pool = (emojis && emojis.length) ? emojis : ['❤️'];
    const errors = {};
    let ok = 0, fail = 0;
    const started = Date.now();
    await Promise.all(socks.map(async (sock, i) => {
        await sleep(200 + Math.floor(Math.random() * 300));   // 200-500ms jitter
        const emoji = pool[i % pool.length];
        let r = await reactor.reactViaBaileys(sock, channelJid, serverId, emoji, '').catch(e => ({ ok: false, error: String((e && e.message) || e) }));
        if (!r.ok && !PERMANENT.test(String(r.error || (r.err && r.err.message) || ''))) {
            await sleep(700);
            r = await reactor.reactViaBaileys(sock, channelJid, serverId, emoji, '').catch(e => ({ ok: false, error: String((e && e.message) || e) }));
        }
        if (r.ok) ok++;
        else { fail++; tally(errors, r.error || (r.err && r.err.message)); }
    }));
    console.log(`[CHAUTO] post ok=${ok} fail=${fail} total=${socks.length} channel=${channelJid} serverId=${serverId} ms=${Date.now() - started}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    return { ok, fail, total: socks.length, errors };
}

// ── nayi post -> central dispatch ───────────────────────────────────────
const dispatched = new Map();   // "<jid>|<serverId>" -> at (post dedupe, sab sessions ke liye ek)
function pruneDispatched(now) {
    for (const [k, at] of dispatched) if (now - at > DEDUPE_TTL_MS) dispatched.delete(k);
    while (dispatched.size > 3000) dispatched.delete(dispatched.keys().next().value);
}
function postTimestampMs(mek) {
    let t = mek && mek.messageTimestamp;
    if (t && typeof t === 'object') t = typeof t.toNumber === 'function' ? t.toNumber() : Number(t.low || 0);
    t = Number(t || 0);
    if (!t) return 0;
    return t > 1e12 ? t : t * 1000;   // seconds ya ms, dono chalenge
}

// type: messages.upsert ka type ('notify' = live nayi post, 'append' = history/reconnect replay)
async function handlePost(conn, mek, type) {
    try {
        const jid = mek && mek.key && mek.key.remoteJid;
        if (!jid || !String(jid).endsWith('@newsletter')) return { skipped: 'not-newsletter' };
        const cfg = load()[jid];
        if (!cfg || !cfg.emojis || !cfg.emojis.length) return { skipped: 'not-registered' };
        if (type && type !== 'notify') return { skipped: 'not-notify' };   // purani/history post nahi
        const ts = postTimestampMs(mek);
        if (ts && Date.now() - ts > FRESH_MS) return { skipped: 'stale' }; // reconnect par purani post nahi
        if (!ts && type !== 'notify') return { skipped: 'no-timestamp' };
        const serverId = mek.newsletterServerId || mek.newsletter_server_id || (mek.key && (mek.key.server_id || mek.key.serverId));
        if (!serverId) return { skipped: 'no-server-id' };
        const dk = jid + '|' + serverId;
        const now = Date.now();
        pruneDispatched(now);
        if (dispatched.has(dk)) return { skipped: 'duplicate' };   // doosra session pehle hi dispatch kar chuka
        dispatched.set(dk, now);   // await se pehle mark — race mein double react nahi
        // pehla session sab live sessions se react karwata hai (sirf apne se nahi)
        return await massReact(jid, serverId, cfg.emojis);
    } catch (e) {
        console.warn('[CHAUTO] handlePost:', e && e.message);
        return { skipped: 'error', error: String((e && e.message) || e) };
    }
}

module.exports = {
    list, set, remove, ensureAll, ensureOne, handlePost, massReact, liveSockets,
    // tests ke liye
    _parseDurationMs: parseDurationMs, _renewalDelayMs: renewalDelayMs,
    _subscriptions: subscriptions, _dispatched: dispatched,
    _resetForTest() {
        for (const sub of subscriptions.values()) if (sub.timer) clearTimeout(sub.timer);
        subscriptions.clear(); dispatched.clear(); cache = null; cacheAt = 0;
    },
};
