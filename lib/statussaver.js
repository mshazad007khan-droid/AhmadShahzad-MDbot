// lib/statussaver.js — v31 STATUS SAVE (.statussave on)
//   Jab owner kisi ka status LIKE (react) kare, ya EMOJI se REPLY kare, ya "save" likhe →
//   wo status owner ke apne inbox mein chhoti smart card ke saath save.
//   • Status cache: 1500 status / 26 ghante + disk par bhi (restart / redeploy ke baad bhi save chalta hai)
//   • Card: kis ka status, kya hai (photo/video/audio/text, size, duration), kab laga, kis wajah se save hua, caption
//   • Media link expire ho to WhatsApp se dobara mangwa kar (reupload request) download hoti hai
const path = require('path');
const settingsStore = require('./settings-store');
const settings = require('./botsettings');
const config = require('../config');
const {
    downloadContentFromMessage, downloadMediaMessage, getContentType, BufferJSON
} = require('@whiskeysockets/baileys');

const TTL_MS = 26 * 3600 * 1000;
const CAP = 1500;           // memory mein
const DISK_CAP = 500;       // disk par (slim)
const DL_MAX_BYTES = 100 * 1024 * 1024;

if (!global.__allStatuses) global.__allStatuses = new Map();   // "<bot>|<statusId>" -> mek (purani key shape wahi)

// ───────── helpers ─────────
function unwrap(message) {
    let m = message;
    for (let i = 0; i < 6 && m; i++) {
        let inner = null;
        for (const k of ['viewOnceMessageV2', 'viewOnceMessageV2Extension', 'viewOnceMessage', 'ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage']) {
            if (m[k] && m[k].message) { inner = m[k].message; break; }
        }
        if (!inner) break;
        m = inner;
    }
    return m || {};
}
const tsOf = (mek) => {
    const t = mek && mek.messageTimestamp;
    if (t == null) return 0;
    if (typeof t === 'number') return t;
    if (typeof t.toNumber === 'function') return t.toNumber();
    if (typeof t === 'object' && t.low != null) return Number(t.low) || 0;
    return Number(t) || 0;
};
const numPart = (j) => String(j || '').split('@')[0].split(':')[0];
const MEDIA_RE = /^(image|video|audio|sticker|document)Message$/;

// ───────── cache (memory + disk) ─────────
const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const fileOf = (me) => path.join(DIR, `status-cache-${me}.json`);
const loadedFor = new Set();
try { require('./mongo-state').onSync(() => { loadedFor.clear(); }); } catch (_) {}   // Mongo State v1
const dirty = new Map();   // me -> timer

const STRIP = new Set(['jpegThumbnail', 'streamingSidecar', 'scansSidecar', 'scanLengths', 'midQualityFileSha256', 'thumbnailSha256', 'thumbnailEncSha256', 'thumbnailDirectPath', 'thumbnailHeight', 'thumbnailWidth']);
function strip(o, d) {
    if (!o || typeof o !== 'object' || d > 7) return;
    for (const k of Object.keys(o)) { if (STRIP.has(k)) delete o[k]; else strip(o[k], d + 1); }
}
function slim(mek) {
    const j = JSON.parse(JSON.stringify({ key: mek.key, message: mek.message, messageTimestamp: tsOf(mek), pushName: mek.pushName || '' }, BufferJSON.replacer));
    strip(j.message, 0);
    return j;
}

function loadDisk(me) {
    if (loadedFor.has(me)) return;
    loadedFor.add(me);
    try {
        const raw = settingsStore.loadJson(fileOf(me), []);
        const arr = Array.isArray(raw) ? raw : [];
        const now = Date.now();
        for (const it of arr) {
            try {
                const mek = JSON.parse(JSON.stringify(it), BufferJSON.reviver);
                if (!mek || !mek.key || !mek.key.id || !mek.message) continue;
                if (tsOf(mek) && now - tsOf(mek) * 1000 > TTL_MS) continue;
                const k = me + '|' + mek.key.id;
                if (!global.__allStatuses.has(k)) global.__allStatuses.set(k, mek);
            } catch (_) {}
        }
    } catch (_) {}
}

