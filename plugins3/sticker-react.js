// plugins/sticker-react.js (v11.2) — STICKER REACTION
//
//  1) Sticker par reply:        .sts <name>        -> sticker apne "personal pool" mein save (name na do to 1,2,3... khud)
//  2) Kisi bhi message par reply:
//        .rs 5             -> save kiye hue stickers ka Mixup/Combo, 5 baar (stickers baari baari)
//        .rs 20            -> 20 baar combo          (.rs 10000 bhi chalta hai)
//        .rs <name> <n>    -> sirf ek sticker n baar (jaise .rs dog 5)
//        .was [name]       -> single sticker reaction
//        .rs stop          -> chalti hui reaction rok do
//  .sts list  /  .sts del <name>  /  .sts clear
//
// v22: .rs ab dost wale bot ki tarah NATIVE sticker-reaction bhejta hai (messageAssociation type 11) — sticker message ke kone par lagta hai.
//      .streact = .was (ek sticker react)  ·  .ss = .sts
// v13: sticker ab message ke BORDER par chhote 'react' ki tarah lagte hain (quote-box wale bade reply ki tarah nahi).
//      Env RS_MODE=native (default) | border | quoted
// Env: RS_MAX (default: koi limit nahi) = ek baar mein max stickers, RS_DELAY_MS (default 150) = do stickers ke beech gap.
const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');
const os = require('os');
const { spawn } = require('child_process');
const { cmd } = require('../ahmadcore');
const { isSessionUser } = require('../lib/premium-check');

const ROOT = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'stickers');
// v22.2: koi limit nahi — jitne marzi (RS_MAX env sirf tab lagta hai jab aap khud set karo). Rokne ke liye .rs stop
const RS_MAX = Math.max(1, parseInt(process.env.RS_MAX || '0', 10) || Number.MAX_SAFE_INTEGER);
const RS_MODE = String(process.env.RS_MODE || 'native').toLowerCase();
const RS_DELAY = Math.max(0, parseInt(process.env.RS_DELAY_MS || (RS_MODE === 'native' ? '300' : '90'), 10) || 0);   // native mein har sticker upload hota hai — thora gap zaroori
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// v23: running ab per (bot-account + chat + target message) hai — pehle sirf chat jid key thi,
// is liye ek chat mein .rs chalte hue doosre message par .rs block ho jata tha, aur multi-session
// mein same group doosre account par bhi takra jata tha. Ab voice/video/sticker/text sab target
// types par, aur ek saath kai messages/chats par reaction chal sakti hai.
const running = new Map();   // `${connId}|${chat}|${targetId}` -> { stop, connId, from, targetId, active }
const RS_MAX_CONCURRENT = Math.max(1, parseInt(process.env.RS_MAX_CONCURRENT || '4', 10) || 4);

const numOf = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const allowed = (ctx) => Boolean(ctx.isOwner || ctx.isMe || isSessionUser(ctx));

// ---------- personal pool (har bot-account ka apna) ----------
function poolDir(conn) {
    const d = path.join(ROOT, numOf(conn.user && conn.user.id) || 'default');
    fs.mkdirSync(d, { recursive: true });
    return d;
}
function loadIndex(conn) {
    try { return JSON.parse(fs.readFileSync(path.join(poolDir(conn), 'index.json'), 'utf8')); } catch (_) { return {}; }
}
function saveIndex(conn, idx) {
    // DISK AUDIT 2026-12-02 (R-2): sticker pool ka koi cap nahi tha — har .sts par aik .webp,
    // kabhi delete nahi hota tha. Ab per-user cap: 50 stickers / 20 MB, sab se purane pehle delete.
    try {
        const dir = poolDir(conn);
        const names = Object.keys(idx).sort((a, b) => (idx[a].at || 0) - (idx[b].at || 0));
        let total = 0; const sizes = {};
        for (const n of names) { try { sizes[n] = fs.statSync(path.join(dir, n + '.webp')).size; total += sizes[n]; } catch (_) { sizes[n] = 0; } }
        while (names.length > 50 || total > 20 * 1024 * 1024) {
            const old = names.shift(); if (!old) break;
            total -= sizes[old] || 0;
            try { fs.unlinkSync(path.join(dir, old + '.webp')); } catch (_) {}
            delete idx[old];
        }
    } catch (_) {}
    fs.writeFileSync(path.join(poolDir(conn), 'index.json'), JSON.stringify(idx, null, 1));
}
const cleanName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_\-\u0600-\u06ff]/g, '').slice(0, 20);
function readSticker(conn, name) {
    const f = path.join(poolDir(conn), name + '.webp');
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
}
const isAnimatedWebp = (b) => b.includes(Buffer.from('ANIM')) || b.includes(Buffer.from('ANMF'));

