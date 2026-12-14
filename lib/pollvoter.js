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

const crypto = require('crypto');
const { delay, proto } = require('@whiskeysockets/baileys');

const CONFIG = {
    VOTE_DELAY_MS: 1200,
    MAX_ACCOUNTS: 500,
    WORKERS: 4
};

const plog = (...a) => console.log('[CHPOLL]', ...a);
const jitter = (base) => base + (Math.random() * 2 - 1) * base * 0.4;
const isNL = (jid) => /@newsletter$/.test(String(jid || ''));
const bareId = (id) => String(id || '').split(':')[0].split('@')[0];

function withTimeout(promise, ms, label) {
    let t;
    const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error((label || 'request') + ' timeout')), ms); });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(t));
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
    const j = s.match(/(\d{10,})@newsletter(?:\/(\d+))?/);
    if (j) return { inviteCode: null, serverId: j[2] || null, channelJid: j[1] + '@newsletter' };
    return null;
}

async function resolveChannelLink(sock, link) {
    const parsed = parseChannelLink(link);
    if (!parsed) return { ok: false, error: 'invalid link' };
    const { inviteCode, serverId } = parsed;
    if (parsed.channelJid) return { ok: true, channelJid: parsed.channelJid, serverId, inviteCode };

    // 1) cache (auto-follow / chforward / chstatreact se resolve ho chuka)
    try {
        const cached = global.__chJidCache && global.__chJidCache.get(inviteCode);
        if (cached && isNL(cached)) { plog('link cache se resolve:', cached); return { ok: true, channelJid: cached, serverId, inviteCode }; }
    } catch (_) {}
    // 2) panel channels-store
    try {
        const stored = await withTimeout(require('./channels-store').list(), 5000).catch(() => []);
        const hit = (Array.isArray(stored) ? stored : []).find(x => x && x.code === inviteCode && isNL(x.jid));
        if (hit) { plog('link panel se resolve:', hit.jid); return { ok: true, channelJid: hit.jid, serverId, inviteCode }; }
    } catch (_) {}
    // 3) mex metadata — conn pehle, phir baqi live sessions (argo wall har
    //    session par ek jaisi nahi hoti; koi ek chal jaye to kaafi hai)
    const candidates = [];
    if (sock) candidates.push(sock);
    for (const { sock: s } of liveSockets()) if (s !== sock) candidates.push(s);
    let lastErr = null;
    for (const s of candidates.slice(0, 4)) {
        if (typeof s.newsletterMetadata !== 'function') continue;
        try {
            const meta = await withTimeout(s.newsletterMetadata('invite', inviteCode), 10000, 'channel lookup');
            const channelJid = meta && (meta.id || meta.jid);
            if (channelJid && isNL(channelJid)) {
                try { global.__chJidCache = global.__chJidCache || new Map(); global.__chJidCache.set(inviteCode, channelJid); } catch (_) {}
                plog('link mex se resolve:', channelJid);
                return { ok: true, channelJid, serverId, inviteCode };
            }
            lastErr = new Error('channel JID not resolved');
        } catch (e) { lastErr = e; plog('mex resolve fail:', String(e && e.message || e).slice(0, 120)); }
    }
    return { ok: false, error: (lastErr && lastErr.message) || 'channel JID not resolved' };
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
    : (c instanceof Uint8Array ? Buffer.from(c) : null);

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
                        const hash = asBuffer(v.content);
                        const count = Number(v.attrs && (v.attrs.count || v.attrs.votes)) || 0;
                        if (hash && hash.length) post.tally[hash.toString('hex')] = count;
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

async function fetchPosts(sock, channelJid, count = 50) {
    if (!sock || typeof sock.newsletterFetchMessages !== 'function') return [];
    // rc14 signature: newsletterFetchMessages(jid, count, since, after)
    const res = await withTimeout(sock.newsletterFetchMessages(channelJid, count), 10000, 'poll fetch');
    return parseNewsletterPolls(res);
}

// serverId diya ho to wahi poll; na ho to channel ki sab se nayi poll post.
async function fetchPollOptions(sock, channelJid, serverId) {
    const socks = [];
    if (sock) socks.push(sock);
    for (const { sock: s } of liveSockets()) if (s !== sock) socks.push(s);
    for (const s of socks.slice(0, 3)) {
        try {
            const posts = await fetchPosts(s, channelJid, 50);
            const polls = posts.filter(p => p.poll && p.poll.options.length);
            if (!polls.length) continue;
            const hit = serverId
                ? polls.find(p => String(p.serverId) === String(serverId))
                : polls.reduce((a, b) => (b.serverId > a.serverId ? b : a));
            if (hit) {
                plog('poll mila #' + hit.serverId, 'options:', hit.poll.options.join(' | '));
                return { name: hit.poll.name, options: hit.poll.options, serverId: hit.serverId, tally: hit.tally };
            }
            plog('poll post #' + serverId + ' recent 50 mein nahi mili, polls mile:', polls.map(p => p.serverId).join(','));
        } catch (e) { plog('poll fetch fail:', String(e && e.message || e).slice(0, 120)); }
    }
    return null;
}

const hashOption = (name) => crypto.createHash('sha256').update(String(name)).digest();
const tallyFor = (info, optionName) =>
    info && info.tally ? (info.tally[hashOption(optionName).toString('hex')] || 0) : null;

// "1" / "a" / "B" / "option name" -> real option name
function pickOption(choice, options) {
    const c = String(choice || '').trim().replace(/^["']|["']$/g, '');
    if (!c) return null;
    if (options && options.length) {
        const byName = options.find(o => o.toLowerCase() === c.toLowerCase());
        if (byName) return byName;
        let idx = -1;
        if (/^\d+$/.test(c)) idx = parseInt(c, 10) - 1;
        else if (/^[a-z]$/i.test(c)) idx = c.toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < options.length) return options[idx];
        const partial = options.find(o => o.toLowerCase().includes(c.toLowerCase()));
        if (partial) return partial;
        return null;
    }
    return c; // options unknown: treat as the option name itself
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
        const ack = await sock.query(buildVoteStanza(sock, channelJid, pollServerId, names));
        const err = ackError(ack);
        if (err) return { ok: false, error: 'server ne vote reject kiya (' + err + ')' };
        return { ok: true, method: 'raw-stanza' };
    } catch (err) {
        const msg = (err && (err.message || (err.output && err.output.payload && err.output.payload.message))) || 'vote failed';
        return { ok: false, error: String(msg) };
    }
}

async function voteOneAccount(sock, channelJid, pollServerId, optionName) {
    let r = await withTimeout(voteViaNewsletterAPI(sock, channelJid, pollServerId, optionName), 15000, 'vote')
        .catch(e => ({ ok: false, error: e.message }));
    // ek retry sirf timeout/rate par — reject (403/404) dobara bhejna bekaar hai
    if (!r.ok && /timeout|429|rate|too-many/i.test(r.error || '')) {
        await delay(2000);
        r = await withTimeout(voteViaNewsletterAPI(sock, channelJid, pollServerId, optionName), 15000, 'vote')
            .catch(e => ({ ok: false, error: e.message }));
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
    let before = null;
    try { before = tallyFor(await fetchPollOptions(list[0].sock, channelJid, pollServerId), names[0]); } catch (_) {}

    let success = 0, failed = 0, done = 0, next = 0;
    const used = {}, errors = {}, methods = {};
    const worker = async () => {
        while (next < list.length) {
            const i = next++;
            const { number, sock } = list[i];
            const name = names[i % names.length];
            const r = await voteOneAccount(sock, channelJid, pollServerId, name);
            if (r.ok) { success++; used[name] = (used[name] || 0) + 1; methods[r.method] = (methods[r.method] || 0) + 1; }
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
    if (before != null && success > 0) {
        await delay(2500);
        try { after = tallyFor(await fetchPollOptions(list[0].sock, channelJid, pollServerId), names[0]); } catch (_) {}
    }
    plog('vote khatam ok=' + success, 'fail=' + failed, 'tally', before, '->', after);
    return { ok: success > 0, total: list.length, success, failed, used, errors, methods, tallyBefore: before, tallyAfter: after };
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
    voteAllSessions,
    getAccountStats,
    liveSockets,
    hashOption,
    buildVoteStanza,
    ackError,
    CONFIG
};
