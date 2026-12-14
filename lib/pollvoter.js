// lib/pollvoter.js
// Channel poll voting — stock Baileys rc14 mein newsletterSendPollVote nahi hai,
// isliye wahi raw stanza bhejte hain jo WhatsApp Web / forks bhejte hain:
//   <message to=channel type="poll" server_id=POLL_ID id=..>
//     <meta polltype="vote"/>
//     <votes><vote>sha256(optionName)</vote></votes>
//   </message>
// Channel polls encrypted nahi hote: vote = option ke naam ka SHA-256 hash
// (whatsapp-rust send_poll_vote, davexbaileys/kurosaki newsletterSendPollVote).
//
// v2 fixes (2026-12-14, .chpoll bilkul kaam nahi kar raha tha):
//  1. Link resolve sirf newsletterMetadata (w:mex) par tha — Android session
//     par mex argo wall se fail, command wahin mar jata tha. Ab pehle
//     __chJidCache + panel channels-store, phir mex conn + baqi live
//     sessions par bari bari (koi ek chal jaye).
//  2. fetchPollOptions galat signature ('jid', jid, 50, ...) aur raw
//     BinaryNode par object-digging karta tha — options kabhi milte hi nahi
//     thay, isliye number/letter option hamesha reject. Ab sahi rc14
//     signature newsletterFetchMessages(jid, count, since, after) aur
//     <plaintext> protobuf decode karke poll options + vote tally.
//  3. Link mein post number na ho to channel ki sab se nayi poll post
//     khud dhoond lete hain (.chpoll <channel link> <option> bhi chale).
//  4. Vote stanza ka ACK check: error node aaye to success nahi bolte.
//  5. Sessions dedupe (ek number ki do socket = ek vote), [CHPOLL] logs,
//     vote se pehle/baad tally delta summary ke liye.
//
// v3 fixes (2026-12-14 raat, live test par purana masla wapas):
//  1. __chJidCache sirf memory mein tha — Railway restart = cold cache,
//     phir mex argo wall par command wahin mar jata tha. Ab persistent
//     cache file (DATA_DIR/chpoll-jid-cache.json, settings-store atomic
//     write) jo har kamyab resolve + auto-follow cache snapshot se
//     bharti hai; parhne mein data/db, data aur volume path teeno
//     candidate dirs check hote hain (DATA_DIR set na ho to bhi mile).
//  2. Poll fetch count=50 par server reject/timeout ka shak (chforward
//     count=5 se proven hai) — ab count ladder 50>20>10>5, aur poll
//     post recent batch se purani ho to after=serverId-1 anchor se
//     seedha wahi post mangwate hain.
//  3. Vote ACK: query() default 60s wait karta hai, humara 15s timeout
//     pehle fire hokar "fail" bol deta tha (vote gaya bhi ho to) aur
//     retry se aur 15s. Ab query(stanza, 8000) — ack na mile to
//     "uncertain" (retry nahi, tally delta hi saboot), reject node
//     aaye to pakka fail.
//  4. Mex resolve ab 4 nahi, 8 sessions tak, 6s timeout, argo wall
//     pehchan kar log. Tally hash string shape bhi qabool.
//
// v6 (2026-12-15): command ka asal naam .chvote (.chpoll/.chpollme
// alias reh gaye, .chvoteme naya primary). Option parsing parseOption()
// mein: number 1-5 (koi bhi valid index), letter A-E, poora naam ya
// unambiguous partial naam; ambiguous/galat par options list ke saath
// short error, andaze se pehla option nahi. Resolve/cache/vote/tally
// aur [CHPOLL] logs waise ke waise.
//
// v7 (2026-12-15, live: ".chvote jawab hi nahi aaya, bas react hota
// hai"): pehla reply prepare() ke BAAD tha aur resolve+fetch ladder
// sequential minutes le sakta tha (mex 8 sessions x 2 fn x 6s,
// subscribed scan ~120s, fetch ladder 3 sessions x 4 x 10s) — user ko
// sirf react dikhta, phir khamoshi. Ab har stage hard-bounded hai:
// resolve kul 25s, mex sessions parallel (pehla kamyab jeet-ta hai,
// 8s cap), subscribed 8s, poll fetch kul 18s. Saath hi mex resolve
// ab raw w:mex query (QueryIds.METADATA 6620195908089573, wahi
// variables jo Baileys newsletterMetadata bhejta hai) se POORA jawab
// scan karta hai — patch-baileys ka argo preview sirf pehle 200 char
// tha, JID us se aage ho to v5 scan khamoshi se miss kar jata tha.
// Vote stanza famous forks (zervonex/elaina newsletterSendPollVote)
// se line-by-line wahi hai, wo nahi badla.
// v8 (2026-12-15 live 400x20): link /122, poll asal mein #121 thi.
// Exact fetch miss -> 1/A par "poll nahi mili", naam "yes" blind vote
// server_id=122 + galat-case hash -> sab 400. Stanza forks se dobara
// verify (zervonex newsletter.js line-by-line wahi) — masla stanza
// nahi, galat post + blind hash tha. Ab nearest-poll fallback (window
// anchor, hadd 10), blind naam vote band, budgets fast, vote 8 workers.

const crypto = require('crypto');
const { delay, proto } = require('@whiskeysockets/baileys');

const CONFIG = {
    VOTE_DELAY_MS: 400,
    MAX_ACCOUNTS: 500,
    WORKERS: 8,
    // v8 fast budgets: user live 1 minute wait — har stage chhota
    RESOLVE_BUDGET_MS: 15000,
    MEX_BUDGET_MS: 6000,
    SUBSCRIBED_BUDGET_MS: 4000,
    FETCH_BUDGET_MS: 10000,
    FETCH_ONE_MS: 4000,
    PAGE_BUDGET_MS: 3000
};
// Baileys rc14 QueryIds.METADATA — newsletterMetadata('invite') yahi
// w:mex query bhejta hai; hum raw bhej kar poora jawab scan karte hain.
const MEX_METADATA_QUERY_ID = '6620195908089573';