// ---------- replied message nikalna ----------
function unwrap(m) {
    let x = m || {};
    for (let i = 0; i < 5; i++) {
        const nx = (x.ephemeralMessage || x.viewOnceMessage || x.viewOnceMessageV2 || x.viewOnceMessageV2Extension || x.documentWithCaptionMessage || x.editedMessage || {}).message;
        if (!nx) break; x = nx;
    }
    return x;
}
function getContext(mek) {
    // Command ephemeral/viewOnce wrapper ke andar ho ya kisi bhi type (text/photo/video caption)
    // mein ho — andar tak dhoondo. quotedMessage kabhi media (voice/video/sticker) reply par
    // halka/absent bhi ho sakta hai, stanzaId ho to bhi target mil jata hai.
    const msg = unwrap((mek && mek.message) || {});
    for (const k of Object.keys(msg)) {
        const v = msg[k];
        if (v && typeof v === 'object' && v.contextInfo && (v.contextInfo.quotedMessage || v.contextInfo.stanzaId)) return v.contextInfo;
    }
    return null;
}
// Target message ki type — voice (audio/ptt), video, sticker, photo, document, text sab valid hain.
function targetType(quoted) {
    const q = unwrap(quoted || {});
    if (q.audioMessage) return q.audioMessage.ptt ? 'voice' : 'audio';
    if (q.videoMessage) return 'video';
    if (q.stickerMessage) return 'sticker';
    if (q.imageMessage) return 'image';
    if (q.documentMessage) return 'document';
    if (q.conversation || q.extendedTextMessage) return 'text';
    if (q.contactMessage) return 'contact';
    if (q.locationMessage || q.liveLocationMessage) return 'location';
    if (q.pollCreationMessage || q.pollCreationMessageV3) return 'poll';
    const k = Object.keys(q).find(x => x !== 'messageContextInfo' && q[x] != null);
    return k ? k.replace(/Message$/, '') : 'unknown';
}
function quotedTarget(conn, mek, from) {
    const ci = getContext(mek);
    if (!ci) return null;
    const mine = numOf(conn.user && conn.user.id);
    const mineLid = numOf(conn.user && conn.user.lid);
    const part = ci.participant || '';
    const p = numOf(part);
    // LID FIX: participant ke saath alt (PN/LID) bhi check karo
    const alt = numOf(ci.participantAlt || ci.participantPn || '');
    if (!ci.stanzaId) return null;
    return {
        key: { remoteJid: from, id: ci.stanzaId, participant: part || undefined, fromMe: Boolean((p && (p === mine || p === mineLid)) || (alt && (alt === mine || alt === mineLid))) },
        // Quoted fallback ke liye unwrapped message (viewOnce/ephemeral wrapper quoted mein fail hota tha)
        message: unwrap(ci.quotedMessage || {}),
        type: targetType(ci.quotedMessage)
    };
}


// ---------- video / gif / photo -> sticker (WebP) ----------
function ffWebp(input, output, animated) {
    const vf = animated
        ? 'fps=15,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba'
        : 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba';
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
    if (animated) args.push('-t', '8');                       // max 8 sec (WhatsApp sticker limit)
    args.push('-vf', vf, '-an', '-vcodec', 'libwebp', '-lossless', '0', '-q:v', animated ? '45' : '70', '-compression_level', '4');
    if (animated) args.push('-loop', '0', '-preset', 'default');
    else args.push('-frames:v', '1');
    args.push(output);
    return new Promise((resolve, reject) => {
        const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} reject(new Error('ffmpeg timeout')); }, 60000);
        p.stderr.on('data', d => { err += d; });
        p.on('error', e => { clearTimeout(t); reject(e); });
        p.on('close', c => { clearTimeout(t); c === 0 ? resolve() : reject(new Error('ffmpeg: ' + err.trim().split('\n').slice(-2).join(' | '))); });
    });
}
async function toWebpSticker(buf, animated) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'));
    try {
        const inp = path.join(dir, 'in.bin'), out = path.join(dir, 'out.webp');
        fs.writeFileSync(inp, buf);
        await ffWebp(inp, out, animated);
        let r = fs.readFileSync(out);
        if (animated && r.length > 900 * 1024) {                // bohat bhaari ho to aur compress
            await ffWebp(inp, out, true).catch(() => {});
            r = fs.readFileSync(out);
        }
        return r;
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}


