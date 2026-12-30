// lib/extras-hooks.js
// Har connected socket par 3 chhote hooks lagata hai (main handler ko bina chhede):
//   1) View-once cache  : view-once photo/video/audio aate hi download karke yaad rakh leta hai -> .vv hamesha chalta hai
//   2) Anti-delete      : upsert ke andar aaya revoke bhi pakadta hai
//   3) Status save      : owner ke status par koi react kare to wo status owner ke apne inbox mein save ho jata hai
const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage, downloadMediaMessage, getContentType } = require('@whiskeysockets/baileys');
const vlog = (m, t) => { try { (global.ahmadLog || ((x) => console.log(x)))(m, t); } catch (_) {} };
const settings = require('./botsettings');
const userAntivv = require('./user-antivv');   // per-user .antivv (har user ka apna DM)
const config = require('../config');
const { handleRevokeUpsert } = require('./antidelete');
const { isViewOnceUnavailable } = require('./viewonce-clean');
const bgm = require('./bgmusic');
const vc = require('./voicechanger');
const chauto = require('./chauto');
const kbgm = require('./kbgmusic');
const saver = require('./statussaver');   // v31: status save (cache + smart card)

// ───────── helpers ─────────
function unwrap(message) {
    let m = message, viewOnce = false;
    for (let i = 0; i < 6 && m; i++) {
        let inner = null;
        for (const k of ['viewOnceMessageV2', 'viewOnceMessageV2Extension', 'viewOnceMessage']) if (m[k] && m[k].message) { inner = m[k].message; viewOnce = true; break; }
        if (!inner) for (const k of ['ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage']) if (m[k] && m[k].message) { inner = m[k].message; break; }
        if (!inner) break;
        m = inner;
    }
    return { msg: m || {}, viewOnce };
}
const DL_MAX_BYTES = 100 * 1024 * 1024;   // FIX: poora media RAM mein bina cap ke aata tha — 100 MB se zyada ho to abort
async function dl(media, kind) {
    const stream = await downloadContentFromMessage(media, kind);
    const chunks = [];
    let got = 0;
    for await (const c of stream) {
        got += c.length;
        if (got > DL_MAX_BYTES) { try { stream.destroy(); } catch (_) {} throw new Error('TOO_BIG'); }
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}
const mediaTypeOf = (msg) => Object.keys(msg || {}).find(k => /^(image|video|audio)Message$/.test(k));

// ───────── 1) view-once cache (global, id -> {buffer, kind, mimetype, caption, from}) ─────────
const VO_MAX_ITEMS = 30, VO_MAX_BYTES = 80 * 1024 * 1024;
if (!global.__voCache) global.__voCache = new Map();
function voPut(id, item) {
    item.ts = item.ts || Date.now(); item.id = id;
    const c = global.__voCache;
    c.set(id, item);
    let total = 0; for (const v of c.values()) total += v.buffer.length;
    while (c.size > VO_MAX_ITEMS || total > VO_MAX_BYTES) {
        const first = c.keys().next().value;
        total -= c.get(first).buffer.length;
        c.delete(first);
    }
}
// disk par bhi rakho (bot restart ke baad bhi .vv chale)
// FREE VOLUME FIX: pehle disk cache sirf count se kata tha (60 files, koi size limit nahi) —
// ek bara view-once video hi 10-20 MB ka hota hai, 60 files = 500 MB Free volume full.
// Ab: max 30 files, max 80 MB total, aur 6 ghante se purani file (findViewOnce waise bhi
// sirf 6 ghante peeche dhoondta hai). .vv, command ya naam mein koi change nahi.
const VO_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'vo-cache');
const VO_DISK_MAX_ITEMS = 30, VO_DISK_MAX_BYTES = 80 * 1024 * 1024, VO_DISK_MAX_AGE_MS = 6 * 60 * 60 * 1000;
function pruneVoCacheDisk() {
    try {
        if (!fs.existsSync(VO_DIR)) return 0;
        const now = Date.now();
        const files = fs.readdirSync(VO_DIR).filter(f => f.endsWith('.json')).map(f => {
            const base = f.replace('.json', '');
            let t = 0, size = 0;
            try { t = fs.statSync(path.join(VO_DIR, f)).mtimeMs; } catch (_) {}
            try { size = fs.statSync(path.join(VO_DIR, base + '.bin')).size; } catch (_) {}
            return { base, t, size };
        }).sort((a, b) => a.t - b.t);
        let total = files.reduce((s, x) => s + x.size, 0), freed = 0;
        // DISK AUDIT 2026-12-02 (R-1c): yateem .bin — crash .bin likhne ke baad, .json se pehle ho to
        // uska .json kabhi nahi banta; wo na count hota hai, na kabhi delete hota hai. Yahan saaf karo.
        try {
            for (const f of fs.readdirSync(VO_DIR)) {
                if (!f.endsWith('.bin')) continue;
                if (fs.existsSync(path.join(VO_DIR, f.replace(/\.bin$/, '.json')))) continue;
                try { freed += fs.statSync(path.join(VO_DIR, f)).size; } catch (_) {}
                try { fs.rmSync(path.join(VO_DIR, f)); } catch (_) {}
            }
        } catch (_) {}
        while (files.length) {
            const x = files[0];
            if (files.length <= VO_DISK_MAX_ITEMS && total <= VO_DISK_MAX_BYTES && now - x.t <= VO_DISK_MAX_AGE_MS) break;
            files.shift(); total -= x.size; freed += x.size;
            for (const e of ['.json', '.bin']) { try { fs.rmSync(path.join(VO_DIR, x.base + e)); } catch (_) {} }
        }
        return freed;
    } catch (_) { return 0; }
}
function voDiskPut(id, item) {
    try {
        fs.mkdirSync(VO_DIR, { recursive: true });
        const safe = String(id).replace(/[^A-Za-z0-9_-]/g, '');
        if (!safe) return;
        fs.writeFileSync(path.join(VO_DIR, safe + '.bin'), item.buffer);
        fs.writeFileSync(path.join(VO_DIR, safe + '.json'), JSON.stringify({ id: String(id), ts: item.ts || Date.now(), kind: item.kind, mimetype: item.mimetype, caption: item.caption, from: item.from, chat: item.chat, ptt: !!item.ptt, seconds: item.seconds || 0, waveform: item.waveform ? Array.from(item.waveform) : undefined }));
        pruneVoCacheDisk();
    } catch (_) {}
}
function voDiskGet(id) {
    try {
        const safe = String(id || '').replace(/[^A-Za-z0-9_-]/g, '');
        if (!safe) return null;
        const meta = JSON.parse(fs.readFileSync(path.join(VO_DIR, safe + '.json'), 'utf8'));
        return { ...meta, waveform: Array.isArray(meta.waveform) ? Uint8Array.from(meta.waveform) : undefined, buffer: fs.readFileSync(path.join(VO_DIR, safe + '.bin')) };
    } catch (_) { return null; }
}
const getViewOnce = (id) => global.__voCache.get(id) || voDiskGet(id) || null;