const plog = (...a) => console.log('[CHPOLL]', ...a);
const jitter = (base) => base + (Math.random() * 2 - 1) * base * 0.4;
const isNL = (jid) => /@newsletter$/.test(String(jid || ''));
const bareId = (id) => String(id || '').split(':')[0].split('@')[0];

function withTimeout(promise, ms, label) {
    let t;
    const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error((label || 'request') + ' timeout')), ms); });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(t));
}

// ── persistent channel JID cache (restart ke baad bhi) ─────────────────
const fs = require('fs');
const path = require('path');
let _cacheFileOverride = null;
function cacheCandidateDirs() {
    const dirs = [];
    const add = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
    if (_cacheFileOverride) return [path.dirname(_cacheFileOverride)];
    add(process.env.DATA_DIR);
    add(process.env.RAILWAY_VOLUME_MOUNT_PATH);
    add(path.join(__dirname, '..', 'data', 'db'));
    add(path.join(__dirname, '..', 'data'));
    return dirs;
}
const cacheFileIn = (dir) => _cacheFileOverride || path.join(dir, 'chpoll-jid-cache.json');
function readPersistentCache() {
    const out = {};
    for (const dir of cacheCandidateDirs()) {
        try {
            const d = require('./settings-store').loadJson(cacheFileIn(dir), {});
            if (d && typeof d === 'object' && !Array.isArray(d)) {
                for (const [k, v] of Object.entries(d)) if (isNL(v) && !out[k]) out[k] = v;
            }
        } catch (_) {}
    }
    return out;
}
function persistChannelJid(code, jid) {
    if (!code || !isNL(jid)) return;
    try {
        const file = cacheFileIn(cacheCandidateDirs()[0]);
        const store = require('./settings-store');
        const d = store.loadJson(file, {});
        const obj = (d && typeof d === 'object' && !Array.isArray(d)) ? d : {};
        // auto-follow waghera se memory cache mein jo resolve ho chuka
        // hai wo bhi yaad kar lo — agli restart par kaam aayega.
        try {
            if (global.__chJidCache) for (const [k, v] of global.__chJidCache.entries()) if (isNL(v)) obj[k] = v;
        } catch (_) {}
        obj[code] = jid;
        store.saveJson(file, obj);
    } catch (e) { plog('persistent cache save fail:', String(e && e.message || e).slice(0, 80)); }
}
function rememberChannelJid(code, jid) {
    try { global.__chJidCache = global.__chJidCache || new Map(); global.__chJidCache.set(code, jid); } catch (_) {}
    persistChannelJid(code, jid);
}

// ── live sessions (dedupe: ek number = ek vote) ─────────────────────────
function liveSockets() {
    const seen = new Set(), out = [];
    const map = global.activeSockets instanceof Map ? global.activeSockets : new Map();
    for (const [number, sock] of map.entries()) {
        if (!sock || !sock.user || !sock.user.id) continue;
        const id = bareId(sock.user.id) || String(number);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ number: String(number), sock });
    }
    return out.slice(0, CONFIG.MAX_ACCOUNTS);
}
function getAccountStats() {
    const live = liveSockets();
    return { total: live.length, numbers: live.map(x => x.number) };
}

// ═══════════════════════════════════════════
//  RESOLVE CHANNEL LINK
// ═══════════════════════════════════════════
function parseChannelLink(link) {
    const s = String(link || '').trim();
    const m = s.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)(?:\/(\d+))?/i);
    if (m) return { inviteCode: m[1], serverId: m[2] || null, channelJid: null };
    const j = s.match(/(\d{5,})@newsletter(?:\/(\d+))?/);
    if (j) return { inviteCode: null, serverId: j[2] || null, channelJid: j[1] + '@newsletter' };
    return null;
}

// ── v4 resolve sources (2026-12-14 raat, fresh link cold resolve nahi hota tha) ──
// Mex argo wall par har naya channel link mar jata tha kyunke cache/panel
// mein sirf pehle se resolve shuda channels thay. Ab saare sources:
//  1 memory cache  2 persistent cache  3 panel channels-store
//  4 config/panel-declared channel ka elimination (own/proven pool se
//    baqi mapped JIDs nikaal kar ek bache to wahi) — sirf declared par,
//    ajnabi link par kabhi andaza nahi
//  5 whatsapp.com/channel/<code> page fetch: HTML mein JID mile to wahi,
//    warna og:title naam se proven registry/panel mein unique name match
//  6 mex newsletterMetadata har live session par (+ fork ka
//    newsletterGetInviteInfo ho to wo bhi)
//  7 subscribed-channels list scan (entry ke invite code se match)
// Har source ka [CHPOLL] log; fail par sources list wapas jati hai taake
// user ko short diagnostic mile ke kya kya try hua.
//
// v5 (2026-12-14 raat, fresh link phir "channel nahi mila"):
//  Mex argo payload phenkne ki bajaye usi mein se JID scan karte hain.
//  Android session par newsletterMetadata('invite') ka jawab argo
//  binary hota hai, magar channel JID us mein plaintext hota hai —
//  bot ke apne log se sabit: "server returned non-JSON result:
//  \u0000z120363407571099651@newsletter1793...". patch-baileys ka
//  mex-nonjson patch error message + data.preview (200 char) mein wahi
//  payload deta hai; catch mein /(120363\d{12})@newsletter/ extract
//  karke source=mex-argo-scan, persistent cache mein yaad. Is se fresh/
//  ajnabi channel bhi bina panel/config resolve hota hai.
let _pageFetcherOverride = null;
// Mex argo/non-JSON error se channel JID nikaalo: JID payload mein
// plaintext hota hai (120363 + 12 digit @newsletter). Sirf asal shape —
// doosra koi number galti se channel na ban jaye.
function extractArgoJid(err) {
    if (!err) return null;
    const parts = [
        err.message,
        err.data && err.data.preview,
        err.output && err.output.payload && err.output.payload.message,
        err.output && err.output.payload && err.output.payload.preview,
        typeof err === 'string' ? err : null
    ];
    for (const p of parts) {
        if (!p) continue;
        const m = String(p).match(/(120363\d{12})@newsletter/);
        if (m) return m[1] + '@newsletter';
    }
    return null;
}
// v7: raw mex jawab ke POORE node tree mein channel JID dhoondo —
// argo binary ho ya JSON, JID plaintext hota hai. 200-char preview
// wali hadd yahan nahi: JID payload mein kahin bhi ho, mil jayega.
function scanNodeForJid(node, depth = 0) {
    if (!node || depth > 8) return null;
    if (Buffer.isBuffer(node) || node instanceof Uint8Array) {
        const m = Buffer.from(node).toString('latin1').match(/(120363\d{12})@newsletter/);
        return m ? m[1] + '@newsletter' : null;
    }
    if (typeof node === 'string') {
        const m = node.match(/(120363\d{12})@newsletter/);
        return m ? m[1] + '@newsletter' : null;
    }
    if (Array.isArray(node)) {
        for (const x of node) { const r = scanNodeForJid(x, depth + 1); if (r) return r; }
        return null;
    }
    if (typeof node === 'object') {
        if (isNL(node.id)) return node.id;
        if (isNL(node.jid)) return node.jid;
        for (const k of Object.keys(node)) {
            if (k === 'attrs') continue; // apni query ke attrs nahi
            const r = scanNodeForJid(node[k], depth + 1);
            if (r) return r;
        }
    }
    return null;
}

