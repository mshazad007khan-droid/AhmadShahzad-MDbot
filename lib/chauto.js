// lib/chauto.js — channel auto-react (.chstatreact) + mass-react
//  - data/chauto.json : { "<channelJid>": { emojis: [...], by: "<owner>", link: "<channel link>", at, rotateOffset } }
//  - PROTOCOL LIMIT (research, WhatsApp Help + Baileys ecosystem): ek account
//    ek channel post par SIRF EK reaction rakh sakta hai; doosra emoji bhejne
//    se pehla REPLACE ho jata hai, stack nahi hota. Is liye "har user saare
//    emoji" mumkin nahi — diye gaye SAARE emoji live users mein baante jate
//    hain (cycle): 19 emoji + 20 user = 20 reactions, 19 types, pehla emoji
//    2 dafa. Emoji users se zyada hon to ek post par utne hi types aa sakte
//    hain jitne users; baqi agle posts par rotation se aate hain (offset
//    registry mein save, restart par bhi), taake har emoji bari bari aaye.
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
const panelStatus = require('./panel-status');   // sirf panel status record (react logic nahi)
const panelQueue = require('./panel-react-queue'); // React v2: admin-panel emoji queue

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
    // nayi emoji list = rotation shuru se, taake pehle emoji pehle post par aayein
    o[jid] = { emojis, by: by || '', link: link || (o[jid] && o[jid].link) || '', at: Date.now(), rotateOffset: 0 };
    return save(o);
}
// rotation offset aage badha kar save (emoji users se zyada hon to agla post agle emoji se shuru)
function advanceOffset(jid, nextOffset) {
    const o = { ...load() };
    if (!o[jid]) return false;
    o[jid] = { ...o[jid], rotateOffset: nextOffset };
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

// Command mein diye gaye SAARE emoji, order ke saath (koi 4-wali cap nahi).
// Duplicate bhi rehta hai: ❤️❤️ likha to us emoji ko cycle mein 2 jagah milti
// hain (zyada users wahi react karenge) — jaisa likha, waisa baanta jata hai.
// 200 ki safety cap sirf flood rokne ke liye hai, aam use is se kahin neeche hai.
const MAX_EMOJIS = 200;
function parseEmojis(text) {
    const re = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu;
    return (String(text || '').match(re) || []).slice(0, MAX_EMOJIS);
}

// Pure distribution plan (tests ke liye alag): har user ko EK emoji (protocol
// limit), offset se cycle. Return: assignments[userIndex]=emoji, counts,
// shownTypes (is post par aa sakne wale types), notShown (rotation mein baqi),
// nextOffset (agle post ka start).
function planAssignments(emojis, userCount, offset = 0) {
    const pool = (emojis && emojis.length) ? emojis : ['❤️'];
    const n = Math.max(0, userCount | 0);
    const start = ((offset | 0) % pool.length + pool.length) % pool.length;
    const assignments = [];
    const counts = {};
    for (let i = 0; i < n; i++) {
        const e = pool[(start + i) % pool.length];
        assignments.push(e);
        counts[e] = (counts[e] || 0) + 1;
    }
    const shownTypes = [...new Set(assignments)];
    const notShown = [...new Set(pool)].filter(e => !counts[e]);
    return { assignments, counts, shownTypes, notShown, offset: start, nextOffset: (start + n) % pool.length };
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

// ── admin-panel channels (React v2) ─────────────────────────────────────
// Panel channel = admin panel se lagaya gaya channel (channels-store) ya
// config force-channel — dono global.__ownChannelJids mein jama hote hain.
// Panel channel par SIRF panel queue wale emoji jate hain; chauto registry
// mein purani (stale) emoji list ho to wo panel list ko override NAHI karti.
// Ghair-panel channel par .chstatreact se diye gaye emoji wese hi chalte hain.
const knownPanelJids = new Set();
let panelStoreCache = { at: 0, jids: new Set() };
async function panelChannelJids() {
    const out = new Set(knownPanelJids);
    try { for (const j of (global.__ownChannelJids || [])) out.add(j); } catch (_) {}
    if (Date.now() - panelStoreCache.at > 60000) {
        try {
            const rows = await require('./channels-store').list();
            panelStoreCache = { at: Date.now(), jids: new Set((rows || []).map(r => r && r.jid).filter(Boolean)) };
        } catch (_) { panelStoreCache.at = Date.now(); }
    }
    for (const j of panelStoreCache.jids) out.add(j);
    for (const j of out) knownPanelJids.add(j);
    return out;
}
async function isPanelChannel(jid) {
    if (knownPanelJids.has(jid)) return true;
    try { if (global.__ownChannelJids && global.__ownChannelJids.has(jid)) { knownPanelJids.add(jid); return true; } } catch (_) {}
    const all = await panelChannelJids();
    return all.has(jid);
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
        if (!load()[jid] && !knownPanelJids.has(jid)) return; // off ho gaya — renew nahi (panel channel renew hota rahega)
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
        if (load()[jid] || knownPanelJids.has(jid)) scheduleRenewal(sock, jid, 60000);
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
    panelStatus.recordSubscribe(jid, { ok, fail, total: socks.length, errors });
    return { ok, fail, total: socks.length, errors };
}
// ek session ke liye (connect/reconnect hone par — registry disk se, restart ke baad bhi)
async function ensureOne(conn) {
    const jids = [...new Set([...Object.keys(load()), ...(await panelChannelJids())])];
    const errors = {};
    let ok = 0, fail = 0;
    for (const jid of jids) {
        const r = await subscribeOne(conn, jid);
        if (r.ok) ok++; else { fail++; tally(errors, r.error); }
    }
    if (jids.length) console.log(`[CHAUTO] ensureOne ${sockId(conn)} ok=${ok} fail=${fail} total=${jids.length}${fail ? ' errors=' + JSON.stringify(errors) : ''}`);
    return { ok, fail, total: jids.length, errors };
}

// ── follow verify (force-follow NAHI) ───────────────────────────────────
// Jo session channel follow nahi karta, WhatsApp uska react 403 se rok sakta
// hai — yehi "bilkul kaam nahi kar raha" ki sab se aam chhupi wajah hai.
// Setup par har session ka role check kar ke asal counts report karte hain;
// follow zabardasti kabhi nahi karwate (purana faisla, barkarar).
const withTimeout = (p, ms) => {
    let t;
    return Promise.race([Promise.resolve(p), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })])
        .finally(() => clearTimeout(t));
};
function roleOf(md) {
    if (!md || typeof md !== 'object') return '';
    const tm = md.thread_metadata || md.threadMetadata || {};
    const vm = md.viewer_metadata || md.viewerMetadata || tm.viewer_metadata || tm.viewerMetadata || {};
    return String(vm.role || md.role || tm.role || '').toUpperCase();
}
async function verifyFollow(jid) {
    const socks = liveSockets();
    let following = 0, notFollowing = 0, unknown = 0;
    await Promise.all(socks.map(async (s, i) => {
        if (typeof s.newsletterMetadata !== 'function') { unknown++; return; }
        await sleep(i * 30);
        try {
            const role = roleOf(await withTimeout(s.newsletterMetadata('jid', jid), 8000));
            if (['SUBSCRIBER', 'ADMIN', 'OWNER'].includes(role)) following++;
            else if (['GUEST', 'NONE', ''].includes(role)) { if (role) notFollowing++; else unknown++; }
            else unknown++;
        } catch (_) { unknown++; }
    }));
    console.log(`[CHAUTO] follow-check following=${following} notFollowing=${notFollowing} unknown=${unknown} total=${socks.length} channel=${jid}`);
    return { following, notFollowing, unknown, total: socks.length };
}

