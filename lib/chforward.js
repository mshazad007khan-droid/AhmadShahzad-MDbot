// lib/chforward.js (v17.5) — .chforward ka asli engine
// v17.5 (CHFWDALL): .chforward single theek tha, .chforwardall zero deta
//   tha — argo mode mein sirf panel/own-minus-config declared thay, aur
//   user ka apna channel config (CHANNEL_LINK/FORCE) mein hai, panel khali
//   tha, is liye list hamesha khali. Ab declared discovery = panel + own
//   + config links + proven registry (lib/chforward-registry.js: jis
//   channel par post delivery-verify ho jaye wo auto-register, ek dafa
//   .chforward <link> kamyab = .chforwardall mein shamil), sab par
//   send + delivery-verify faisla karta hai. Mex bilkul fail (argo bhi
//   nahi) ho to bhi declared mode — pehle wo JSON mode samajh kar
//   fail-closed role verify se sab gira deta tha. Cache-only ab bhi
//   bahar. Jo channel 2 dafa pakki delivery-FAIL de (admin nahi) wo
//   config/own se skip (panel wala kabhi skip nahi). Single .chforward
//   ka behavior waisa hi, sirf kamyab verified post registry mein yaad
//   hoti hai.
// v17.4 (FAMILY 1 CHANNEL): Android mex argo par role-verify fail-closed
//   har asal admin channel bhi gira deta tha (metadata bhi w:mex argo
//   wall) — ab argo sentinel par panel-registered + own channels
//   user-declared targets bante hain, send + delivery-verify faisla
//   karta hai; config FORCE sirf tab jab panel-registered bhi ho.
//   Mex JSON mode mein fail-closed verify waisa hi hai. resolveTarget
//   cache/panel-first, link fail par short Urdu mein poora @newsletter
//   JID mangta hai. Verification after=before anchor + sent-id match.
//   479 = newsletter-media reject (rate-limit nahi). [FWD] logs: mex
//   format, candidates per source, kept/dropped wajah, send ACK, verdict.
// v17.3 (FAMILY 1 FORWARD): nlLatest raw BinaryNode parse (pehle hamesha
//   unverified + ~40s khamoshi/channel), role-verified admin channel
//   registry (config/panel/cache fallback ab bina OWNER/ADMIN role ke
//   list mein nahi aata), group-admin LID alias map (cross-group
//   lid<->phoneNumber jod), enumeration timeouts, apni .song/voice ke
//   re-download par fromMe key theek, prepCache fail-cache (ffmpeg fail
//   har channel par dobara nahi), [FWD] tagged boundary logs. Channel
//   media ka media_id + url-omit hissa scripts/patch-baileys.js mein hai.
// v17.2 (fix3): Android mex argo/non-JSON pehchan + mex-free fallback
//   (panel channels-store, config/cache JIDs, bina role check, delivery
//   verify hi faisla), role-missing bounded metadata verify, SUBSCRIBER/
//   GUEST par warn+send+verify (hard-stop nahi), 18-digit bare id channel
//   confirm ya clear error, summary mein pehli 2-3 asli wajah short Urdu
//   mein, progress + stop hook. Channel media upload ka asal fix
//   scripts/patch-baileys.js (newsletter-media-*) mein hai.
//
// v17.1 FIX (channel par voice forward nahi hoti thi):
//   R1 — channel-audio ka ek hi point-of-failure tha: prepOpus (ffmpeg re-encode). Dono "tareeqe"
//        (ptt true/false) wahi ek conversion karte thay, is liye ffmpeg ke audio decode na kar
//        sakne par dono ek saath fail hote thay aur koi fallback tha hi nahi — jab ke group-audio
//        (sendMusic) pehle asli file bhejta hai aur channel-video bhi fail tolerate karta hai.
//        Ab dono opus koshishein fail hon to aakhri tareeqe ke tor par ASLI audio buffer hi bhej
//        diya jata hai (sniffed mimetype + seconds/waveform best-effort); kharab file ho to
//        WhatsApp/Baileys khud reject karta hai aur neeche wali verification jhooti success rokti hai.
//   R2 — v17 ki verification ek hi baar 3.5s baad dekhti thi: audio post server par transcode/
//        fan-out mein 3.5s se zyada le to sendMessage kamyab hone ke bawajood "post pahunchi hi
//        nahi" ka hard fail milta tha. Ab har 3s baad 30s tak poll hota hai; sirf window khatam
//        hone par fail. nlLatest ab decoded WAMessage shape (key.id) bhi padhta hai.
//   Baileys channel (@newsletter) par media bhejte waqt `seconds`, `waveform`, thumbnail, width/height KHUD nahi nikalta
//   (channel ki media plain upload hoti hai, wo processing wali branch skip ho jati hai). Bina `seconds`/`waveform` ke WhatsApp
//   channel par audio/voice "bhej diya" to dikhata hai magar dikhta ya chalta nahi. Ab ye sab hum khud nikal kar dete hain,
//   audio hamesha ogg/opus mein badla jata hai, video WhatsApp-safe mp4 banti hai, aur ek tareeqa fail ho to dusra try hota hai.
//   Channel ki apni post (jis mein mediaKey nahi hoti) ab seedha CDN se uthai jati hai.
//
// Use:  post / gaane / voice par REPLY karke
//   .chforward <group jid | group link | channel link | number | here> [voice | audio]
//   voice  -> audio ko voice-note ki tarah bhejo      audio -> gaane/audio-file ki tarah bhejo (default: jaisa tha waisa)
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const { spawn } = require('child_process');
const { downloadContentFromMessage, downloadMediaMessage } = require('@whiskeysockets/baileys');
const flog = (m, t) => { try { (global.ahmadLog || ((x) => console.log(x)))('[FWD] [CHFORWARD] ' + m, t || 'warning'); } catch (_) {} };
const ffq = require('./ffq');
const chRegistry = require('./chforward-registry');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const isNL = (jid) => /@newsletter$/.test(String(jid || ''));

function getContext(mek) {
    // message kisi wrapper (ephemeral / viewOnce / edited ...) mein ho to bhi reply wala context mil jaye
    let msg = (mek && mek.message) || {};
    for (let i = 0; i < 5; i++) {
        const nx = (msg.ephemeralMessage || msg.viewOnceMessage || msg.viewOnceMessageV2 || msg.viewOnceMessageV2Extension || msg.documentWithCaptionMessage || msg.editedMessage || {}).message;
        if (!nx) break; msg = nx;
    }
    for (const k of Object.keys(msg)) {
        const v = msg[k];
        if (v && typeof v === 'object' && v.contextInfo && (v.contextInfo.quotedMessage || v.contextInfo.stanzaId)) return v.contextInfo;
    }
    return null;
}

// Bina reply ke fallback: user ne post / gaana / voice forward karke seedha
// command likha ho (reply karna bhool gaya ho) to isi chat ka sabse recent
// forwardable message (store se) use karo — sirf tab jab wo message
// (a) 5 minute se purana na ho, (b) ya to command bhejne wale ka apna ho,
// ya (c) forwarded ho. Kisi aur ka purana message kabhi nahi uthata:
// na mile to neeche wala purana "REPLY karke likho" error hi milta hai.
function msgAgeSec(m) {
    let t = m && m.messageTimestamp;
    if (t && typeof t === 'object') t = typeof t.toNumber === 'function' ? t.toNumber() : Number(t.low || 0);
    t = Number(t || 0);
    return t > 0 ? (Date.now() / 1000 - t) : Infinity;
}
function forwardableContent(m) {
    const u = unwrap(m);
    if (!u) return false;
    if (u.conversation || u.extendedTextMessage) return true;
    return ['audioMessage', 'videoMessage', 'imageMessage', 'stickerMessage', 'documentMessage', 'ptvMessage'].some(k => u[k]);
}
function nodeIsForwarded(u) {
    if (!u || typeof u !== 'object') return false;
    for (const k of Object.keys(u)) {
        const v = u[k];
        if (v && typeof v === 'object' && v.contextInfo && v.contextInfo.isForwarded) return true;
    }
    return false;
}
function lastForwardableContext(conn, mek, here) {
    try {
        const store = conn && conn.ahmadStore;
        const arr = store && store.chats && typeof store.chats.get === 'function' ? store.chats.get(here) : null;
        if (!Array.isArray(arr) || !arr.length) return null;
        const me = (mek && mek.key) || {};
        const myId = me.participant || me.remoteJid || '';
        for (let i = arr.length - 1; i >= 0 && i >= arr.length - 5; i--) {
            const cand = arr[i];
            if (!cand || !cand.key || cand.key.id === me.id || !cand.message) continue;
            if (!forwardableContent(cand.message)) continue;
            if (msgAgeSec(cand) > 300) continue;
            const u = unwrap(cand.message);
            const isFwd = nodeIsForwarded(u);
            if (!isFwd) {
                const sameSender = cand.key.fromMe === me.fromMe && ((cand.key.participant || cand.key.remoteJid || '') === myId);
                if (!sameSender) continue;
                const text = (u.conversation || (u.extendedTextMessage && u.extendedTextMessage.text) || (u.imageMessage && u.imageMessage.caption) || (u.videoMessage && u.videoMessage.caption) || '').trim();
                if (text.startsWith('.')) continue;   // dusra command, asli post nahi
            }
            return { stanzaId: cand.key.id, participant: cand.key.participant || undefined, quotedMessage: cand.message };
        }
    } catch (_) {}
    return null;
}
function unwrap(m) {
    let x = m || {};
    for (let i = 0; i < 5; i++) {
        const nx = (x.ephemeralMessage || x.viewOnceMessage || x.viewOnceMessageV2 || x.viewOnceMessageV2Extension || x.documentWithCaptionMessage || x.editedMessage || {}).message;
        if (!nx) break; x = nx;
    }
    return x;
}

