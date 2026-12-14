// plugins/zz-ahmad-fixes.js  (zz = sab se aakhir mein load hota hai, isliye purane versions ko override karta hai)
//   .antibot on|off|status|allow|unallow   — group mein dusron ke bot pakdo (warn -> remove)
//   .count <N> [down]  /  .count stop      — N message (1..N) usi chat mein
//   .getpp [number | @user | reply]        — profile photo
//   .ufpp                                  — apni profile photo POORI, bina crop, bina background (photo par reply karke)
const { cmd } = require('../ahmadcore');
const config = require('../config');
const antibot = require('../lib/antibot');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const numOf = (jid) => String(jid || '').split('@')[0].split(':')[0];
const P = () => config.PREFIX || '.';

function mentionedOf(mek) {
    const msg = mek && mek.message || {};
    for (const k of Object.keys(msg)) {
        const ci = msg[k] && msg[k].contextInfo;
        if (ci && ci.mentionedJid && ci.mentionedJid.length) return ci.mentionedJid;
    }
    return [];
}

// ═══════════════════════════ .antibot ═══════════════════════════
cmd({
    pattern: 'antibot',
    alias: ['antibots', 'botblock', 'nobot'],
    desc: 'Group mein dusron ke bot pakdo: pehle warn, dobara aaye to remove',
    category: 'group',
    react: '🛡️',
    use: '.antibot on | off | status | allow @user | unallow @user',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { reply, args, isGroup, from, isAdmins, isOwner, isBotAdmins } = ctx;
    if (!isGroup) return reply('⛔ Ye command sirf group mein chalti hai.');
    if (!(isAdmins || isOwner)) return reply('⛔ Ye command sirf group admin / bot owner chala sakta hai.');
    const a = String(args[0] || '').toLowerCase();
    if (['on', 'enable', 'true', '1'].includes(a)) {
        antibot.setOn(conn, from, true);
        return reply(
`🛡️ *ANTI BOT ON*

Ab agar is group mein kisi ne apna bot lagaya hua hua:
1️⃣ Pehli baar → *warning* (apna bot private karo)
2️⃣ Dobara bot ka message → *group se remove*

${isBotAdmins ? '✅ Main admin hu — remove kar sakta hu.' : '⚠️ Main abhi *admin nahi hu* — remove ke liye mujhe admin banao.'}
👑 Group admins par ye rule lagu nahi hota.
Band karne ke liye: ${P()}antibot off`);
    }
    if (['off', 'disable', 'false', '0'].includes(a)) { antibot.setOn(conn, from, false); return reply('🛡️ *ANTI BOT OFF*'); }
    if (['allow', 'unallow'].includes(a)) {
        const jid = mentionedOf(mek)[0] || (m.quoted && (m.quoted.sender || m.quoted.participant)) || '';
        const n = numOf(jid) || String(args[1] || '').replace(/\D/g, '');
        if (!n) return reply(`Kis ko? ${P()}antibot ${a} @user (ya reply karke)`);
        antibot.allow(conn, from, n, a === 'allow');
        antibot.resetWarn(conn, from, n);
        return reply(a === 'allow' ? `✅ @${n} ka bot ab allowed hai.` : `✅ @${n} ab allowed list se hata diya.`);
    }
    return reply(
`🛡️ *ANTI BOT:* ${antibot.isOn(conn, from) ? '🟢 ON' : '🔴 OFF'}
⚠️ Warn hue members: ${antibot.warnCount(conn, from)}
✅ Allowed: ${antibot.allowed(conn, from).length}

${P()}antibot on
${P()}antibot off
${P()}antibot allow @user`);
});

// ═══════════════════════════ .count ═══════════════════════════
const COUNT_MAX = Number(process.env.COUNT_MAX || 1000);
const counters = new Map();   // chat -> { stop: bool }