// v17: chat / sender ki pehchan (phone number aur LID dono ek jaisi dikhein) — .vv ab ID na milne par bhi isi se dhoondta hai
const numPart = (j) => String(j || '').split('@')[0].split(':')[0];
const sameChat = (a, b) => Boolean(a) && Boolean(b) && (a === b || numPart(a) === numPart(b));
// id se na mile to: usi chat ki sabse nayi view-once (agar sender pata ho to usi ki). maxAgeMs se purani nahi.
function findViewOnce({ id, chat, from, maxAgeMs = 6 * 60 * 60 * 1000 } = {}) {
    const byId = id ? getViewOnce(id) : null;
    if (byId && byId.buffer && byId.buffer.length) return { item: byId, how: 'id' };
    const now = Date.now();
    const pool = [];
    for (const [k, v] of global.__voCache) pool.push({ id: k, ...v });
    try {
        for (const f of fs.readdirSync(VO_DIR).filter(x => x.endsWith('.json'))) {
            const k = f.replace('.json', '');
            if (pool.some(x => String(x.id).replace(/[^A-Za-z0-9_-]/g, '') === k)) continue;
            try { const meta = JSON.parse(fs.readFileSync(path.join(VO_DIR, f), 'utf8')); pool.push({ ...meta, id: meta.id || k, ts: meta.ts || fs.statSync(path.join(VO_DIR, f)).mtimeMs, __disk: true }); } catch (_) {}
        }
    } catch (_) {}
    const fresh = pool.filter(x => now - (x.ts || 0) <= maxAgeMs && sameChat(x.chat, chat)).sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const pick = (from && fresh.find(x => numPart(x.from) === numPart(from))) || fresh[0];
    if (!pick) return { item: null, how: 'none', known: pool.length };
    const full = pick.__disk ? voDiskGet(pick.id) : global.__voCache.get(pick.id);
    return { item: full && full.buffer && full.buffer.length ? full : null, how: 'chat', pickedId: pick.id, known: pool.length };
}

// ───────── view-once jo aayi hi nahi (khaali lifafa) ─────────
// v18: WhatsApp (Nov 2026) view-once media web/linked device ko bhejta hi nahi — Baileys 7.0.0-rc14 ko
// sirf khaali lifafa milta hai: key.isViewOnce = true, koi `message` nahi (decode-wa-message.js:
// stanza mein `<unavailable type="view_once">` aaye to isViewOnce lagta hai, decrypt karne ko kuch
// nahi hota). `view_once_unavailable_fanout` wali shakal par to upsert aata hi nahi (messages-recv.js
// use ack karke chhod deta hai). Aisi view-once mein download karne ko kuch hota hi nahi — cache ka
// 0 rehna SAHI hai, bug nahi. Lekin uska nishan yahan rakh lo taake .vv seedha sach bata sake
// (warna "cache mein 0 item" dekh kar ghalat wajah milti thi: "bot ke online hone se pehle aaya tha").
// Sirf nishan (id/chat/sender) — koi media nahi, is liye ye cache ki cap mein nahi gina jata.
const VO_UNAVAIL_MAX = 50, VO_UNAVAIL_MAX_AGE_MS = 6 * 60 * 60 * 1000;
if (!global.__voUnavailable) global.__voUnavailable = new Map();
function noteViewOnceUnavailable(mek) {
    try {
        const key = mek && mek.key;
        if (!key || !key.id) return false;
        const m = global.__voUnavailable;
        m.set(String(key.id), { id: String(key.id), ts: Date.now(), chat: key.remoteJid || '', from: key.participant || key.remoteJid || '' });
        while (m.size > VO_UNAVAIL_MAX) m.delete(m.keys().next().value);
        return true;
    } catch (_) { return false; }
}
// id di ho to sirf exact id (chat-fallback nahi — warna kisi aur message par reply bhi ghalat pehchana jaye);
// sirf chat di ho (bina reply ke `.vv`) to usi chat ki sabse nayi withheld view-once
function findUnavailableViewOnce({ id, chat, maxAgeMs = VO_UNAVAIL_MAX_AGE_MS } = {}) {
    try {
        const now = Date.now();
        for (const [k, v] of global.__voUnavailable) if (now - (v.ts || 0) > maxAgeMs) global.__voUnavailable.delete(k);
        if (id) return global.__voUnavailable.get(String(id)) || null;
        if (chat) {
            let best = null;
            for (const v of global.__voUnavailable.values()) if (sameChat(v.chat, chat) && (!best || (v.ts || 0) > (best.ts || 0))) best = v;
            return best;
        }
    } catch (_) {}
    return null;
}