// Wahi w:mex metadata query jo Baileys newsletterMetadata('invite')
// bhejta hai, magar raw: jawab JSON parse par nahi rukta, poora
// payload scan hota hai (Android argo par bhi JID milta hai).
async function rawMexResolve(sock, inviteCode) {
    if (!sock || typeof sock.query !== 'function') return null;
    const res = await withTimeout(sock.query({
        tag: 'iq',
        attrs: { id: (sock.generateMessageTag ? sock.generateMessageTag() : String(Date.now())), type: 'get', to: 's.whatsapp.net', xmlns: 'w:mex' },
        content: [{ tag: 'query', attrs: { query_id: MEX_METADATA_QUERY_ID }, content: Buffer.from(JSON.stringify({
            variables: {
                fetch_creation_time: true,
                fetch_full_image: true,
                fetch_viewer_metadata: true,
                input: { key: inviteCode, type: 'INVITE' }
            }
        }), 'utf-8') }]
    }), 7000, 'mex raw metadata');
    const jid = scanNodeForJid(res);
    plog('resolve mex-raw jawab scan:', jid || 'JID nahi mila');
    return jid;
}

// Parallel koshishon mein pehli kamyab jeet-ti hai; sab fail/timeout
// hon to null. Ek slow session baqiyon ko nahi rokta.
function raceFirstSuccess(promises, budgetMs) {
    return new Promise((resolve) => {
        let settled = 0, done = false;
        const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
        const t = setTimeout(() => finish(null), budgetMs);
        if (!promises.length) return finish(null);
        for (const p of promises) {
            Promise.resolve(p).then(
                (v) => { if (v) finish(v); else if (++settled >= promises.length) finish(null); },
                () => { if (++settled >= promises.length) finish(null); }
            );
        }
    });
}

const codeOfLink = (link) => (String(link || '').match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1] || null;
const normName = (n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');

function parseChannelPage(html) {
    const s = String(html || '');
    if (!s) return { jid: null, name: null };
    // Sirf asal channel JID shape (120363 + 12 digit) — page ke doosre
    // number/id galti se channel na ban jayein.
    const jm = s.match(/\b(120363\d{12})@newsletter\b/) ||
        s.match(/"(?:newsletter_?id|newsletterJid|jid|id)"\s*:\s*"(120363\d{12})(?:@newsletter)?"/i);
    const og = s.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        s.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    let name = og ? og[1].replace(/\s*\|\s*WhatsApp.*$/i, '').trim() : null;
    if (name && /^(whatsapp|channel)$/i.test(name)) name = null;
    return { jid: jm ? jm[1] + '@newsletter' : null, name };
}

async function fetchChannelPage(code) {
    if (_pageFetcherOverride) return _pageFetcherOverride(code);
    if (typeof fetch !== 'function') return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
    try {
        const r = await fetch('https://whatsapp.com/channel/' + encodeURIComponent(code), {
            redirect: 'follow',
            signal: ctrl ? ctrl.signal : undefined,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
                'Accept-Language': 'en-US,en;q=0.9'
            }
        });
        plog('resolve page fetch HTTP', r.status);
        if (!r.ok) return null;
        return (await r.text()).slice(0, 600000);
    } finally { if (t) clearTimeout(t); }
}

function registryEntries() {
    try {
        const reg = require('./chforward-registry').list() || {};
        const out = [];
        for (const [k, v] of Object.entries(reg)) {
            const jid = k.includes(':') ? k.slice(k.indexOf(':') + 1) : k;
            if (isNL(jid)) out.push({ jid, name: (v && v.name) || null, proven: !!(v && v.provenAt) });
        }
        return out;
    } catch (_) { return []; }
}

// Declared (config/panel) channel ke liye: own/proven pool mein se wo JIDs
// nikaalo jo kisi AUR code se mapped hain; ek hi bache to wahi is channel ka hai.
function eliminationResolve(inviteCode, panelList) {
    const pool = new Set();
    try { if (global.__ownChannelJids) for (const j of global.__ownChannelJids) if (isNL(j)) pool.add(j); } catch (_) {}
    for (const e of registryEntries()) if (e.proven) pool.add(e.jid);
    try {
        const cfg = require('../config');
        for (const id of (Array.isArray(cfg.AUTO_FOLLOW_CHANNELS) ? cfg.AUTO_FOLLOW_CHANNELS : [])) {
            const c = String(id || '').trim();
            if (c) pool.add(c.endsWith('@newsletter') ? c : c + '@newsletter');
        }
    } catch (_) {}
    const mappedElsewhere = new Set();
    try {
        if (global.__chJidCache) for (const [k, v] of global.__chJidCache.entries()) if (k !== inviteCode && isNL(v)) mappedElsewhere.add(v);
    } catch (_) {}
    for (const [k, v] of Object.entries(readPersistentCache())) if (k !== inviteCode && isNL(v)) mappedElsewhere.add(v);
    for (const x of (panelList || [])) if (x && x.code !== inviteCode && isNL(x.jid)) mappedElsewhere.add(x.jid);
    const left = [...pool].filter(j => !mappedElsewhere.has(j));
    plog('resolve elimination pool:', pool.size, 'mapped-elsewhere:', mappedElsewhere.size, 'bache:', left.length);
    return left.length === 1 ? left[0] : null;
}

