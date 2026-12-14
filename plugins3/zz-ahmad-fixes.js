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
// Research (2026-12-14, user live test: square-stretch se shakal dab gayi — woh
// tareeqa HATA diya, ab kabhi stretch/crop/background default nahi):
//  • Doosre MD bots ka classic fullpp (Flash-MD waghera): Jimp scaleToFit(720,720)
//    = asal aspect, lambi side 720, phir raw iq xmlns w:profile:picture type set,
//    picture type=image. Un ke resize helper img ke saath preview buffer bhi
//    banata hai (purani shakl mein dono children jate thay: image + preview;
//    WhatsApp XMPP reference mein bhi set par image+preview dono hain).
//  • Baileys forks (RennZSync {full:true}) bhi sirf 640x640 crop skip karke asal
//    size/quality bhejte hain — koi khaas attr nahi. whatsmeow: size bara ho to
//    406 not-acceptable; square lazmi honay ka koi saboot nahi mila.
//  • Hamari pichli ladder sirf EK picture child bhejti thi aur aakhir mein
//    square STRETCH par girti thi — wahi distorted DP user ko mili.
// v3 root cause (2026-12-15 audit): iq attrs.to '@s.whatsapp.net' tha —
// Baileys rc14 S_WHATSAPP_NET = 's.whatsapp.net' (bina @) bhejta hai, aur
// self ke liye target attr bhi nahi bhejta. Galat to = har raw attempt
// reject (nonacceptable), ladder kitni bhi sahi ho. Saath preview child
// full-size wahi jpeg tha (preview chhota thumbnail hota hai) aur
// fit720/long1080/width640 whatsmeow 640x640 limit se bare thay (406).
// Ab: to='s.whatsapp.net', fit640-first asal-aspect ladder, pehle
// Baileys-shaped image-only, phir chhota preview (fit96) wala attempt.
// v4 famous-bot research (2026-12-15, live: saari ladder reject):
//  • Silva setdp khud 1080x1920 chhod kar 640 square par gaya: server
//    image child mein sirf square reliably accept karta hai. Toxic-MD/
//    Flash-MD fullpp fit720 image-only hai, reject par chup chaap
//    updateProfilePicture square-crop fallback — "full lag gayi" asal
//    mein aksar wahi square hoti hai.
//  • Asal full mechanism panoramic hai (innovatorssoft/baileys-beta
//    updatePanoramaProfilePicture, static read only): EK iq mein do
//    children — picture type=image 640x640 cover (gol avatar/thumbnail)
//    + picture type=fullsize poori photo asal aspect, maxWidth 720,
//    jpeg q80. Server square image accept karta hai, fullsize poori
//    photo updated clients par bina crop/side-background dikhti hai.
//  • generateProfilePictureFull dims: landscape width 720, portrait
//    width 324 — doosra pano attempt wahi size.
// Ab pehle pano attempts (to ke teen famous variants), phir classic
// fit720/fit640 image-only. Square-stretch/side-bg default kabhi nahi;
// gol thumbnail ka center-cover sirf avatar hai, fullsize poori hai.
// Sab reject hon to imaandaar short Urdu error — dabaa kar square NAHI lagayegi.
// v5 (2026-12-15 live: "upload ho gayi kehta hai halanke hoti nahi, boht der
// baad kehta hai"): do masle thay — (a) SAARI attempt images (cover+full720+
// full324+poori ladder) pehle sequentially banti thi, pehli try us ke baad;
// (b) success sirf sock.query resolve par tha, photo asal mein badli ya nahi
// check hi nahi hota tha — pehla attempt malformed to='@s.whatsapp.net' tha
// jo ack de kar ignore ho sakta hai = fake success. Ab: attempts LAZY hain
// (sirf jo attempt chalega usi ki image banti hai, shared images memo),
// sahi to='s.whatsapp.net' wala pano variant SAB SE PEHLE, har query 8s
// timeout, aur success SIRF tab jab profilePictureUrl pehle se badla ho
// (before/after compare) — ack milay magar photo na badle to agla variant,
// sab aise hon to imaandaar short Urdu error, fake "ho gayi" kabhi nahi.
// v6 (2026-12-15 01:53 live: phir "accept nahi ki"): proven-accepted shakl sirf
// Baileys updateProfilePicture hai — iq to=s.whatsapp.net type=set
// xmlns=w:profile:picture, EK picture type=image 640x640, sharp jpeg q50
// (limited-range yuv420p, chhoti file), self par target attr NAHI (amarula
// port note: self par target bhejo to server jawab hi nahi deta = hamara
// pano-target variant 8s latakta tha), preview/fullsize proven nahi.
// v5 ki har attempt is shakl se kai cheezon mein alag thi: pano720 portrait
// fullsize 720x1280 (height 720 se bari = oversize 406), ffmpeg yuvj420p
// full-range + q:v 5 (bari file, sharp q50 se bilkul alag encode), non-square
// image child (Silva setdp saboot: server image mein sirf square reliably
// leta hai), aur aakhri fit320 ka 406 pehle ack-unverified ko chhupa kar
// "accept nahi ki" dikhata tha — asal codes nazar hi nahi aate thay.
// Ab har attempt EK variable badalta hai, sab se achi full pehle:
//  1 pano-fit720        image cover640 + fullsize fit-720x720-box (portrait
//                       406x720), encode sharp-jaisa (yuv420p, halki quality)
//  2 pano-fit720+prev   wahi + chhota preview child (XMPP set shakl)
//  3 pano324            portrait fullsize width324 (generateProfilePictureFull)
//  4 fit640             classic fullpp asal-aspect image-only, sahi encode
//  5 fit640+preview     wahi + preview
// target variant HATA diya (hang saboot). SAB SE BARI GALTI v3/v5 ki thi:
// Baileys rc14 S_WHATSAPP_NET asal mein '@s.whatsapp.net' hai (@ ke saath,
// scratch deps mein static verify) — encoder use JID_PAIR (khaali user +
// server) banata hai, jabke 's.whatsapp.net' sirf dictionary token string
// banta hai, JID nahi. v3 ne sahi @ ko "galat" keh kar hata diya tha, is
// liye us ke baad har raw attempt reject hua (square mode Baileys fallback
// se bach jata tha). Ab default to='@s.whatsapp.net' (exact Baileys shakl),
// ek hedge attempt plain-to ke saath bhi hai taake codes se pata chale.
// Square-crop diagnostic
// auto NAHI lagta (user ne dabbi/crop DP mana ki hai) — us ke bajaye har
// attempt ka code short reply mein aata hai (pano-fit720:406 waghera) aur
// blur option user khud chun sakta hai. Ack-unverified baad ke 406 se
// chhupta nahi. Verify: image URL na mile to preview URL se compare.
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
            fc = `[0:v]split[a][b];[a]scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},gblur=sigma=30,eq=brightness=-0.06:saturation=1.1[bg];[b]${fit}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[o]`;
        }
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-filter_complex', fc, '-map', '[o]', '-frames:v', '1', '-q:v', '6', out]);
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
            if (!m) return resolve(null);
            let width = Number(m[1]), height = Number(m[2]);
            // EXIF rotation 90/270 ho to ffmpeg photo ghuma kar scale karta hai;
            // dims swap na hon to asal-aspect scale bhi photo daba deta hai.
            const rot = out.match(/rotation of (-?\d+)/) || out.match(/rotate\s*:\s*(-?\d+)/);
            if (rot && Math.abs(Number(rot[1])) % 180 === 90) [width, height] = [height, width];
            resolve({ width, height });
        });
    });
}
// Dimension ladder: SIRF asal aspect — stretch/crop/background kabhi nahi.
// preview='none'  -> sirf image child (Baileys updateProfilePicture wali shakl)
// preview='small' -> image + chhota preview child (fit96, asal aspect)
// 1) fit640          whatsmeow limit (<=640x640) ke andar, image-only
// 2) fit640+preview  wahi size, chhota preview saath
// 3) fit720          classic fullpp size, image-only (640 reject ho to)
// 4) fit480          chhota, image-only
// 5) fit480+preview  chhota + preview
// 6) fit320          sab se chhota aakhri koshish
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
function previewDims(width, height) {
    const scale = 96 / Math.max(width, height);
    return { width: even(width * scale), height: even(height * scale) };
}
// Panoramic fullsize dims: poori photo asal aspect, width+height box cap
// (upscale nahi). Sirf width cap se portrait 720x1280 banta tha — height
// oversize, 406 ki sab se mazboot wajah. Box cap: portrait 406x720.
function panoDims(srcW, srcH, maxWidth = 720, maxHeight = 720) {
    if (!srcW || !srcH) return null;
    const scale = Math.min(1, maxWidth / srcW, maxHeight / srcH);
    return { width: even(srcW * scale), height: even(srcH * scale) };
}
function ladderDims(srcW, srcH) {
    if (!srcW || !srcH) return [];
    const long = Math.max(srcW, srcH);
    const scaled = (label, scale, preview) => ({ label, width: even(srcW * scale), height: even(srcH * scale), preview });
    const all = [
        scaled('fit640', 640 / long, 'none'),
        scaled('fit640+preview', 640 / long, 'small'),
        scaled('fit720', 720 / long, 'none'),
        scaled('fit480', 480 / long, 'none'),
        scaled('fit480+preview', 480 / long, 'small'),
        scaled('fit320', 320 / long, 'none')
    ];
    const seen = new Set(), out = [];
    for (const d of all) {
        const k = d.width + 'x' + d.height + ':' + d.preview;
        if (seen.has(k)) continue;
        seen.add(k); out.push(d);
    }
    return out;
}