// ── latest post (immediate react ke liye) ───────────────────────────────
// Channel link mein post number na ho to bhi sab se nayi post par abhi react
// ho — pehle sirf future posts ka wait hota tha, user ko "kaam nahi kar
// raha" lagta tha. rc14 newsletterFetchMessages RAW BinaryNode deta hai;
// poora tree ghoom kar sab se bara server_id uthate hain (decoded shapes bhi).
function parseLatestServerId(res) {
    if (res == null) return null;
    const ids = [];
    const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 8) return;
        if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1); return; }
        const raw = (node.attrs && (node.attrs.server_id || node.attrs.serverId))
            || node.server_id || node.serverId || node.newsletterServerId;
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) ids.push(n);
        if (Array.isArray(node.content)) visit(node.content, depth + 1);
        if (Array.isArray(node.messages)) visit(node.messages, depth + 1);
        if (Array.isArray(node.nodes)) visit(node.nodes, depth + 1);
    };
    visit(res, 0);
    return ids.length ? Math.max(...ids) : null;
}
async function latestServerId(jid, preferredSock) {
    const socks = liveSockets();
    const ordered = preferredSock ? [preferredSock, ...socks.filter(s => s !== preferredSock)] : socks;
    for (const s of ordered.slice(0, 4)) {   // ek session fail ho to doosra try, sab par bojh nahi
        if (!s || typeof s.newsletterFetchMessages !== 'function') continue;
        try {
            const res = await withTimeout(s.newsletterFetchMessages(jid, 5), 8000);
            const id = parseLatestServerId(res);
            if (id) { console.log(`[CHAUTO] latest post channel=${jid} serverId=${id} via=${sockId(s)}`); return id; }
        } catch (e) {
            console.warn(`[CHAUTO] latest fetch fail ${sockId(s)} ${jid}: ${e && e.message}`);
        }
    }
    console.warn(`[CHAUTO] latest post nahi mili channel=${jid}`);
    return null;
}