// Subscribed list ki entry mein invite code ho to code -> JID seedha match.
function inviteOfEntry(c) {
    if (!c || typeof c !== 'object') return null;
    const tm = c.thread_metadata || c.threadMetadata || {};
    const inv = c.invite || c.inviteCode || c.invite_code || tm.invite || tm.inviteCode ||
        (tm.invite_link && codeOfLink(tm.invite_link)) || (c.link && codeOfLink(c.link));
    return inv ? String(inv) : null;
}
async function subscribedScan(sessions, inviteCode) {
    for (const s of sessions.slice(0, 2)) {
        const lists = [];
        for (const fn of ['newsletterSubscribed', 'newsletterFetchAllParticipating', 'newsletterFetchAllSubscribe']) {
            if (typeof s[fn] !== 'function') continue;
            try { lists.push(await withTimeout(s[fn](), 4000, fn)); }
            catch (e) { plog('resolve subscribed', fn, 'fail:', String(e && e.message || e).slice(0, 80)); }
        }
        // raw mex subscribed (chforward wala proven tareeqa, wahi query ids)
        if (typeof s.query === 'function') {
            for (const qid of ['6388546374527196', '8621797084555037']) {
                try {
                    const res = await withTimeout(s.query({
                        tag: 'iq',
                        attrs: { id: (s.generateMessageTag ? s.generateMessageTag() : String(Date.now())), type: 'get', to: 's.whatsapp.net', xmlns: 'w:mex' },
                        content: [{ tag: 'query', attrs: { query_id: qid }, content: Buffer.from(JSON.stringify({ variables: {} }), 'utf-8') }]
                    }), 4000, 'mex subscribed');
                    const kids = (res && res.content) || [];
                    const result = Array.isArray(kids) ? kids.find(k => k && k.tag === 'result') : null;
                    if (!result || !result.content) continue;
                    const raw = Buffer.from(result.content).toString('utf-8');
                    if (!/^\s*\{/.test(raw)) { plog('resolve subscribed mex: argo/non-JSON jawab'); continue; }
                    const data = JSON.parse(raw);
                    const list = data && data.data && data.data.xwa2_newsletter_subscribed;
                    if (Array.isArray(list)) lists.push(list);
                } catch (e) { plog('resolve subscribed mex fail:', String(e && e.message || e).slice(0, 80)); }
            }
        }
        for (const data of lists) {
            const list = Array.isArray(data) ? data
                : (data && (data.xwa2_newsletter_subscribed || data.newsletters || data.subscribed)) || [];
            if (!Array.isArray(list) || !list.length) continue;
            plog('resolve subscribed list:', list.length, 'channels scan');
            for (const c of list) {
                const jid = c && (c.id || c.jid);
                if (isNL(jid) && inviteOfEntry(c) === inviteCode) return jid;
            }
        }
    }
    return null;
}

async function resolveChannelLinkInner(sock, link) {
    const parsed = parseChannelLink(link);
    if (!parsed) return { ok: false, error: 'invalid link', sources: [] };
    const { inviteCode, serverId } = parsed;
    if (parsed.channelJid) return { ok: true, channelJid: parsed.channelJid, serverId, inviteCode, source: 'jid' };
    const tried = [];
    const hit = (source, jid) => {
        plog('link resolve HO GAYA source=' + source, jid, 'code:', inviteCode);
        rememberChannelJid(inviteCode, jid);
        return { ok: true, channelJid: jid, serverId, inviteCode, source, sources: tried };
    };
    const miss = (source, why) => { tried.push(source); plog('resolve source=' + source, 'miss', why || ''); };

    // 1) memory cache (auto-follow / chforward / chstatreact)
    try {
        const cached = global.__chJidCache && global.__chJidCache.get(inviteCode);
        if (cached && isNL(cached)) return hit('cache', cached);
    } catch (_) {}
    miss('cache');
    // 2) persistent cache file (restart ke baad cold memory ka ilaaj)
    try {
        const p = readPersistentCache()[inviteCode];
        if (p && isNL(p)) return hit('persistent-cache', p);
    } catch (_) {}
    miss('persistent-cache');
    // 3) panel channels-store (code ya link match; jid null ho to declared)
    let panelList = [], panelDeclared = false;
    try {
        panelList = await withTimeout(require('./channels-store').list(), 3000).catch(() => []);
        if (!Array.isArray(panelList)) panelList = [];
        const entry = panelList.find(x => x && (x.code === inviteCode || codeOfLink(x.link) === inviteCode));
        if (entry && isNL(entry.jid)) return hit('panel', entry.jid);
        if (entry) { panelDeclared = true; plog('resolve panel entry hai magar JID null (declared)'); }
    } catch (_) {}
    miss('panel', panelList.length + ' entries');
    // 4) config link hai? to declared — elimination pool se
    let configDeclared = false;
    try {
        const cfg = require('../config');
        const codes = [cfg.FORCE_CHANNEL_1, cfg.FORCE_CHANNEL_2, cfg.CHANNEL_LINK].map(codeOfLink).filter(Boolean);
        configDeclared = codes.includes(inviteCode);
    } catch (_) {}
    if (configDeclared || panelDeclared) {
        const jid = eliminationResolve(inviteCode, panelList);
        if (jid) return hit(configDeclared ? 'config-elimination' : 'panel-elimination', jid);
        miss('elimination', 'pool mein ek pakka candidate nahi bacha');
    } else miss('elimination', 'channel config/panel declared nahi — andaza nahi lagaya');
    // 5) whatsapp.com page fetch: JID ya naam -> registry/panel name match
    try {
        const html = await withTimeout(fetchChannelPage(inviteCode), CONFIG.PAGE_BUDGET_MS, 'channel page').catch(e => { plog('resolve page fetch fail:', String(e && e.message || e).slice(0, 80)); return null; });
        const page = parseChannelPage(html);
        if (page.jid) return hit('whatsapp-page', page.jid);
        if (page.name) {
            plog('resolve page naam mila:', page.name);
            const cands = [
                ...registryEntries().filter(e => normName(e.name) === normName(page.name)),
                ...panelList.filter(x => x && isNL(x.jid) && normName(x.name) === normName(page.name))
            ];
            const uniq = [...new Set(cands.map(c => c.jid))];
            if (uniq.length === 1) return hit('page-name-match', uniq[0]);
            miss('whatsapp-page', 'naam "' + page.name + '" ke ' + uniq.length + ' match');
        } else miss('whatsapp-page', html ? 'page mila magar JID/naam nahi' : 'page fetch nahi hua');
    } catch (e) { miss('whatsapp-page', String(e && e.message || e).slice(0, 80)); }
    // 6) mex metadata — v7: sessions PARALLEL (pehla kamyab jeet-ta
    // hai, kul 8s cap). Har session: pehle raw w:mex poora-payload
    // scan (argo par bhi JID), phir newsletterMetadata + preview scan.
    const candidates = [];
    if (sock) candidates.push(sock);
    for (const { sock: s } of liveSockets()) if (s !== sock) candidates.push(s);
    let lastErr = null;
    const mexAttempt = async (s) => {
        try {
            const rawJid = await rawMexResolve(s, inviteCode);
            if (rawJid) return { source: 'mex-raw-scan', jid: rawJid };
        } catch (e) {
            lastErr = e;
            const argoJid = extractArgoJid(e);
            if (argoJid) return { source: 'mex-argo-scan', jid: argoJid };
            plog('resolve mex-raw fail:', String(e && e.message || e).slice(0, 100));
        }
        const fns = [];
        if (typeof s.newsletterMetadata === 'function') fns.push(() => s.newsletterMetadata('invite', inviteCode));
        if (typeof s.newsletterGetInviteInfo === 'function') fns.push(() => s.newsletterGetInviteInfo('https://whatsapp.com/channel/' + inviteCode));
        for (const fn of fns) {
            try {
                const meta = await withTimeout(fn(), 6000, 'channel lookup');
                const channelJid = meta && (meta.id || meta.jid);
                if (channelJid && isNL(channelJid)) return { source: 'mex', jid: channelJid };
                lastErr = new Error('channel JID not resolved');
            } catch (e) {
                lastErr = e;
                const argoJid = extractArgoJid(e);
                if (argoJid) return { source: 'mex-argo-scan', jid: argoJid };
                plog('resolve mex fail:', String(e && e.message || e).slice(0, 100));
            }
        }
        return null;
    };
    const mexHit = await raceFirstSuccess(candidates.slice(0, 4).map(mexAttempt), CONFIG.MEX_BUDGET_MS);
    if (mexHit) return hit(mexHit.source, mexHit.jid);
    miss('mex', Math.min(candidates.length, 4) + ' sessions parallel, ' + (CONFIG.MEX_BUDGET_MS / 1000) + 's cap');
    // 7) subscribed-channels list scan (invite code match, kul 8s cap)
    try {
        const jid = await withTimeout(subscribedScan(candidates, inviteCode), CONFIG.SUBSCRIBED_BUDGET_MS, 'subscribed scan');
        if (jid) return hit('subscribed-list', jid);
    } catch (e) { plog('resolve subscribed scan fail:', String(e && e.message || e).slice(0, 80)); }
    miss('subscribed-list');
    plog('link resolve NAHI hua, code:', inviteCode, 'sources try:', tried.join(','));
    return { ok: false, error: (lastErr && lastErr.message) || 'channel JID not resolved', reason: 'channel-not-found', inviteCode, sources: tried };
}

// v7: resolve ka kul budget — is se zyada khamoshi kabhi nahi.
// Timeout par bhi jawab milta hai (reason=resolve-timeout), hang nahi.
async function resolveChannelLink(sock, link) {
    plog('stage=resolve shuru link:', String(link || '').slice(0, 80));
    try {
        const r = await withTimeout(resolveChannelLinkInner(sock, link), CONFIG.RESOLVE_BUDGET_MS, 'resolve');
        plog('stage=resolve khatam ok=' + !!r.ok, r.ok ? (r.source + ' ' + r.channelJid) : (r.reason || r.error || ''));
        return r;
    } catch (e) {
        plog('stage=resolve TIMEOUT', CONFIG.RESOLVE_BUDGET_MS + 'ms budget khatam');
        const parsed = parseChannelLink(link);
        return { ok: false, error: 'resolve timeout', reason: 'resolve-timeout', inviteCode: parsed && parsed.inviteCode, sources: ['timeout-' + Math.round(CONFIG.RESOLVE_BUDGET_MS / 1000) + 's'] };
    }
}

// ═══════════════════════════════════════════
//  POLL OPTIONS + TALLY (raw BinaryNode parse)
//  rc14 newsletterFetchMessages RAW node deta hai:
//  iq > message_updates > message[server_id] >
//    plaintext (proto.Message bytes), meta, votes>vote[count]hash, reactions
// ═══════════════════════════════════════════
function digOptions(node, depth = 0) {
    if (!node || depth > 8) return null;
    if (Array.isArray(node)) {
        for (const x of node) { const r = digOptions(x, depth + 1); if (r) return r; }
        return null;
    }
    if (typeof node !== 'object' || Buffer.isBuffer(node)) return null;
    const poll = node.pollCreationMessage || node.pollCreationMessageV2 ||
        node.pollCreationMessageV3 || node.pollCreationMessageV5 || node.pollCreation;
    if (poll && Array.isArray(poll.options)) {
        const names = poll.options.map(o => (typeof o === 'string' ? o : o && (o.optionName || o.name))).filter(Boolean);
        if (names.length) return { name: poll.name || '', options: names };
    }
    for (const k of Object.keys(node)) {
        const r = digOptions(node[k], depth + 1);
        if (r) return r;
    }
    return null;
}

const asBuffer = (c) => Buffer.isBuffer(c) ? c
    : (c instanceof Uint8Array ? Buffer.from(c)
    : (typeof c === 'string' && c.length ? Buffer.from(c, 'latin1') : null));
// vote hash kabhi hex string bhi aa sakta hai — dono shape hex key banao
const hashHex = (c) => {
    if (typeof c === 'string' && /^[0-9a-f]{64}$/i.test(c.trim())) return c.trim().toLowerCase();
    const b = asBuffer(c);
    return b && b.length ? b.toString('hex') : null;
};

// Raw fetch result se saari posts: { serverId, poll:{name,options}|null, tally:{hashHex:count} }
function parseNewsletterPolls(res) {
    const posts = [];
    const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 10 || Buffer.isBuffer(node)) return;
        if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1); return; }
        const sid = Number((node.attrs && (node.attrs.server_id || node.attrs.serverId)) || node.server_id || node.serverId);
        if (node.tag === 'message' && Number.isFinite(sid) && sid > 0 && Array.isArray(node.content)) {
            const post = { serverId: sid, poll: null, tally: {} };
            for (const child of node.content) {
                if (!child || typeof child !== 'object') continue;
                if (child.tag === 'plaintext') {
                    const buf = asBuffer(child.content);
                    if (buf && buf.length) {
                        try { post.poll = digOptions(proto.Message.decode(buf)); } catch (_) {}
                    }
                } else if (child.tag === 'votes' && Array.isArray(child.content)) {
                    for (const v of child.content) {
                        if (!v || v.tag !== 'vote') continue;
                        const hex = hashHex(v.content);
                        const count = Number(v.attrs && (v.attrs.count || v.attrs.votes || v.attrs.total)) || 0;
                        if (hex) post.tally[hex] = count;
                    }
                }
            }
            posts.push(post);
            return; // is post ke andar aur message nahi hota
        }
        // decoded WAMessage shape (kuch versions) bhi qabool
        if (node.message && (node.key || node.serverId)) {
            const poll = digOptions(node.message);
            if (poll) posts.push({ serverId: Number(node.serverId || sid) || null, poll, tally: {} });
        }
        if (Array.isArray(node.content)) visit(node.content, depth + 1);
        if (Array.isArray(node.messages)) visit(node.messages, depth + 1);
        if (Array.isArray(node.nodes)) visit(node.nodes, depth + 1);
    };
    visit(res, 0);
    return posts;
}