// photo ko exact WxH jpeg bana do (W/H hamesha asal aspect se aate hain — stretch nahi)
async function makeSized(buffer, width, height) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vf', `scale=${width}:${height}:flags=lanczos,format=yuv420p`, '-frames:v', '1', '-q:v', '8', '-map_metadata', '-1', out]);
        return fs.readFileSync(out);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

// dims na parhe jayen to ffmpeg khud asal-aspect fit640 bana de (stretch nahi)
async function makeFit(buffer, maxSide = 640) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vf', `scale=${maxSide}:${maxSide}:force_original_aspect_ratio=decrease:flags=lanczos,format=yuv420p`, '-frames:v', '1', '-q:v', '8', '-map_metadata', '-1', out]);
        const img = fs.readFileSync(out);
        const dims = await probeDims(out);
        return { img, width: dims ? dims.width : 0, height: dims ? dims.height : 0 };
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

// gol avatar/thumbnail ke liye 640x640 center-cover (panoramic image child).
// Ye sirf thumbnail hai — poori photo fullsize child mein bina crop jati hai.
async function makeCover(buffer, size = 640) {
    const dir = path.join(os.tmpdir(), 'ufpp-' + crypto.randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-vf', `scale=${size}:${size}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size}:${size},format=yuv420p`, '-frames:v', '1', '-q:v', '10', '-map_metadata', '-1', out]);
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
    if (!dims) throw new Error('photo size nahi parha gaya');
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
// attempts = [{label,width,height,img?,preview?,fullsize?,to?,target?,allowBaileys?,build?}]
// build = async () => ({img,fullsize?,preview?}) LAZY: image sirf tab banti hai
// jab attempt asal mein chale — pehla kamyaab ho to baqi ffmpeg kaam hota hi nahi.
// preview buffer ho to doosra child picture type=preview bhi jata hai (chhota thumbnail).
// attrs.to = '@s.whatsapp.net' (Baileys rc14 S_WHATSAPP_NET, @ ke saath —
// encoder JID_PAIR banata hai); self par target attr nahi.
// Har query 8s timeout (Baileys default ~60s tak latka sakta tha = "boht der").
// FAKE SUCCESS NAHI: query ack kaafi nahi — profilePictureUrl before/after
// compare hota hai, success SIRF photo asal mein badalne par. Ack milay magar
// URL wahi purana ho to woh variant ignore hua samjho, agla variant chalao.
// Full mode mein Baileys square fallback NAHI — sab fail hon to error, dabbi photo nahi.
function ufppTimeout(promise, ms, label) {
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out')), ms))
    ]);
}
async function fetchPPUrl(sock, jid, timeoutMs = 5000, kind = 'image') {
    if (!sock || typeof sock.profilePictureUrl !== 'function') return null;
    try { return (await ufppTimeout(sock.profilePictureUrl(jid, kind), timeoutMs, 'pp-url')) || null; }
    catch (_) { return null; }
}
async function setOwnPP(sock, jid, attempts, opts = {}) {
    const queryTimeoutMs = opts.queryTimeoutMs || 8000;
    const verifyDelays = opts.verifyDelays || [0, 700];
    // image URL na mile (privacy/token) to preview URL se compare — warna
    // ack kamyaab ho kar bhi verify kabhi pass nahi hota tha
    let ppKind = 'image';
    let before = await fetchPPUrl(sock, jid, 5000, ppKind);
    if (!before) { ppKind = 'preview'; before = await fetchPPUrl(sock, jid, 5000, ppKind); }
    console.log('[UFPP] verify-before kind=' + ppKind + ' pp=' + (before ? 'present' : 'absent'));
    // ack ke baad photo badli? thora propagation time de kar dobara dekho
    const verifyChanged = async () => {
        for (const d of verifyDelays) {
            if (d) await sleep(d);
            const after = await fetchPPUrl(sock, jid, 5000, ppKind);
            if (after && after !== before) return true;
        }
        return false;
    };
    const results = [];   // har attempt ka code — reply/log diagnostic ke liye
    let lastErr = null, lastAcked = null, ackErr = null;
    for (let i = 0; i < attempts.length; i++) {
        const a = attempts[i];
        let built;
        try { built = a.build ? { ...a, ...(await a.build()) } : a; }
        catch (e) {
            const info = ppErrorInfo(e); lastErr = e;
            results.push(a.label + ':build');
            console.log(`[UFPP] attempt=${i + 1}/${attempts.length} label=${a.label} result=build-error category=${info.category} msg=${info.msg.slice(0, 120)}`);
            continue;
        }
        const content = [{ tag: 'picture', attrs: { type: 'image' }, content: built.img }];
        if (built.fullsize) content.push({ tag: 'picture', attrs: { type: 'fullsize' }, content: built.fullsize });
        if (built.preview) content.push({ tag: 'picture', attrs: { type: 'preview' }, content: built.preview });
        const attrs = { to: a.to || '@s.whatsapp.net', type: 'set', xmlns: 'w:profile:picture' };
        if (a.target) attrs.target = jid;
        const logBase = `[UFPP] attempt=${i + 1}/${attempts.length} label=${a.label} size=${built.width || a.width}x${built.height || a.height} bytes=${built.img.length} fullsize=${built.fullsize ? built.fullsize.length : 0} preview=${built.preview ? built.preview.length : 0} to=${attrs.to} target=${a.target ? 1 : 0}`;
        try {
            await ufppTimeout(sock.query({ tag: 'iq', attrs, content }), queryTimeoutMs, 'ufpp query');
        } catch (e) {
            const info = ppErrorInfo(e);
            lastErr = e;
            results.push(a.label + ':' + (info.code || info.category));
            console.log(`${logBase} result=error code=${info.code || '-'} category=${info.category} msg=${info.msg.slice(0, 120)}`);
            if (info.category === 'permission') break;   // size badalne se permission nahi milegi
            continue;
        }
        const changed = await verifyChanged();
        console.log(`${logBase} result=ack verify=${changed ? 'changed' : 'unchanged'}`);
        if (changed) return { ...built, attempt: i + 1, verified: true };
        results.push(a.label + ':ack-unverified');
        lastAcked = { ...built, attempt: i + 1 };
        ackErr = new Error('photo change verify nahi hua');
        ackErr.ufppUnverified = true;
        lastErr = ackErr;
    }
    // Baileys fallback SIRF explicit square modes ke liye (input pehle se square hai,
    // is liye us ka crop photo nahi dabata). Full mode yahan kabhi nahi aata.
    const sq = attempts.find(a => a.allowBaileys);
    if (sq && typeof sock.updateProfilePicture === 'function' && ppErrorInfo(lastErr).category !== 'permission') {
        try {
            const built = sq.build ? { ...sq, ...(await sq.build()) } : sq;
            await ufppTimeout(sock.updateProfilePicture(jid, built.img, { width: sq.width, height: sq.height }), queryTimeoutMs, 'ufpp baileys');
            const changed = await verifyChanged();
            console.log(`[UFPP] attempt=baileys label=${sq.label} size=${sq.width}x${sq.height} bytes=${built.img.length} result=ack verify=${changed ? 'changed' : 'unchanged'}`);
            if (changed) return { ...built, attempt: 'baileys', verified: true };
            results.push('baileys:ack-unverified');
            lastAcked = { ...built, attempt: 'baileys' };
            ackErr = new Error('photo change verify nahi hua');
            ackErr.ufppUnverified = true;
            lastErr = ackErr;
        } catch (e) {
            const info = ppErrorInfo(e);
            results.push('baileys:' + (info.code || info.category));
            console.log(`[UFPP] attempt=baileys label=${sq.label} size=${sq.width}x${sq.height} result=error code=${info.code || '-'} category=${info.category} msg=${info.msg.slice(0, 120)}`);
            lastErr = e;
        }
    }
    // Aakhri recheck: kisi ack ka asar dair se nazar aaya ho to wohi asal success hai
    if (lastAcked && await verifyChanged()) {
        console.log('[UFPP] verify-late changed label=' + lastAcked.label);
        return { ...lastAcked, verified: true };
    }
    // ack-unverified baad ke 406 se na chhupe: photo lag chuki ho sakti hai,
    // wohi khabar sab se ahem hai. Codes har haal mein saath jate hain.
    const finalErr = ackErr || lastErr || new Error('not-acceptable');
    finalErr.ufppResults = results;
    console.log('[UFPP] failed results=' + results.join(' '));
    throw finalErr;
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
        // LAZY attempts: har attempt ki image sirf tab banti hai jab woh chale.
        // Shared images (cover/full720/ladder sizes) memo — dobara ffmpeg nahi.
        const memo = new Map();
        const once = (k, fn) => { if (!memo.has(k)) memo.set(k, Promise.resolve().then(fn)); return memo.get(k); };
        let attempts;
        if (mode === 'circle' || mode === 'blur' || mode === 'white' || mode === 'black') {
            // square canvas option bhi 640 par (800 server reject kar sakta hai)
            const sqMode = mode === 'circle' ? 'blur' : mode, sqScale = mode === 'circle' ? 0.8 : 1;
            attempts = [{
                label: mode + '640', width: 640, height: 640, allowBaileys: true,
                build: async () => ({
                    img: await once('sq640', () => makeSquare(buf, sqMode, 640, sqScale)),
                    preview: await once('sq96', () => makeSquare(buf, sqMode, 96, sqScale)).catch(() => null)
                })
            }];
        } else {
            const src = await probeBuffer(buf);
            console.log('[UFPP] mode=' + mode + ' src=' + (src ? src.width + 'x' + src.height : 'unknown') + ' srcBytes=' + buf.length);
            attempts = [];
            if (src && src.width && src.height) {
                // v6: har attempt EK variable badalta hai, best full pehle.
                // target variant nahi (self par target = server jawab nahi
                // deta). to default '@s.whatsapp.net' = exact Baileys rc14
                // S_WHATSAPP_NET. fullsize 720x720 BOX ke andar.
                const pdBox = panoDims(src.width, src.height, 720, 720);
                const cover = () => once('cover', () => makeCover(buf, 640));
                const fullBox = () => once('fullBox', () => makeSized(buf, pdBox.width, pdBox.height));
                const prevSq = () => once('prev96', () => makeCover(buf, 96)).catch(() => null);
                if (pdBox) {
                    attempts.push({ label: 'pano-fit720', width: pdBox.width, height: pdBox.height,
                        build: async () => ({ img: await cover(), fullsize: await fullBox(), preview: null }) });
                    attempts.push({ label: 'pano-fit720+preview', width: pdBox.width, height: pdBox.height,
                        build: async () => ({ img: await cover(), fullsize: await fullBox(), preview: await prevSq() }) });
                    // hedge: plain-to shakl (mex/ping mein chalti hai) — images
                    // memo hain, sirf ek query ka kharcha, codes faisla karenge
                    attempts.push({ label: 'pano-fit720-plain', width: pdBox.width, height: pdBox.height, to: 's.whatsapp.net',
                        build: async () => ({ img: await cover(), fullsize: await fullBox(), preview: null }) });
                    // portrait: generateProfilePictureFull wali width324 shakl
                    if (src.height > src.width) {
                        const pd324 = panoDims(src.width, src.height, 324, 720);
                        if (pd324.width !== pdBox.width || pd324.height !== pdBox.height) {
                            attempts.push({ label: 'pano324', width: pd324.width, height: pd324.height,
                                build: async () => ({ img: await cover(), fullsize: await once('full324', () => makeSized(buf, pd324.width, pd324.height)), preview: null }) });
                        }
                    }
                }
            }
            // classic fullpp asal-aspect image child (sahi encode ke saath);
            // fit720 oversize aur fit320 hata diye — 406 aaye to chhota
            // non-square bhi wahi dega, waqt zaya hota tha
            const dims = ladderDims(src && src.width, src && src.height)
                .filter(d => ['fit640', 'fit640+preview', 'fit480'].includes(d.label));
            if (!dims.length && !attempts.length) {
                // size na parha jaye to ffmpeg se asal-aspect fit640 — square dabaa kar kabhi nahi
                attempts.push({
                    label: 'fit640-auto', width: 0, height: 0,
                    build: async () => { const fit = await makeFit(buf, 640); return { img: fit.img, preview: null, width: fit.width, height: fit.height }; }
                });
            }
            for (const d of dims) {
                attempts.push({
                    ...d,
                    build: async () => {
                        const img = await once(d.width + 'x' + d.height, () => makeSized(buf, d.width, d.height));
                        let preview = null;
                        if (d.preview === 'small') {
                            const pd = previewDims(d.width, d.height);
                            preview = await once('p' + pd.width + 'x' + pd.height, () => makeSized(buf, pd.width, pd.height));
                        }
                        return { img, preview };
                    }
                });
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
        const why = e && e.ufppUnverified ? 'WhatsApp ne photo accept ki lekin profile par change nazar nahi aaya — dobara try karo.'
            : cat === 'size-reject' ? 'WhatsApp ne poori (bina crop) photo accept nahi ki, is liye dabaa kar square nahi lagayi. Chaho to ' + p + 'ufpp blur likh kar try karo.'
            : cat === 'permission' ? 'WhatsApp ne permission nahi di — thori dair baad try karo.'
            : cat === 'network' ? 'Connection ka masla hai — dobara try karo.'
            : 'Dobara try karo, na ho to dusri photo lagao.';
        const codes = (e && e.ufppResults && e.ufppResults.length) ? '\n🔎 ' + e.ufppResults.join(' · ') : '';
        return reply('❌ DP nahi lagi. ' + why + codes);
    }
});

module.exports = { makeSquare, makeFull, makeSized, makeFit, makeCover, ladderDims, previewDims, panoDims, setOwnPP, ppErrorInfo, fetchPPUrl, ufppTimeout };