async function cacheViewOnce(mek, conn) {
    if (!mek) return;
    // KHAALI LIFAFA: WhatsApp ne is view-once ki media bheji hi nahi (key.isViewOnce, koi message nahi).
    // Download karne ko kuch nahi — pehle ye chup-chaap return hota tha, is liye cache 0 dikhta tha aur
    // wajah samajh nahi aati thi. Ab nishan + Logs mein saaf wajah.
    if (!mek.message) {
        if (mek.key && mek.key.isViewOnce) {
            noteViewOnceUnavailable(mek);
            vlog(`👁️ View-once aayi lekin WhatsApp ne media NAHI bheji (Nov 2026 se view-once sirf phone par khulti hai — web/linked device ko nahi milti), is liye save nahi ho sakti [msg ${mek.key && mek.key.id}]`, 'warning');
        }
        return;
    }
    const { msg, viewOnce } = unwrap(mek.message);
    const type = mediaTypeOf(msg);
    if (!type) return;
    const media = msg[type];
    if (!media) return;
    if (!(viewOnce || media.viewOnce === true)) return;
    // message aaya lekin mediaKey khaali (WhatsApp ne media nahi bheji) — download ka koi faida nahi, seedha nishan rakho taake .vv sach bataye
    try {
        if (isViewOnceUnavailable({ key: mek.key, message: { [type]: media } })) {
            noteViewOnceUnavailable(mek);
            vlog(`👁️ View-once aayi lekin mediaKey khaali hai — WhatsApp ne media NAHI bheji, sirf phone par khulegi [msg ${mek.key && mek.key.id}]`, 'warning');
            return;
        }
    } catch (_) {}
    const kind = type.replace('Message', '');
    // v16: pehle seedha download (2 koshish), phir re-upload request ke saath. Pehle error chup-chaap nigal liya jata tha.
    let buffer = null, lastErr = null;
    for (let i = 0; i < 2 && !(buffer && buffer.length); i++) {
        try { buffer = await dl(media, kind); } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 700)); }
    }
    if (!(buffer && buffer.length) && conn) {
        try { buffer = await downloadMediaMessage({ key: mek.key, message: { [type]: media } }, 'buffer', {}, { reuploadRequest: conn.updateMediaMessage, logger: console }); } catch (e) { lastErr = e; }
    }
    if (!(buffer && buffer.length)) { vlog(`👁️ View-once (${kind}) save NAHI hui: ${(lastErr && lastErr.message) || 'empty'} [msg ${mek.key && mek.key.id}]`, 'warning'); return; }
    vlog(`👁️ View-once ${kind} cache ho gayi (${Math.round(buffer.length / 1024)} KB) [msg ${mek.key && mek.key.id}]`, 'info');
    const item = { buffer, kind, mimetype: media.mimetype, caption: media.caption || '', from: mek.key.participant || mek.key.remoteJid, chat: mek.key.remoteJid,
        ptt: Boolean(media.ptt), seconds: Number(media.seconds || 0) || 0, waveform: media.waveform && media.waveform.length ? Uint8Array.from(media.waveform) : undefined };   // voice note ko voice hi rakho (ptt + lambai + lehrein)
    voPut(mek.key.id, item);
    voDiskPut(mek.key.id, item);
    return item;
}

// Ek cached view-once item kisi JID ko bhejo (image / video / audio-voice).
// Global .antivv (owner DM) aur per-user .antivv (har user ka apna DM) dono yahi use karte hain.
async function sendCachedViewOnce(conn, jid, item, cap) {
    if (item.kind === 'image') await conn.sendMessage(jid, { image: item.buffer, caption: cap, __noFooter: true });
    else if (item.kind === 'video') await conn.sendMessage(jid, { video: item.buffer, caption: cap, __noFooter: true });
    else { await conn.sendMessage(jid, { text: cap, __noFooter: true }); await conn.sendMessage(jid, { audio: item.buffer, mimetype: item.mimetype || 'audio/mp4', ptt: Boolean(item.ptt), ...(item.seconds ? { seconds: item.seconds } : {}), ...(item.waveform ? { waveform: item.waveform } : {}) }); }
}

// .antivv on (global)  -> har view-once aate hi owner ke DM mein khud aa jaye (default OFF)
// per-user .antivv on   -> jis user ne on kiya ho, uske APNE DM mein bhi (default OFF)
//   (owner ko ek hi copy milti hai — global aur per-user dono on hon to bhi)
async function autoForwardViewOnce(conn, mek, item) {
    try {
        if (!item) return;
        const who = String(item.from || '').split('@')[0].split(':')[0];
        const cap = require('./vvcaption').vvCaption({ kind: item.kind, bytes: item.buffer && item.buffer.length, from: who, caption: item.caption });   // v29: VIP caption
        const sentTo = new Set();
        if (settings.get(conn, 'antivv', false)) {
            const owner = settings.ownerJid(conn);
            await sendCachedViewOnce(conn, owner, item, cap);
            sentTo.add(owner);
        }
        // per-user: har us user ko jisne .antivv on kiya ho — uske apne DM (IB) mein
        let users = [];
        try { users = userAntivv.list(); } catch (_) {}
        for (const digits of users) {
            const jid = String(digits || '').replace(/\D/g, '') + '@s.whatsapp.net';
            if (!digits || sentTo.has(jid)) continue;
            try { await sendCachedViewOnce(conn, jid, item, cap); sentTo.add(jid); }
            catch (e) { console.warn('[ANTIVV] user forward failed:', digits, e && e.message); }
        }
    } catch (e) { console.warn('[ANTIVV] failed:', e && e.message); }
}

