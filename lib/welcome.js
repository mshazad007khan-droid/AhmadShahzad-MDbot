// lib/welcome.js
// Group welcome / goodbye engine
//  - new member's profile picture inside a styled card
//  - Urdu shayari + stylish unicode fonts
//  - every setting is per group (and per session), saved in data/welcome.json
//  - placeholders: @user @group @count @date @time @shayari

const fs = require('fs');
const path = require('path');
const config = require('../config');
const settingsStore = require('./settings-store');   // welcome.json: atomic + corrupt-recovery (a5a8848d migration — require missing tha, is liye 'settingsStore is not defined')

const STORE_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'welcome.json');   // DATA_DIR = Railway volume

// ─────────────── stylish unicode fonts ───────────────
const FONT_NAMES = {
    0: ['Normal', 'Welcome'],
    1: ['Script Bold', '𝓦𝓮𝓵𝓬𝓸𝓶𝓮'],
    2: ['Bold', '𝐖𝐞𝐥𝐜𝐨𝐦𝐞'],
    3: ['Bold Italic', '𝑾𝒆𝒍𝒄𝒐𝒎𝒆'],
    4: ['Gothic Bold', '𝖂𝖊𝖑𝖈𝖔𝖒𝖊'],
    5: ['Sans Bold', '𝗪𝗲𝗹𝗰𝗼𝗺𝗲'],
    6: ['Monospace', '𝚆𝚎𝚕𝚌𝚘𝚖𝚎'],
    7: ['Small Caps', 'ᴡᴇʟᴄᴏᴍᴇ']
};
const OFFSETS = {
    1: [0x1D4D0, 0x1D4EA, null],
    2: [0x1D400, 0x1D41A, 0x1D7CE],
    3: [0x1D468, 0x1D482, null],
    4: [0x1D56C, 0x1D586, null],
    5: [0x1D5D4, 0x1D5EE, 0x1D7EC],
    6: [0x1D670, 0x1D68A, 0x1D7F6]
};
const SMALL_CAPS = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ';

function fancy(text, style) {
    const st = Number(style);
    if (!st) return String(text);
    let out = '';
    for (const ch of String(text)) {
        const c = ch.codePointAt(0);
        if (st === 7) {
            if (c >= 97 && c <= 122) out += SMALL_CAPS[c - 97];
            else if (c >= 65 && c <= 90) out += SMALL_CAPS[c - 65];
            else out += ch;
            continue;
        }
        const o = OFFSETS[st];
        if (!o) { out += ch; continue; }
        if (c >= 65 && c <= 90) out += String.fromCodePoint(o[0] + c - 65);
        else if (c >= 97 && c <= 122) out += String.fromCodePoint(o[1] + c - 97);
        else if (c >= 48 && c <= 57 && o[2]) out += String.fromCodePoint(o[2] + c - 48);
        else out += ch;
    }
    return out;
}

// ─────────────── Urdu shayari (original couplets) ───────────────
const WELCOME_SHAYARI = [
    'آپ آئے تو محفل میں رونق آ گئی،\nدل کی ہر دھڑکن خوشی سے گنگنا گئی۔',
    'خوش آمدید اے دوست، دل سے خوش آمدید،\nتیرے آنے سے ہر چہرہ ہوا پرامید۔',
    'پھولوں کی طرح مہکتے رہو ہر دم،\nہنستے مسکراتے رہو ہر دم۔',
    'دوستی کا یہ سفر یوں ہی چلتا رہے،\nدلوں میں پیار کا چراغ جلتا رہے۔',
    'دل کے دروازے کھلے ہیں تمہارے لیے،\nمحبت کے پھول بچھے ہیں تمہارے لیے۔',
    'یہ محفل تمہاری، یہ دوست بھی تمہارے،\nآؤ کہ ہم سب ہیں اب ساتھ تمہارے۔',
    'مسکراہٹ تمہاری سلامت رہے سدا،\nخوشیوں کا ساتھ تمہارا رہے سدا۔',
    'اللہ کرے یہ ساتھ سلامت رہے،\nمحبتوں کا یہ رشتہ قائم رہے۔',
    'عزت دو گے تو عزت پاؤ گے،\nمحبت بانٹو گے تو محبت پاؤ گے۔',
    'تمہارے آنے سے بزم میں بہار آئی ہے،\nہر دل میں خوشی کی لہر سی چھائی ہے۔'
];
const GOODBYE_SHAYARI = [
    'جاتے جاتے بھی دعا ہے ہماری،\nجہاں رہو خوش رہو، سلامت رہو۔',
    'یادوں میں تم رہو گے ہمیشہ،\nدعاؤں میں ہم رکھیں گے ہمیشہ۔',
    'خدا حافظ اے دوست، اللہ نگہبان،\nتمہارا سفر ہو خوشیوں کا کارواں۔',
    'کچھ لمحے تمہارے ساتھ اچھے گزرے،\nیہ یادیں دل میں تازہ رہیں گی ہمیشہ۔'
];