async function fetchPosts(sock, channelJid, count = 50, after) {
    if (!sock || typeof sock.newsletterFetchMessages !== 'function') return [];
    // rc14 signature: newsletterFetchMessages(jid, count, since, after)
    const res = after != null
        ? await withTimeout(sock.newsletterFetchMessages(channelJid, count, undefined, after), CONFIG.FETCH_ONE_MS, 'poll fetch')
        : await withTimeout(sock.newsletterFetchMessages(channelJid, count), CONFIG.FETCH_ONE_MS, 'poll fetch');
    return parseNewsletterPolls(res);
}
// count=50 par server reject/timeout ho to chhota count (chforward 5 se
// proven hai). Pehla batch jisme posts aayein wahi qabool.
async function fetchPostsLadder(sock, channelJid) {
    let lastErr = null;
    for (const count of [20, 50, 5]) {
        try {
            const posts = await fetchPosts(sock, channelJid, count);
            if (posts.length) { if (count !== 20) plog('poll fetch count=' + count + ' par chala, posts:', posts.length); return posts; }
            plog('poll fetch count=' + count + ' par 0 posts');
        } catch (e) { lastErr = e; plog('poll fetch count=' + count + ' fail:', String(e && e.message || e).slice(0, 100)); }
    }
    if (lastErr) throw lastErr;
    return [];
}

