// plugins2/audio-sticker.js (v13.5) — .audiosticker  (short: .as)
// Kisi VIDEO par reply karke .as likho -> WhatsApp ka NATIVE SOUND STICKER (sticker par speaker icon, tap karo to awaaz).
// Ye lib/soundsticker.js se jata hai (alag WebP + Opus upload, field 134). HAMESHA EK HI message —
// sticker aur awaaz kabhi alag alag nahi jate. WhatsApp sound sticker ki hadd 30s hai, isliye
// lambi video ke pehle 30 second ka sticker banta hai (audio 29.9s, taake hadd se bahar na jaye).
//
//   .as            -> EK native sound sticker (max 30s)
//   .as 6          -> sirf pehle 6 second ka sound sticker (number max 30 tak)
//   .as note/.asnote -> EK gol (round) video-note, awaaz ke saath (max 60s, hisse nahi)
//   .as legacy     -> purana tareeqa: sticker + voice note alag (sirf khud likho to)
//   .as sticker    -> sirf sticker (bina awaaz)
//   .as voice      -> sirf awaaz (voice note)
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { cmd } = require('../ahmadcore');
const ffq = require('../lib/ffq');
const skipvoice = require('../lib/skipvoice');

const MAX_IN = 100 * 1024 * 1024;
const MAX_STICKER = 950 * 1024;          // WhatsApp animated sticker limit ~1MB
const MAX_AS = 30;                       // WhatsApp sound sticker ki hadd: 30s
const MAX_AS_AUDIO = 29.9;               // audio thoda sa kam, taake 30s hadd cross na ho
const MAX_NOTE = 60;                     // WhatsApp gol video-note ki hadd: 60s
const PACK = 'AhmadShahzad-MD';

// .as ki lambai: manga hua ya video ki lambai, jo chhota ho, lekin kabhi 30s se zyada nahi
const asSecs = (want, dur) => Math.min(want || dur || MAX_AS, dur || Infinity, MAX_AS);
const asAudioSecs = (secs) => Math.min(secs, MAX_AS_AUDIO);
// .asnote ki lambai: EK hi note, kabhi 60s se zyada nahi (hisse nahi bante)
const noteLen = (want, dur) => Math.min(want || dur || MAX_NOTE, dur || MAX_NOTE, MAX_NOTE);

async function getVideo(conn, m, mek) {
    // Panel Media Fix v1: bot ke bheje video par reply — quoted node adhoora
    // (url/directPath gayab) ho to store/sent-registry se asal media uthao.
    try {
        const r = await require('../lib/quoted-media').downloadQuotedMedia(conn, mek, m, { kinds: ['video', 'document'], maxBytes: MAX_IN });
        if (r && r.buffer && r.buffer.length) {
            if (r.kind === 'document' && !/video|gif/i.test((r.node && r.node.mimetype) || '')) return null;
            return r.buffer;
        }
        if (r) return null;
    } catch (e) {
        if (/too large/i.test(e.message || '')) throw new Error('Video bohat badi hai (100MB se chhoti do)');
        // helper fail -> purana rasta neeche
    }
    const tryMsg = async (msg) => {
        if (!msg) return null;
        let inner = msg;
        for (let i = 0; i < 4; i++) {
            const nx = (inner.viewOnceMessageV2 || inner.viewOnceMessage || inner.viewOnceMessageV2Extension || inner.ephemeralMessage || inner.documentWithCaptionMessage || {}).message;
            if (!nx) break; inner = nx;
        }
        let node = null, kind = null;
        if (inner.videoMessage) { node = inner.videoMessage; kind = 'video'; }
        else if (inner.documentMessage && /video|gif/i.test(inner.documentMessage.mimetype || '')) { node = inner.documentMessage; kind = 'document'; }
        if (!node) return null;
        if (Number(node.fileLength || 0) > MAX_IN) throw new Error('Video bohat badi hai (100MB se chhoti do)');
        const stream = await downloadContentFromMessage(node, kind);
        const chunks = [];
        let got = 0;
        // FIX: fileLength jhootha/missing ho to stream unbounded RAM kha sakta tha — 100 MB par abort + 180s timeout
        let timer;
        try {
            await Promise.race([
                (async () => {
                    for await (const c of stream) {
                        got += c.length;
                        if (got > MAX_IN) { try { stream.destroy(); } catch (_) {} throw new Error('Video bohat badi hai (100MB se chhoti do)'); }
                        chunks.push(c);
                    }
                })(),
                new Promise((_, reject) => { timer = setTimeout(() => { try { stream.destroy(new Error('TIMEOUT')); } catch (_) {} reject(new Error('TIMEOUT')); }, 180000); })
            ]);
        } finally { clearTimeout(timer); }
        return Buffer.concat(chunks);
    };
    if (m && m.quoted && m.quoted.message) { const r = await tryMsg(m.quoted.message); if (r) return r; }
    for (const k of Object.keys(mek.message || {})) {
        const v = mek.message[k];
        if (v && typeof v === 'object' && v.contextInfo && v.contextInfo.quotedMessage) { const r = await tryMsg(v.contextInfo.quotedMessage); if (r) return r; }
    }
    return tryMsg(mek.message);          // video ke caption mein .as likha ho
}