const pick = arr => arr[Math.floor(Math.random() * arr.length)];

// Har baar NAYI shayari: bade pool ki do alag misre (lines) random jod ke, ya poori tayyar shayari
const W_LINES = [
    'تیرے آنے سے محفل میں رونق آ گئی', 'دل کی بستی میں خوشیوں کی بہار آ گئی', 'خوش آمدید اے مہمانِ عزیز', 'آپ کے آنے سے ہر چہرہ کھل اٹھا',
    'پھولوں سے مہکتی ہے یہ بزم تیرے نام سے', 'دوستی کا چراغ روشن رہے ہر شام سے', 'مسکراہٹ تیری سلامت رہے ہر دم', 'یہ ساتھ ہمارا یوں ہی قائم رہے ہر دم',
    'محبتوں کے سفر میں خوش آمدید', 'ہم سب کے دل میں تیرے لیے جگہ ہے', 'چاند ستارے بھی تیرا استقبال کریں', 'خوشیاں تیرے قدم چومتی رہیں',
    'اس گروپ کی جان بن کر رہنا', 'عزت دینا اور عزت لینا یہاں کا اصول ہے', 'ہر دل عزیز بن کر رہنا', 'اپنا سمجھ کر ہنستے مسکراتے رہنا',
    'دعا ہے رب تجھے ہر خوشی دے', 'نئے رشتوں کی خوشبو مبارک ہو', 'تم آئے تو بزم میں بہار آئی', 'یہ دوستی کی محفل تمہیں مبارک ہو'
];
const G_LINES = [
    'جاتے ہوئے بھی دعا ہے ہماری', 'یادوں میں تم ہمیشہ رہو گے', 'جہاں رہو خوش رہو سلامت رہو', 'خدا حافظ اے دوست خدا نگہبان',
    'تمہاری کمی ہمیں یاد آئے گی', 'کچھ لمحے تیرے ساتھ یادگار رہے', 'دل سے دعا ہے تجھے ہر خوشی ملے', 'بچھڑنا بھی زندگی کا ایک رنگ ہے',
    'تیری مسکراہٹ یاد رہے گی', 'رب کرے تیرا سفر آسان ہو', 'محفل سے جا کر بھی دل میں رہنا', 'ملیں گے پھر کسی موڑ پر دعا ہے',
    'اللہ تجھے ہر غم سے بچائے', 'تیرا ساتھ اچھا رہا شکریہ', 'جہاں بھی رہو آباد رہو', 'دعاؤں میں ہمیں بھی یاد رکھنا'
];
function randomShayari(isWelcome) {
    const pool = isWelcome ? W_LINES : G_LINES;
    if (Math.random() < 0.3) return pick(isWelcome ? WELCOME_SHAYARI : GOODBYE_SHAYARI);
    let a = pick(pool), b = pick(pool), guard = 0;
    while (b === a && guard++ < 10) b = pick(pool);
    return `${a}،\n${b}۔`;
}
const shayariBlock = txt => `❝ ${String(txt).trim().split('\n').join('\n   ')} ❞`;