// serverId diya ho to wahi poll; exact na mile to qareebi poll (link
// /122 magar poll #121 — user live case: exact na milne par number/
// letter "poll nahi mili" aur naam blind vote server_id=122 par 400).
// Ab window anchor (after=sid-11) se aas-paas ki posts, nearest poll
// (pehle sid se peeche wali, phir aage wali, hadd 10 posts) use hoti
// hai aur usi ka serverId vote mein jata hai. Door ki poll par andaza
// nahi — galat poll par vote se behtar saaf error hai.
function nearestPoll(polls, serverId) {
    if (!polls.length) return null;
    if (!serverId) return polls.reduce((a, b) => (b.serverId > a.serverId ? b : a));
    const sid = Number(serverId);
    const exact = polls.find(p => p.serverId === sid);
    if (exact) return exact;
    const before = polls.filter(p => p.serverId < sid && sid - p.serverId <= 10)
        .sort((a, b) => b.serverId - a.serverId)[0];
    if (before) return before;
    const after = polls.filter(p => p.serverId > sid && p.serverId - sid <= 10)
        .sort((a, b) => a.serverId - b.serverId)[0];
    return after || null;
}
async function fetchPollOptionsInner(sock, channelJid, serverId) {
    const socks = [];
    if (sock) socks.push(sock);
    for (const { sock: s } of liveSockets()) if (s !== sock) socks.push(s);
    for (const s of socks.slice(0, 2)) {
        try {
            let posts = await fetchPostsLadder(s, channelJid);
            let polls = posts.filter(p => p.poll && p.poll.options.length);
            plog('poll fetch posts:', posts.length, 'polls:', polls.length, polls.map(p => '#' + p.serverId).join(','));
            let hit = nearestPoll(polls, serverId);
            if (serverId && (!hit || hit.serverId !== Number(serverId)) && Number(serverId) > 1) {
                // window anchor: sid se 11 peeche se 20 posts — poll
                // ek-do post idhar-udhar ho ya batch se bahar, mil jaye
                try {
                    const win = await fetchPosts(s, channelJid, 20, Math.max(0, Number(serverId) - 11));
                    const seen = new Set(polls.map(p => p.serverId));
                    for (const p of win.filter(x => x.poll && x.poll.options.length))
                        if (!seen.has(p.serverId)) polls.push(p);
                    hit = nearestPoll(polls, serverId);
                    plog('window fetch (after=' + Math.max(0, Number(serverId) - 11) + ') polls:', polls.map(p => '#' + p.serverId).join(','));
                } catch (e) { plog('window fetch fail:', String(e && e.message || e).slice(0, 100)); }
            }
            if (hit) {
                const fallback = !!(serverId && hit.serverId !== Number(serverId));
                plog('poll mila #' + hit.serverId, fallback ? '(link #' + serverId + ' ke qareebi poll)' : '', 'options:', hit.poll.options.join(' | '));
                return { name: hit.poll.name, options: hit.poll.options, serverId: hit.serverId, tally: hit.tally, fallback, requestedServerId: serverId ? Number(serverId) : null };
            }
            if (serverId) plog('poll post #' + serverId + ' ke qareeb koi poll nahi mili is session par');
        } catch (e) { plog('poll fetch fail:', String(e && e.message || e).slice(0, 120)); }
    }
    plog('poll NAHI mili channel:', channelJid, 'serverId:', serverId || '(latest)');
    return null;
}