// ───────── bot ke apne react ki pehchan (id se) ─────────
// Bot khud bhi react karta hai (cmd.react, status auto-like, auto-react ...). Aap ke phone ke react ko bot ke react se
// alag pehchanne ke liye har bot-react ko pehle se ek messageId de dete hain. (Purana tareeqa "180 second ke andar ka react
// bot ka hai" tha — usse aap ka apna react bhi ignore ho jata tha, isliye status save nahi hota tha.)
if (!global.__botReactIds) global.__botReactIds = new Set();
const isBotReactId = (id) => Boolean(id) && global.__botReactIds.has(id);
function newReactId() {
    let id;
    try { id = require('@whiskeysockets/baileys').generateMessageID(); } catch (_) {}
    if (!id) id = '3EB0' + require('crypto').randomBytes(8).toString('hex').toUpperCase();
    return id;
}
function trackBotReacts(conn) {
    if (conn.__reactTracked || typeof conn.sendMessage !== 'function') return;
    conn.__reactTracked = true;
    const orig = conn.sendMessage.bind(conn);
    conn.sendMessage = async (jid, content, options) => {
        try {
            if (content && typeof content === 'object' && content.react) {
                const id = (options && options.messageId) || newReactId();
                options = { ...(options || {}), messageId: id };
                global.__botReactIds.add(id);
                if (global.__botReactIds.size > 4000) global.__botReactIds.delete(global.__botReactIds.values().next().value);
            }
            // v15: bot jo bhi voice note (ptt) bheje, uske saath seconds + waveform khud laga do — bina inke WhatsApp voice ko
            // adhoora samajhta hai (forward / replay / bajna kabhi kabhi nahi chalta). Sab commands ke liye ek hi jagah.
            if (content && typeof content === 'object' && content.ptt && content.audio && Buffer.isBuffer(content.audio) && !content.waveform) {
                const meta = await require('./chforward').voiceMeta(content.audio);
                if (meta && (meta.seconds || meta.waveform)) content = { ...content, ...(meta.seconds && !content.seconds ? { seconds: meta.seconds } : {}), ...(meta.waveform ? { waveform: meta.waveform } : {}) };
            }
        } catch (_) {}
        const sent = await orig(jid, content, options);
        // Panel Media Fix v1: bot ke bheje hue media ka asal message yaad rakho —
        // user usi video par reply karke .as/.mp3 chalaye aur quotedMessage mein
        // url/directPath adhoora aaye to lib/quoted-media yahin se uthata hai.
        try { require('./quoted-media').rememberSentMessage(sent); } catch (_) {}
        return sent;
    };
}

// ── LID pehchan (status save) ──────────────────────────────────────────
// Baileys 7 / LID era mein status stanzas ka participant LID hota hai, aur
// Baileys ka broadcast decode `fromMe` sirf PN (creds.me.id) se milata hai —
// LID check nahi karta (decode-wa-message.js: broadcast branch). Is liye
// AAP ka apna status aur AAP ka apna react bhi `fromMe=false` aata hai aur
// participant sirf LID hota hai. Usi stanza mein PN bhi hota hai:
// LID-addressed stanza par `remoteJidAlt` (participant_pn) = PN, is liye
// pehchan ke liye participant + remoteJidAlt/participantAlt + conn.user.lid
// teenon dekho — sirf participant dekhna hi status save todta tha.
const digitsOf = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const serverOf = (j) => String(j || '').split('@')[1] || '';
const altJidOf = (key) => (key && (key.remoteJidAlt || key.participantAlt)) || '';
const altNumOf = (key) => digitsOf(altJidOf(key));
const myNums = (conn) => ({
    me: settings.keyOf(conn),
    lid: digitsOf(conn && conn.user && conn.user.lid),
});
const isMyNum = (conn, n) => {
    if (!n) return false;
    const { me, lid } = myNums(conn);
    return n === me || (Boolean(lid) && n === lid);
};
// dikhane ke liye number: participant LID ho to PN (alt) dikhao, warna participant
const displayNum = (key) => {
    if (!key) return '';
    const pNum = digitsOf(key.participant), pSrv = serverOf(key.participant);
    const aNum = altNumOf(key), aSrv = serverOf(altJidOf(key));
    if (pSrv === 'lid' && aSrv === 's.whatsapp.net' && aNum) return aNum;
    return pNum || aNum || '';
};
// ye status/message key AAP ki apni hai? (apna status / apna react)
const statusIsMine = (conn, key) => {
    if (!key) return false;
    if (key.fromMe) return true;
    return isMyNum(conn, digitsOf(key.participant)) || isMyNum(conn, altNumOf(key));
};