// ─────────────── per-group settings ───────────────
let store = null;
try { require('./mongo-state').onSync(() => { store = null; }); } catch (_) {}   // Mongo State v1
function load() {
    if (store) return store;
    store = settingsStore.loadJson(STORE_FILE, {});
    return store;
}
let saveTimer = null;
function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        const r = settingsStore.saveJson(STORE_FILE, store);
        if (!r.ok) console.error('[WELCOME] save failed:', r.code || '', r.message);
    }, 300);
}

const sessionNumber = conn => String(conn?.user?.id || '').split(':')[0].split('@')[0];
const keyOf = (conn, groupJid) => `${sessionNumber(conn)}|${groupJid}`;

function defaults() {
    return {
        welcome: String(config.WELCOME_ENABLE) !== 'false',
        goodbye: String(config.GOODBYE_ENABLE) !== 'false',
        wtext: config.WELCOME_MSG || null,
        gtext: config.GOODBYE_MSG || null,
        shayari: true,
        shayariText: null,
        font: 2,
        pic: true
    };
}
function getSettings(conn, groupJid) {
    return { ...defaults(), ...(load()[keyOf(conn, groupJid)] || {}) };
}
function setSetting(conn, groupJid, patch) {
    const all = load();
    const k = keyOf(conn, groupJid);
    all[k] = { ...(all[k] || {}), ...patch };
    save();
    return getSettings(conn, groupJid);
}

// ─────────────── text building ───────────────
function timeStrings() {
    const tz = config.TIME_ZONE || config.TIMEZONE || 'Asia/Karachi';
    const now = new Date();
    try {
        return {
            date: now.toLocaleDateString('en-GB', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' }),
            time: now.toLocaleTimeString('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit' })
        };
    } catch (_) {
        return { date: now.toDateString(), time: now.toTimeString().slice(0, 5) };
    }
}

function fill(template, vars) {
    return String(template)
        .replace(/@user/gi, vars.user)
        .replace(/@group/gi, vars.group)
        .replace(/@count/gi, String(vars.count))
        .replace(/@date/gi, vars.date)
        .replace(/@time/gi, vars.time)
        .replace(/@shayari/gi, vars.shayari);
}

function buildText(kind, s, vars) {
    const isWelcome = kind === 'welcome';
    const custom = isWelcome ? s.wtext : s.gtext;
    const poem = s.shayari
        ? shayariBlock(s.shayariText || randomShayari(isWelcome))
        : '';
    const v = { ...vars, shayari: poem };
    if (custom) return fill(custom, v);

    const f = s.font;
    const bot = config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
    const L = '┈━━━━━━━━━━━━━━━━━━┈';
    if (isWelcome) {
        const hello = pick([
            'Dil se khush aamdeed! 🌹', 'Aap ke aane se mehfil sajj gayi! ✨', 'Hamari family mein khush aamdeed! 💐', 'Aao, baitho, muskurao! 🥰'
        ]);
        return [
            '✦━━━━━━━━━━━━━━━━━━━━✦',
            `   👑 ${fancy('WELCOME', f)} 👑`,
            '✦━━━━━━━━━━━━━━━━━━━━✦',
            '',
            `╭━━〔 💎 ${fancy('NEW MEMBER', f)} 💎 〕━━⬣`,
            `┃ 🌸 ${fancy('User', f)} ➜ ${vars.user}`,
            `┃ 🏡 ${fancy('Group', f)} ➜ ${vars.group}`,
            `┃ 👥 ${fancy('Member', f)} ➜ #${vars.count}`,
            `┃ 📅 ${fancy('Date', f)} ➜ ${vars.date}`,
            `┃ 🕒 ${fancy('Time', f)} ➜ ${vars.time}`,
            '╰━━━━━━━━━━━━━━━━━━⬣',
            '',
            `🌟 ${hello}`,
            `📜 ${fancy('Rules', f)}: Izzat do, izzat lo 🤝 · Spam / links mana hain 🚫`,
            poem ? `\n${L}\n${poem}\n${L}` : '',
            '',
            `👑 ${fancy(bot, f)}`
        ].join('\n').replace(/\n{3,}/g, '\n\n');
    }
    const bye = pick([
        'Allah Hafiz, khush raho! 🤲', 'Aap ki kami mehsoos hogi 🥀', 'Jahan raho, salamat raho 🌹', 'Dua mein yaad rakhna 💫'
    ]);
    return [
        '✦━━━━━━━━━━━━━━━━━━━━✦',
        `   🥀 ${fancy('GOOD BYE', f)} 🥀`,
        '✦━━━━━━━━━━━━━━━━━━━━✦',
        '',
        `╭━━〔 💔 ${fancy('MEMBER LEFT', f)} 💔 〕━━⬣`,
        `┃ 👋 ${fancy('User', f)} ➜ ${vars.user}`,
        `┃ 🏡 ${fancy('Group', f)} ➜ ${vars.group}`,
        `┃ 👥 ${fancy('Now', f)} ➜ ${vars.count} ${fancy('members', f)}`,
        `┃ 🕒 ${fancy('Time', f)} ➜ ${vars.date} • ${vars.time}`,
        '╰━━━━━━━━━━━━━━━━━━⬣',
        '',
        `🥺 ${bye}`,
        poem ? `\n${L}\n${poem}\n${L}` : '',
        '',
        `👑 ${fancy(bot, f)}`
    ].join('\n').replace(/\n{3,}/g, '\n\n');
}

