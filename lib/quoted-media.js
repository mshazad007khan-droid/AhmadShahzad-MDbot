// lib/quoted-media.js — Panel Media Fix v1
// Bot ke bheje hue video (.pin/.tiktok/download) par reply karke .as/.mp3
// chalane par "No valid media URL or directPath present in message" aata tha:
// WhatsApp quotedMessage mein kabhi url/directPath/mediaKey adhoora bhejta hai
// (khaas kar bot ke apne bheje hue media par). Ilaaj: quoted node adhoora ho to
// asal message message-store / bot-sent registry se uthao (stanzaId se) aur
// fields merge karke download karo. Sirf official Baileys download.
'use strict';

const MEDIA_KEYS = ['videoMessage', 'audioMessage', 'imageMessage', 'stickerMessage', 'documentMessage', 'ptvMessage'];
const KIND_OF = { videoMessage: 'video', audioMessage: 'audio', imageMessage: 'image', stickerMessage: 'sticker', documentMessage: 'document', ptvMessage: 'video' };

function unwrap(message) {
    let m = message;
    for (let i = 0; i < 6 && m; i++) {
        const inner = (m.viewOnceMessageV2 || m.viewOnceMessageV2Extension || m.viewOnceMessage ||
            m.ephemeralMessage || m.documentWithCaptionMessage || m.editedMessage || {}).message;
        if (!inner) break;
        m = inner;
    }
    return m || {};
}

// message object se media node + kind; kinds di hon to sirf wahi qabool
function mediaNodeOf(message, kinds) {
    const inner = unwrap(message);
    for (const k of MEDIA_KEYS) {
        if (inner[k] && (!kinds || kinds.includes(KIND_OF[k]))) {
            return { node: inner[k], kind: KIND_OF[k], type: k, inner };
        }
    }
    return null;
}

// download ke liye node kaafi hai? url ya directPath + mediaKey chahiye
function nodeUsable(node) {
    if (!node) return false;
    const hasPath = !!(node.url || node.directPath);
    const key = node.mediaKey;
    const hasKey = !!(key && (key.length === undefined || key.length > 0));
    return hasPath && hasKey;
}

// adhoore quoted node par asal node ke fields bhar do (quoted ki caption waghera rehti hai)
function mergeNode(quotedNode, origNode) {
    if (!origNode) return quotedNode;
    if (!quotedNode) return origNode;
    const out = { ...origNode, ...quotedNode };
    for (const f of ['url', 'directPath', 'mediaKey', 'fileEncSha256', 'fileSha256', 'fileLength', 'mimetype', 'mediaKeyTimestamp']) {
        if (out[f] === undefined || out[f] === null || out[f] === '' ||
            (f === 'mediaKey' && out[f] && out[f].length === 0)) out[f] = origNode[f];
    }
    return out;
}

// ── bot ke apne bheje hue media ki registry (id -> asal message) ──
// Store per-chat sirf 25 message rakhta hai aur bot ke bheje hue message
// upsert mein hamesha nahi aate — is liye send ke waqt asal node yaad rakho.
const SENT_MAX = 300;
if (!global.__sentMedia) global.__sentMedia = new Map();
function rememberSentMessage(msg) {
    try {
        if (!msg || !msg.key || !msg.key.id || !msg.message) return false;
        if (!mediaNodeOf(msg.message)) return false;
        const map = global.__sentMedia;
        map.set(String(msg.key.id), { key: msg.key, message: msg.message, at: Date.now() });
        while (map.size > SENT_MAX) map.delete(map.keys().next().value);
        return true;
    } catch (_) { return false; }
}
function sentMessage(id) {
    return id ? (global.__sentMedia.get(String(id)) || null) : null;
}

// stanzaId se asal message: pehle bot-sent registry, phir store
// (chat ke saare LID/PN roop + aakhir mein har chat mein id search).
async function findOriginalMessage(conn, chatJids, stanzaId) {
    if (!stanzaId) return null;
    const sent = sentMessage(stanzaId);
    if (sent) return sent;
    const store = conn && conn.ahmadStore;
    if (!store) return null;
    const seen = new Set();
    for (const jid of chatJids || []) {
        if (!jid || seen.has(jid)) continue;
        seen.add(jid);
        try {
            const m = await store.loadMessage(jid, stanzaId);
            if (m && m.message) return m;
        } catch (_) {}
    }
    // LID/PN chat alag key se store hua ho sakta hai — id se har chat mein dekho
    try {
        const chats = store.chats instanceof Map ? store.chats : null;
        if (chats) {
            for (const arr of chats.values()) {
                for (let i = arr.length - 1; i >= 0; i--) {
                    if (arr[i] && arr[i].key && String(arr[i].key.id) === String(stanzaId) && arr[i].message) return arr[i];
                }
            }
        }
    } catch (_) {}
    return null;
}