// v13.5: async (pehle spawnSync tha — ffmpeg busy ho to poora bot 20 second tak ruk jata tha)
const hasAudio = (file) => new Promise((resolve) => {
    let out = '';
    let p;
    try { p = require('child_process').spawn(ffq.ffmpegBin(), ['-hide_banner', '-i', file], { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (_) { return resolve(false); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} resolve(false); }, 20000);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('error', () => { clearTimeout(t); resolve(false); });
    p.on('close', () => { clearTimeout(t); resolve(/Stream #[^\n]*Audio:/i.test(out)); });
});

// sticker ka pack naam (exif) — na ho sake to bina exif ke bhi chalta hai
async function addExif(webp) {
    try {
        const { Image } = require('node-webpmux');
        const json = Buffer.from(JSON.stringify({ 'sticker-pack-id': crypto.randomBytes(8).toString('hex'), 'sticker-pack-name': PACK, 'sticker-pack-publisher': 'AhmadShahzad' }), 'utf8');
        const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        head.writeUInt32LE(json.length, 14);
        const img = new Image(); await img.load(webp); img.exif = Buffer.concat([head, json]);
        return await img.save(null);
    } catch (_) { return webp; }
}

// Lambi video = kam fps/size/quality, taake sticker WhatsApp sticker size (~950KB) mein aa jaye.
// (.as default max 30s hai; .as sticker/legacy poori lambai par yehi ladder istemal karte hain.)
function stickerTries(secs) {
    const d = Number(secs) || 0;
    if (d && d <= 10) return [{ fps: 15, size: 512, q: 45 }, { fps: 12, size: 512, q: 32 }, { fps: 10, size: 400, q: 24 }, { fps: 8, size: 320, q: 18 }];
    if (d && d <= 20) return [{ fps: 12, size: 512, q: 38 }, { fps: 10, size: 448, q: 30 }, { fps: 8, size: 384, q: 24 }, { fps: 6, size: 320, q: 18 }, { fps: 5, size: 320, q: 14 }];
    if (d && d <= 40) return [{ fps: 10, size: 448, q: 30 }, { fps: 8, size: 384, q: 24 }, { fps: 6, size: 320, q: 18 }, { fps: 5, size: 320, q: 14 }, { fps: 4, size: 256, q: 12 }];
    if (d && d <= 90) return [{ fps: 8, size: 384, q: 22 }, { fps: 6, size: 320, q: 18 }, { fps: 5, size: 320, q: 14 }, { fps: 4, size: 256, q: 12 }, { fps: 3, size: 256, q: 10 }];
    if (d && d <= 180) return [{ fps: 6, size: 320, q: 16 }, { fps: 5, size: 320, q: 12 }, { fps: 4, size: 256, q: 10 }, { fps: 3, size: 256, q: 8 }, { fps: 2, size: 256, q: 8 }];
    return [{ fps: 5, size: 320, q: 12 }, { fps: 4, size: 256, q: 10 }, { fps: 3, size: 256, q: 8 }, { fps: 2, size: 256, q: 6 }, { fps: 1, size: 256, q: 6 }, { fps: 1, size: 192, q: 5 }];
}
const convTimeout = (secs) => Math.min(600000, 120000 + Math.max(0, Number(secs) || 60) * 2000);
const tArg = (secs) => (Number(secs) > 0 ? ['-t', String(secs)] : []);   // secs=0 -> poori video, koi -t nahi
const voiceBitrate = (secs) => (!secs || secs <= 120 ? '48k' : secs <= 300 ? '32k' : '24k');

async function makeSticker(input, dir, secs, fit) {
    const out = path.join(dir, 'st.webp');
    const tries = stickerTries(secs);
    let last = null;
    for (const t of tries) {
        // FIX: pehle agar ffmpeg fail hota to out file banti hi nahi thi aur
        // readFileSync ENOENT par poora loop toot jata tha — agli (halki)
        // koshish kabhi chalti hi nahi thi, .as seedha fail ho jata tha.
        // Ab fail wali koshish chhodo, agli try karo; sab fail hon to saaf error.
        try {
            const vf = fit
                ? `fps=${t.fps},scale=${t.size}:${t.size}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${t.size}:${t.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=yuva420p`
                : `fps=${t.fps},scale=${t.size}:${t.size}:force_original_aspect_ratio=increase:flags=lanczos,crop=${t.size}:${t.size},format=yuva420p`;
            await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', ...tArg(secs), '-i', input, '-vf', vf, '-an', '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(t.q), '-compression_level', '4', '-loop', '0', '-preset', 'default', '-vsync', '0', out], convTimeout(secs));
            if (!fs.existsSync(out)) continue;
            // FIX: sirf limit ke andar wala result rakho — oversized try ke baad baqi tries
            // fail hon to pehle wala oversized sticker wapas na jaye
            const buf = fs.readFileSync(out);
            if (buf.length <= MAX_STICKER) { last = buf; break; }
        } catch (e) { console.warn('[AUDIOSTICKER] sticker try failed:', e && e.message); continue; }
    }
    if (!last) {
        // Aakhri koshish: bilkul sada conversion (bina crop/pad ke) — kabhi kabhi filter hi fail hota hai.
        try {
            await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', ...tArg(secs), '-i', input, '-vf', 'fps=5,scale=320:320,format=yuva420p', '-an', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '14', '-loop', '0', out], convTimeout(secs));
            if (fs.existsSync(out)) { const b = fs.readFileSync(out); if (b.length <= MAX_STICKER) last = b; }
        } catch (e) { console.warn('[AUDIOSTICKER] sticker plain try failed:', e && e.message); }
    }
    if (!last) throw new Error('Sticker ban nahi saka. Video bohat lambi/bhari hai, thodi chhoti karke try karo.');
    return addExif(last);
}

async function makeVoice(input, dir, secs) {   // sirf .as voice/legacy ke liye; lambi ho to bitrate kam
    const out = path.join(dir, 'v.ogg');
    await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', ...tArg(secs), '-i', input, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', voiceBitrate(secs), '-f', 'ogg', out], convTimeout(secs));
    return fs.readFileSync(out);
}