// target status ka PN author (agar pata ho): LID-addressed stanza par alt (remoteJidAlt)
// PN hota hai, PN-addressed par participant khud PN. LID author ambiguous hai
// (apna LID bhi LID hi dikhta hai) — usay '' do, taake purana fallback barkarar rahe.
const targetAuthorPn = (key) => {
    if (!key) return '';
    const a = altJidOf(key);
    if (serverOf(a) === 's.whatsapp.net') return digitsOf(a);
    if (serverOf(key.participant) === 's.whatsapp.net') return digitsOf(key.participant);
    return '';
};
// target status yaqeenan kisi AUR ka hai? (PN author jo main nahi)
const targetIsOther = (conn, key) => {
    const pn = targetAuthorPn(key);
    return Boolean(pn) && !isMyNum(conn, pn);
};
// reactor pehchana nahi gaya, lekin LID hai (PN hota to yaqeenan koi aur hota) aur
// target yaqeenan kisi aur ka status hai — aisi reaction bot tak sirf AAP ke phone
// se (peer copy) aa sakti hai; kisi teesre ki reaction kisi aur ke status par bot
// tak aati hi nahi. Is liye ise AAP ka react mano (pure-LID, na alt na conn.user.lid).
const reactorUnknownLid = (conn, rKey, targetKey) =>
    Boolean(rKey) && !rKey.fromMe && !reactorIsMe(conn, rKey) &&
    serverOf(rKey.participant) === 'lid' && targetIsOther(conn, targetKey);

// reactor "main hi hoon" hai ya nahi (phone number ya LID dono se, alt JID se bhi)
function reactorIsMe(conn, key) {
    if (!key) return false;
    if (key.fromMe) return true;
    return isMyNum(conn, digitsOf(key.participant)) || isMyNum(conn, altNumOf(key));
}

// ───────── 3) status cache + save on react ─────────
if (!global.__ownStatuses) global.__ownStatuses = new Map();   // "<bot>|<statusId>" -> message
const saved = new Set();

const statusEnabled = (conn) => settings.get(conn, 'statussave', true) !== false;   // default ON

// Dusron ke status bhi yaad rakho (sirf message-info, media nahi) — taake jab AAP kisi status par react/like karo
// to wo status aap ke inbox mein save ho jaye.
if (!global.__allStatuses) global.__allStatuses = new Map();
if (!global.__botStatusReacts) global.__botStatusReacts = new Map();   // bot ke apne auto-like (inhe save nahi karna)
function cacheAnyStatus(conn, mek) { saver.cache(conn, mek); }   // v31: 1500 status / 26h / disk par bhi (statussaver.js)

async function handleOwnReactToStatus(conn, mek) {
    // FIX (F): reaction lapeta hua (ephemeralMessage) bhi aa sakta hai — Baileys khud
    // process-message mein normalize karta hai, lekin upsert wala message lapeta hi
    // rehta hai; baghair unwrap ke `reactionMessage` nazar hi nahi aata tha.
    const { msg: content } = unwrap(mek && mek.message ? mek.message : {});
    const rm = content && content.reactionMessage;
    if (!rm || !rm.key || rm.key.remoteJid !== 'status@broadcast' || !rm.text) return;
    if (rm.key.fromMe || statusIsMine(conn, rm.key)) return;                     // apne hi status par react — save nahi
    if (!statusEnabled(conn)) return;
    const me = settings.keyOf(conn);
    // FIX (F): reactor pehchana nahi gaya (pure-LID, na alt na conn.user.lid) to pehle
    // ye "dusre ka react" samajh kar handleStatusReact mein ghalat "aap ke status par
    // react" DM bhej deta tha — ab target yaqeenan kisi aur ka ho to ise AAP ka react mano.
    if (!(mek.key && (mek.key.fromMe || reactorIsMe(conn, mek.key))) && !reactorUnknownLid(conn, mek.key, rm.key)) return;   // sirf AAP ka react (LID par fromMe=false bhi hota hai — participant LID, alt PN)
    if (isBotReactId(mek.key.id)) return;                // ye bot ka apna auto-like tha, aap ka nahi (id se pehchana)
    // v31: react + emoji-reply + save-word — ek status ek hi baar save (teeno raste ek dedupe key share karte hain)
    const dedupe = 'own|' + me + '|' + rm.key.id;
    if (saved.has(dedupe)) return;
    saved.add(dedupe);
    if (saved.size > 500) saved.delete(saved.values().next().value);
    const owner = settings.ownerJid(conn);
    const status = await saver.lookup(conn, rm.key.id);
    const who = displayNum(rm.key);
    if (status) {
        await saver.saveToOwner(conn, status, { who, name: status.pushName, via: 'react', emoji: rm.text });
    } else {
        // cache / store mein nahi — saaf wajah batao (bot ke online hone se pehle ka status)
        try { await conn.sendMessage(owner, { text: `╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 〕─╮\n┃ 👤 ${who ? '+' + who : 'status'}\n┃ ${rm.text} react kiya\n╰──────────────╯\n⚠️ Ye status bot ne dekha nahi tha (bot ke online hone se pehle ka ya auto-view band tha), isliye save nahi ho saka.\n\n💡 Aise status par *reply* karke \`save\` likho — wo chalta hai.` }); } catch (_) {}
    }
}