// "1203630xxxx-1234@g.us" | "1203630xxxx" | "923001234567" | "@newsletter" | "https://chat.whatsapp.com/xxxx" | channel link
async function resolveTarget(conn, raw, here) {
    let t = String(raw || '').trim();
    if (!t) return null;
    if (/^(here|this|yahan|yaha)$/i.test(t)) return here;
    const inv = t.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/i);
    if (inv) { try { const info = await withTO(conn.groupGetInviteInfo(inv[1]), 8000); return info && info.id; } catch (_) { return null; } }
    const ch = t.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);     // channel ka link -> @newsletter id
    if (ch) {
        // Cache/panel pehle: Android par newsletterMetadata w:mex argo
        // wall se fail hota hai, jabke yehi link auto-follow/panel se
        // pehle resolve ho chuka hota hai.
        try { const cached = global.__chJidCache && global.__chJidCache.get(ch[1]); if (cached && isNL(cached)) { flog('channel link cache se resolve: ' + cached); return cached; } } catch (_) {}
        try {
            const stored = await withTO(require('./channels-store').list(), 5000).catch(() => []);
            const hit = (Array.isArray(stored) ? stored : []).find(x => x && x.code === ch[1] && isNL(x.jid));
            if (hit) { flog('channel link panel se resolve: ' + hit.jid); return hit.jid; }
        } catch (_) {}
        try {
            const md = await withTO(conn.newsletterMetadata('invite', ch[1]), 8000);
            const jid = md && (md.id || md.jid);
            if (jid && isNL(jid)) {
                try { global.__chJidCache = global.__chJidCache || new Map(); global.__chJidCache.set(ch[1], jid); } catch (_) {}
                return jid;
            }
        } catch (e) { flog('channel link resolve fail: ' + shortReason(e)); }
        throw new Error('channel link se JID nahi mila — poora @newsletter JID likho (jaise 120363...@newsletter)');
    }
    if (t.includes('@')) return t;
    t = t.replace(/[^\d-]/g, '');
    if (!t) return null;
    if (t.includes('-')) return t + '@g.us';
    if (/^\d{18}$/.test(t)) {
        // 18-digit bare id channel bhi ho sakti hai aur group bhi (dono
        // 120363... se shuru hote hain) — pehle channel metadata se confirm
        // karo, warna andaza laga kar galat jagah bhejne ki bajaye saaf error.
        try {
            // Cache/own/panel mein yehi id channel ke tor par maujood ho
            // to mex metadata (argo wall) ke baghair confirm hai.
            const asNL = t + '@newsletter';
            const known = (global.__ownChannelJids && global.__ownChannelJids.has(asNL)) ||
                (global.__chJidCache && [...global.__chJidCache.values()].includes(asNL));
            if (known) return asNL;
            if (conn && typeof conn.newsletterMetadata === 'function') {
                const md = await withTO(conn.newsletterMetadata('jid', t + '@newsletter'), 8000);
                if (md && (md.id || md.name || md.thread_metadata || md.threadMetadata)) return t + '@newsletter';
            }
        } catch (_) { /* neeche clear error */ }
        throw new Error('18-digit id se pata nahi chala ye channel hai ya group — poora JID likho (channel: ' + t + '@newsletter, group: ' + t + '@g.us) ya link bhejo');
    }
    if (t.length > 18) return t + '@g.us';          // 18 se lambi numeric id = group
    return t + '@s.whatsapp.net';
}

const hasKey = (node) => node && node.mediaKey && (node.mediaKey.length || Object.keys(node.mediaKey).length);

async function cdnGet(node) {
    const urls = [];
    if (node.url && /^https?:/.test(node.url)) urls.push(node.url);
    if (node.directPath) urls.push('https://mmg.whatsapp.net' + node.directPath);
    let lastErr = null;
    for (const url of urls) {
        try {
            const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 90000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const b = Buffer.from(r.data);
            if (b.length) return b;
        } catch (e) { lastErr = e; }
    }
    throw new Error('media ka link nahi mila / download fail' + (lastErr ? ' (' + (lastErr.message || lastErr) + ')' : ''));
}

async function dlDefault(node, kind) {
    // channel ki apni media mein mediaKey nahi hoti: decrypt ki koshish mein kabhi kachra buffer mil jata tha -> seedha CDN
    if (!hasKey(node)) return cdnGet(node);
    // mediaKey wali media CDN par ENCRYPTED hoti hai: download/decrypt fail ho to seedha CDN link khinchna
    // sirf kachra (na bajne wali) audio/video bhejta hai aur "✅ Forward ho gaya" jhooth bolta hai.
    // Is liye yahan throw karo — upar wala code phir re-upload request (attempt 3) try karta hai, aur wo bhi
    // fail ho to user ko saaf error milta hai, kharab file nahi.
    const stream = await downloadContentFromMessage(node, kind);
    const chunks = [];
    let got = 0;
    // FIX: poora media RAM mein bina cap ke aata tha — 100 MB se zyada ho to abort
    for await (const c of stream) {
        got += c.length;
        if (got > 100 * 1024 * 1024) { try { stream.destroy(); } catch (_) {} throw new Error('TOO_BIG'); }
        chunks.push(c);
    }
    const b = Buffer.concat(chunks);
    if (b.length) return b;
    throw new Error('media download khali / fail');
}

// Waveform Line v1: forward voice/music mein waves/columns nahi — sirf
// 1 lambi row line. Pehle 64 hisse 50 par thay, WhatsApp har hisse ko
// column/bar ki tarah dikhata tha. Ab sab se chhoti value (1) hai:
// bars itni chhoti ke ek hi lambi flat line dikhti hai, column nahi.
// Waveform field rakha hai taake channel par voice/music pakka baje.
const flatWaveform = () => new Uint8Array(64).fill(1);

// replied message -> sendMessage ka content
async function buildContent(quoted, dlx) {
    const dl = dlx || dlDefault;     // v16: dlx = (node, kind) -> Buffer (re-upload request wala tareeqa)
    const m = unwrap(quoted);
    if (m.conversation) return { text: m.conversation };
    if (m.extendedTextMessage) return { text: m.extendedTextMessage.text || '' };
    if (m.audioMessage) {
        const a = m.audioMessage;
        return { audio: await dl(a, 'audio'), mimetype: a.mimetype || 'audio/mp4', ptt: !!a.ptt, seconds: a.seconds || 0,
            waveform: flatWaveform() };
    }
    if (m.videoMessage) {
        const v = m.videoMessage;
        return { video: await dl(v, 'video'), mimetype: v.mimetype || 'video/mp4', caption: v.caption || '', gifPlayback: !!v.gifPlayback };
    }
    if (m.imageMessage) {
        const i = m.imageMessage;
        return { image: await dl(i, 'image'), mimetype: i.mimetype || 'image/jpeg', caption: i.caption || '' };
    }
    if (m.ptvMessage) { const v = m.ptvMessage; return { video: await dl(v, 'video'), mimetype: v.mimetype || 'video/mp4', caption: '' }; }   // v16: round video
    if (m.stickerMessage) return { sticker: await dl(m.stickerMessage, 'sticker') };
    if (m.documentMessage) {
        const d = m.documentMessage;
        const buf = await dl(d, 'document');
        // gaana "document" ban kar aaya ho to usay audio banao taake forward hone par CHALE (card nahi, player dikhe)
        if (/^audio\//i.test(d.mimetype || '') || /\.(mp3|m4a|wav|ogg|opus|aac|flac|amr)$/i.test(d.fileName || '')) {
            return { audio: buf, mimetype: sniffAudio(buf) || d.mimetype || 'audio/mpeg', ptt: false, seconds: d.seconds || 0, waveform: flatWaveform() };
        }
        return { document: buf, mimetype: d.mimetype || 'application/octet-stream', fileName: d.fileName || 'file', caption: d.caption || '' };
    }
    return null;
}