// ─────────────── owner photo (badge on the card) ───────────────
// Owner ki apni photo: har welcome / goodbye card par member ki DP ke saath chhoti gol photo ke roop mein.
const OWNER_DIR = path.join(path.dirname(STORE_FILE), 'welcome-owner');
try { require('./mongo-state').registerBlobDir('welcome-owner', OWNER_DIR); } catch (_) {}   // Mongo State v1
const ownerFile = conn => path.join(OWNER_DIR, sessionNumber(conn) + '.png');
const ownerOffFile = conn => path.join(OWNER_DIR, sessionNumber(conn) + '.off');

function hasOwnerPic(conn) { try { return fs.existsSync(ownerFile(conn)); } catch (_) { return false; } }
function ownerPicEnabled(conn) { try { return hasOwnerPic(conn) && !fs.existsSync(ownerOffFile(conn)); } catch (_) { return false; } }
function getOwnerPic(conn) {
    try { return ownerPicEnabled(conn) ? fs.readFileSync(ownerFile(conn)) : null; } catch (_) { return null; }
}
async function setOwnerPic(conn, buffer) {
    const sharp = require('sharp');
    const png = await sharp(buffer).resize(400, 400, { fit: 'cover' }).png().toBuffer();   // square, chhota
    fs.mkdirSync(OWNER_DIR, { recursive: true });
    fs.writeFileSync(ownerFile(conn), png);
    try { fs.unlinkSync(ownerOffFile(conn)); } catch (_) {}
    try { require('./mongo-state').noteBlobDir('welcome-owner'); } catch (_) {}
}
function setOwnerPicEnabled(conn, on) {
    if (!hasOwnerPic(conn)) return false;
    try {
        if (on) { try { fs.unlinkSync(ownerOffFile(conn)); } catch (_) {} }
        else { fs.mkdirSync(OWNER_DIR, { recursive: true }); fs.writeFileSync(ownerOffFile(conn), '1'); }
        return true;
    } catch (_) { return false; }
}
// naya pairing / logout: is session ke saare group welcome settings saaf
function resetSession(number) {
    try {
        const pre = String(number) + '|';
        const st = load();
        let changed = false;
        for (const k of Object.keys(st)) if (k.startsWith(pre)) { delete st[k]; changed = true; }
        if (changed) save();
    } catch (_) {}
}
function clearOwnerPic(conn) {
    try { fs.unlinkSync(ownerFile(conn)); } catch (_) {}
    try { fs.unlinkSync(ownerOffFile(conn)); } catch (_) {}
}