// ---------- CAPTURE (debug): asli WhatsApp sticker-reaction ka format pakadne ke liye ----------
// .srcapture on  -> phir apne phone se kisi message par STICKER REACTION lagao -> bytes data/sr-capture.log mein save.
// Bot ke halka sa proto.Message.decode hook se, sirf ON hone par kaam karta hai.
const CAP = { on: false };
const CAP_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'sr-capture.log');
try {
    const { proto } = require('@whiskeysockets/baileys');
    if (proto && proto.Message && !proto.Message.__srCap) {
        const origDecode = proto.Message.decode;
        proto.Message.decode = function (r, l) {
            const res = origDecode.call(this, r, l);
            if (CAP.on) {
                try {
                    const SKIP = new Set(['messageContextInfo', 'senderKeyDistributionMessage', 'conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'protocolMessage']);
                    const keys = Object.keys(res).filter(k => res[k] != null && !SKIP.has(k));
                    const st = res.stickerMessage, rc = res.reactionMessage;
                    // sirf kaam ki cheezein: reaction / sticker / koi anjaan field (native sticker-reaction inhi mein se ek hoga)
                    if ((rc || st || res.encReactionMessage || keys.length) && (Buffer.isBuffer(r) || r instanceof Uint8Array)) {
                        const strip = (o) => { try { return JSON.parse(JSON.stringify(o, (k, v) => (v && v.type === 'Buffer') || (typeof v === 'string' && v.length > 200) ? '[big]' : v)); } catch (_) { return null; } };
                        // DISK AUDIT 2026-12-02 (R-5): sr-capture.log append-only tha, koi cap nahi —
                        // CAP on rehne par har message aik line likhta tha. 1 MB se bari ho to truncate karo.
                        try { if (fs.existsSync(CAP_FILE) && fs.statSync(CAP_FILE).size > 1024 * 1024) fs.writeFileSync(CAP_FILE, ''); } catch (_) {}
                        fs.appendFileSync(CAP_FILE, JSON.stringify({ t: new Date().toISOString(), keys: Object.keys(res).filter(k => res[k] != null), reaction: rc ? strip(rc) : null, sticker: st ? strip({ ctx: st.contextInfo, animated: st.isAnimated, mime: st.mimetype }) : null, other: strip(Object.fromEntries(keys.filter(k => k !== 'reactionMessage' && k !== 'stickerMessage').map(k => [k, res[k]]))), hex: Buffer.from(r).toString('hex').slice(0, 6000) }) + '\n');
                    }
                } catch (_) {}
            }
            return res;
        };
        proto.Message.__srCap = true;
    }
} catch (_) {}
cmd({ pattern: 'srcapture', desc: 'Sticker-reaction format capture: .srcapture on|off|show', category: 'sticker', react: '🧪', use: '.srcapture on', filename: __filename },
async (conn, mek, m, ctx) => {
    const { args, reply, from } = ctx;
    if (!allowed(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const a = String(args[0] || '').toLowerCase();
    if (a === 'on') { CAP.on = true; return reply('🧪 Capture ON. Ab apne phone se kisi message par *sticker reaction* lagao. Phir `.srcapture show` likho.'); }
    if (a === 'off') { CAP.on = false; return reply('🧪 Capture OFF.'); }
    if (a === 'file') {
        if (!fs.existsSync(CAP_FILE)) return reply('📭 Abhi koi capture file nahi bani. Pehle `.srcapture on` karke phone se sticker reaction lagao.');
        return conn.sendMessage(from, { document: fs.readFileSync(CAP_FILE), mimetype: 'text/plain', fileName: 'sr-capture.log', caption: '🧪 Sticker-reaction capture log' }, { quoted: mek });
    }
    if (a === 'show') {
        let t = ''; try { t = fs.readFileSync(CAP_FILE, 'utf8').trim().split('\n').slice(-3).join('\n'); } catch (_) {}
        return reply(t ? '🧪 *Last captures:*\n```' + t.slice(0, 3500) + '```' : '📭 Abhi kuch capture nahi hua (reaction lagane ke baad dobara try karo).');
    }
    return reply('🧪 `.srcapture on` · `.srcapture show` · `.srcapture file` · `.srcapture off`');
});

// ---------- .sts ----------
cmd({
    pattern: 'sts',
    alias: ['savesticker', 'stsave', 'addsticker', 'ss'],
    desc: 'Sticker par reply karke save: .sts <name> | .sts list | .sts del <name> | .sts clear',
    category: 'sticker',
    react: '💾',
    use: '.sts <name>  (sticker par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply, from } = ctx;
    if (!allowed(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const sub = String(args[0] || '').toLowerCase();
    const idx = loadIndex(conn);
    const names = Object.keys(idx);

    if (sub === 'list' || sub === 'all') {
        if (!names.length) return reply('📭 Abhi koi sticker save nahi.\n\nSticker par reply karke `.sts <name>` likho.');
        return reply(`╭━━〔 🗂️ SAVED STICKERS 〕━━╮\n${names.map(n => `┃ ${idx[n].animated ? '✨' : '🖼️'} ${n}`).join('\n')}\n╰━━ 👤 Total: ${names.length} ━━╯\n\n👉 .rs 10  ·  .rs <name> 5  ·  .was`);
    }
    if (sub === 'del' || sub === 'delete' || sub === 'remove') {
        const n = cleanName(args[1]);
        if (!n || !idx[n]) return reply('❌ Ye naam save nahi. `.sts list` dekho.');
        delete idx[n]; try { fs.unlinkSync(path.join(poolDir(conn), n + '.webp')); } catch (_) {}
        saveIndex(conn, idx);
        return reply(`🗑️ *${n}* hata diya. Bache: ${Object.keys(idx).length}`);
    }
    if (sub === 'clear') {
        for (const n of names) { try { fs.unlinkSync(path.join(poolDir(conn), n + '.webp')); } catch (_) {} }
        saveIndex(conn, {});
        return reply('🧹 Saare saved stickers hata diye.');
    }

    // save  (sticker, VIDEO sticker, gif, video ya photo — sab par reply chalta hai)
    const ci = getContext(mek);
    const q = ci ? unwrap(ci.quotedMessage) : {};
    const st = q.stickerMessage;
    const vid = q.videoMessage, img = q.imageMessage;
    if (!st && !vid && !img) {
        return reply('💾 *STICKER SAVE*\n\nKisi *sticker / video sticker / video / gif / photo par reply* karke likho:\n`.sts <name>`  (jaise `.sts dog`)\n\n📋 `.sts list` · 🗑️ `.sts del <name>` · 🧹 `.sts clear`');
    }
    let name = cleanName(args.join(''));
    if (!name) { let i = names.length + 1; while (idx[String(i)]) i++; name = String(i); }
    try {
        const node = st || vid || img;
        const stream = await downloadContentFromMessage(node, st ? 'sticker' : (vid ? 'video' : 'image'));
        const chunks = []; for await (const c of stream) chunks.push(c);
        let buf = Buffer.concat(chunks);
        if (!buf.length) throw new Error('download nahi hua');
        if (!st) buf = await toWebpSticker(buf, Boolean(vid));      // video/gif -> animated sticker, photo -> static sticker
        fs.writeFileSync(path.join(poolDir(conn), name + '.webp'), buf);
        const replaced = Boolean(idx[name]);
        idx[name] = { animated: (st ? Boolean(st.isAnimated) : Boolean(vid)) || isAnimatedWebp(buf), at: Date.now() };
        saveIndex(conn, idx);
        const total = Object.keys(idx).length;
        const p = ctx.prefix || '.';
        return reply(
`╭━━〔 ✅ STICKER SAVED 〕━━╮
┃ 🏷️ Name: ${name}${replaced ? ' (purana badal diya)' : ''}
┃ ✨ Type: ${idx[name].animated ? 'Animated' : 'Static'}
┃ 👤 Total Saved: ${total}
╰━━━━━━━━━━━━━━╯

💡 *Ab kisi bhi message ko reply karke likho:*
👉 *${p}rs 5*  _(save kiye hue ${total} stickers ka Mixup/Combo react)_
👉 *${p}rs 10*  _(10 baar Mixup combo)_
👉 *${p}rs ${name} 5*  _(sirf "${name}" sticker 5 baar)_
👉 *${p}was*  _(single sticker reaction)_`);
    } catch (e) {
        return reply('❌ Save nahi hua: ' + (e.message || e));
    }
});


// ---------- sticker bhejna: NATIVE sticker-reaction (dost wale bot ka tareeqa) ----------
// v22: WhatsApp ka asli "sticker reaction" = stickerMessage + messageContextInfo.messageAssociation
//      { associationType: 11 (STICKER_ANNOTATION), parentMessageKey }. Is se sticker message ke KONE par
//      reaction ki tarah chipakta hai (reply/quote-box nahi banta). Har sticker FRESH upload hota hai —
//      purana prepared sticker dobara relay karo to WhatsApp chup-chaap drop kar deta hai.
//      Native fail ho (purana Baileys proto / server error) to apne aap purana border -> quoted tareeqa.
// Env RS_MODE = native (default) | border | quoted
let _nativeOk = null;
function nativeSupported() {
    if (_nativeOk !== null) return _nativeOk;
    try {
        const { proto } = require('@whiskeysockets/baileys');
        const f = proto && proto.MessageContextInfo && proto.MessageContextInfo.fields;
        _nativeOk = Boolean(proto && proto.MessageAssociation) || Boolean(f && f.messageAssociation);
        if (!_nativeOk) {
            // proto shakal alag ho to encode karke dekh lo ke field bachta hai ya nahi
            const enc = proto.MessageContextInfo.encode({ messageAssociation: { associationType: 11, parentMessageKey: { id: 'X' } } }).finish();
            _nativeOk = enc && enc.length > 0;
        }
    } catch (_) { _nativeOk = false; }
    return _nativeOk;
}

// Parent message ki key — LID-safe (dost wale srParentKey jaisa): bot ke apne message ka participant LID ho
// to fromMe false reh jata tha aur sticker ghalat key par lagta (phone par nazar hi nahi aata).
function parentKey(conn, from, target) {
    const k = target.key;
    const key = { remoteJid: from, fromMe: Boolean(k.fromMe), id: k.id };
    if ((String(from).endsWith('@g.us') || String(from).endsWith('@broadcast') || String(from).endsWith('@newsletter')) && k.participant) key.participant = k.participant;
    return key;
}

async function sendNative(conn, from, target, buf) {
    const { prepareWAMessageMedia } = require('@whiskeysockets/baileys');
    const animated = isAnimatedWebp(buf);
    const prepared = await prepareWAMessageMedia({ sticker: buf, isAnimated: animated }, { upload: conn.waUploadToServer });
    const stickerMsg = prepared && prepared.stickerMessage;
    if (!stickerMsg || !stickerMsg.directPath || !stickerMsg.mediaKey) throw new Error('sticker upload nahi hua');
    stickerMsg.isAnimated = animated;
    return conn.relayMessage(from, {
        messageContextInfo: { messageAssociation: { associationType: 11, parentMessageKey: parentKey(conn, from, target) } },
        stickerMessage: stickerMsg
    }, {});
}

async function sendSticker(conn, from, target, buf) {
    if (RS_MODE === 'native' && nativeSupported()) {
        try { return await sendNative(conn, from, target, buf); }
        catch (e) { console.log('[RS] native sticker-reaction fail, fallback:', e && e.message); }
    }
    if (RS_MODE !== 'quoted') {
        try {
            const me = jidNormalizedUser((conn.user && conn.user.id) || '');
            const part = target.key.participant ? jidNormalizedUser(target.key.participant) : (target.key.fromMe ? me : jidNormalizedUser(from));
            return await conn.sendMessage(from, { sticker: buf, contextInfo: { stanzaId: target.key.id, participant: part } });
        } catch (e) { /* neeche quoted fallback */ }
    }
    return conn.sendMessage(from, { sticker: buf }, { quoted: target });
}

// ---------- bhejne ka kaam (kai runs ek saath: alag messages / alag chats) ----------
const connIdOf = (conn) => numOf(conn && conn.user && conn.user.id) || 'default';
const runKeyOf = (conn, from, target) => `${connIdOf(conn)}|${from}|${target && target.key && target.key.id}`;
// Same message par dobara .rs = duplicate (null). Alag message/chat = naya run, block nahi.
function startRun(conn, from, target) {
    const key = runKeyOf(conn, from, target);
    if (running.has(key)) return null;
    const state = { stop: false, active: false, connId: connIdOf(conn), from, targetId: target.key.id, key };
    running.set(key, state);
    return state;
}
function finishRun(state) { if (state && running.get(state.key) === state) running.delete(state.key); }
// .rs stop = is chat ke saare runs; .rs stop all = is account ke saare chats ke runs.
function stopRuns(conn, from, all) {
    let n = 0;
    for (const st of running.values()) {
        if (st.connId !== connIdOf(conn)) continue;
        if (!all && st.from !== from) continue;
        if (!st.stop) { st.stop = true; n++; }
    }
    return n;
}
const activeCount = (connId) => [...running.values()].filter(st => st.connId === connId && st.active).length;

async function fire(conn, from, target, picks, mek, state) {
    state = state || startRun(conn, from, target);
    if (!state) return { sent: 0, stopped: false, duplicate: true };
    let sent = 0, failed = 0;
    try {
        // Ek account par ek waqt mein RS_MAX_CONCURRENT runs; zyada hon to queue mein rukte hain
        // (reject nahi hote) taake WhatsApp rate-limit/ban ka risk na bane.
        while (!state.stop && activeCount(state.connId) >= RS_MAX_CONCURRENT) await sleep(250);
        state.active = true;
        for (const buf of picks) {
            if (state.stop) break;
            try { await sendSticker(conn, from, target, buf); sent++; failed = 0; }
            catch (e) { failed++; if (failed >= 10) throw e; await sleep(Math.min(30000, 1500 * failed)); }   // WhatsApp rate-limit par ruk kar dobara
            // Jitne zyada runs saath chalein, gap utna bara — total speed mehfooz rehti hai.
            if (RS_DELAY) await sleep(RS_DELAY * Math.min(3, Math.max(1, activeCount(state.connId))));
        }
    } finally { state.active = false; finishRun(state); }
    return { sent, stopped: state.stop };
}

cmd({
    pattern: 'rs',
    alias: ['stickerreact', 'sreact', 'stickerreaction'],
    desc: 'Message par sticker reaction: .rs 5 (combo) | .rs <name> <times> | .rs stop',
    category: 'sticker',
    react: '⚡',
    use: '.rs <times>  |  .rs <name> <times>  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply, from } = ctx;
    if (!allowed(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const p = ctx.prefix || '.';
    if (String(args[0] || '').toLowerCase() === 'stop') {
        const all = String(args[1] || '').toLowerCase() === 'all';
        const n = stopRuns(conn, from, all);
        if (!n) return reply(all ? 'ℹ️ Abhi kahin koi sticker reaction nahi chal rahi.' : 'ℹ️ Is chat mein abhi koi sticker reaction nahi chal rahi.');
        return reply(`🛑 ${n} reaction${n > 1 ? 's' : ''} roki ja rahi ${n > 1 ? 'hain' : 'hai'}…`);
    }
    const help =
`╭━━〔 ⚡ STICKER REACTION (.rs) 〕━━╮
┃ ⚠️ Jis message par sticker react karna hai,
┃    us message ko *REPLY* karo!
┃
┃ 📌 *Syntax:*
┃ 👉 *${p}rs 5*  _(apne saved stickers ka Mixup/Combo)_
┃ 👉 *${p}rs 10*  _(10 baar combo)_
┃ 👉 *${p}rs <name> <times>*  _(jaise ${p}rs dog 5)_
┃ 👉 *${p}was*  _(single sticker reaction)_
┃ 👉 *${p}rs stop*  _(rok do · stop all = saari chats)_
┃ 🎤 Voice, 🎬 video, 🖼️ sticker/photo, text — sab par chalta hai
┃ 🔀 Ek saath kai messages/chats par bhi chal sakta hai
┃
┃ 💡 Saved stickers: *${p}sts list*
╰━━━━━━━━━━━━━━━━━━━━╯`;
    const target = quotedTarget(conn, mek, from);
    if (!target) return reply(help);
    // Sirf SAME message par duplicate roko; doosra message/chat ho to saath chalega.
    const state = startRun(conn, from, target);
    if (!state) return reply(`⏳ Isi message par pehle se reaction chal rahi hai. Rokne ke liye *${p}rs stop*`);

    const idx = loadIndex(conn);
    const names = Object.keys(idx);
    if (!names.length) { finishRun(state); return reply('📭 Pehle koi sticker save karo: sticker par reply karke `.sts <name>`'); }

    // parse: "<n>" = combo; "<name> <n>" = ek sticker n baar; "<name>" = ek baar
    let times, pool;
    const a0 = args[0], a1 = args[1];
    if (a0 && /^\d+$/.test(a0) && a1 === undefined) { times = parseInt(a0, 10); pool = names; }
    else if (a0 && /^\d+$/.test(a0) && a1 && /^\d+$/.test(a1) && idx[a0]) { times = parseInt(a1, 10); pool = [a0]; }
    else if (a0) {
        const n = cleanName(a0);
        if (!idx[n]) { finishRun(state); return reply(`❌ *${a0}* naam ka sticker save nahi.\n\n${help}\n\n🗂️ Saved: ${names.join(', ')}`); }
        times = a1 ? parseInt(a1, 10) : 1; pool = [n];
    } else { times = names.length; pool = names; }
    if (!Number.isFinite(times) || times < 1) { finishRun(state); return reply(help); }
    if (times > RS_MAX) times = RS_MAX;

    const bufs = pool.map(n => readSticker(conn, n)).filter(Boolean);
    if (!bufs.length) { finishRun(state); return reply('❌ Saved sticker file nahi mili — dobara `.sts <name>` se save karo.'); }
    const picks = (function* () { for (let i = 0; i < times; i++) yield bufs[i % bufs.length]; })();   // baari baari (Mixup) — lazy, bari ginti par bhi memory nahi bharti

    if (times >= 200) await reply(`⚡ *${times}* stickers bhej raha hoon (~${Math.ceil(times * (RS_DELAY + 250) / 1000)}s)…\nRokne ke liye *${p}rs stop*`);
    try {
        const r = await fire(conn, from, target, picks, mek, state);
        if (times >= 200 || r.stopped) await reply(`${r.stopped ? '🛑 Roka gaya' : '✅ Ho gaya'} — ${r.sent}/${times} stickers bheje.`);
    } catch (e) { finishRun(state); await reply('❌ Beech mein ruk gaya: ' + (e.message || e)); }
});

cmd({
    pattern: 'was',
    alias: ['wasticker', 'singlesticker', 'streact', 'freact', 'stickreact'],
    desc: 'Message par ek single sticker reaction: .was [name]',
    category: 'sticker',
    react: '🎯',
    use: '.was [name]  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply, from } = ctx;
    if (!allowed(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const target = quotedTarget(conn, mek, from);
    if (!target) return reply('🎯 Jis message par sticker react chahiye, usay *reply* karke `.was` (ya `.was <name>`) likho.');
    const idx = loadIndex(conn);
    const names = Object.keys(idx);
    if (!names.length) return reply('📭 Pehle koi sticker save karo: sticker par reply karke `.sts <name>`');
    let n = cleanName(args[0]);
    if (n && !idx[n]) return reply(`❌ *${args[0]}* save nahi. Saved: ${names.join(', ')}`);
    if (!n) n = names[Math.floor(Math.random() * names.length)];
    const buf = readSticker(conn, n);
    if (!buf) return reply('❌ Sticker file nahi mili — dobara save karo.');
    try { await sendSticker(conn, from, target, buf); }
    catch (e) { await reply('❌ ' + (e.message || e)); }
});

// Tests ke liye internals (dummy messages, network nahi).
module.exports = { getContext, unwrap, quotedTarget, targetType, parentKey, running, startRun, finishRun, stopRuns, runKeyOf };