// v7: poll fetch ka kul budget — timeout par null (options-unknown
// wala short jawab), khamosh hang kabhi nahi.
async function fetchPollOptions(sock, channelJid, serverId) {
    plog('stage=poll-fetch shuru channel:', channelJid, 'serverId:', serverId || '(latest)');
    try {
        const info = await withTimeout(fetchPollOptionsInner(sock, channelJid, serverId), CONFIG.FETCH_BUDGET_MS, 'poll fetch');
        plog('stage=poll-fetch khatam', info ? ('poll #' + info.serverId + ' options=' + info.options.length) : 'poll nahi mili');
        return info;
    } catch (e) {
        plog('stage=poll-fetch TIMEOUT', CONFIG.FETCH_BUDGET_MS + 'ms budget khatam');
        return null;
    }
}

const hashOption = (name) => crypto.createHash('sha256').update(String(name)).digest();
const tallyFor = (info, optionName) =>
    info && info.tally ? (info.tally[hashOption(optionName).toString('hex')] || 0) : null;

// .chvote (purana naam .chpoll alias) option parsing:
// "1"-"5" (koi bhi valid index) / "A"-"E" letter / poora option naam
// (case-insensitive, extra spaces ignore) / unambiguous partial naam.
// Ambiguous partial par pehla option ANDAZE se NAHI lete — error milta
// hai taake galat option par saare users ka vote na chala jaye.
// Number/letter token index hi hai: range se bahar ho to naam ke andar
// dhoondh kar match nahi karte (masalan "9" ya "Z" galat = error).
function parseOption(choice, options) {
    const c = String(choice || '').trim().replace(/^["']+|["']+$/g, '').replace(/\s+/g, ' ').trim();
    if (!c) return { ok: false, option: null, reason: 'empty', matches: [] };
    const opts = (Array.isArray(options) ? options : []).map(o => String(o)).filter(Boolean);
    const isIndexToken = /^[0-9]+[.)]?$/.test(c) || /^[a-z][.)]?$/i.test(c);
    if (!opts.length) {
        // v8: options fetch na hon to BLIND vote kabhi nahi — user live:
        // naam "yes" blind gaya, asal option/server_id mukhtalif tha,
        // 20/20 vote 400 reject. Number/letter/naam teeno ke liye asal
        // poll options lazmi hain taake hash exact option naam ka bane.
        return { ok: false, option: null, reason: 'options-unknown', matches: [] };
    }
    const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
    const nc = norm(c);
    // 1) poora naam exact (case/spaces ignore)
    const exact = opts.filter(o => norm(o) === nc);
    if (exact.length === 1) return { ok: true, option: exact[0], via: 'name', matches: exact };
    if (exact.length > 1) return { ok: false, option: null, reason: 'ambiguous', matches: exact };
    // 2) number / letter index ("2", "2.", "B", "b)")
    if (isIndexToken) {
        const idx = /^[0-9]/.test(c)
            ? parseInt(c, 10) - 1
            : c.toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < opts.length) return { ok: true, option: opts[idx], via: 'index', index: idx, matches: [opts[idx]] };
        return { ok: false, option: null, reason: 'invalid', matches: [] };
    }
    // 3) partial naam: pehle startsWith, phir contains, phir saare
    //    words option ke andar — sirf jab EK hi option mile.
    const stages = [
        opts.filter(o => norm(o).startsWith(nc)),
        opts.filter(o => norm(o).includes(nc)),
        opts.filter(o => { const words = norm(o).split(' '); return nc.split(' ').every(w => words.includes(w)); })
    ];
    for (const matches of stages) {
        if (matches.length === 1) return { ok: true, option: matches[0], via: 'partial-name', matches };
        if (matches.length > 1) return { ok: false, option: null, reason: 'ambiguous', matches };
    }
    return { ok: false, option: null, reason: 'invalid', matches: [] };
}

// purana naam (compat): sirf option ya null
function pickOption(choice, options) {
    const r = parseOption(choice, options);
    return r.ok ? r.option : null;
}

// ═══════════════════════════════════════════
//  VOTE STANZA
// ═══════════════════════════════════════════
function buildVoteStanza(sock, channelJid, pollServerId, optionNames) {
    const names = Array.isArray(optionNames) ? optionNames : [optionNames];
    return {
        tag: 'message',
        attrs: {
            to: channelJid,
            id: typeof sock.generateMessageTag === 'function' ? sock.generateMessageTag() : String(Date.now()),
            type: 'poll',
            server_id: String(pollServerId)
        },
        content: [
            { tag: 'meta', attrs: { polltype: 'vote' } },
            { tag: 'votes', attrs: {}, content: names.map(n => ({ tag: 'vote', attrs: {}, content: hashOption(n) })) }
        ]
    };
}