function schedulePersist(me) {
    if (dirty.has(me)) return;
    const t = setTimeout(() => {
        dirty.delete(me);
        try {
            const now = Date.now();
            const list = [];
            for (const [k, mek] of global.__allStatuses) {
                if (!k.startsWith(me + '|')) continue;
                const ts = tsOf(mek);
                if (ts && now - ts * 1000 > TTL_MS) continue;
                list.push(mek);
            }
            const out = list.slice(-DISK_CAP).map(slim);
            const r = settingsStore.saveJson(fileOf(me), out);
            if (r && !r.ok) console.warn('[STATUSSAVE] cache disk save fail:', r.code || r.message);
        } catch (e) { console.warn('[STATUSSAVE] persist error:', e && e.message); }
    }, 45000);
    if (t.unref) t.unref();
    dirty.set(me, t);
}

function cache(conn, mek) {
    try {
        const key = (mek && mek.key) || {};
        if (key.remoteJid !== 'status@broadcast' || !mek.message || !key.id) return;
        const content = unwrap(mek.message);
        if (content.reactionMessage || content.protocolMessage) return;
        const me = settings.keyOf(conn);
        loadDisk(me);
        const c = global.__allStatuses;
        const k = me + '|' + key.id;
        c.delete(k); c.set(k, mek);
        if (c.size > CAP) c.delete(c.keys().next().value);
        schedulePersist(me);
    } catch (_) {}
}

// cache -> store (ahmadStore) -> null
async function lookup(conn, statusId) {
    const me = settings.keyOf(conn);
    loadDisk(me);
    const hit = global.__allStatuses.get(me + '|' + statusId);
    if (hit) return hit;
    try {
        if (conn.ahmadStore && typeof conn.ahmadStore.loadMessage === 'function') {
            const m = await conn.ahmadStore.loadMessage('status@broadcast', statusId);
            if (m && m.message) return m;
        }
    } catch (_) {}
    return null;
}