// ─────────────── picture card (DP inside a ring) ───────────────
const SILHOUETTE = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#2a1520"/>' +
    '<circle cx="150" cy="115" r="55" fill="#7a4a5c"/><path d="M40 300c0-70 50-110 110-110s110 40 110 110z" fill="#7a4a5c"/></svg>'
);

async function fetchBuffer(url) {
    const axios = require('axios');
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0' } });
    return Buffer.from(r.data);
}

async function getProfilePicture(conn, jids) {
    for (const jid of jids.filter(Boolean)) {
        for (const kind of ['image', 'preview']) {
            try {
                const url = await Promise.race([
                    conn.profilePictureUrl(jid, kind),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))
                ]);
                if (url) return await fetchBuffer(url);
            } catch (_) { /* no picture / private */ }
        }
    }
    return null;
}

const THEMES = {
    welcome: { b0: '#0b0b12', b1: '#1a1420', b2: '#2a1c0a', glow: '#ffd166', r0: '#fff3c4', r1: '#ffd166', r2: '#b8860b', soft: '#ffe29a', ink: '#241a05', ribbon: '★ VIP MEMBER ★', ico: 'crown' },
    goodbye: { b0: '#0d0a12', b1: '#1d1020', b2: '#2a0c16', glow: '#ff6b81', r0: '#ffe3e8', r1: '#ff8fa3', r2: '#a4243b', soft: '#ffd0d8', ink: '#2a0710', ribbon: '♥ FAREWELL ♥', ico: 'heart' }
};
async function makeCard({ dp, title, subtitle, owner, kind }) {
    const sharp = require('sharp');
    const T = THEMES[kind === 'goodbye' ? 'goodbye' : 'welcome'];
    const W = 1000, H = 640, D = 300;
    const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    // VIP / royal look: deep black-purple bg, GOLD ring + glow, crown above the photo, "VIP MEMBER" ribbon below it
    const bg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${T.b0}"/><stop offset=".5" stop-color="${T.b1}"/><stop offset="1" stop-color="${T.b2}"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${T.glow}" stop-opacity=".5"/><stop offset="1" stop-color="${T.glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${T.r0}"/><stop offset=".5" stop-color="${T.r1}"/><stop offset="1" stop-color="${T.r2}"/></linearGradient>
<linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${T.r0}"/><stop offset=".5" stop-color="${T.r1}"/><stop offset="1" stop-color="${T.r2}"/></linearGradient>
</defs>
<rect width="${W}" height="${H}" rx="40" fill="url(#g)"/>
<circle cx="500" cy="265" r="280" fill="url(#glow)"/>
<g fill="${T.r1}" fill-opacity=".45"><circle cx="110" cy="90" r="4"/><circle cx="880" cy="120" r="5"/><circle cx="170" cy="500" r="3"/><circle cx="840" cy="460" r="4"/><circle cx="260" cy="170" r="2.5"/><circle cx="740" cy="200" r="2.5"/></g>
<rect x="12" y="12" width="${W - 24}" height="${H - 24}" rx="34" fill="none" stroke="url(#gold)" stroke-width="4"/>
<rect x="26" y="26" width="${W - 52}" height="${H - 52}" rx="26" fill="none" stroke="${T.r1}" stroke-opacity=".25" stroke-width="2"/>
<circle cx="500" cy="265" r="${D / 2 + 16}" fill="none" stroke="url(#ring)" stroke-width="12"/>
${T.ico === 'heart' ? `<g transform="translate(500,70)" fill="url(#gold)" stroke="${T.r2}" stroke-width="2"><path d="M 0 22 C -60 -18 -34 -48 0 -20 C 34 -48 60 -18 0 22 Z"/></g>` : `<g transform="translate(500,78)" fill="url(#gold)" stroke="${T.r2}" stroke-width="2">
  <path d="M -46 18 L -46 -4 L -24 10 L 0 -26 L 24 10 L 46 -4 L 46 18 Z"/>
  <circle cx="-46" cy="-8" r="6"/><circle cx="0" cy="-30" r="7"/><circle cx="46" cy="-8" r="6"/>
</g>`}
<g font-family="DejaVu Sans, Arial, Helvetica, sans-serif" text-anchor="middle">
<rect x="365" y="432" width="270" height="40" rx="20" fill="url(#gold)"/>
<text x="500" y="459" font-size="24" font-weight="bold" fill="${T.ink}" letter-spacing="3">${T.ribbon}</text>
<text x="500" y="536" font-size="74" font-weight="bold" fill="url(#gold)" letter-spacing="8">${esc(title)}</text>
<text x="500" y="590" font-size="30" fill="${T.soft}">${esc(subtitle)}</text></g></svg>`;

    const mask = Buffer.from(`<svg width="${D}" height="${D}"><circle cx="${D / 2}" cy="${D / 2}" r="${D / 2}" fill="#fff"/></svg>`);
    let face;
    try { face = await sharp(dp || SILHOUETTE).resize(D, D, { fit: 'cover' }).png().toBuffer(); }
    catch (_) { face = await sharp(SILHOUETTE).resize(D, D).png().toBuffer(); }
    const round = await sharp(face).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();

    const layers = [{ input: round, left: (W - D) / 2, top: 120 }];

    // Owner ki photo: member ki DP ke neeche-right kone par chhoti gol badge
    if (owner) {
        try {
            const OD = 130, ox = 575, oy = 305;                    // top-left of the badge
            const oMask = Buffer.from(`<svg width="${OD}" height="${OD}"><circle cx="${OD / 2}" cy="${OD / 2}" r="${OD / 2}" fill="#fff"/></svg>`);
            const oFace = await sharp(owner).resize(OD, OD, { fit: 'cover' }).png().toBuffer();
            const oRound = await sharp(oFace).composite([{ input: oMask, blend: 'dest-in' }]).png().toBuffer();
            const oRing = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${OD + 24}" height="${OD + 24}"><circle cx="${(OD + 24) / 2}" cy="${(OD + 24) / 2}" r="${OD / 2 + 7}" fill="${T.b0}" stroke="${T.r1}" stroke-width="6"/></svg>`);
            layers.push({ input: oRing, left: ox - 12, top: oy - 12 });
            layers.push({ input: oRound, left: ox, top: oy });
        } catch (e) { console.error('[WELCOME] owner badge skipped:', e.message); }
    }

    return sharp(Buffer.from(bg)).composite(layers).png().toBuffer();
}