// audio ki asli format (file ke shuru ke bytes se) — galat mimetype ki wajah se gaana na chale, ye nahi hona chahiye
function sniffAudio(b) {
    if (!b || b.length < 12) return null;
    const h = b.slice(0, 12);
    const s4 = h.toString('latin1', 0, 4);
    if (s4 === 'OggS') return 'audio/ogg; codecs=opus';
    if (s4 === 'RIFF' && h.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
    if (s4 === 'fLaC') return 'audio/flac';
    if (h.toString('latin1', 4, 8) === 'ftyp') return 'audio/mp4';
    if (s4.startsWith('ID3') || (h[0] === 0xFF && (h[1] & 0xE0) === 0xE0)) return 'audio/mpeg';
    if (s4 === '#!AM') return 'audio/amr';
    return null;
}

// prepCache fail-cache: conversion ek baar fail ho to wahi error cache mein
// rehta hai — har agle group/channel par ffmpeg dobara nahi chalta (pehle
// kharab audio par har target par poora conversion repeat hota tha).
async function prepCached(prepCache, key, make) {
    if (prepCache && prepCache.has(key)) {
        const hit = prepCache.get(key);
        if (hit && hit.__prepError) throw hit.__prepError;
        return hit;
    }
    try {
        const v = await make();
        if (prepCache) prepCache.set(key, v);
        return v;
    } catch (e) {
        if (prepCache) prepCache.set(key, { __prepError: e });
        throw e;
    }
}

// gaana (non-voice) group/chat mein: asli file hi bhejo (sahi mimetype + lambai ke saath); na chale to opus mein badal kar
async function sendMusic(conn, jid, content, prepCache, prepOpusFn) {
    const mime = sniffAudio(content.audio) || content.mimetype || 'audio/mpeg';
    let seconds = Number(content.seconds || 0);
    if (!seconds) {
        const dir = tmpdir();
        try { const f = path.join(dir, 'a'); fs.writeFileSync(f, content.audio); seconds = Math.round(await ffq.duration(f)); } catch (_) {} finally { rm(dir); }
    }
    try {
        const sent = await conn.sendMessage(jid, { audio: content.audio, mimetype: mime, ptt: false, waveform: flatWaveform(), ...(seconds ? { seconds } : {}) });
        if (sent && sent.key) return sent;
    } catch (_) { /* neeche opus */ }
    return conn.sendMessage(jid, await prepCached(prepCache, 'opus-false', () => (prepOpusFn || prepOpus)(content.audio, false)));
}

// ---------- ffmpeg helpers ----------
function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'chf-')); }
function rm(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }

// 64 byte waveform (0-100) — voice note ki lehrein
async function makeWaveform(file, dir) {
    try {
        const raw = path.join(dir, 'w.raw');
        await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', raw], 120000);
        const buf = fs.readFileSync(raw);
        const n = Math.floor(buf.length / 2);
        if (n < 8) return null;
        // Panel Media Fix v1: average se lehrein chapti (seedhi line) ho jati
        // thin — ab har hisse ki PEAK lo, sqrt se chhoti awaaz bhi dikhe.
        const vals = [];
        for (let i = 0; i < 64; i++) {
            const from = Math.floor(i * n / 64), to = Math.max(from + 1, Math.floor((i + 1) * n / 64));
            let peak = 0;
            for (let j = from; j < to && j < n; j++) peak = Math.max(peak, Math.abs(buf.readInt16LE(j * 2)));
            vals.push(peak);
        }
        const max = Math.max(...vals) || 1;
        return new Uint8Array(vals.map(v => Math.max(4, Math.min(100, Math.round(Math.sqrt(v / max) * 100)))));
    } catch (_) { return null; }
}

// koi bhi audio -> ogg/opus mono 48k + seconds + waveform
async function prepOpus(audioBuf, ptt, origWaveform) {
    const dir = tmpdir();
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'o.ogg');
        fs.writeFileSync(inp, audioBuf);
        await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', out], 240000);
        const seconds = Math.max(1, Math.round(await ffq.duration(out)));
        const content = { audio: fs.readFileSync(out), mimetype: 'audio/ogg; codecs=opus', ptt: !!ptt, seconds, waveform: flatWaveform() };
        return content;
    } finally { rm(dir); }
}

// voice-note ke liye seconds + 64-bar waveform (bina inke WhatsApp voice forward / replay mein dikkat deti hai)
async function voiceMeta(buf) {
    const dir = tmpdir();
    try {
        const f = path.join(dir, 'v.ogg'); fs.writeFileSync(f, buf);
        const seconds = Math.max(1, Math.round(await ffq.duration(f)));
        const waveform = await makeWaveform(f, dir);
        return { seconds, waveform };
    } catch (_) { return {}; } finally { rm(dir); }
}

function probe(file) {
    return new Promise((resolve) => {
        let out = '';
        const p = spawn(ffq.ffmpegBin(), ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] });
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} resolve({}); }, 20000);
        p.stderr.on('data', d => { out += d; });
        p.on('error', () => { clearTimeout(t); resolve({}); });
        p.on('close', () => {
            clearTimeout(t);
            const d = out.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
            const r = out.match(/Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})/);
            resolve({ seconds: d ? Math.round(Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) : 0, width: r ? Number(r[1]) : 0, height: r ? Number(r[2]) : 0 });
        });
    });
}

// channel ke liye video: WhatsApp-safe mp4 + seconds + width/height + thumbnail
async function prepVideoForChannel(content) {
    let buf = content.video;
    try { buf = await require('./safevideo').fix(buf); } catch (_) {}
    const dir = tmpdir();
    try {
        const f = path.join(dir, 'v.mp4'); fs.writeFileSync(f, buf);
        const info = await probe(f);
        let thumb;
        try {
            const jpg = path.join(dir, 't.jpg');
            await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0.3', '-i', f, '-frames:v', '1', '-vf', 'scale=320:-2', jpg], 60000);
            thumb = fs.readFileSync(jpg);
        } catch (_) {}
        const out = { ...content, video: buf, mimetype: 'video/mp4' };
        if (info.seconds) out.seconds = info.seconds;
        if (info.width) { out.width = info.width; out.height = info.height; }
        if (thumb) out.jpegThumbnail = thumb;
        return out;
    } finally { rm(dir); }
}

async function prepImageForChannel(content) {
    try {
        const sharp = require('sharp');
        const meta = await sharp(content.image).metadata();
        const thumb = await sharp(content.image).resize(320, 320, { fit: 'inside' }).jpeg({ quality: 60 }).toBuffer();
        return { ...content, width: meta.width, height: meta.height, jpegThumbnail: thumb };
    } catch (_) { return content; }
}