// ───────── smart card ─────────
const fmtSize = (n) => !n ? '' : (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const fmtDur = (s) => { s = Math.round(Number(s) || 0); if (!s) return ''; return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function ago(ts) {
    if (!ts) return '';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    if (d < 90) return 'abhi abhi';
    if (d < 3600) return Math.round(d / 60) + ' min pehle';
    if (d < 86400) return Math.round(d / 3600) + ' ghante pehle';
    return '1 din pehle';
}
function describe(status) {
    const msg = unwrap(status && status.message);
    const type = getContentType(msg) || Object.keys(msg)[0];
    const m = msg[type] || {};
    const kind = { imageMessage: ['🖼️', 'Photo'], videoMessage: ['🎬', 'Video'], audioMessage: [m.ptt ? '🎙️' : '🎵', m.ptt ? 'Voice' : 'Audio'], stickerMessage: ['🏷️', 'Sticker'], documentMessage: ['📄', 'File'] }[type] || ['📝', 'Text'];
    const caption = String(m.caption || (type === 'extendedTextMessage' ? m.text : '') || msg.conversation || '').replace(/\s+/g, ' ').trim();
    const bits = [kind[1], fmtDur(m.seconds), fmtSize(Number(m.fileLength) || 0)].filter(Boolean);
    return { type, icon: kind[0], label: bits.join(' · '), caption, ts: tsOf(status) };
}
const ico = (c) => c || '💾';

// info: { status, who (number), name, via: 'react'|'reply'|'cmd'|'theirs', emoji }
function card(info) {
    const d = describe(info.status);
    const name = (info.name && info.name !== 'User' ? info.name : '') || '';
    const who = info.who ? '+' + info.who : '';
    const person = [name, who].filter(Boolean).join(' · ') || 'Status';
    const viaLine = {
        react: `${ico(info.emoji)} Aap ne react kiya — auto save`,
        reply: `${ico(info.emoji)} Aap ne reply kiya — auto save`,
        cmd: '✍️ save command se',
        theirs: `${ico(info.emoji)} ne aap ke status par react kiya`
    }[info.via || 'react'];
    const when = ago(d.ts);
    const lines = [
        `╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄𝐃 〕─╮`,
        `┃ 👤 ${info.via === 'theirs' ? `${who || person} ${viaLine}` : person}`,
        `┃ ${d.icon} ${d.label}${when ? ' · ⏰ ' + when : ''}`,
        ...(info.via === 'theirs' ? [] : [`┃ ${viaLine}`]),
        `╰──────────────────╯`
    ];
    if (d.caption) lines.push(`💬 “${d.caption.length > 140 ? d.caption.slice(0, 139) + '…' : d.caption}”`);
    if (config.BOT_FOOTER) lines.push(`> ${config.BOT_FOOTER}`);
    return lines.join('\n');
}

// ───────── download + send ─────────
async function dl(media, kind) {
    const stream = await downloadContentFromMessage(media, kind);
    const chunks = []; let got = 0;
    for await (const c of stream) {
        got += c.length;
        if (got > DL_MAX_BYTES) { try { stream.destroy(); } catch (_) {} throw new Error('TOO_BIG'); }
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}
async function getBuffer(conn, status, type, media) {
    const kind = type.replace('Message', '');
    const errs = [];
    try { const b = await dl(media, kind); if (b && b.length) return b; } catch (e) { errs.push(e.message); }
    // link expire / media-key purani — WhatsApp se dobara mangwao
    try {
        const b = await downloadMediaMessage({ key: status.key, message: status.message }, 'buffer', {}, { reuploadRequest: conn.updateMediaMessage, logger: console });
        if (b && b.length) return b;
    } catch (e) { errs.push(e.message); }
    throw new Error('media download nahi hui (' + errs.filter(Boolean).join(' | ').slice(0, 120) + ')');
}

async function send(conn, owner, status, caption) {
    const msg = unwrap(status.message);
    const type = getContentType(msg);
    const media = msg[type];
    if (type && MEDIA_RE.test(type)) {
        const buffer = await getBuffer(conn, status, type, media);
        if (type === 'imageMessage') return conn.sendMessage(owner, { image: buffer, caption });
        if (type === 'videoMessage') return conn.sendMessage(owner, { video: buffer, caption, mimetype: media.mimetype || 'video/mp4', ...(media.gifPlayback ? { gifPlayback: true } : {}) });
        if (type === 'audioMessage') {
            await conn.sendMessage(owner, { text: caption });
            return conn.sendMessage(owner, { audio: buffer, mimetype: media.mimetype || 'audio/mp4', ptt: Boolean(media.ptt) });
        }
        if (type === 'stickerMessage') { await conn.sendMessage(owner, { text: caption }); return conn.sendMessage(owner, { sticker: buffer }); }
        return conn.sendMessage(owner, { document: buffer, mimetype: media.mimetype || 'application/octet-stream', fileName: media.fileName || 'status-file', caption });
    }
    const t = msg.conversation || (msg.extendedTextMessage && msg.extendedTextMessage.text) || '';
    return conn.sendMessage(owner, { text: caption + (t && !caption.includes(t) ? `\n\n📝 ${t}` : '') });
}

// Ek hi jagah se save: card banao, bhejo, fail ho to owner ko saaf wajah batao.
async function saveToOwner(conn, status, info) {
    const owner = settings.ownerJid(conn);
    try {
        await send(conn, owner, status, card({ ...info, status }));
        return true;
    } catch (e) {
        console.warn('[STATUSSAVE] failed:', e && e.message);
        try {
            await conn.sendMessage(owner, { text: card({ ...info, status }) + '\n\n⚠️ Save nahi ho saka: ' + String((e && e.message) || e).slice(0, 140) + '\n_(status 24 ghante se purana to nahi?)_' });
        } catch (_) {}
        return false;
    }
}

// Reply se aaya hua status (contextInfo.quotedMessage) — cache mein na ho tab bhi chalta hai
function statusFromReply(mek, ci) {
    if (!ci || !ci.quotedMessage || !ci.stanzaId) return null;
    return {
        key: { remoteJid: 'status@broadcast', id: ci.stanzaId, participant: ci.participant, fromMe: false },
        message: ci.quotedMessage,
        messageTimestamp: 0,
        pushName: ''
    };
}

module.exports = { cache, lookup, card, send, saveToOwner, statusFromReply, describe, unwrap, numPart, tsOf };