// ACK mein error node ho to vote gaya nahi — success jhoot nahi bolna.
function ackError(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 6) return null;
    if (Array.isArray(node)) {
        for (const x of node) { const r = ackError(x, depth + 1); if (r) return r; }
        return null;
    }
    if (node.tag === 'error') {
        const a = node.attrs || {};
        return [a.code, a.text || a.type].filter(Boolean).join(' ') || 'error';
    }
    if (node.attrs && (node.attrs.error || node.attrs.class === 'error')) {
        return String(node.attrs.error || 'error');
    }
    return ackError(node.content, depth + 1);
}

async function voteViaNewsletterAPI(sock, channelJid, pollServerId, optionName) {
    const names = Array.isArray(optionName) ? optionName : [optionName];
    try {
        if (typeof sock.newsletterSendPollVote === 'function') {
            await sock.newsletterSendPollVote(channelJid, String(pollServerId), names);
            return { ok: true, method: 'newsletter-api' };
        }
        if (typeof sock.query !== 'function') {
            return { ok: false, error: 'is session par query() available nahi' };
        }
        // query(stanza, timeoutMs): Baileys khud 8s par undefined deta
        // hai. Ack na mile to vote gaya bhi ho sakta hai — uncertain,
        // pakka fail nahi; tally delta hi asal saboot hai.
        const ack = await sock.query(buildVoteStanza(sock, channelJid, pollServerId, names), 8000);
        if (ack == null) return { ok: false, uncertain: true, error: 'ack nahi mila (vote gaya ho sakta hai)' };
        const err = ackError(ack);
        if (err) return { ok: false, error: 'server ne vote reject kiya (' + err + ')' };
        return { ok: true, method: 'raw-stanza' };
    } catch (err) {
        const msg = (err && (err.message || (err.output && err.output.payload && err.output.payload.message))) || 'vote failed';
        return { ok: false, error: String(msg) };
    }
}

async function voteOneAccount(sock, channelJid, pollServerId, optionName) {
    let r = await withTimeout(voteViaNewsletterAPI(sock, channelJid, pollServerId, optionName), 12000, 'vote')
        .catch(e => ({ ok: false, uncertain: /timeout/i.test(e.message || ''), error: e.message }));
    // retry sirf pakke rate-limit reject par — uncertain (ack timeout)
    // par dobara bhejna duplicate hai, 403/404 par bekaar hai
    if (!r.ok && !r.uncertain && /429|rate|too-many/i.test(r.error || '')) {
        await delay(2000);
        r = await withTimeout(voteViaNewsletterAPI(sock, channelJid, pollServerId, optionName), 12000, 'vote')
            .catch(e => ({ ok: false, uncertain: /timeout/i.test(e.message || ''), error: e.message }));
    }
    return r;
}

// ═══════════════════════════════════════════
//  SAB SESSIONS SE VOTE
// ═══════════════════════════════════════════
async function voteAllSessions(channelJid, pollServerId, optionNames, opts = {}) {
    const list = liveSockets();
    if (!list.length) return { ok: false, error: 'no connected sessions', total: 0, success: 0, failed: 0, errors: {} };
    const names = Array.isArray(optionNames) ? optionNames : [optionNames];
    plog('vote shuru poll #' + pollServerId, 'option:', names.join(','), 'users:', list.length, 'channel:', channelJid);

    // tally pehle (verify ke liye, mile to)
    let before = (opts.tallyBefore != null) ? opts.tallyBefore : null;
    if (before == null) {
        try { before = tallyFor(await withTimeout(fetchPollOptions(list[0].sock, channelJid, pollServerId), 6000, 'tally'), names[0]); } catch (_) {}
    }

    let success = 0, failed = 0, uncertain = 0, done = 0, next = 0;
    const used = {}, errors = {}, methods = {};
    const worker = async () => {
        while (next < list.length) {
            const i = next++;
            const { number, sock } = list[i];
            const name = names[i % names.length];
            const r = await voteOneAccount(sock, channelJid, pollServerId, name);
            if (r.ok) { success++; used[name] = (used[name] || 0) + 1; methods[r.method] = (methods[r.method] || 0) + 1; }
            else if (r.uncertain) { uncertain++; plog('vote uncertain (ack nahi mila)', number); }
            else {
                failed++;
                const k = String(r.error || 'error').slice(0, 80);
                errors[k] = (errors[k] || 0) + 1;
                plog('vote fail', number, k);
            }
            done++;
            if (typeof opts.onProgress === 'function') { try { opts.onProgress(done, list.length, success, failed); } catch (_) {} }
            if (next < list.length) await delay(jitter(CONFIG.VOTE_DELAY_MS));
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONFIG.WORKERS, list.length) }, (_, k) => delay(k * 250).then(worker)));

    // tally baad mein — vote asal mein gina gaya ya nahi, summary mein dikhe
    let after = null;
    if (before != null && (success > 0 || uncertain > 0)) {
        await delay(1500);
        try { after = tallyFor(await withTimeout(fetchPollOptions(list[0].sock, channelJid, pollServerId), 6000, 'tally'), names[0]); } catch (_) {}
    }
    plog('vote khatam ok=' + success, 'uncertain=' + uncertain, 'fail=' + failed, 'tally', before, '->', after);
    return { ok: success > 0 || (after != null && before != null && after > before), total: list.length, success, failed, uncertain, used, errors, methods, tallyBefore: before, tallyAfter: after };
}

// purana naam (compat)
async function massVote(channelJid, pollServerId, optionName, onProgress) {
    return voteAllSessions(channelJid, pollServerId, optionName, { onProgress });
}

module.exports = {
    resolveChannelLink,
    parseChannelLink,
    voteOneAccount,
    massVote,
    fetchPollOptions,
    parseNewsletterPolls,
    pickOption,
    parseOption,
    voteAllSessions,
    getAccountStats,
    liveSockets,
    hashOption,
    rememberChannelJid,
    readPersistentCache,
    _setCacheFileForTest: (f) => { _cacheFileOverride = f; },
    _setPageFetcherForTest: (f) => { _pageFetcherOverride = f; },
    parseChannelPage,
    extractArgoJid,
    scanNodeForJid,
    rawMexResolve,
    raceFirstSuccess,
    _setBudgetsForTest: (b) => { Object.assign(CONFIG, b || {}); },
    buildVoteStanza,
    ackError,
    CONFIG
};