// ek target par bhejo (channel ho ya group / chat)
async function sendOne(conn, jid, content, mode, prepCache, deps) {
    const cached = (key, make) => prepCached(prepCache, key, make);
    const prepOpusFn = (deps && deps.prepOpus) || prepOpus;
    if (!isNL(jid)) {
        // group / chat: audio ko mode ke hisaab se
        if (content.audio) {
            const wantPtt = mode === 'voice' ? true : mode === 'audio' ? false : !!content.ptt;
            // voice note: hamesha seconds + waveform ke saath (bina inke WhatsApp voice kabhi chalti nahi / forward nahi hoti)
            if (wantPtt) { const c = await cached('opus-true', () => prepOpusFn(content.audio, true, content.waveform)); return conn.sendMessage(jid, { ...c, waveform: flatWaveform() }); }
            return sendMusic(conn, jid, content, prepCache, prepOpusFn);
        }
        return conn.sendMessage(jid, content);
    }
    // ---- CHANNEL ----
    if (content.audio) {
        // CHANNEL par WhatsApp sirf opus + waveform wali audio ko hi pakka bajata hai, isliye gaana bhi default mein isi
        // (voice-note) format mein jata hai. Agar "audio-file" style hi chahiye to: .chforward <jid> audio
        const wantPtt = mode === 'audio' ? false : true;
        const order = wantPtt ? [true, false] : [false, true];       // pehla tareeqa fail ho to dusra
        let lastErr = null;
        for (const ptt of order) {
            try {
                const c = await cached('opus-' + ptt, () => prepOpusFn(content.audio, ptt, content.waveform));
                const sent = await conn.sendMessage(jid, { ...c, waveform: flatWaveform() });
                if (sent && sent.key) return sent;
            } catch (e) { lastErr = e; }
        }
        // v17.1 LAST RESORT: dono opus koshishein ek hi conversion (prepOpus) par thin — ffmpeg ke
        // audio decode na kar sakne par (kharab bytes ya aisa codec jo ffmpeg na samjhe) dono ek
        // saath fail hoti thin aur koi aur tareeqa tha hi nahi. Ab asli file hi bhej do, jaise
        // group mein sendMusic karta hai: sahi codec wali file aise bhi chal jati hai; kharab file
        // ho to sendMessage/verification khud fail kare gi, jhooti success nahi mile gi.
        try {
            const mime = sniffAudio(content.audio) || content.mimetype || 'audio/mpeg';
            let meta = {};
            try { meta = await voiceMeta(content.audio); } catch (_) {}
            // seconds: source node ki WhatsApp metadata (a.seconds) pehle — voiceMeta kharab/
            // na-decode-hone-wali file par hamesha 1 deta hai, wo yahan ghalat hoga.
            const direct = { audio: content.audio, mimetype: mime, ptt: wantPtt,
                ...((content.seconds || meta.seconds) ? { seconds: content.seconds || meta.seconds } : {}),
                waveform: flatWaveform() };
            const sent = await conn.sendMessage(jid, direct);
            if (sent && sent.key) return sent;
        } catch (_) { /* lastErr hi asal wajah hai */ }
        throw lastErr || new Error('channel ne audio accept nahi kiya');
    }
    if (content.video) return conn.sendMessage(jid, await cached('ch-video', () => prepVideoForChannel(content)));
    if (content.image) return conn.sendMessage(jid, await cached('ch-image', () => prepImageForChannel(content)));
    if (content.sticker) {
        // Channel par sticker post nahi hoti — sticker ko photo bana kar bhejo
        try {
            const img = await cached('ch-sticker-img', async () => {
                const sharp = require('sharp');
                const png = await sharp(content.sticker, { animated: false }).png().toBuffer();
                return prepImageForChannel({ image: png, mimetype: 'image/png', caption: '' });
            });
            return conn.sendMessage(jid, img);
        } catch (_) { return conn.sendMessage(jid, content); }
    }
    if (content.document) {
        const mt = String(content.mimetype || '');
        if (/^audio\//i.test(mt) || /\.(mp3|m4a|wav|ogg|opus|aac|flac)$/i.test(content.fileName || '')) return sendOne(conn, jid, { audio: content.document, mimetype: mt || 'audio/mpeg', ptt: false }, mode, prepCache, deps);
        if (/^video\//i.test(mt)) return sendOne(conn, jid, { video: content.document, mimetype: mt, caption: content.caption || '' }, mode, prepCache, deps);
        if (/^image\//i.test(mt)) return sendOne(conn, jid, { image: content.document, mimetype: mt, caption: content.caption || '' }, mode, prepCache, deps);
        throw new Error('channel par document file nahi jati (sirf text / photo / video / audio)');
    }
    return conn.sendMessage(jid, content);
}


// ---------- v17: channel par asli delivery ki jaanch ----------
// Baileys channel (@newsletter) par bhejte waqt server ka jawab nahi dekhta: sendMessage hamesha "success" deta hai chahe
// WhatsApp ne post reject kar di ho (sabse aam wajah: bot ka number us channel ka Admin / Owner nahi). Isliye ab
// (1) bhejne se pehle role dekhte hain, (2) bhejne ke baad channel ki sabse nayi post ka server-id dobara padhte hain.
const withTO = (p, ms) => {
    let timer;
    return Promise.race([Promise.resolve(p), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); })])
        .finally(() => clearTimeout(timer));
};
// newsletterFetchMessages rc14 mein RAW BinaryNode wapas karta hai:
//   { tag:'iq', content:[{ tag:'message_updates'|'messages', content:[
//       { tag:'message', attrs:{ server_id:'123', ... }, content:[...] } ]}]}
// Purana parser sirf top-level list ke server_id/key.id dekhta tha, is liye
// asli jawab par hamesha null (unverified) milta tha aur dusri galat
// signature wali query timeout tak khamoshi deti thi (~40s/channel).
// Ab poora node tree ghoom kar har server_id uthate hain; decoded
// WAMessage shape (key.id) aur purani list shapes bhi qabool hain.
function parseNewsletterLatest(res) {
    if (res == null) return null;
    const ids = [];
    let sawEmptyList = false;
    const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 8) return;
        if (Array.isArray(node)) {
            if (!node.length && depth === 0) sawEmptyList = true;   // sirf top-level khali list = khali channel
            for (const x of node) visit(x, depth + 1);
            return;
        }
        const raw = (node.attrs && (node.attrs.server_id || node.attrs.serverId)) ||
            node.server_id || node.serverId ||
            (node.key && node.key.id);
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) ids.push(n);
        if (Array.isArray(node.content)) visit(node.content, depth + 1);
        if (Array.isArray(node.messages)) visit(node.messages, depth + 1);
        if (Array.isArray(node.nodes)) visit(node.nodes, depth + 1);
    };
    visit(res, 0);
    if (ids.length) return Math.max(...ids);
    // Khali channel: message_updates node hai magar koi message nahi.
    const hasUpdatesNode = (() => {
        let found = false;
        const walk = (node, depth) => {
            if (!node || typeof node !== 'object' || depth > 8 || found) return;
            if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
            if (node.tag === 'message_updates' || node.tag === 'messages') { found = true; return; }
            if (Array.isArray(node.content)) walk(node.content, depth + 1);
        };
        walk(res, 0);
        return found;
    })();
    if (hasUpdatesNode || sawEmptyList) return 0;
    return null;
}
// Har post ka {serverId, id}: verification sent message id se bhi
// match kar sakti hai (sirf server_id barhna hi saboot nahi).
function parseNewsletterPosts(res) {
    const posts = [];
    const visit = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 8) return;
        if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1); return; }
        const raw = (node.attrs && (node.attrs.server_id || node.attrs.serverId)) ||
            node.server_id || node.serverId;
        const n = Number(raw);
        const id = (node.attrs && node.attrs.id) || (node.key && node.key.id) || null;
        if (Number.isFinite(n) && n > 0) posts.push({ serverId: n, id: id ? String(id) : null });
        else if (id && node.key) posts.push({ serverId: null, id: String(id) });
        if (Array.isArray(node.content)) visit(node.content, depth + 1);
        if (Array.isArray(node.messages)) visit(node.messages, depth + 1);
        if (Array.isArray(node.nodes)) visit(node.nodes, depth + 1);
    };
    visit(res, 0);
    return posts;
}
async function nlPosts(conn, jid, after) {
    if (!conn || typeof conn.newsletterFetchMessages !== 'function') return null;
    try {
        // rc14 signature: newsletterFetchMessages(jid, count, since, after)
        // after = pehle wali last post ka server_id anchor — sirf us se
        // nayi posts aati hain, purani post dobara gin kar false-fail nahi.
        const res = after != null
            ? await withTO(conn.newsletterFetchMessages(jid, 5, undefined, after), 6000)
            : await withTO(conn.newsletterFetchMessages(jid, 5), 6000);
        const latest = parseNewsletterLatest(res);
        if (latest == null) return null;
        return { latest, posts: parseNewsletterPosts(res) };
    } catch (e) {
        flog(jid + ': last post check fail (' + shortReason(e) + ')');
        return null;
    }
}
async function nlLatest(conn, jid, after) {
    const r = await nlPosts(conn, jid, after);
    return r ? r.latest : null;
}
async function nlRole(conn, jid) {
    try {
        if (typeof conn.newsletterMetadata !== 'function') return null;
        const md = await withTO(conn.newsletterMetadata('jid', jid), 8000);
        if (!md) return null;
        // md.owner rc14 metadata mein aata hi nahi (dead field tha) — role
        // hi asal signal hai, thread_metadata ke andar bhi aa sakta hai.
        const tm = md.thread_metadata || md.threadMetadata || {};
        const vm = md.viewer_metadata || md.viewerMetadata || tm.viewer_metadata || tm.viewerMetadata || {};
        const role = String(vm.role || md.role || '').toUpperCase();
        const name = md.name || (tm.name && (tm.name.text || tm.name)) || null;
        return { role, name };
    } catch (_) { return null; }
}
async function sendToChannelChecked(conn, jid, content, mode, prepCache, deps) {
    const info = await nlRole(conn, jid);
    // Role SUBSCRIBER/GUEST/NONE dikhe to bhi hard-stop nahi: Android par
    // metadata role kabhi galat/ghayab aata hai aur asal Admin bhi ruk jata
    // tha. Warn karo, bhejo, aur neeche delivery verification hi faisla kare.
    const warnRole = info && ['SUBSCRIBER', 'GUEST', 'NONE'].includes(info.role) ? info.role : null;
    if (warnRole) flog(jid + ': role ' + warnRole + ' dikha, phir bhi bhej kar delivery verify kar raha hoon');
    const beforeInfo = await nlPosts(conn, jid);
    const before = beforeInfo ? beforeInfo.latest : null;
    flog(jid + ': channel send shuru, last post pehle=' + (before == null ? '?' : before) + (info && info.role ? ', role=' + info.role : ', role maloom nahi'));
    const sent = await sendOne(conn, jid, content, mode, prepCache, deps);
    if (!sent || !sent.key) throw new Error('WhatsApp ne message accept nahi kiya');
    const sentId = sent.key.id ? String(sent.key.id) : null;
    flog(jid + ': send ACK raw id=' + (sentId || '?') + ' status=' + (sent.status != null ? sent.status : '?') +
        (sent.messageStubParameters ? ' stub=' + JSON.stringify(sent.messageStubParameters).slice(0, 120) : ''));
    // v17.1: pehle sirf ek baar 3.5s baad dekha jata tha — audio/video post server par
    // transcode/fan-out mein 3.5s se zyada le to kamyab send bhi "post pahunchi hi nahi" ka
    // hard fail ban jata tha (voice isi liye "forward nahi hota" lagta tha). Ab har 3s baad
    // 30s tak poll karo; sirf poori window mein post na aaye to fail.
    // Pehla check jaldi (1.5s), phir har 2.5s, kul ~29s window. before
    // maloom na ho to ek hi check ke baad unverified wapas — khamoshi nahi.
    let after = null;
    let readable = false;
    // before maloom ho to poori window; na ho to sent-id match ke liye
    // chand checks, phir unverified (fail nahi — saboot hi nahi mila).
    const tries = before != null ? 12 : 4;
    for (let i = 0; i < tries; i++) {
        await sleep(i === 0 ? 1500 : 2500);
        // Pehli koshishein after=before anchor se; aakhri plain fetch
        // (anchor kisi server par ajeeb behave kare to bhi faisla ho).
        const r = await nlPosts(conn, jid, (before != null && i < 6) ? before : undefined);
        if (!r) continue;
        readable = true;
        after = Math.max(after == null ? 0 : after, r.latest);
        const idHit = sentId && r.posts.some(x => x.id === sentId);
        if (idHit || (before != null && r.latest > before)) {
            flog(jid + ': channel post verified (last post ' + (before == null ? '?' : before) + ' -> ' + r.latest +
                (idHit ? ', sent-id match' : ', after-anchor') + ')');
            // Post pakki pahunchi = bot is channel ka Admin/Owner hai.
            // Yaad kar lo taake .chforwardall agli dafa isay khud shamil
            // kare (panel/config mein ho ya na ho).
            try { if (chRegistry.registerProven(jid, info && info.name, 'post-verified', sessionId(conn))) flog(jid + ': proven registry mein auto-register (.chforwardall ke liye)'); } catch (_) {}
            return { sent, verified: true, warnRole };
        }
    }
    if (before != null && readable && after != null && after <= before) {
        flog(jid + ': channel delivery FAIL verdict (last post ' + before + ' -> ' + after + ', sent-id match nahi)');
        // Pakka fail gin lo: 2 dafa aisa ho to .chforwardall config/own
        // list se isay skip karega (admin nahi, har dafa fail na dikhe).
        try { const n = chRegistry.noteDeliveryFail(jid, sessionId(conn)); flog(jid + ': delivery fail count=' + n); } catch (_) {}
        throw new Error(warnRole
            ? `bot ka number is channel ka Admin/Owner nahi (role: ${warnRole}) — post channel tak pahunchi hi nahi`
            : `post channel tak pahunchi hi nahi (channel ki last post ${after} hi rahi) — pakka karo ke bot ka number channel ka Admin/Owner hai`);
    }
    flog(jid + ': channel delivery unverified verdict (pehle=' + (before == null ? '?' : before) +
        ', baad=' + (after == null ? '?' : after) + ', readable=' + readable + ')');
    return { sent, verified: false, warnRole };
}