cmd({
    pattern: 'count',
    alias: ['counting'],
    desc: 'Jitna likho utne message (1,2,3...) usi chat mein bhejo',
    category: 'tools',
    react: '🔢',
    use: '.count 100  |  .count 20 down  |  .count stop',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { reply, args, from, isOwner, isAdmins, command } = ctx;
    // FIX: .cd pehle timer tha (fresh-pack wala countdown), lekin is file ka
    // `count` pattern usay bhi apne andar khainch leta tha (alias merge),
    // is liye .cd number bhejne lag gaya tha. Ab .cd se timer hi chalega.
    if (String(command || '').toLowerCase() === 'cd') {
        const sec = Math.min(10, Math.max(3, parseInt(ctx.q) || 5));
        await reply(`⏳ *Countdown: ${sec}*`);
        setTimeout(() => { conn.sendMessage(from, { text: `⏰ *Time up!* (${sec} seconds)` }, { quoted: mek }).catch(() => {}); }, sec * 1000);
        return;
    }
    if (!(isOwner || isAdmins || !ctx.isGroup)) return reply('⛔ Group mein ye sirf admin / owner chala sakta hai.');
    const a0 = String(args[0] || '').toLowerCase();
    if (['stop', 'cancel', 'band'].includes(a0)) {
        const c = counters.get(from);
        if (!c) return reply('ℹ️ Is chat mein koi count nahi chal raha.');
        c.stop = true;
        return reply('🛑 Count rok diya.');
    }
    const n = parseInt(a0, 10);
    if (!n || n < 1) return reply(`🔢 *COUNT*\n\n${P()}count 100  → 1 se 100 tak message\n${P()}count 20 down → 20 se 1 tak\n${P()}count stop → rok do\n\nMax: ${COUNT_MAX}`);
    const total = Math.min(n, COUNT_MAX);
    if (counters.has(from)) return reply(`⏳ Is chat mein count pehle se chal raha hai. Rokne ke liye ${P()}count stop`);
    const down = args.slice(1).some(x => /^(down|reverse|ulta)$/i.test(x));
    const state = { stop: false };
    counters.set(from, state);
    if (n > COUNT_MAX) await reply(`ℹ️ Max ${COUNT_MAX} tak hi bhej sakta hu, ${COUNT_MAX} bhej raha hu.`);
    try {
        for (let i = 1; i <= total && !state.stop; i++) {
            const val = down ? total - i + 1 : i;
            await conn.sendMessage(from, { text: String(val) });
            await sleep(650 + Math.floor(Math.random() * 450));   // thora random gap (WhatsApp spam-block se bachne ke liye)
        }
        if (!state.stop) await conn.sendMessage(from, { text: `✅ Count poora: ${total}` });
    } finally { counters.delete(from); }
});

// ═══════════════════════════ .getpp ═══════════════════════════
function normalizeNumber(raw) {
    let n = String(raw || '').replace(/\D/g, '');
    if (!n) return '';
    if (n.startsWith('00')) n = n.slice(2);
    const cc = String(config.DEFAULT_COUNTRY_CODE || '92');
    if (n.startsWith('0')) n = cc + n.slice(1);
    else if (n.length === 10 && n.startsWith('3')) n = cc + n;
    return n;
}
async function ppUrl(conn, jid) {
    for (const type of ['image', 'preview']) {
        try { const u = await conn.profilePictureUrl(jid, type); if (u) return u; } catch (_) {}
    }
    return null;
}

cmd({
    pattern: 'getpp',
    alias: ['pp', 'dp', 'getdp', 'profilepic', 'ppuser'],
    desc: 'Kisi ki profile photo nikalo (reply / @tag / number)',
    category: 'tools',
    react: '🖼️',
    use: '.getpp  |  .getpp 923001234567  |  .getpp @user  (ya reply karke)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { reply, args, from, isGroup, sender } = ctx;
    try {
        let jid = null, label = '';
        const numArg = args.find(x => /\d{6,}/.test(x.replace(/\D/g, '')) && !/^@/.test(x)) || args.join('');
        const men = mentionedOf(mek)[0];
        if (men) jid = men;
        else if (/\d{6,}/.test(String(numArg).replace(/\D/g, ''))) { const n = normalizeNumber(numArg); if (n) jid = n + '@s.whatsapp.net'; }
        else if (m.quoted && (m.quoted.sender || m.quoted.participant)) jid = m.quoted.sender || m.quoted.participant;
        else jid = isGroup ? sender : from;      // DM mein samne wale ki, group mein tumhari apni
        if (!jid) return reply('❌ Kiski photo? Number likho ya reply karo.');
        label = '@' + numOf(jid);
        const url = await ppUrl(conn, jid);
        if (!url) return reply(`❌ ${label} ki profile photo nahi mili (photo nahi lagi, ya privacy settings mein hide hai).`);
        await conn.sendMessage(from, { image: { url }, caption: `🖼️ *PROFILE PHOTO*\n👤 ${label}`, mentions: [jid] }, { quoted: mek });
    } catch (e) {
        return reply('❌ Profile photo nikalne mein error: ' + (e.message || e));
    }
});