// v31: owner ne kisi ke status par EMOJI se reply kiya (quick-reply emoji) → wahi save. Reply ke saath status ka content
// khud aata hai, is liye cache mein na ho tab bhi chalta hai.
async function handleOwnReplyToStatus(conn, mek) {
    try {
        if (!mek || !mek.key || !mek.message || !statusEnabled(conn)) return;
        const key = mek.key;
        if (key.remoteJid === 'status@broadcast') return;                       // ye reaction/status khud hai, reply nahi
        if (!(key.fromMe || reactorIsMe(conn, key))) return;                     // sirf AAP ka reply
        const { msg } = unwrap(mek.message);
        const text = String(msg.conversation || (msg.extendedTextMessage && msg.extendedTextMessage.text) || '').trim();
        if (!text || text.length > 16 || /[\p{L}\p{N}]/u.test(text)) return;     // sirf emoji (koi lafz nahi)
        const ci = (msg.extendedTextMessage && msg.extendedTextMessage.contextInfo) || msg.contextInfo || null;
        if (!ci || ci.remoteJid !== 'status@broadcast' || !ci.stanzaId) return;  // status ka reply hona chahiye
        const author = String(ci.participant || '');
        if (isMyNum(conn, digitsOf(author))) return;                             // apne hi status par reply — save nahi
        const me = settings.keyOf(conn);
        const dedupe = 'own|' + me + '|' + ci.stanzaId;
        if (saved.has(dedupe)) return;
        saved.add(dedupe);
        if (saved.size > 500) saved.delete(saved.values().next().value);
        const cached = await saver.lookup(conn, ci.stanzaId);
        const status = cached || saver.statusFromReply(mek, ci);
        if (!status) return;
        const who = digitsOf(author) || displayNum({ participant: author });
        await saver.saveToOwner(conn, status, { who, name: (cached && cached.pushName) || '', via: 'reply', emoji: text });
    } catch (e) { console.warn('[STATUSSAVE] reply-hook failed:', e && e.message); }
}

function cacheOwnStatus(conn, mek) {
    const key = mek.key || {};
    if (key.remoteJid !== 'status@broadcast' || !mek.message) return;
    // LID FIX: apna status LID participant + fromMe=false aata hai — sirf
    // fromMe/PN dekhne se apna status kabhi cache nahi hota tha, is liye kisi
    // ke react par "bot ne dekha nahi tha" aata tha aur media save nahi hoti thi.
    if (!statusIsMine(conn, key)) return;
    const me = settings.keyOf(conn);
    const c = global.__ownStatuses;
    c.set(me + '|' + key.id, mek);
    if (c.size > 60) c.delete(c.keys().next().value);
}

async function sendSavedStatus(conn, owner, status, caption) { return saver.send(conn, owner, status, caption); }   // v31: statussaver (reupload fallback + sticker/doc)

async function handleStatusReact(conn, mek) {
    // FIX (F): lapeta hua reaction (ephemeralMessage) — seedha `reactionMessage`
    // dhoondne se nazar nahi aata tha (dekho handleOwnReactToStatus).
    const { msg: content } = unwrap(mek && mek.message ? mek.message : {});
    const rm = content && content.reactionMessage;
    if (!rm || !rm.key || rm.key.remoteJid !== 'status@broadcast' || !rm.text) return;   // khali text = react hata diya
    if (!statusEnabled(conn)) return;
    if (mek.key.fromMe) return;
    if (reactorIsMe(conn, mek.key)) return;   // LID FIX: apna react fromMe=false aata hai — pehle ye "dusre ka react"
                                               // samajh kar ghalat "aap ke status par react" text bhej deta tha (aur media save nahi hoti thi);
                                               // apna react handleOwnReactToStatus sambhalega
    // FIX (F): target yaqeenan kisi AUR ka status ho to ye AAP ka react hai (peer copy),
    // "aap ke status par react" nahi — handleOwnReactToStatus ka kaam hai. (LID author
    // ambiguous hai, is liye sirf PN author par roko — warna purana fallback chhoot jaye.)
    if (targetIsOther(conn, rm.key)) return;
    const me = settings.keyOf(conn);
    const reactor = String(mek.key.participant || altJidOf(mek.key) || mek.key.remoteJid || '');
    const reactorNum = displayNum(mek.key) || reactor.split('@')[0].split(':')[0];
    if (!reactorNum || reactorNum === 'status') return;
    const dedupe = me + '|' + rm.key.id + '|' + reactorNum;   // (event wala path bhi yehi key use karta hai — ek react = ek hi save)
    if (saved.has(dedupe)) return;
    saved.add(dedupe);
    if (saved.size > 500) saved.delete(saved.values().next().value);

    const owner = settings.ownerJid(conn);
    const status = global.__ownStatuses.get(me + '|' + rm.key.id);
    const head = status
        ? saver.card({ status, who: reactorNum, via: 'theirs', emoji: rm.text })
        : `╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄𝐃 〕─╮\n┃ 👤 +${reactorNum} ${rm.text} ne aap ke status par react kiya\n╰──────────────────╯`;
    try {
        if (status) await sendSavedStatus(conn, owner, status, head);
        else await conn.sendMessage(owner, { text: head + '\n\n⚠️ Ye status bot ne dekha nahi tha (bot online hone se pehle ka), isliye save nahi ho saka.', ...(reactor ? { mentions: [reactor] } : {}) });
    } catch (e) {
        console.warn('[STATUSSAVE] failed:', e && e.message);
        try { await conn.sendMessage(owner, { text: head + '\n\n⚠️ Save karte waqt error aaya: ' + (e && e.message) }); } catch (_) {}
    }
}

// ───────── 4) owner ki apni voice note: voice-change (.vc...) + .bgmusicvoice ek hi pipeline mein ─────────
// Pehle (agar on ho) voice ko girl/man/robot/... mein badalta hai, phir (agar on ho) usi par
// background music mix karta hai, aur sirf ek baar final voice note bhejta hai.
const bgmBusy = new Set();
// Channel (newsletter) ki media encrypted nahi hoti — mediaKey nahi hoti, seedha CDN se uthani padti hai
async function dlNewsletterMedia(media) {
    const axios = require('axios');
    const url = media.url && /^https?:/.test(media.url) ? media.url : (media.directPath ? 'https://mmg.whatsapp.net' + media.directPath : null);
    if (!url) throw new Error('channel media ka link nahi mila');
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, headers: { 'User-Agent': 'Mozilla/5.0' } });
    return Buffer.from(r.data);
}