// ─────────────── main sender ───────────────
const recent = new Map();

async function sendNotice(conn, kind, groupJid, memberJid, memberNumber, opts = {}) {
    const s = getSettings(conn, groupJid);
    let groupName = 'Group', count = 0;
    try {
        const meta = await Promise.race([
            conn.groupMetadata(groupJid),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))
        ]);
        groupName = meta.subject || groupName;
        count = (meta.participants || []).length;
    } catch (_) { /* keep defaults */ }

    const t = timeStrings();
    const vars = { user: '@' + memberNumber, group: groupName, count, date: t.date, time: t.time };
    const text = buildText(kind, s, vars);
    const mentions = [opts.mentionJid || memberJid];

    if (s.pic) {
        try {
            const dp = await getProfilePicture(conn, [memberJid, opts.altJid]);
            const card = await makeCard({
                dp,
                owner: getOwnerPic(conn),
                kind,
                title: kind === 'welcome' ? 'WELCOME' : 'GOOD BYE',
                subtitle: kind === 'welcome' ? `Member #${count}` : 'We will miss you'
            });
            return await conn.sendMessage(groupJid, { image: card, caption: text, mentions });
        } catch (e) {
            console.error('[WELCOME] card failed, sending plain profile photo:', e.message);
            try {
                const dp2 = await getProfilePicture(conn, [memberJid, opts.altJid]);
                if (dp2) return await conn.sendMessage(groupJid, { image: dp2, caption: text, mentions });
            } catch (_) {}
        }
    }
    return conn.sendMessage(groupJid, { text, mentions });
}