// ═══════════════════════════ .ufpp (full profile photo, no crop) ═══════════════════════════
// Research (2026-12-14, live not-acceptable ke baad): WhatsApp server profile photo
// mein bari/non-square photo reliably accept NAHI karta — Silva khud 1080x1920 try
// karke 640x640 par wapis gaya ("WhatsApp only accepts square profile pictures"),
// whatsmeow ke mutabiq size 640x640 ya us se chhota, warna 406 not-acceptable.
// 1920 lambi side wali pehli koshish isi liye reject hui. Ab dimension LADDER hai:
// pehle asal aspect ke chhote size (640 fit, phir width 640), phir 1080 lambi side,
// aakhir mein square STRETCH (1080, phir 640) — stretch mein poori photo square
// frame mein bhar jati hai, side par blur/white/black background kabhi nahi aata,
// DP tap karne par poori photo dikhti hai. Har attempt [UFPP] log hota hai.
// Modes: (default) full/raw = ladder | circle/blur/white/black = square canvas (sirf option)
// Har PAIRED bot user apni hi photo badal sakta hai.
const { isSessionUser } = require('../lib/premium-check');
const vipui = require('../lib/vipui');

function ffmpegBin() { return require('../lib/ffq').ffmpegBin(); }
function runFfmpeg(args) { return require('../lib/ffq').run(ffmpegBin(), args, 60000); }

// photo ko bina kaate square bana do. scale = photo canvas ka kitna hissa ghere (1 = poora, 0.8 = chhoti, gol mein bhi poori dikhe)
async function makeSquare(buffer, mode = 'blur', size = 800, scale = 1) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        const fitPx = Math.max(64, Math.round(size * scale));
        const fit = `scale=${fitPx}:${fitPx}:force_original_aspect_ratio=decrease:flags=lanczos`;
        let fc;
        if (mode === 'white' || mode === 'black') {
            fc = `[0:v]${fit},pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=${mode}[o]`;
        } else {
            fc = `[0:v]split[a][b];[a]scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},gblur=sigma=30,eq=brightness=-0.06:saturation=1.1[bg];[b]${fit}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuvj420p[o]`;
        }
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-filter_complex', fc, '-map', '[o]', '-frames:v', '1', '-q:v', '2', out]);
        return fs.readFileSync(out);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