async function handleBgMusic(conn, mek) {
    if (!mek || !mek.key || !mek.key.fromMe || !mek.message) return;
    try { if (require('./skipvoice').has(mek.key.id)) return; } catch (_) {}   // v13: bot ke apne command ki voice (.me etc) ko na chhuo
    const vcOn = vc.isActive(conn);
    const kOn = kbgm.isActive(conn);                  // v8: Kashmir bgmusic (.kbgmusic1..4)
    const bgmOn = !kOn && bgm.isActive(conn);
    if (!vcOn && !bgmOn && !kOn) return;
    const { msg } = unwrap(mek.message);
    const a = msg.audioMessage;
    if (!a || !a.ptt) return;                         // sirf voice note (record kiya hua)
    if (bgmBusy.has(mek.key.id)) return;
    bgmBusy.add(mek.key.id);
    if (bgmBusy.size > 200) bgmBusy.delete(bgmBusy.values().next().value);
    const chat = mek.key.remoteJid;
    const isChannel = String(chat).endsWith('@newsletter');
    try {
        let input;
        if (isChannel) {
            // CHANNEL: voice change + bgmusic ab channel mein bhi chalte hain
            try { input = await dl(a, 'audio'); } catch (_) { input = await dlNewsletterMedia(a); }
        } else input = await dl(a, 'audio');
        if (vcOn) input = await vc.applyPreset(input, vc.activePreset(conn));
        if (kOn) input = await kbgm.mix(input, kbgm.status(conn).track);
        else if (bgmOn) input = await bgm.mixVoiceWithMusic(input, { track: bgm.status(conn).track, customFile: bgm.status(conn).custom });
        const wasVcArmedOnce = vcOn && !vc.status(conn).always;
        const wasBgmArmedOnce = bgmOn && !bgm.status(conn).always;
        const wasKArmedOnce = kOn && !kbgm.status(conn).always;
        let vmeta = {};
        try { vmeta = await require('./chforward').voiceMeta(input); } catch (_) {}   // seconds + waveform: voice forward / replay theek chale
        // FIX: is send ki id pehle se skipvoice mein register karo — warna bot ki apni bheji hui (converted)
        // voice note upsert mein wapas aakar dobara process hoti thi: har baar pitch dobara lagta (girl 1.30
        // baar-baar = chipmunk), purani delete hoti, nayi bhejti — .vc... on par kabhi na khatam hone wala
        // silsila. Reply-to-voice (.vcgirl) aur .me pehle se newId() use karte hain; sirf ye send reh gaya tha.
        await conn.sendMessage(chat, { audio: input, mimetype: 'audio/ogg; codecs=opus', ptt: true, ...(vmeta.seconds ? { seconds: vmeta.seconds } : {}), ...(vmeta.waveform ? { waveform: vmeta.waveform } : {}) }, { messageId: require('./skipvoice').newId() });
        try { await conn.sendMessage(chat, { delete: mek.key }); }   // asli (bina badlaw wali) voice hata do
        catch (_) {
            if (isChannel) { try { await conn.sendMessage(settings.ownerJid(conn), { text: '⚠️ Channel mein nayi (music/voice wali) voice chali gayi, lekin purani asli voice delete nahi ho saki — usay channel se khud delete kar dein.' }); } catch (_) {} }
        }
        if (wasVcArmedOnce) vc.disarm(conn);
        if (wasBgmArmedOnce) bgm.disarm(conn);
        if (wasKArmedOnce) kbgm.disarm(conn);
    } catch (e) {
        console.warn('[VOICE-PIPELINE] failed:', e && e.message);
        try { await conn.sendMessage(settings.ownerJid(conn), { text: '⚠️ Voice note process karte waqt error aaya: ' + (e && e.message) }); } catch (_) {}
    }
}