async function handleGroupParticipants(conn, update) {
    // v13.2: action ka naam / shape alag-alag WhatsApp versions mein badal jata hai — sab ko 'add' / 'remove' mein badlo
    let action = String((update && update.action) || '').toLowerCase();
    if (['invite', 'join', 'joined', 'linked_group_join', 'membership_approval_request'].includes(action)) action = 'add';
    if (['leave', 'left'].includes(action)) action = 'remove';
    console.log(`[WELCOME] event action=${update && update.action} group=${update && update.id} members=${((update && update.participants) || []).length}`);
    if (action !== 'add' && action !== 'remove') return;
    const groupJid = update.id;
    if (!groupJid || !groupJid.endsWith('@g.us')) return;
    const s = getSettings(conn, groupJid);
    if (action === 'add' && !s.welcome) { console.log('[WELCOME] welcome OFF is group mein (.welcome on karo)'); return; }
    if (action === 'remove' && !s.goodbye) { console.log('[WELCOME] goodbye OFF is group mein (.goodbye on karo)'); return; }

    const me = sessionNumber(conn);
    // naye WhatsApp mein member ka id LID (@lid) aa sakta hai — asli number group metadata se dhoondho
    let metaParts = null;
    if ((update.participants || []).some(x => String(typeof x === 'string' ? x : x.id || '').endsWith('@lid') && (typeof x === 'string' || !x.phoneNumber))) {
        try { metaParts = (await Promise.race([conn.groupMetadata(groupJid), new Promise((_, r) => setTimeout(() => r(new Error('t')), 6000))])).participants || []; } catch (_) {}
    }
    console.log(`[WELCOME] ${action} in ${groupJid} -> ${(update.participants || []).length} member(s)`);
    for (const p of update.participants || []) {
        const jid = typeof p === 'string' ? p : (p.id || p.phoneNumber || p.jid);
        let alt = typeof p === 'string' ? null : (p.phoneNumber && p.phoneNumber !== jid ? p.phoneNumber : null);
        if (!alt && metaParts && String(jid).endsWith('@lid')) {
            const hit = metaParts.find(x => x.id === jid || x.lid === jid);
            if (hit && hit.phoneNumber) alt = hit.phoneNumber;
        }
        if (!jid) continue;
        const number = String(alt || jid).split('@')[0].split(':')[0];
        if (number === me) continue;

        const dedupe = `${me}|${groupJid}|${jid}|${action}`;
        if (recent.has(dedupe) && Date.now() - recent.get(dedupe) < 20000) continue;
        recent.set(dedupe, Date.now());
        if (recent.size > 500) recent.clear();

        try { await sendNotice(conn, action === 'add' ? 'welcome' : 'goodbye', groupJid, jid, number, { altJid: alt, mentionJid: alt || jid }); }
        catch (e) {
            console.error('[WELCOME] send failed:', e.message);
            try {   // aakhri koshish: seedha chhota text
                const mj = alt || jid;
                await conn.sendMessage(groupJid, { text: action === 'add' ? `🌸 Welcome @${number}! Group mein khush aamdeed 💖` : `🥀 Allah hafiz @${number}... 💔`, mentions: [mj] });
            } catch (e2) { console.error('[WELCOME] fallback failed:', e2.message); }
        }
    }
}

module.exports = {
    FONT_NAMES, fancy, WELCOME_SHAYARI, GOODBYE_SHAYARI,
    getSettings, setSetting, buildText, makeCard, sendNotice, handleGroupParticipants, sessionNumber,
    fetchBuffer, resetSession, hasOwnerPic, ownerPicEnabled, getOwnerPic, setOwnerPic, setOwnerPicEnabled, clearOwnerPic
};