function probeDims(file) {
    return new Promise((resolve) => {
        const { spawn } = require('child_process');
        const pr = spawn(ffmpegBin(), ['-hide_banner', '-i', file], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        pr.stdout.on('data', d => { out += d; }); pr.stderr.on('data', d => { out += d; });
        pr.on('error', () => resolve(null));
        pr.on('close', () => {
            const m = out.match(/Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
            resolve(m ? { width: Number(m[1]), height: Number(m[2]) } : null);
        });
    });
}
// Dimension ladder: server jo size accept kare wahi lag jaye, background kabhi nahi.
// 1) fit640   asal aspect, dono side <=640 (whatsmeow limit ke andar)
// 2) width640 asal aspect, width 640 height scaled (portrait ke liye)
// 3) long1080 asal aspect, lambi side 1080
// 4) stretch1080 poori photo 1080x1080 square mein bhari hui (koi side background nahi)
// 5) stretch640  poori photo 640x640 (square, sab se reliable accept)
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
function ladderDims(srcW, srcH) {
    if (!srcW || !srcH) return [{ label: 'stretch640', width: 640, height: 640, stretch: true }];
    const long = Math.max(srcW, srcH);
    const scaled = (label, scale, stretch) => ({ label, width: even(srcW * scale), height: even(srcH * scale), stretch: !!stretch });
    const all = [
        scaled('fit640', 640 / long),
        { label: 'width640', width: 640, height: even(640 * srcH / srcW), stretch: false },
        scaled('long1080', 1080 / long),
        { label: 'stretch1080', width: 1080, height: 1080, stretch: true },
        { label: 'stretch640', width: 640, height: 640, stretch: true }
    ];
    const seen = new Set(), out = [];
    for (const d of all) {
        const k = d.width + 'x' + d.height;
        if (seen.has(k)) continue;
        seen.add(k); out.push(d);
    }
    return out;
}

// photo ko exact WxH jpeg bana do (aspect ladder decide karta hai; stretch par poori photo bharti hai, crop/background nahi)
async function makeSized(buffer, width, height) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vf', `scale=${width}:${height}:flags=lanczos,format=yuvj420p`, '-frames:v', '1', '-q:v', '3', '-map_metadata', '-1', out]);
        return fs.readFileSync(out);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

async function probeBuffer(buffer) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in');
        fs.writeFileSync(inp, buffer);
        return await probeDims(inp);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

// purana naam (tests/back-compat): asal aspect, lambi side maxLong
async function makeFull(buffer, maxLong = 640) {
    const dims = await probeBuffer(buffer);
    if (!dims) { const img = await makeSized(buffer, 640, 640); return { img, width: 640, height: 640 }; }
    const scale = maxLong / Math.max(dims.width, dims.height);
    const width = even(dims.width * scale), height = even(dims.height * scale);
    return { img: await makeSized(buffer, width, height), width, height };
}

function ppErrorInfo(e) {
    const msg = String((e && e.message) || e || '');
    const code = (e && e.output && e.output.statusCode) || (e && e.data && (e.data.code || e.data.status)) || null;
    let category = 'unknown';
    if (/not-acceptable|406/i.test(msg) || code === 406) category = 'size-reject';
    else if (/not-authorized|forbidden|401|403/i.test(msg) || code === 401 || code === 403) category = 'permission';
    else if (/timed? ?out|connection|closed|network|econn/i.test(msg)) category = 'network';
    return { msg, code, category };
}

// Ladder chalaao: har attempt seedha w:profile:picture iq (Baileys ka 640 crop bypass).
// attempts = [{label,width,height,img}]; aakhir mein Baileys updateProfilePicture 640 square par.
async function setOwnPP(sock, jid, attempts) {
    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
        const a = attempts[i];
        try {
            await sock.query({ tag: 'iq', attrs: { to: '@s.whatsapp.net', type: 'set', xmlns: 'w:profile:picture' }, content: [{ tag: 'picture', attrs: { type: 'image' }, content: a.img }] });
            console.log(`[UFPP] attempt=${i + 1}/${attempts.length} label=${a.label} size=${a.width}x${a.height} bytes=${a.img.length} result=ok`);
            return { ...a, attempt: i + 1 };
        } catch (e) {
            const info = ppErrorInfo(e);
            lastErr = e;
            console.log(`[UFPP] attempt=${i + 1}/${attempts.length} label=${a.label} size=${a.width}x${a.height} bytes=${a.img.length} result=error code=${info.code || '-'} category=${info.category} msg=${info.msg.slice(0, 120)}`);
            if (info.category === 'permission') break;   // size badalne se permission nahi milegi
        }
    }
    // aakhri koshish: Baileys ka apna tareeqa sab se chhote square par (q50 re-encode, size masla ho to ye chal sakta hai)
    const sq = attempts[attempts.length - 1];
    if (sq && typeof sock.updateProfilePicture === 'function' && ppErrorInfo(lastErr).category !== 'permission') {
        try {
            await sock.updateProfilePicture(jid, sq.img, { width: sq.width, height: sq.height });
            console.log(`[UFPP] attempt=baileys label=${sq.label} size=${sq.width}x${sq.height} bytes=${sq.img.length} result=ok`);
            return { ...sq, attempt: 'baileys' };
        } catch (e) {
            const info = ppErrorInfo(e);
            console.log(`[UFPP] attempt=baileys label=${sq.label} size=${sq.width}x${sq.height} bytes=${sq.img.length} result=error code=${info.code || '-'} category=${info.category} msg=${info.msg.slice(0, 120)}`);
            lastErr = e;
        }
    }
    throw lastErr || new Error('not-acceptable');
}

async function imageFrom(m, mek) {
    const grab = async (msg) => {
        if (!msg) return null;
        let inner = msg;
        for (let i = 0; i < 4; i++) {
            const nx = (inner.viewOnceMessageV2 || inner.viewOnceMessage || inner.ephemeralMessage || inner.documentWithCaptionMessage || {}).message;
            if (!nx) break; inner = nx;
        }
        const media = inner.imageMessage || (inner.documentMessage && /^image\//.test(inner.documentMessage.mimetype || '') ? inner.documentMessage : null);
        if (!media) return null;
        const stream = await downloadContentFromMessage(media, 'image');
        const chunks = []; for await (const c of stream) chunks.push(c);
        return Buffer.concat(chunks);
    };
    if (m.quoted && m.quoted.message) { const r = await grab(m.quoted.message).catch(() => null); if (r) return r; }
    const ci = (() => { const msg = mek.message || {}; for (const k of Object.keys(msg)) { const v = msg[k]; if (v && typeof v === 'object' && v.contextInfo && v.contextInfo.quotedMessage) return v.contextInfo; } return null; })();
    if (ci) { const r = await grab(ci.quotedMessage).catch(() => null); if (r) return r; }
    return grab(mek.message).catch(() => null);
}

// Jis ne command di uska apna session (taake wohi apni photo badle, kisi aur ki nahi)
function ownSockFor(conn, ctx) {
    const clean = (v) => numOf(v).replace(/\D/g, '');
    if (ctx.isMe) return conn;
    const ids = [ctx.senderNumber, ctx.sender, ctx.senderAlt].map(clean).filter(Boolean);
    const socks = global.activeSockets;
    if (ids.length && socks && typeof socks.forEach === 'function') {
        let found = null;
        socks.forEach((sock, key) => {
            if (found || !sock || !sock.user) return;
            const mine = [clean(sock.user.id), clean(sock.user.lid), clean(key)].filter(Boolean);
            if (ids.some(i => mine.includes(i))) found = sock;
        });
        if (found) return found;
    }
    return (ctx.isOwner || ctx.isCreator) ? conn : null;
}

cmd({
    pattern: 'ufpp',
    alias: ['upff', 'fullpp', 'fullprofile', 'setfullpp', 'nocroppp'],
    desc: 'Apni profile photo bina crop kiye (poori photo) lagao',
    category: 'tools',          // (owner nahi) — har paired bot user apni photo badal sake; check neeche khud hota hai
    react: '🖼️',
    use: '.ufpp  (photo par reply karke ya photo ke caption mein — poori photo, bina crop)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { reply, args } = ctx;
    const sock = ownSockFor(conn, ctx);
    if (!sock && !isSessionUser(ctx)) return reply('⛔ Ye command sirf bot se paired (connected) user chala sakta hai — jis ka number bot se juda ho.');
    const target = sock || conn;
    const p = P();
    const buf = await imageFrom(m, mek);
    if (!buf) {
        return reply(vipui.box('UFPP · FULL DP', [
            '🖼️ Kisi *photo par reply* karke likho:',
            '',
            `➜ *${p}ufpp*  ${vipui.smallCaps('poori photo, bina crop, bina background')}`,
            '',
            '✨ Sirf *apni* profile photo badalti hai.'
        ], { icon: '🖼️' }));
    }
    const mode = (args.find(x => /^(full|circle|blur|white|black|raw)$/i.test(x)) || 'full').toLowerCase();
    try {
        conn.sendMessage(ctx.from, { react: { text: '⏳', key: mek.key } }).catch(() => {});
        const me = String(target.user.id).split(':')[0].split('@')[0] + '@s.whatsapp.net';
        let attempts;
        if (mode === 'circle' || mode === 'blur' || mode === 'white' || mode === 'black') {
            // square canvas option bhi 640 par (800 server reject kar sakta hai)
            const img = await makeSquare(buf, mode === 'circle' ? 'blur' : mode, 640, mode === 'circle' ? 0.8 : 1);
            attempts = [{ label: mode + '640', width: 640, height: 640, img }];
        } else {
            const src = await probeBuffer(buf);
            console.log('[UFPP] mode=' + mode + ' src=' + (src ? src.width + 'x' + src.height : 'unknown') + ' srcBytes=' + buf.length);
            attempts = [];
            for (const d of ladderDims(src && src.width, src && src.height)) {
                attempts.push({ ...d, img: await makeSized(buf, d.width, d.height) });
            }
        }
        const done = await setOwnPP(target, me, attempts);
        console.log('[UFPP] done label=' + done.label + ' size=' + done.width + 'x' + done.height);
        conn.sendMessage(ctx.from, { react: { text: '✅', key: mek.key } }).catch(() => {});
        const label = { full: 'Poori photo (bina crop, bina background)', circle: 'Poori photo (gol mein bhi)', blur: 'Blur background', white: 'White background', black: 'Black background', raw: 'Poori photo (bina crop)' }[mode];
        return conn.sendMessage(ctx.from, { text: vipui.box('DP UPDATED', [`✅ Profile photo badal gayi`, `🎨 Style ➜ ${label}`, '', `💡 ${p}ufpp = poori photo bina crop`], { icon: '🖼️' }) }, { quoted: mek });
    } catch (e) {
        await conn.sendMessage(ctx.from, { react: { text: '❌', key: mek.key } }).catch(() => {});
        const cat = ppErrorInfo(e).category;
        const why = cat === 'size-reject' ? 'WhatsApp ne photo ka size accept nahi kiya — dusri photo try karo.'
            : cat === 'permission' ? 'WhatsApp ne permission nahi di — thori dair baad try karo.'
            : cat === 'network' ? 'Connection ka masla hai — dobara try karo.'
            : 'Dobara try karo, na ho to dusri photo lagao.';
        return reply('❌ DP nahi lagi. ' + why);
    }
});

module.exports = { makeSquare, makeFull, makeSized, ladderDims, setOwnPP, ppErrorInfo };