function quotedContext(mek, m) {
    // m.quoted (lib/msg) pehle, warna raw contextInfo
    if (m && m.quoted && m.quoted.message) {
        return { message: m.quoted.message, stanzaId: m.quoted.stanzaId || m.quoted.id, participant: m.quoted.participant };
    }
    for (const k of Object.keys((mek && mek.message) || {})) {
        const v = mek.message[k];
        if (v && typeof v === 'object' && v.contextInfo && v.contextInfo.quotedMessage) {
            return { message: v.contextInfo.quotedMessage, stanzaId: v.contextInfo.stanzaId, participant: v.contextInfo.participant };
        }
    }
    return null;
}

// Quoted (ya khud ka caption wala) media resolve karo.
// Returns { node, kind, type, key, source } ya null.
// source: 'quoted' | 'store' | 'sent-registry' | 'self'
async function resolveQuotedMedia(conn, mek, m, opts = {}) {
    const kinds = opts.kinds || null;
    const chat = (mek && mek.key && mek.key.remoteJid) || (m && m.chat) || null;
    const q = quotedContext(mek, m);
    if (q) {
        const found = mediaNodeOf(q.message, kinds);
        if (found && nodeUsable(found.node)) {
            return { ...found, key: { remoteJid: chat, id: q.stanzaId, participant: q.participant, fromMe: false }, source: 'quoted' };
        }
        // adhoora quoted (url/directPath/mediaKey gayab) ya node hi nahi — asal message uthao
        const orig = await findOriginalMessage(conn, [chat, q.participant, mek && mek.key && mek.key.participant], q.stanzaId);
        if (orig) {
            const of = mediaNodeOf(orig.message, kinds);
            if (of) {
                const node = found ? mergeNode(found.node, of.node) : of.node;
                if (nodeUsable(node)) {
                    return { node, kind: of.kind, type: of.type, key: orig.key, source: sentMessage(q.stanzaId) ? 'sent-registry' : 'store' };
                }
            }
        }
        if (found) return { ...found, key: { remoteJid: chat, id: q.stanzaId, participant: q.participant }, source: 'quoted' };
    }
    if (opts.self !== false && mek && mek.message) {
        const found = mediaNodeOf(mek.message, kinds);
        if (found) return { ...found, key: mek.key, source: 'self' };
    }
    return null;
}

// Resolve + download buffer. Adhoora node ho to pehle store se theek,
// phir downloadContentFromMessage, fail ho to re-upload request wala rasta.
async function downloadQuotedMedia(conn, mek, m, opts = {}) {
    const resolved = await resolveQuotedMedia(conn, mek, m, opts);
    if (!resolved) return null;
    const maxBytes = opts.maxBytes || 100 * 1024 * 1024;
    const dl = opts.downloadContentFromMessage ||
        require('@whiskeysockets/baileys').downloadContentFromMessage;
    const collect = async (stream) => {
        const chunks = []; let got = 0;
        for await (const c of stream) {
            got += c.length;
            if (got > maxBytes) { try { stream.destroy(); } catch (_) {} throw new Error('media too large'); }
            chunks.push(c);
        }
        return Buffer.concat(chunks);
    };
    let lastErr = null;
    if (nodeUsable(resolved.node)) {
        try {
            const buffer = await collect(await dl(resolved.node, resolved.kind));
            if (buffer.length) return { buffer, ...resolved };
        } catch (e) { lastErr = e; }
    }
    // re-upload request: WhatsApp se taaza url mango (asal key ke saath)
    try {
        const dmm = opts.downloadMediaMessage ||
            require('@whiskeysockets/baileys').downloadMediaMessage;
        const buffer = await dmm(
            { key: resolved.key, message: { [resolved.type]: resolved.node } },
            'buffer', {}, { reuploadRequest: conn && conn.updateMediaMessage, logger: console });
        if (buffer && buffer.length) return { buffer, ...resolved, source: resolved.source + '+reupload' };
    } catch (e) { lastErr = e; }
    if (lastErr) throw lastErr;
    throw new Error('No valid media URL or directPath present in message');
}

module.exports = {
    unwrap, mediaNodeOf, nodeUsable, mergeNode,
    rememberSentMessage, sentMessage, findOriginalMessage,
    quotedContext, resolveQuotedMedia, downloadQuotedMedia,
    MARKER: 'Panel Media Fix v1',
};