// WhatsApp sound sticker ke liye audio: 2-pass (stereo 64k -> mono 32k) — single pass par kabhi "Couldn't play sticker sound" aata hai
async function makeSoundOgg(input, dir, secs) {
    const mid = path.join(dir, 'mid.ogg'), out = path.join(dir, 'snd.ogg');
    const t = secs;   // handler audio ko MAX_AS_AUDIO (29.9s) par cap karke deta hai
    await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-t', String(t), '-i', input, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', mid], 120000);
    await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', mid, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', out], 120000);
    return fs.readFileSync(out);
}

async function makeNote(input, dir, start, len) {          // gol video-note: square 480, h264/aac, EK note <=60s
    const out = path.join(dir, 'n.mp4');
    await ffq.run(ffq.ffmpegBin(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(start || 0), '-t', String(len || 60), '-i', input, '-vf', 'crop=min(iw\\,ih):min(iw\\,ih),scale=480:480,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-movflags', '+faststart', out], 300000);
    return fs.readFileSync(out);
}

cmd({
    pattern: 'audiosticker',
    alias: ['as', 'asnote', 'asticker', 'soundsticker', 'voicesticker'],
    desc: 'Video par reply: WhatsApp sound sticker (sticker par speaker icon, awaaz ke saath)',
    category: 'sticker',
    react: '🎭',
    use: '.as  (video par reply, ek sound sticker, max 30s)  |  .as 6  |  .asnote (gol note, max 60s)  |  .as sticker  |  .as voice  |  .as legacy',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { from, args } = ctx;
    const a = (args || []).map(x => String(x).toLowerCase());
    const mode = (ctx.command === 'asnote' ? 'note' : null) || a.find(x => ['note', 'sticker', 'voice', 'legacy'].includes(x)) || (String(process.env.AS_MODE || '').toLowerCase() === 'legacy' ? 'legacy' : 'both');
    const fitMode = a.includes('fit');
    const wantSecs = parseFloat(a.find(x => /^\d+(\.\d+)?$/.test(x))) || 0;   // number diya to utna (hadd tak), warna hadd tak poora
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asx_'));
    try {
        const buf = await getVideo(conn, m, mek);
        if (!buf) return ctx.reply('🎭 *AUDIO STICKER*\n\nKisi *video par reply* karke likho:\n• *.as*  → ek sound sticker (max 30 second)\n• *.as 6*  → pehle 6 second\n• *.asnote* → gol video-note (max 60 second)\n• *.as sticker* / *.as voice*');
        const input = path.join(dir, 'in.mp4');
        fs.writeFileSync(input, buf);
        const audio = await hasAudio(input);
        const dur = await ffq.duration(input).catch(() => 0);
        // .as default max 30s, .asnote max 60s; sticker/voice/legacy khud likhe hon to poori lambai (purana rawaiya)
        const secs = mode === 'note' ? noteLen(wantSecs, dur)
            : mode === 'both' ? asSecs(wantSecs, dur)
            : (wantSecs > 0 ? Math.max(1, dur ? Math.min(wantSecs, dur) : wantSecs) : (dur || 0));
        if (secs > 15 || (!secs && buf.length > 8 * 1024 * 1024)) await ctx.reply('⏳ Lambi video hai — ban raha hai, thoda intezar karo...').catch(() => {});

        if (mode === 'note') {          // EK hi gol note, hisse kabhi nahi
            const note = await makeNote(input, dir, 0, secs);
            await conn.sendMessage(from, { video: note, mimetype: 'video/mp4', ptv: true }, { quoted: mek });
            return;
        }
        // ── NATIVE sound sticker: HAMESHA ek hi message (max 30s, audio 29.9s).
        // Sticker + alag voice note wala purana tareeqa sirf .as legacy par hai.
        if (mode === 'both') {
            if (!audio) {               // awaaz hi nahi: sirf ek sada sticker, koi alag text nahi
                const st = await makeSticker(input, dir, secs, fitMode);
                await conn.sendMessage(from, { sticker: st }, { quoted: mek });
                return;
            }
            try {
                const st = await makeSticker(input, dir, secs, fitMode);
                const ogg = await makeSoundOgg(input, dir, asAudioSecs(secs));
                await require('../lib/soundsticker').send(conn, from, { webp: st, ogg, seconds: secs, quoted: mek });
                return;
            } catch (e) {
                console.warn('[AUDIOSTICKER] native fail:', e && e.message);
                return ctx.reply('❌ Sound sticker nahi ban saka, dobara try karo.');
            }
        }
        if (mode !== 'voice') {
            const st = await makeSticker(input, dir, secs, fitMode);
            await conn.sendMessage(from, { sticker: st }, { quoted: mek });
        }
        if (mode !== 'sticker') {
            if (!audio) return ctx.reply('ℹ️ Is video mein awaaz nahi hai, sirf sticker gaya.');
            const v = await makeVoice(input, dir, secs);
            await conn.sendMessage(from, { audio: v, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: mek, messageId: skipvoice.newId() });
        }
    } catch (e) {
        console.warn('[AUDIOSTICKER]', e && e.message);
        return ctx.reply('❌ ' + String((e && e.message) || e).slice(0, 200));
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
});

module.exports = { stickerTries, convTimeout, voiceBitrate, tArg, makeSticker, makeVoice, asSecs, asAudioSecs, noteLen, MAX_AS, MAX_AS_AUDIO, MAX_NOTE };