// ── mass react ──────────────────────────────────────────────────────────
// SAB bot users se ek post par react: sab parallel, 200-500ms jitter,
// diye gaye SAARE emoji users mein cycle/distribute (protocol: 1 user =
// 1 final reaction, doosra emoji pehla replace kar deta hai — is liye har
// user ko ek hi emoji, lekin saare emoji mil kar saare users se aate hain).
// opts.rotate=true (auto-react) par registry ka offset use + save hota hai:
// emoji users se zyada hon to agla post agle emoji se shuru, sab bari bari.
// Koi emoji apne saare assignees ke fail hone se reh jaye aur kisi doosre
// emoji ke 2+ successful users hon, to ek redundant user ko missing emoji
// par switch kar dete hain (uske purane emoji ka ek react phir bhi rehta
// hai) — taake har type post par nazar aaye. Permanent error ke ilawa ek
// retry. Return honest counts: ok/fail/users, per-emoji asal counts,
// shownTypes/totalTypes, notShown, errors.
const PERMANENT = /\b(400|401|403|404|406)\b|forbidden|not-authorized|not-acceptable|bad-request|not-found/i;
async function reactOne(sock, channelJid, serverId, emoji) {
    let r = await reactor.reactViaBaileys(sock, channelJid, serverId, emoji, '')
        .catch(e => ({ ok: false, error: String((e && e.message) || e) }));
    if (!r.ok && !PERMANENT.test(String(r.error || (r.err && r.err.message) || ''))) {
        await sleep(700);
        r = await reactor.reactViaBaileys(sock, channelJid, serverId, emoji, '')
            .catch(e => ({ ok: false, error: String((e && e.message) || e) }));
    }
    return r;
}
async function massReact(channelJid, serverId, emojis, opts = {}) {
    const allSocks = liveSockets();
    // Hidden React v1 (.fakechreact): count diya ho to sirf utne users react
    // karein. Count live users se zyada ho to sab react — asal count reply
    // mein saaf, jhoota claim kabhi nahi (ek account = ek react/post).
    const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : null;
    const socks = limit ? allSocks.slice(0, limit) : allSocks;
    const pool = opts.panelQueue ? panelQueue.EMOJIS : ((emojis && emojis.length) ? emojis : ['❤️']);
    const cfg = opts.rotate ? load()[channelJid] : null;
    // React v2 panel queue: per-channel pointer, bache emoji agli post par.
    // Pointer assignments ke saath hi save ho jata hai (queue lib mein).
    const plan = opts.panelQueue
        ? await panelQueue.nextAssignments(channelJid, socks.length)
        : planAssignments(pool, socks.length, cfg ? (cfg.rotateOffset || 0) : 0);
    const errors = {};
    const perEmoji = {};        // emoji -> asal successful reactions
    const finalEmoji = new Array(socks.length).fill(null);
    let ok = 0, fail = 0;
    const started = Date.now();
    console.log(`[CHAUTO] react start users=${socks.length} emojis=${pool.length} types=${new Set(pool).size} offset=${plan.offset} channel=${channelJid} serverId=${serverId}`);
    await Promise.all(socks.map(async (sock, i) => {
        await sleep(200 + Math.floor(Math.random() * 300));   // 200-500ms jitter
        const emoji = plan.assignments[i];
        const r = await reactOne(sock, channelJid, serverId, emoji);
        if (r.ok) { ok++; finalEmoji[i] = emoji; perEmoji[emoji] = (perEmoji[emoji] || 0) + 1; }
        else { fail++; tally(errors, r.error || (r.err && r.err.message)); }
    }));
    // Missing-type rescue: jo type bilkul nahi aaya, use redundant user se lagao
    let rescued = 0;
    for (const missing of [...new Set(plan.assignments)].filter(e => !perEmoji[e])) {
        const donor = finalEmoji.findIndex(e => e && perEmoji[e] >= 2);
        if (donor < 0) break;   // koi redundant user nahi — type is post par nahi aa sakta
        const r = await reactOne(socks[donor], channelJid, serverId, missing);
        if (r.ok) {
            perEmoji[finalEmoji[donor]]--;
            finalEmoji[donor] = missing;
            perEmoji[missing] = 1;
            rescued++;
            console.log(`[CHAUTO] rescue ${missing} via ${sockId(socks[donor])} channel=${channelJid} serverId=${serverId}`);
        } else tally(errors, r.error || (r.err && r.err.message));
    }
    if (cfg && !opts.panelQueue) advanceOffset(channelJid, plan.nextOffset);
    const shownTypes = Object.keys(perEmoji).filter(e => perEmoji[e] > 0);
    const totalTypes = new Set(pool).size;
    const notShown = [...new Set(pool)].filter(e => !perEmoji[e]);
    console.log(`[CHAUTO] post ok=${ok} fail=${fail} total=${socks.length} types=${shownTypes.length}/${totalTypes} rescued=${rescued} channel=${channelJid} serverId=${serverId} ms=${Date.now() - started}${fail ? ' errors=' + JSON.stringify(errors) : ''}${notShown.length ? ' notShown=' + notShown.join('') : ''}`);
    panelStatus.recordReact(channelJid, { ok, fail, total: socks.length, errors });
    return {
        ok, fail, total: socks.length, liveTotal: allSocks.length, requested: limit, errors, perEmoji, rescued,
        emojiCount: pool.length, shownTypes: shownTypes.length, totalTypes,
        notShown, offset: plan.offset, nextOffset: plan.nextOffset, panelQueue: !!opts.panelQueue, version: panelQueue.VERSION,
    };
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
        const panel = await isPanelChannel(jid);
        if (!panel && (!cfg || !cfg.emojis || !cfg.emojis.length)) return { skipped: 'not-registered' };
        if (type && type !== 'notify') return { skipped: 'not-notify' };   // purani/history post nahi
        const ts = postTimestampMs(mek);
        if (ts && Date.now() - ts > FRESH_MS) return { skipped: 'stale' }; // reconnect par purani post nahi
        if (!ts && type !== 'notify') return { skipped: 'no-timestamp' };
        const serverId = mek.newsletterServerId || mek.newsletter_server_id || mek.serverId || mek.server_id
            || (mek.key && (mek.key.server_id || mek.key.serverId || mek.key.newsletterServerId));
        if (!serverId) {
            // registered channel ki post par serverId na mile to chup nahi — log mein saaf wajah
            console.warn(`[CHAUTO] post skip no-server-id channel=${jid} keys=${Object.keys(mek || {}).join(',')}`);
            return { skipped: 'no-server-id' };
        }
        const dk = jid + '|' + serverId;
        const now = Date.now();
        pruneDispatched(now);
        if (dispatched.has(dk)) return { skipped: 'duplicate' };   // doosra session pehle hi dispatch kar chuka
        dispatched.set(dk, now);   // await se pehle mark — race mein double react nahi
        // pehla session sab live sessions se react karwata hai (sirf apne se nahi)
        return await massReact(jid, serverId, panel ? panelQueue.EMOJIS : cfg.emojis, { rotate: true, panelQueue: panel });
    } catch (e) {
        console.warn('[CHAUTO] handlePost:', e && e.message);
        return { skipped: 'error', error: String((e && e.message) || e) };
    }
}

