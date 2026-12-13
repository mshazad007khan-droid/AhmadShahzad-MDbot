// lib/chforward.js (v17.2) — .chforward ka asli engine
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
const flog = (m, t) => { try { (global.ahmadLog || ((x) => console.log(x)))('[CHFORWARD] ' + m, t || 'warning'); } catch (_) {} };
const ffq = require('./ffq');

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
    if (inv) { try { const info = await conn.groupGetInviteInfo(inv[1]); return info && info.id; } catch (_) { return null; } }
    const ch = t.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);     // channel ka link -> @newsletter id
    if (ch) { try { const md = await conn.newsletterMetadata('invite', ch[1]); return md && md.id; } catch (_) { return null; } }
    if (t.includes('@')) return t;
    t = t.replace(/[^\d-]/g, '');
    if (!t) return null;
    if (t.includes('-')) return t + '@g.us';
    if (/^\d{18}$/.test(t)) {
        // 18-digit bare id channel bhi ho sakti hai aur group bhi (dono
        // 120363... se shuru hote hain) — pehle channel metadata se confirm
        // karo, warna andaza laga kar galat jagah bhejne ki bajaye saaf error.
        try {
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

// replied message -> sendMessage ka content
async function buildContent(quoted, dlx) {
    const dl = dlx || dlDefault;     // v16: dlx = (node, kind) -> Buffer (re-upload request wala tareeqa)
    const m = unwrap(quoted);
    if (m.conversation) return { text: m.conversation };
    if (m.extendedTextMessage) return { text: m.extendedTextMessage.text || '' };
    if (m.audioMessage) {
        const a = m.audioMessage;
        return { audio: await dl(a, 'audio'), mimetype: a.mimetype || 'audio/mp4', ptt: !!a.ptt, seconds: a.seconds || 0 };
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
            return { audio: buf, mimetype: sniffAudio(buf) || d.mimetype || 'audio/mpeg', ptt: false, seconds: 0 };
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

// gaana (non-voice) group/chat mein: asli file hi bhejo (sahi mimetype + lambai ke saath); na chale to opus mein badal kar
async function sendMusic(conn, jid, content) {
    const mime = sniffAudio(content.audio) || content.mimetype || 'audio/mpeg';
    let seconds = Number(content.seconds || 0);
    if (!seconds) {
        const dir = tmpdir();
        try { const f = path.join(dir, 'a'); fs.writeFileSync(f, content.audio); seconds = Math.round(await ffq.duration(f)); } catch (_) {} finally { rm(dir); }
    }
    try {
        const sent = await conn.sendMessage(jid, { audio: content.audio, mimetype: mime, ptt: false, ...(seconds ? { seconds } : {}) });
        if (sent && sent.key) return sent;
    } catch (_) { /* neeche opus */ }
    return conn.sendMessage(jid, await prepOpus(content.audio, false));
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
        if (n < 64) return null;
        const per = Math.floor(n / 64), vals = [];
        for (let i = 0; i < 64; i++) { let sum = 0; for (let j = 0; j < per; j++) { const v = buf.readInt16LE((i * per + j) * 2); sum += Math.abs(v); } vals.push(sum / per); }
        const max = Math.max(...vals) || 1;
        return new Uint8Array(vals.map(v => Math.max(3, Math.min(100, Math.round((v / max) * 100)))));
    } catch (_) { return null; }
}

// koi bhi audio -> ogg/opus mono 48k + seconds + waveform
async function prepOpus(audioBuf, ptt) {
    const dir = tmpdir();
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'o.ogg');
        fs.writeFileSync(inp, audioBuf);
        await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', out], 240000);
        const seconds = Math.max(1, Math.round(await ffq.duration(out)));
        const waveform = await makeWaveform(out, dir);
        const content = { audio: fs.readFileSync(out), mimetype: 'audio/ogg; codecs=opus', ptt: !!ptt, seconds };
        if (waveform) content.waveform = waveform;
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
async function sendOne(conn, jid, content, mode, prepCache) {
    const cached = async (key, make) => { if (prepCache && prepCache.has(key)) return prepCache.get(key); const v = await make(); if (prepCache) prepCache.set(key, v); return v; };
    if (!isNL(jid)) {
        // group / chat: audio ko mode ke hisaab se
        if (content.audio) {
            const wantPtt = mode === 'voice' ? true : mode === 'audio' ? false : !!content.ptt;
            // voice note: hamesha seconds + waveform ke saath (bina inke WhatsApp voice kabhi chalti nahi / forward nahi hoti)
            if (wantPtt) return conn.sendMessage(jid, await cached('opus-ptt', () => prepOpus(content.audio, true)));
            return sendMusic(conn, jid, content);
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
                const c = await cached('opus-' + ptt, () => prepOpus(content.audio, ptt));
                const sent = await conn.sendMessage(jid, c);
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
                ...(meta.waveform ? { waveform: meta.waveform } : {}) };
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
        if (/^audio\//i.test(mt) || /\.(mp3|m4a|wav|ogg|opus|aac|flac)$/i.test(content.fileName || '')) return sendOne(conn, jid, { audio: content.document, mimetype: mt || 'audio/mpeg', ptt: false }, mode);
        if (/^video\//i.test(mt)) return sendOne(conn, jid, { video: content.document, mimetype: mt, caption: content.caption || '' }, mode);
        if (/^image\//i.test(mt)) return sendOne(conn, jid, { image: content.document, mimetype: mt, caption: content.caption || '' }, mode);
        throw new Error('channel par document file nahi jati (sirf text / photo / video / audio)');
    }
    return conn.sendMessage(jid, content);
}


// ---------- v17: channel par asli delivery ki jaanch ----------
// Baileys channel (@newsletter) par bhejte waqt server ka jawab nahi dekhta: sendMessage hamesha "success" deta hai chahe
// WhatsApp ne post reject kar di ho (sabse aam wajah: bot ka number us channel ka Admin / Owner nahi). Isliye ab
// (1) bhejne se pehle role dekhte hain, (2) bhejne ke baad channel ki sabse nayi post ka server-id dobara padhte hain.
const withTO = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function nlLatest(conn, jid) {
    if (typeof conn.newsletterFetchMessages !== 'function') return null;
    // rc14 signature: newsletterFetchMessages(jid, count, since, after)
    const tries = [() => conn.newsletterFetchMessages(jid, 5), () => conn.newsletterFetchMessages('jid', jid, 5)];
    for (const t of tries) {
        try {
            const res = await withTO(t(), 8000);
            const list = Array.isArray(res) ? res : (res && (res.messages || res.nodes)) || [res];
            // v17.1: Baileys kabhi raw node (attrs.server_id) deta hai, kabhi decoded WAMessage
            // (server id key.id mein) — pehle sirf pehla shape padha jata tha, is liye decoded
            // shape par verification hamesha "confirm nahi ho saki" rehti thi.
            const ids = list.map(x => Number(x && (x.server_id || x.serverId || (x.attrs && x.attrs.server_id) || (x.key && x.key.id) || x.id))).filter(n => Number.isFinite(n) && n > 0);
            if (ids.length) return Math.max(...ids);
            if (Array.isArray(list) && list.length === 0) return 0;
        } catch (_) { /* agli signature */ }
    }
    return null;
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
async function sendToChannelChecked(conn, jid, content, mode, prepCache) {
    const info = await nlRole(conn, jid);
    // Role SUBSCRIBER/GUEST/NONE dikhe to bhi hard-stop nahi: Android par
    // metadata role kabhi galat/ghayab aata hai aur asal Admin bhi ruk jata
    // tha. Warn karo, bhejo, aur neeche delivery verification hi faisla kare.
    const warnRole = info && ['SUBSCRIBER', 'GUEST', 'NONE'].includes(info.role) ? info.role : null;
    if (warnRole) flog(jid + ': role ' + warnRole + ' dikha, phir bhi bhej kar delivery verify kar raha hoon');
    const before = await nlLatest(conn, jid);
    const sent = await sendOne(conn, jid, content, mode, prepCache);
    if (!sent || !sent.key) throw new Error('WhatsApp ne message accept nahi kiya');
    // v17.1: pehle sirf ek baar 3.5s baad dekha jata tha — audio/video post server par
    // transcode/fan-out mein 3.5s se zyada le to kamyab send bhi "post pahunchi hi nahi" ka
    // hard fail ban jata tha (voice isi liye "forward nahi hota" lagta tha). Ab har 3s baad
    // 30s tak poll karo; sirf poori window mein post na aaye to fail.
    for (let i = 0; i < 10; i++) {
        await sleep(3000);
        const after = await nlLatest(conn, jid);
        if (before != null && after != null && after > before) return { sent, verified: true, warnRole };
        if (before == null || after == null) return { sent, verified: false, warnRole };
    }
    const after = await nlLatest(conn, jid);
    if (before != null && after != null && after <= before) {
        throw new Error(warnRole
            ? `bot ka number is channel ka Admin/Owner nahi (role: ${warnRole}) — post channel tak pahunchi hi nahi`
            : `post channel tak pahunchi hi nahi (channel ki last post ${after} hi rahi) — pakka karo ke bot ka number channel ka Admin/Owner hai`);
    }
    return { sent, verified: before != null && after != null, warnRole };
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
async function mexSubscribed(conn) {
    if (!conn || typeof conn.query !== 'function') return null;
    for (const qid of SUBSCRIBED_QUERY_IDS) {
        try {
            const res = await withTO(conn.query({
                tag: 'iq',
                attrs: { id: (conn.generateMessageTag ? conn.generateMessageTag() : String(Date.now())), type: 'get', to: 's.whatsapp.net', xmlns: 'w:mex' },
                content: [{ tag: 'query', attrs: { query_id: qid }, content: Buffer.from(JSON.stringify({ variables: {} }), 'utf-8') }]
            }), 15000);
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
                flog('mex subscribed ' + qid + ': argo/non-JSON jawab (format=' + (fmt || '?') + ', ' + result.content.length + ' bytes) — fallback channels use honge');
                continue;
            }
            const data = JSON.parse(raw);
            if (data && data.errors && data.errors.length) { flog('mex subscribed ' + qid + ': ' + (data.errors[0].message || 'error')); continue; }
            const list = data && data.data && data.data.xwa2_newsletter_subscribed;
            if (Array.isArray(list)) return list;
        } catch (e) { flog('mex subscribed ' + qid + ' fail: ' + (e && e.message)); }
    }
    return null;
}
async function adminChannels(conn) {
    const found = new Map();
    const unknown = new Map();
    const merge = (data) => {
        const { admin, unknown: unk } = parseChannelList(data);
        for (const [j, n] of admin) { found.set(j, n); unknown.delete(j); }
        for (const [j, n] of unk) if (!found.has(j)) unknown.set(j, n);
    };
    // fork par function ho to wo bhi, mex hamesha — dono merge (pehle wala break
    // khali list par ruk jata tha aur asal channels reh jate thay)
    for (const fn of ['newsletterSubscribed', 'newsletterFetchAllParticipating', 'newsletterFetchAllSubscribe']) {
        if (!conn || typeof conn[fn] !== 'function') continue;
        try { merge(await withTO(conn[fn](), 15000)); }
        catch (e) { flog(fn + ' fail: ' + (e && e.message)); }
    }
    try { merge(await mexSubscribed(conn)); } catch (_) {}
    // Role ghayab wale: bounded metadata verify (max 25, parallel, 6s each).
    // Pakka SUBSCRIBER/GUEST/NONE bahar; verify na ho sake to fallback
    // include — bhejte waqt delivery verification (newsletterFetchMessages)
    // hi asal faisla kare gi, galat channel summary mein wajah ke saath fail hoga.
    if (unknown.size) {
        const cand = [...unknown.entries()].slice(0, 25);
        if (unknown.size > cand.length) flog('role-unknown channels ' + unknown.size + ' hain, sirf pehle ' + cand.length + ' verify honge');
        await Promise.all(cand.map(async ([jid, name]) => {
            const info = await nlRole(conn, jid).catch(() => null);
            if (info && ['SUBSCRIBER', 'GUEST', 'NONE'].includes(info.role)) return;
            found.set(jid, (info && info.name) || name);
        }));
    }
    // Mex-free fallback (Android par mex argo aata hai, list milti hi nahi):
    // panel channels-store + config links ke cached JIDs + own-channel set.
    // Yahan role check NAHI — ye user ke apne configure kiye hue channels
    // hain; Admin na ho to delivery verification fail kar ke wajah degi.
    const addFallback = (jid, name) => {
        if (jid && isNL(jid) && !found.has(jid)) found.set(jid, name || jid);
    };
    try {
        const store = require('./channels-store');
        const stored = await withTO(store.list(), 8000).catch(() => []);
        for (const ch of (Array.isArray(stored) ? stored : [])) {
            addFallback(ch.jid, ch.name);
            if (!ch.jid && ch.code && global.__chJidCache) addFallback(global.__chJidCache.get(ch.code), ch.name);
        }
    } catch (_) {}
    try {
        if (global.__chJidCache) for (const jid of global.__chJidCache.values()) addFallback(jid);
        if (global.__ownChannelJids) for (const jid of global.__ownChannelJids) addFallback(jid);
    } catch (_) {}
    try {
        const cfg = require('../config');
        const links = [cfg.FORCE_CHANNEL_1, cfg.FORCE_CHANNEL_2, cfg.CHANNEL_LINK].filter(Boolean);
        for (const link of [...new Set(links)]) {
            const code = (String(link).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
            const cached = code && global.__chJidCache ? global.__chJidCache.get(code) : null;
            addFallback(cached || await resolveTarget(conn, link, null).catch(() => null));
        }
        for (const id of (Array.isArray(cfg.AUTO_FOLLOW_CHANNELS) ? cfg.AUTO_FOLLOW_CHANNELS : [])) {
            const clean = String(id || '').trim();
            if (clean) addFallback(clean.endsWith('@newsletter') ? clean : clean + '@newsletter');
        }
    } catch (_) {}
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
    return 'bhejna fail ho gaya';
}
function reasonLines(fails) {
    const counts = new Map();
    for (const f of fails) counts.set(f.reason, (counts.get(f.reason) || 0) + 1);
    return [...counts.entries()].slice(0, 3)
        .map(([r, n]) => '• ' + r + (n > 1 ? ' (' + n + ' jagah)' : '')).join('\n');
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
    if (opts.skipSource && targets.length > 1) {
        const i = targets.indexOf(here);
        if (i >= 0) targets.splice(i, 1);
    }
    if (!targets.length) return ctx.reply('❌ Koi sahi target nahi mila.');

    let content, source = ci.quotedMessage, fwdMsg = null;
    try {
        // bot ne asli message dekha ho (store) to wahi lo — usmein media ki poori chabi hoti hai; warna reply wala quoted
        try {
            const st = conn.ahmadStore && ci.stanzaId ? await conn.ahmadStore.loadMessage(here, ci.stanzaId) : null;
            if (st && st.message) { fwdMsg = st; const u = unwrap(st.message); if (u.audioMessage || u.videoMessage || u.imageMessage || u.documentMessage || u.stickerMessage || u.ptvMessage) source = st.message; }
        } catch (_) {}
        // v16: download ke 3 tareeqe — (1) store/quoted seedha (2) quoted (3) re-upload request (link expire ho to WhatsApp se dobara mangta hai)
        const reup = async (node, kind) => {
            const type = kind === 'video' && !(unwrap(source).videoMessage) ? 'ptvMessage' : kind + 'Message';
            const key = { remoteJid: here, id: ci.stanzaId, participant: ci.participant, fromMe: false };
            return downloadMediaMessage({ key, message: { [type]: node } }, 'buffer', {}, { reuploadRequest: conn.updateMediaMessage, logger: console });
        };
        const attempts = [
            () => buildContent(source),
            () => (source !== ci.quotedMessage ? buildContent(ci.quotedMessage) : Promise.reject(new Error('skip'))),
            () => buildContent(ci.quotedMessage, async (node, kind) => reup(node, kind)),
        ];
        let lastErr = null;
        for (const a of attempts) { try { content = await a(); lastErr = null; break; } catch (e) { if (e && e.message !== 'skip') lastErr = e; } }
        if (lastErr) throw lastErr;
    }
    catch (e) { flog('media download fail: ' + (e.message || e)); return ctx.reply('❌ Media download nahi ho saki.\n💡 Original message dobara bhej/forward kar ke us par reply karo (purani media WhatsApp se expire ho jati hai).'); }
    // v16: poll / contact / location jaisi cheezein bhi group/chat par forward ho jayein (channel par WhatsApp ye allow nahi karta)
    if (!content && fwdMsg && fwdMsg.message) content = { __forward: fwdMsg };
    if (!content) return ctx.reply('❌ Is message ki type forward nahi ho sakti (sirf text / audio / video / photo / sticker / document).');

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
                const r = await sendToChannelChecked(conn, jid, content, mode, prepCache);
                if (!r.verified) unverified.push(jid);
                ok++;
            } else {
                const sent = await sendOne(conn, jid, content, mode, prepCache);
                if (!sent || !sent.key) throw new Error('WhatsApp ne message accept nahi kiya');
                ok++;
            }
        } catch (e) { fails.push({ jid, reason: shortReason(e) }); flog(jid + ': ' + (e && e.message)); }
        done++;
        if (opts.onProgress) { try { opts.onProgress(done, targets.length, ok, fails.length); } catch (_) {} }
        if (opts.progress && targets.length >= 5 && done % 5 === 0 && done < targets.length) {
            await ctx.reply(`⏳ ${done}/${targets.length} ho gaya (✅ ${ok} ❌ ${fails.length})…`).catch(() => {});
        }
        if (targets.length > 1 && done < targets.length) await sleep(opts.delayMs != null ? opts.delayMs : 2000);   // spacing: ban risk kam
    }
    const kind = opts.kindLabel || 'jagah';
    const stopNote = stopped ? `\n🛑 Roka gaya — ${targets.length - done} ${kind} baqi reh gaye.` : '';
    if (ok && !fails.length) return ctx.reply(`✅ Forward ho gaya! ${ok}/${targets.length} ${kind} mein gaya.` + (unverified.length ? '\nℹ️ Kuch channels par delivery confirm nahi ho saki — ek baar channel check kar lo.' : '') + stopNote);
    if (ok) return ctx.reply(`⚠️ ${ok}/${targets.length} ${kind} mein gaya, ${fails.length} par nahi gaya.\n❌ Wajah:\n${reasonLines(fails)}` + stopNote);
    return ctx.reply(`❌ Forward nahi hua (${targets.length} ${kind}).\n❌ Wajah:\n${reasonLines(fails) || '• bhejna fail ho gaya'}\n💡 Bot ka number group ka member/admin aur channel ka Admin/Owner hona chahiye.` + stopNote);
}

module.exports = { run, buildContent, resolveTarget, getContext, sendOne, prepOpus, sniffAudio, voiceMeta, adminChannels, parseAdminChannels, parseChannelList, channelRole, hasForwardable, shortReason, nlRole, sendToChannelChecked };