// ---------- channels jahan bot Admin/Owner hai ----------
// Stock Baileys rc14 mein newsletterSubscribed / newsletterFetchAllParticipating
// HAI HI NAHI — purana code unhi ko dhoondta tha, is liye .chforwardall hamesha
// "koi channel nahi mila" deta tha. Asli tareeqa w:mex query hai (whatsmeow wala):
// query_id 6388546374527196 (mobile) / 8621797084555037 (desktop),
// output xwa2_newsletter_subscribed. Dono try hote hain, jo chal jaye.
const SUBSCRIBED_QUERY_IDS = ['6388546374527196', '8621797084555037'];
function channelRole(c) {
    if (!c || typeof c !== 'object') return '';
    const tm = c.thread_metadata || c.threadMetadata || {};
    const vm = c.viewer_metadata || c.viewerMetadata || tm.viewer_metadata || tm.viewerMetadata || {};
    return String(vm.role || c.role || '').toUpperCase();
}
function channelName(c, jid) {
    const tm = (c && (c.thread_metadata || c.threadMetadata)) || {};
    const n = (tm.name && (tm.name.text || tm.name)) || (c && c.name) || jid;
    return String(n);
}
// mex / fork API ke har shape se channels nikalo: OWNER/ADMIN pakke,
// role ghayab wale alag (unka faisla bounded metadata verify se hota hai),
// SUBSCRIBER/GUEST/NONE pakke taur par bahar.
function parseChannelList(data) {
    const admin = new Map();
    const unknown = new Map();
    let list = [];
    if (Array.isArray(data)) list = data;
    else if (data && typeof data === 'object') {
        list = data.xwa2_newsletter_subscribed || data.newsletters || data.subscribed || Object.values(data);
        if (!Array.isArray(list)) list = [];
    }
    for (const c of list) {
        if (!c || typeof c !== 'object') continue;
        const jid = c.id || c.jid;
        if (!String(jid || '').endsWith('@newsletter')) continue;
        const role = channelRole(c);
        if (/OWNER|ADMIN/.test(role)) admin.set(jid, channelName(c, jid));
        else if (!role) unknown.set(jid, channelName(c, jid));
    }
    return { admin, unknown };
}
function parseAdminChannels(data) {
    return parseChannelList(data).admin;
}
// Wapas: list (JSON mode) | { __argo: true } (Android argo wall) | null
async function mexSubscribed(conn) {
    if (!conn || typeof conn.query !== 'function') return null;
    let sawArgo = false;
    for (const qid of SUBSCRIBED_QUERY_IDS) {
        try {
            const res = await withTO(conn.query({
                tag: 'iq',
                attrs: { id: (conn.generateMessageTag ? conn.generateMessageTag() : String(Date.now())), type: 'get', to: 's.whatsapp.net', xmlns: 'w:mex' },
                content: [{ tag: 'query', attrs: { query_id: qid }, content: Buffer.from(JSON.stringify({ variables: {} }), 'utf-8') }]
            }), 10000);
            const kids = (res && res.content) || [];
            const result = Array.isArray(kids) ? kids.find(k => k && k.tag === 'result') : null;
            if (!result || !result.content) continue;
            // Android identity par server mex jawab JSON ki jagah argo
            // (binary) format mein bhejta hai — JSON.parse wahan phat-ta tha
            // aur channels milte hi nahi thay. Format pehchano, log karo,
            // aur mex-free fallback (panel/config/cache) ko mauqa do.
            const fmt = String((result.attrs && (result.attrs.format || result.attrs['content-type'])) || '');
            const raw = Buffer.from(result.content).toString('utf-8');
            if (/argo/i.test(fmt) || !/^\s*\{/.test(raw)) {
                sawArgo = true;
                flog('mex subscribed ' + qid + ': argo/non-JSON jawab (format=' + (fmt || '?') + ', ' + result.content.length + ' bytes) — argo mode: panel/own declared channels, send+verify faisla karega');
                continue;
            }
            const data = JSON.parse(raw);
            if (data && data.errors && data.errors.length) { flog('mex subscribed ' + qid + ': ' + (data.errors[0].message || 'error')); continue; }
            const list = data && data.data && data.data.xwa2_newsletter_subscribed;
            if (Array.isArray(list)) { flog('mex subscribed ' + qid + ': JSON jawab, ' + list.length + ' channels'); return list; }
        } catch (e) {
            if (/non-JSON|Unexpected token|not valid JSON/i.test(String(e && e.message))) sawArgo = true;
            flog('mex subscribed ' + qid + ' fail: ' + (e && e.message));
        }
    }
    return sawArgo ? { __argo: true } : null;
}
// Role verify (mex JSON mode): sirf pakka OWNER/ADMIN andar. Metadata
// fail / role ghayab ho to bahar (fail-closed).
async function verifyAdminChannels(conn, candidates, found, attempt) {
    const cand = [...candidates.entries()].filter(([jid]) => !found.has(jid)).slice(0, 40);
    if (candidates.size > cand.length) flog('channel candidates ' + candidates.size + ' hain, sirf pehle ' + cand.length + ' role-verify honge');
    let kept = 0, dropped = 0;
    for (let i = 0; i < cand.length; i += 8) {
        await Promise.all(cand.slice(i, i + 8).map(async ([jid, c]) => {
            const info = await nlRole(conn, jid).catch(() => null);
            if (info && /OWNER|ADMIN/.test(info.role)) { found.set(jid, info.name || c.name || jid); kept++; flog(jid + ': admin list mein (role=' + info.role + ', source=' + [...c.sources].join('+') + ')'); }
            else {
                dropped++;
                // Panel Tool v2: role maloom na ho (argo/metadata khaali) to
                // count mein nahi, magar post attempt list mein — delivery
                // verify hi faisla karega. Pakka SUBSCRIBER/GUEST bahar.
                if (attempt && !(info && /SUBSCRIBER|GUEST|NONE/.test(info.role))) attempt.set(jid, (info && info.name) || c.name || jid);
                flog(jid + ': admin list se bahar (role=' + ((info && info.role) || 'maloom nahi') + ', source=' + [...c.sources].join('+') + ')');
            }
        }));
    }
    return { kept, dropped };
}
// Link resolve fail ho to 10 min tak dobara mex wall se na takrao —
// warna har .chforwardall par bounded timeout jitni dair lagti rahegi.
const linkResolveFailAt = new Map();
async function resolveLinkBounded(conn, link) {
    const code = (String(link).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1] || String(link);
    const cached = global.__chJidCache ? global.__chJidCache.get(code) : null;
    if (cached && isNL(cached)) return cached;
    const failedAt = linkResolveFailAt.get(code) || 0;
    if (Date.now() - failedAt < 10 * 60 * 1000) {
        flog('channel link resolve skip (code=' + code + ', 10 min pehle fail hua tha)');
        return null;
    }
    const jid = await withTO(resolveTarget(conn, link, null), 5000).catch(() => null);
    if (!jid || !isNL(jid)) linkResolveFailAt.set(code, Date.now());
    return jid && isNL(jid) ? jid : null;
}
async function adminChannels(conn, opts) {
    const strict = !!(opts && opts.strict); // Panel Tool: sirf asal Admin/Owner (mex role/proven), config/panel declared nahi
    const found = new Map();       // pakke OWNER/ADMIN (mex/fork role se)
    const candidates = new Map();  // jid -> { name, sources:Set }
    const addCandidate = (jid, name, source) => {
        if (!jid || !isNL(jid) || found.has(jid)) return;
        const c = candidates.get(jid) || { name: name || jid, sources: new Set() };
        if (name && c.name === jid) c.name = name;
        c.sources.add(source);
        candidates.set(jid, c);
    };
    let argoMode = false;
    let mexJson = false;
    let unresolved = 0;   // config/panel link resolve fail = discovery adhoori, count verified-complete nahi   // role wali list asal mein mili ya nahi
    const merge = (data) => {
        if (data && data.__argo) { argoMode = true; return; }
        if (data == null) return;
        if (Array.isArray(data) || Array.isArray(data.xwa2_newsletter_subscribed) ||
            Array.isArray(data.newsletters) || Array.isArray(data.subscribed)) mexJson = true;
        const { admin, unknown: unk } = parseChannelList(data);
        for (const [j, n] of admin) {
            found.set(j, n); candidates.delete(j);
            // Role pakka OWNER/ADMIN hai — proven registry mein yaad kar
            // lo, agli dafa argo wall ho to bhi ye channel milega.
            try { chRegistry.registerProven(j, n, 'mex-role', sessionId(conn)); } catch (_) {}
        }
        for (const [j, n] of unk) addCandidate(j, n, 'mex');
    };
    // fork par function ho to wo bhi, mex hamesha — sab parallel, har ek
    // bounded (pehle sequential 15s+15s+... khamoshi banti thi)
    const jobs = [];
    for (const fn of ['newsletterSubscribed', 'newsletterFetchAllParticipating', 'newsletterFetchAllSubscribe']) {
        if (!conn || typeof conn[fn] !== 'function') continue;
        jobs.push(withTO(conn[fn](), 10000).then(merge).catch(e => flog(fn + ' fail: ' + shortReason(e))));
    }
    jobs.push(mexSubscribed(conn).then(merge).catch(() => {}));
    await Promise.all(jobs);

    // Mex-free sources, har ek apne naam ke saath:
    //  panel  = panel se user ne khud register kiya (declared)
    //  own    = __ownChannelJids (sessions ke auto-follow se jama)
    //  config = FORCE_CHANNEL / CHANNEL_LINK / AUTO_FOLLOW_CHANNELS
    //           (user ka apna channel aam taur par yahi hota hai —
    //           pehle argo mode mein ye bahar tha aur panel khali ho to
    //           .chforwardall hamesha zero deta tha; ab declared hai,
    //           send + delivery-verify faisla karta hai, aur 2 pakke
    //           delivery-FAIL ke baad skip ho jata hai)
    //  proven = registry: post delivery-verify / mex role se pakka admin
    //  cache  = sirf resolve-cache (provenance maloom nahi — bahar)
    try {
        // Panel Tool v2: strict mein bhi config/panel candidate hain —
        // Android argo wall par mex role list milti hi nahi, pehle strict
        // inhein bahar kar deta tha is liye CH 0 aur channel post/status
        // gayab tha. Count sirf verified ka, baqi attempt list mein.
        const cfg = require('../config');
        const links = [cfg.FORCE_CHANNEL_1, cfg.FORCE_CHANNEL_2, cfg.CHANNEL_LINK].filter(Boolean);
        await Promise.all([...new Set(links)].map(async (link) => {
            const code = (String(link).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
            // Cache na ho to link resolve karne ki koshish karo (single
            // .chforward <link> jis tareeqe se chalta hai wahi) — bounded,
            // taake argo wall par latka na rahe.
            const jid = await resolveLinkBounded(conn, link);
            if (jid) addCandidate(jid, null, 'config');
            else { unresolved++; flog('config channel link resolve nahi hua (code=' + (code || '?') + ') — .chforwardall mein nahi aayega'); }
        }));
        for (const id of (Array.isArray(cfg.AUTO_FOLLOW_CHANNELS) ? cfg.AUTO_FOLLOW_CHANNELS : [])) {
            const clean = String(id || '').trim();
            if (!clean) continue;
            const jid = clean.endsWith('@newsletter') ? clean : clean + '@newsletter';
            addCandidate(jid, null, 'config');
        }
    } catch (_) {}
    try {
        const store = require('./channels-store');
        const stored = await withTO(store.list(), 8000).catch(() => []);
        await Promise.all((Array.isArray(stored) ? stored : []).map(async (ch) => {
            if (ch.jid) { addCandidate(ch.jid, ch.name, 'panel'); return; }
            // Panel entry hai magar JID kabhi resolve nahi hua — cache,
            // phir link se bounded koshish; phir bhi na mile to log karke
            // chhodo (chup-chaap ghayab nahi).
            const link = ch.link || (ch.code ? 'https://whatsapp.com/channel/' + ch.code : null);
            const jid = link ? await resolveLinkBounded(conn, link) : null;
            if (jid) addCandidate(jid, ch.name, 'panel');
            else { unresolved++; flog('panel channel ka JID nahi mila (code=' + (ch.code || '?') + ') — .chforwardall mein nahi aayega, panel mein link dobara add karo'); }
        }));
    } catch (_) {}
    let registry = {};
    try {
        const sess = sessionId(conn);
        if (strict && chRegistry.listSessionOnly) {
            // purani LID-key wali proven entries bhi milen, nayi PN key par banti hain
            registry = {};
            for (const alt of sessionAltIds(conn)) Object.assign(registry, chRegistry.listSessionOnly(alt));
        } else registry = chRegistry.list(sess) || {};
    } catch (_) {}
    try {
        if (!strict && global.__ownChannelJids) for (const jid of global.__ownChannelJids) addCandidate(jid, null, 'own');
        for (const [jid, e] of Object.entries(registry)) {
            if (e && e.provenAt) addCandidate(jid, e.name, 'proven');
        }
        if (!strict && global.__chJidCache) for (const jid of global.__chJidCache.values()) addCandidate(jid, null, 'cache');
    } catch (_) {}

    const perSource = {};
    for (const c of candidates.values()) for (const src of c.sources) perSource[src] = (perSource[src] || 0) + 1;
    // Role wali list na mile (argo wall ya mex bilkul fail) to declared
    // mode: pehle mex-fail ko JSON mode samajh kar fail-closed verify sab
    // gira deta tha. JSON list mili ho tab hi role verify ka matlab hai.
    const declaredMode = !mexJson;
    flog('channel candidates: kul=' + candidates.size + ' per-source=' + JSON.stringify(perSource) +
        ', mex=' + (argoMode ? 'argo' : mexJson ? 'json' : 'fail/none') + ', pakke admin=' + found.size);

    // 2 pakke delivery-FAIL = admin nahi; config/own/proven se skip karo
    // (har .chforwardall par wahi fail na dikhe). Panel wala user ne khud
    // add kiya hai — wo kabhi skip nahi, summary mein wajah dikhegi.
    const failSkipped = (jid, c) => {
        const fails = registry[jid] ? (Number(registry[jid].fails) || 0) : 0;
        return fails >= 2 && !c.sources.has('panel');
    };

    let declared = 0;
    const attempt = new Map();
    if (declaredMode && strict) {
        // Argo wall: role metadata se verify karo; verified count mein,
        // unknown attempt mein (post delivery-verify), fail-skipped bahar.
        for (const [jid, c] of [...candidates]) {
            if (c.sources.has('proven') && !failSkipped(jid, c)) { found.set(jid, c.name || jid); declared++; candidates.delete(jid); }
            else if (failSkipped(jid, c)) candidates.delete(jid);
        }
        await verifyAdminChannels(conn, candidates, found, attempt);
    } else if (declaredMode) {
        for (const [jid, c] of candidates) {
            const src = [...c.sources].join('+');
            if (failSkipped(jid, c)) {
                flog(jid + ': declared mode skip (source=' + src + ', delivery fail x' + registry[jid].fails + ' — admin nahi lagta; panel mein add karne se wapas aayega)');
            } else if (c.sources.has('proven') || (!strict && (c.sources.has('panel') || c.sources.has('own') || c.sources.has('config')))) {
                found.set(jid, c.name || jid); declared++;
                flog(jid + ': declared target (source=' + src + ') — send+verify faisla karega');
            } else {
                flog(jid + ': declared mode bahar (source=' + src + ' — panel/own/config/proven nahi)');
            }
        }
    } else {
        // JSON mode: proven registry post se pakki hai, role verify se
        // zyada mazboot — seedha andar. Baqi candidates fail-closed verify.
        for (const [jid, c] of [...candidates]) {
            if (!c.sources.has('proven')) continue;
            candidates.delete(jid);
            if (failSkipped(jid, c)) { flog(jid + ': proven magar delivery fail x' + registry[jid].fails + ' — skip'); continue; }
            found.set(jid, c.name || jid); declared++;
            flog(jid + ': proven registry se andar (source=' + [...c.sources].join('+') + ')');
        }
        await verifyAdminChannels(conn, candidates, found, attempt);
    }
    flog('admin channels: ' + found.size + ' attempt=' + attempt.size + ' ' + ' (argo=' + argoMode + ', declaredMode=' + declaredMode + ', declared=' + declared + ')');
    found.attemptChannels = attempt;
    found.argoMode = argoMode;
    found.declaredMode = declaredMode;
    found.declared = declared;
    found.mexJson = mexJson;
    found.unresolved = unresolved;
    // Strict verified count tabhi complete jab role list mili ho ya har
    // declared candidate ka role pakka maloom ho gaya ho. Argo par koi
    // candidate hi na ho to ye saboot nahi ke admin channel hai hi nahi.
    found.discoveryComplete = unresolved === 0 && attempt.size === 0 &&
        (mexJson || candidates.size > 0 || found.size > 0);
    return found;
}
// Raw error user ko nahi dikhana — choti si Urdu wajah (summary ke liye)
function shortReason(e) {
    const m = String((e && e.message) || e || '');
    if (/Admin\/Owner nahi/.test(m)) return 'channel ka Admin/Owner nahi';
    if (/pahunchi hi nahi/.test(m)) return 'post channel tak nahi pahunchi (Admin check karo)';
    if (/document file nahi jati/.test(m)) return 'channel par document nahi jata';
    if (/poll\/contact\/location/.test(m)) return 'ye type channel par nahi jati';
    if (/accept nahi kiya/.test(m)) return 'WhatsApp ne message accept nahi kiya';
    if (/timeout/i.test(m)) return 'WhatsApp ka jawab nahi aaya (timeout)';
    if (/\b(401|403)\b|forbidden|not-authorized|not authorized/i.test(m)) return 'WhatsApp ne ijazat nahi di (Admin/member check karo)';
    if (/\b404\b|not found|not.*participant|member nahi/i.test(m)) return 'group/channel nahi mila ya bot member nahi';
    if (/connection|socket|closed/i.test(m)) return 'connection band ho gaya, dobara try karo';
    if (/TOO_BIG|too (big|large)|file.*size/i.test(m)) return 'file boht bari hai';
    if (/ffmpeg|convert|opus|decode|invalid data/i.test(m)) return 'audio/video convert nahi ho saka';
    if (/download|media.*link|expire/i.test(m)) return 'media download nahi ho saki (purani media expire ho sakti hai)';
    if (/not.*admin|admin nahi|announce/i.test(m)) return 'bot us group ka Admin nahi';
    if (/\b479\b/.test(m)) return 'channel media WhatsApp ne reject kar di (479) — post nahi gayi';
    if (/rate|too many|spam/i.test(m)) return 'WhatsApp ne abhi rok diya, thodi dair baad try karo';
    return 'bhejna fail ho gaya';
}
function reasonLines(fails) {
    const counts = new Map();
    for (const f of fails) counts.set(f.reason, (counts.get(f.reason) || 0) + 1);
    return [...counts.entries()].slice(0, 3)
        .map(([r, n]) => '• ' + r + (n > 1 ? ' (' + n + ' jagah)' : '')).join('\n');
}
// ---------- group-admin LID alias map ----------
// LID groups mein participant sirf @lid se aata hai, kabhi phoneNumber
// saath, kabhi nahi; conn.user.lid bhi kabhi ghayab hota hai. Is liye
// apni pehchan ke SAARE forms jama karo: user id/lid/jid, signal
// lidMapping, aur tamam groups ke participant entries se lid<->phone
// jod (ek group mein phoneNumber ke saath mila LID dusre group mein
// bina phoneNumber ke bhi pehchana jaye).
const bareId = (jid) => String(jid || '').split('@')[0].split(':')[0];
// Panel counts/status: proven registry ki session key hamesha asal PN ho.
// conn.user.id LID era mein @lid ho sakta hai — LID key se proven channel
// reconnect par PN key se na milta tha aur CH count 0 ho jata tha.
function sessionId(conn) {
    const credsMe = conn && conn.authState && conn.authState.creds && conn.authState.creds.me;
    const cands = [conn && conn.user && conn.user.phoneNumber, credsMe && credsMe.id,
        conn && conn.user && conn.user.id, credsMe && credsMe.phoneNumber];
    for (const c of cands) if (c && String(c).endsWith('@s.whatsapp.net')) return bareId(c);
    for (const c of cands) if (c && /^\d{7,15}$/.test(bareId(c)) && !String(c).endsWith('@lid')) return bareId(c);
    return sessionId(conn) || null;
}
function sessionAltIds(conn) {
    const credsMe = conn && conn.authState && conn.authState.creds && conn.authState.creds.me;
    return [...new Set([sessionId(conn), sessionId(conn),
        bareId(conn && conn.user && conn.user.lid), bareId(credsMe && credsMe.lid)].filter(Boolean))];
}
const participantIds = (pt) => [pt && pt.id, pt && pt.lid, pt && pt.jid, pt && pt.phoneNumber, pt && pt.phone_number]
    .filter(Boolean).map(bareId).filter(Boolean);
async function selfAliasSet(conn, chats) {
    const credsMe = conn && conn.authState && conn.authState.creds && conn.authState.creds.me;
    const me = new Set([conn && conn.user && conn.user.id, conn && conn.user && conn.user.lid,
        conn && conn.user && conn.user.jid, conn && conn.user && conn.user.phoneNumber,
        credsMe && credsMe.id, credsMe && credsMe.lid, credsMe && credsMe.jid, credsMe && credsMe.phoneNumber]
        .filter(Boolean).map(bareId).filter(Boolean));
    try {
        const lm = conn && conn.signalRepository && conn.signalRepository.lidMapping;
        if (lm) {
            const pn = conn.user && conn.user.id;
            const lid = conn.user && conn.user.lid;
            if (pn && typeof lm.getLIDForPN === 'function') {
                const v = await withTO(lm.getLIDForPN(pn), 5000).catch(() => null);
                if (v) me.add(bareId(v));
            }
            if (lid && typeof lm.getPNForLID === 'function') {
                const v = await withTO(lm.getPNForLID(lid), 5000).catch(() => null);
                if (v) me.add(bareId(v));
            }
        }
    } catch (_) { /* mapping na mile to baqi forms hi kaafi */ }
    // Cross-group alias jod: participant entry apni ho (koi ek form me
    // se mile) to us entry ke baqi forms bhi apne hain. Do dafa ghoomo
    // taake zanjeer (lid->phone->dusra lid) bhi jud jaye.
    const entries = [];
    for (const g of Object.values(chats || {})) for (const pt of ((g && g.participants) || [])) entries.push(participantIds(pt));
    for (let round = 0; round < 2; round++) {
        for (const ids of entries) if (ids.some(id => me.has(id))) for (const id of ids) me.add(id);
    }
    return me;
}
const isSelfParticipant = (pt, me) => participantIds(pt).some(id => me.has(id));
const isAdminParticipant = (pt) => pt && (pt.admin === 'admin' || pt.admin === 'superadmin' || pt.admin === true);

// Groups jahan bot Admin ho. Enumeration bounded hai — group list
// latak jaye to khamoshi ki jagah timeout error mile.
async function adminGroups(conn, timeoutMs) {
    const chats = await withTO(conn.groupFetchAllParticipating(), timeoutMs || 20000);
    const me = await selfAliasSet(conn, chats);
    const out = [];
    for (const [jid, g] of Object.entries(chats || {})) {
        const mine = ((g && g.participants) || []).find(pt => isSelfParticipant(pt, me));
        if (isAdminParticipant(mine)) out.push(jid);
    }
    flog('admin groups: ' + out.length + ' / kul ' + Object.keys(chats || {}).length + ' groups');
    return out;
}
// .forwardall ke liye: jin groups mein bhej sakte hain (announce-only
// mein sirf admin), wahi LID alias pehchan ke saath.
async function sendableGroups(conn, timeoutMs) {
    const chats = await withTO(conn.groupFetchAllParticipating(), timeoutMs || 20000);
    const me = await selfAliasSet(conn, chats);
    const ok = [];
    let skipped = 0;
    for (const [jid, g] of Object.entries(chats || {})) {
        if (g && g.announce) {
            const mine = ((g && g.participants) || []).find(pt => isSelfParticipant(pt, me));
            if (!isAdminParticipant(mine)) { skipped++; continue; }
        }
        ok.push(jid);
    }
    flog('sendable groups: ' + ok.length + ' (announce-only skip ' + skipped + ')');
    return { groups: ok, skipped };
}
// Quoted message ki asli key: apni bheji .song/voice par reply ho to
// fromMe:true lazmi hai, warna re-upload request galat device ko jati
// hai aur media wapas nahi aati. Store wala asli message mile to usi
// ki key; warna participant apni pehchan (id/lid) se milao.
function quotedKey(conn, here, ci, fwdMsg) {
    if (fwdMsg && fwdMsg.key && fwdMsg.key.id) {
        return { remoteJid: fwdMsg.key.remoteJid || here, id: fwdMsg.key.id,
            participant: fwdMsg.key.participant, fromMe: !!fwdMsg.key.fromMe };
    }
    const credsMe = conn && conn.authState && conn.authState.creds && conn.authState.creds.me;
    const me = new Set([conn && conn.user && conn.user.id, conn && conn.user && conn.user.lid,
        conn && conn.user && conn.user.jid, conn && conn.user && conn.user.phoneNumber,
        credsMe && credsMe.id, credsMe && credsMe.lid, credsMe && credsMe.phoneNumber]
        .filter(Boolean).map(bareId).filter(Boolean));
    const participant = ci && ci.participant;
    const alt = ci && (ci.participantAlt || ci.remoteJidAlt);
    const fromMe = Boolean((participant && me.has(bareId(participant))) ||
        (alt && me.has(bareId(alt))) ||
        (!participant && here && me.has(bareId(here))));
    return { remoteJid: here, id: ci && ci.stanzaId, participant, fromMe };
}

// command par reply hai ya recent forwardable message hai?
function hasForwardable(conn, mek) {
    const here = (mek && mek.key && mek.key.remoteJid) || '';
    return Boolean(getContext(mek) || lastForwardableContext(conn, mek, here));
}

// Main: mek = .chforward wala message
async function run(conn, mek, ctx, argsRaw, opts) {
    opts = opts || {};
    const here = ctx.from || mek.key.remoteJid;
    let ci = getContext(mek);
    if (!ci) ci = lastForwardableContext(conn, mek, here);
    if (!ci) return ctx.reply('❌ Jo post / gaana / voice forward karna hai, usay *REPLY* karke likho:\n*.chforward <group jid / group link / channel link / number>*\n\nJaise: *.chforward 1203630xxxxxxxx@g.us*\nYa: *.chforward here*\n\nOptional: *voice* (voice-note bana kar) ya *audio* (gaane ki tarah)');
    let raw = String(argsRaw || '').split(/[\s,]+/).filter(Boolean);
    let mode = null;
    raw = raw.filter(w => { const l = w.toLowerCase(); if (['voice', 'ptt', 'vn'].includes(l)) { mode = 'voice'; return false; } if (['audio', 'song', 'gana', 'music'].includes(l)) { mode = 'audio'; return false; } return true; });
    if (!raw.length) return ctx.reply('Use: *.chforward <group jid / invite link / channel link / number>*  (post ya gaane par reply karke)\nEk saath kai: *.chforward jid1 jid2 jid3*\nVoice banana ho: *.chforward <jid> voice*');

    const targets = [];
    for (const r of raw) {
        try {
            const j = await resolveTarget(conn, r, here);
            if (j) { if (!targets.includes(j)) targets.push(j); }
            else await ctx.reply(`⚠️ "${r}" samajh nahi aaya, chhod diya.`);
        } catch (e) { await ctx.reply('⚠️ ' + (e.message || e)); }
    }
    // sab-groups/channels mode mein jis chat se command aayi wahan dobara na bhejo
    if (opts.skipSource) {
        const i = targets.indexOf(here);
        if (i >= 0) targets.splice(i, 1);
    }
    if (!targets.length) return ctx.reply(opts.skipSource
        ? '❌ Is chat ke ilawa koi aisi jagah nahi mili jahan bot Admin ho.'
        : '❌ Koi sahi target nahi mila.');
    flog('run shuru: targets=' + targets.length + ' (' + (opts.kindLabel || 'jagah') + ')' + (mode ? ', mode=' + mode : '') + ', source=' + here);

    let content, source = ci.quotedMessage, fwdMsg = null;
    try {
        // bot ne asli message dekha ho (store) to wahi lo — usmein media ki poori chabi hoti hai; warna reply wala quoted
        try {
            // Panel Media Fix v1: sirf isi chat ka store nahi — bot-sent registry
            // + har chat (LID/PN) mein asal message dhoondo, quoted adhoora ho to
            // fields merge karo. Yehi "Media download nahi ho saki" ki wajah thi.
            const QM = require('./quoted-media');
            const st = ci.stanzaId ? await QM.findOriginalMessage(conn, [here, ci.participant], ci.stanzaId) : null;
            if (st && st.message) {
                fwdMsg = st;
                const u = unwrap(st.message);
                if (u.audioMessage || u.videoMessage || u.imageMessage || u.documentMessage || u.stickerMessage || u.ptvMessage) {
                    const qf = QM.mediaNodeOf(ci.quotedMessage);
                    const of = QM.mediaNodeOf(st.message);
                    source = (qf && of && qf.type === of.type)
                        ? { [of.type]: QM.mergeNode(qf.node, of.node) }
                        : st.message;
                }
            }
        } catch (_) {}
        // v16: download ke 3 tareeqe — (1) store/quoted seedha (2) quoted (3) re-upload request (link expire ho to WhatsApp se dobara mangta hai)
        const reup = async (node, kind) => {
            const type = kind === 'video' && !(unwrap(source).videoMessage) ? 'ptvMessage' : kind + 'Message';
            const key = quotedKey(conn, here, ci, fwdMsg);
            flog('media re-download (re-upload request): fromMe=' + key.fromMe + ', kind=' + kind);
            return downloadMediaMessage({ key, message: { [type]: node } }, 'buffer', {}, { reuploadRequest: conn.updateMediaMessage, logger: console });
        };
        const attempts = [
            () => buildContent(source, opts.dl),
            () => (source !== ci.quotedMessage ? buildContent(ci.quotedMessage, opts.dl) : Promise.reject(new Error('skip'))),
            // Re-upload par bhi merged/source node hi jaye: quoted node adhoora
            // (url/mediaKey gayab) ho aur asal message store se mila ho to
            // purana code teesri koshish mein adhoora quoted node wapas le
            // aata tha — song/voice yahin fail hoti thi.
            () => buildContent(source, async (node, kind) => reup(node, kind)),
            () => (source !== ci.quotedMessage ? buildContent(ci.quotedMessage, async (node, kind) => reup(node, kind)) : Promise.reject(new Error('skip'))),
        ];
        let lastErr = null;
        for (const a of attempts) { try { content = await a(); lastErr = null; break; } catch (e) { if (e && e.message !== 'skip') lastErr = e; } }
        if (lastErr) throw lastErr;
    }
    catch (e) { flog('media download fail: ' + (e.message || e)); return ctx.reply('❌ Media download nahi ho saki.\n💡 Original message dobara bhej/forward kar ke us par reply karo (purani media WhatsApp se expire ho jati hai).'); }
    // v16: poll / contact / location jaisi cheezein bhi group/chat par forward ho jayein (channel par WhatsApp ye allow nahi karta)
    if (!content && fwdMsg && fwdMsg.message) content = { __forward: fwdMsg };
    if (!content) return ctx.reply('❌ Is message ki type forward nahi ho sakti (sirf text / audio / video / photo / sticker / document).');
    const contentKind = content.__forward ? 'forward' : content.audio ? (content.ptt ? 'voice' : 'audio/song') : content.video ? 'video' : content.image ? 'image' : content.sticker ? 'sticker' : content.document ? 'document' : 'text';
    const contentBytes = (content.audio || content.video || content.image || content.sticker || content.document || []).length || 0;
    flog('content tayyar: type=' + contentKind + (contentBytes ? ', bytes=' + contentBytes : '') + ', targets=' + targets.length);

    let ok = 0; const fails = []; const unverified = []; const prepCache = new Map();
    let done = 0; let stopped = false;
    for (const jid of targets) {
        if (opts.shouldStop && opts.shouldStop()) { stopped = true; break; }
        try {
            if (content.__forward) {
                if (isNL(jid)) throw new Error('channel par ye type (poll/contact/location) nahi ja sakti');
                const sentF = await conn.sendMessage(jid, { forward: content.__forward, force: true });
                if (!sentF || !sentF.key) throw new Error('WhatsApp ne message accept nahi kiya');
                ok++;
            } else if (isNL(jid)) {
                const r = await sendToChannelChecked(conn, jid, content, mode, prepCache, opts);
                if (!r.verified) unverified.push(jid);
                ok++;
            } else {
                const sent = await sendOne(conn, jid, content, mode, prepCache, opts);
                if (!sent || !sent.key) throw new Error('WhatsApp ne message accept nahi kiya');
                ok++;
            }
        } catch (e) { fails.push({ jid, reason: shortReason(e) }); flog(jid + ': FAIL [' + shortReason(e) + '] ' + (e && e.message)); }
        done++;
        if (opts.onProgress) { try { opts.onProgress(done, targets.length, ok, fails.length); } catch (_) {} }
        if (opts.progress && targets.length >= 5 && done % 5 === 0 && done < targets.length) {
            await ctx.reply(`⏳ ${done}/${targets.length} ho gaya (✅ ${ok} ❌ ${fails.length})…`).catch(() => {});
        }
        if (targets.length > 1 && done < targets.length) await sleep(opts.delayMs != null ? opts.delayMs : 2000);   // spacing: ban risk kam
    }
    const kind = opts.kindLabel || 'jagah';
    flog('run khatam: ok=' + ok + '/' + targets.length + ' ' + kind + ', fail=' + fails.length + ', unverified=' + unverified.length + (stopped ? ', roka gaya' : ''));
    const stopNote = stopped ? `\n🛑 Roka gaya — ${targets.length - done} ${kind} baqi reh gaye.` : '';
    if (ok && !fails.length) return ctx.reply(`✅ Forward ho gaya! ${ok}/${targets.length} ${kind} mein gaya.` + (unverified.length ? '\nℹ️ Kuch channels par delivery confirm nahi ho saki — ek baar channel check kar lo.' : '') + stopNote);
    if (ok) return ctx.reply(`⚠️ ${ok}/${targets.length} ${kind} mein gaya, ${fails.length} par nahi gaya.\n❌ Wajah:\n${reasonLines(fails)}` + stopNote);
    return ctx.reply(`❌ Forward nahi hua (${targets.length} ${kind}).\n❌ Wajah:\n${reasonLines(fails) || '• bhejna fail ho gaya'}\n💡 Bot ka number group ka member/admin aur channel ka Admin/Owner hona chahiye.` + stopNote);
}

module.exports = { run, buildContent, makeWaveform, flatWaveform, resolveTarget, getContext, sendOne, sendMusic, prepOpus, prepCached, sniffAudio, voiceMeta, adminChannels, adminGroups, sendableGroups, selfAliasSet, quotedKey, parseAdminChannels, parseChannelList, channelRole, hasForwardable, shortReason, nlRole, nlLatest, parseNewsletterLatest, sendToChannelChecked, sessionId, nlPosts, parseNewsletterPosts, mexSubscribed };