// `messages.reaction` event shape (baileys): [{ key: <original msg key>, reaction: { text, key, senderTimestampMs } }]
// key.remoteJid === 'status@broadcast' => ye kisi status par react/like hai.
async function handleStatusReactionEvent(conn, item) {
    try {
        const { key, reaction } = item || {};
        if (!key || key.remoteJid !== 'status@broadcast' || !reaction) return;
        if (!statusEnabled(conn)) return;
        const me = settings.keyOf(conn);
        if (!reaction.text) return;   // reaction hata di gayi
        // FIX (F): reactor pehchana nahi gaya (pure-LID) aur target yaqeenan kisi aur ka
        // status hai to ye AAP ka react hai — handleStatusReact wali ghalti (ghalat
        // "aap ke status par react" DM) yahan bhi hoti thi.
        if (reactorIsMe(conn, reaction.key) || reactorUnknownLid(conn, reaction.key, key)) {
            // AAP ne kisi (dusre) ke status par react/like kiya -> wo status save
            if (key.fromMe || statusIsMine(conn, key)) return;      // apne hi status par apna react (LID par fromMe=false bhi hota hai)
            if (isBotReactId(reaction.key && reaction.key.id)) return; // bot ka auto-like
            return handleOwnReactToStatus(conn, { key: { fromMe: true, id: (reaction.key && reaction.key.id) || ('ev-' + key.id) }, message: { reactionMessage: { key, text: reaction.text } } });
        }
        // FIX (F): target yaqeenan kisi AUR ka status ho to ye AAP ka react hai, "aap ke
        // status par react" nahi — upar wali branch ka kaam hai (yahan sirf tab aao jab
        // reactor pehchana gaya koi aur ho ya target ambiguous ho, taake purana fallback rahe).
        if (targetIsOther(conn, key)) return;
        // LID FIX: reactor participant LID ho to PN remoteJidAlt mein hota hai — pehle
        // participant na milne par remoteJid ('status@broadcast') uthata tha aur chup-chaap return ho jata tha.
        const rKey = reaction.key || {};
        const reactor = String(rKey.participant || altJidOf(rKey) || '');
        const reactorNum = displayNum(rKey);   // reactor ki pehchan bilkul na ho to drop — status author ko reactor batana ghalat hoga
        if (!reactorNum || reactorNum === 'status') return;
        const dedupe = me + '|' + key.id + '|' + reactorNum;
        if (saved.has(dedupe)) return;
        saved.add(dedupe);
        if (saved.size > 500) saved.delete(saved.values().next().value);

        const owner = settings.ownerJid(conn);
        const status = global.__ownStatuses.get(me + '|' + key.id);
        const head = status
            ? saver.card({ status, who: reactorNum, via: 'theirs', emoji: reaction.text })
            : `╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄𝐃 〕─╮\n┃ 👤 +${reactorNum} ${reaction.text} ne aap ke status par react/like kiya\n╰──────────────────╯`;
        if (status) await sendSavedStatus(conn, owner, status, head);
        else await conn.sendMessage(owner, { text: head + '\n\n⚠️ Ye status bot ne dekha nahi tha (bot online hone se pehle ka), isliye save nahi ho saka.', ...(reactor ? { mentions: [reactor] } : {}) });
    } catch (e) { console.warn('[STATUSSAVE] reaction-event failed:', e && e.message); }
}

// ───────── view-once par owner ka react -> vv plugin DM mein save kare ─────────
function vvReaction(conn, targetKey, reactorKey, text) {
    try {
        if (!text || !targetKey || !targetKey.id || typeof global.__vvOnReaction !== 'function') return;
        if (targetKey.remoteJid === 'status@broadcast') return;
        if (!reactorIsMe(conn, reactorKey)) return;                 // sirf aap ka react
        if (isBotReactId(reactorKey && reactorKey.id)) return;      // bot ka apna react nahi
        global.__vvOnReaction(conn, targetKey.id).catch(() => {});
    } catch (_) {}
}

function attach(conn, store) {
    // FREE VOLUME FIX: connect hote hi purani view-once cache saaf kar do (6h+ / 80 MB se zyada).
    try { const freed = pruneVoCacheDisk(); if (freed > 0) vlog(`🧹 vo-cache saaf: ${Math.round(freed / 1024 / 1024 * 10) / 10} MB khali`, 'info'); } catch (_) {}
    trackBotReacts(conn);
    conn.ev.on('messages.upsert', async ({ messages, type }) => {
        // v16: PEHLE saare messages ki copy (koi await aane se pehle). Ek batch mein kai message hon to main.js ka handler
        // baad wale messages ka view-once wrapper hata deta tha (mek.message = unwrap) aur hamari baari aane tak nishan gayab.
        const snaps = new Map();
        for (const mek of messages || []) { try { snaps.set(mek, { key: mek.key, message: mek.message }); } catch (_) {} }
        for (const mek of messages || []) {
            try {
                const snap = snaps.get(mek) || { key: mek.key, message: mek.message };
                cacheViewOnce(snap, conn).then(it => autoForwardViewOnce(conn, mek, it)).catch(e => vlog(`👁️ View-once cache error: ${e && e.message}`, 'warning'));
                cacheAnyStatus(conn, mek);
                cacheOwnStatus(conn, mek);
                await handleStatusReact(conn, mek);
                await handleOwnReactToStatus(conn, mek);
                await handleOwnReplyToStatus(conn, mek);   // v31: emoji reply bhi save
                if (mek.message) { const rc = unwrap(mek.message).msg; if (rc && rc.reactionMessage) vvReaction(conn, rc.reactionMessage.key, mek.key, rc.reactionMessage.text); }
                await handleRevokeUpsert(conn, mek, store);
                handleBgMusic(conn, snap).catch(() => {});
                chauto.handlePost(conn, mek, type).catch(() => {});   // channel ki nayi post par auto-react (type: notify=live, append=history)
                require('./gcauto').handle(conn, mek).catch(() => {});   // v9: group ke naye message par auto-react (panel / .gcreact)
            } catch (e) { console.warn('[EXTRAS] hook error:', e && e.message); }
        }
    });
    // v8: connect hote hi auto-react wale channels follow + live-updates subscribe
    conn.ev.on('connection.update', (u) => { if (u && u.connection === 'open') setTimeout(() => chauto.ensureOne(conn).catch(() => {}), 8000); });
    // Status "like" (quick double-tap) aksar sirf is event se aata hai, upsert se nahi
    conn.ev.on('messages.reaction', async (reactions) => {
        for (const item of reactions || []) {
            try { await handleStatusReactionEvent(conn, item); } catch (e) { console.warn('[EXTRAS] reaction hook error:', e && e.message); }
            try { if (item && item.reaction) vvReaction(conn, item.key, item.reaction.key, item.reaction.text); } catch (_) {}
        }
    });
}

module.exports = { attach, getViewOnce, findViewOnce, findUnavailableViewOnce, unwrap, statusEnabled, pruneVoCacheDisk };