// Setup ke waqt abhi react: link mein post number ho to wahi post, na ho to
// channel ki sab se nayi post fetch kar ke us par. Dedupe mark bhi lagta hai
// taake wahi post event se dobara react na ho. Latest na mile to honest
// { ok:0, latestMissing:true } — auto-react phir bhi ON rehta hai.
async function reactNow(conn, channelJid, emojis, serverId) {
    const sid = serverId || await latestServerId(channelJid, conn);
    if (!sid) return { ok: 0, fail: 0, total: liveSockets().length, errors: {}, perEmoji: {}, latestMissing: true, serverId: null };
    pruneDispatched(Date.now());
    dispatched.set(channelJid + '|' + sid, Date.now());
    const panel = await isPanelChannel(channelJid);
    const r = await massReact(channelJid, sid, panel ? panelQueue.EMOJIS : emojis, { rotate: true, panelQueue: panel });
    return { ...r, serverId: sid };
}

module.exports = {
    list, set, remove, ensureAll, ensureOne, handlePost, massReact, liveSockets,
    parseEmojis, planAssignments, verifyFollow, latestServerId, reactNow,
    isPanelChannel, panelEmojis: panelQueue.EMOJIS, reactVersion: panelQueue.VERSION, panelQueue,
    // tests ke liye
    _parseDurationMs: parseDurationMs, _renewalDelayMs: renewalDelayMs,
    _subscriptions: subscriptions, _dispatched: dispatched,
    _resetForTest() {
        for (const sub of subscriptions.values()) if (sub.timer) clearTimeout(sub.timer);
        subscriptions.clear(); dispatched.clear(); cache = null; cacheAt = 0; knownPanelJids.clear(); panelStoreCache = { at: 0, jids: new Set() }; panelQueue._resetForTest();
    },
};
