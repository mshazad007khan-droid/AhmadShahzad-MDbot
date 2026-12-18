// plugins/carousel-menu.js
// Swipe-able carousel menu (cards) with tappable command buttons + pagination.
//   .cmenu / .menu  -> ek hi swipe carousel (info card + har category ka card). Page/Next button nahi.
// Agar fail ho jaye to khud-ba-khud normal text menu bhej deta hai.

const fs = require('fs');
const path = require('path');
const { cmd, commands } = require('../ahmadcore');
const config = require('../config');
const { getBotPic } = require('../lib/botpic');
const langMod = require('../lib/language');

// User ki language (per-user .botlanguage setting) — ctx/mek se sender nikalo
// FIX (.chelp Urdu — 662d2edc ke render tests ne fullListMessages ko seedha
//   lang dekar check kiya tha; live handler yahan se lang nikalta hai):
//   Purana code sirf mek.key.participant || mek.key.remoteJid dekhta tha —
//   LID user ke liye ye sirf LID hota hai, phone number sirf alt fields
//   (participantAlt / participantPn / remoteJidAlt / senderPn) ya ctx ke
//   senderNumber / senderAlt mein hota hai. LID se phone sirf lid-alias.json
//   se milta tha — file gum / save fail / restart ke baad cold cache ho to
//   lookup miss -> chup-chaap default Urdu (koi warning nahi).
//   Ab ctx + mek.key ke saare identifiers ek object mein getLang() ko do —
//   lib/language keyOf() us mein se phone chunta hai (alias file ki zaroorat
//   nahi) aur LID<->phone joda bhi seekh leta hai. Sirf tabhi alias par
//   bharosa rehta hai jab message mein phone kahin bhi na ho.
function langOf(ctx, mek) {
    try {
        const key = (mek && mek.key) || null;
        const alt = (ctx && ctx.senderAlt)
            || (key && (key.participantAlt || key.participantPn || key.remoteJidAlt || key.senderPn))
            || '';
        const who = {
            senderNumber: (ctx && ctx.senderNumber) || '',
            senderAlt: alt,
            sender: (ctx && ctx.sender) || (key && (key.participant || key.remoteJid)) || '',
        };
        return langMod.getLang(who);
    } catch (_) { return 'ur'; }
}
// Urdu mein pehle jaisa styled label, doosri language mein translated text
const langLabel = (word, key, lang) => lang === 'ur' ? smallCaps(word) : langMod.t(key, lang);

// ---------- settings (yahan se badlein) ----------
const CMDS_PER_CARD = 6;        // ek card mein kitni commands (list + buttons)
const CARDS_PER_PAGE = 8;       // ek page par command cards (WhatsApp max 10 cards: info + nav ke liye jagah)
const CATEGORY_ICONS = {
    main: '🏠', general: '🏠', settings: '⚙️', pair: '🔗', channel: '📢', sticker: '🏷️',
    owner: '👑', customize: '🎨', host: '🔗', group: '👥', download: '📥', music: '🎵', anime: '🎌', fun: '🎮',
    games: '🎲', love: '💞', emotions: '😊', islamic: '🕌', tools: '🧰', utility: '🛠️',
    image: '🖼️', system: '💻', search: '🔎', misc: '📦', personal: '👤',
    textfx: '🔤', calc: '🧮', funzone: '🎉', extra: '✨', video: '🎬', prank: '😈', voice: '🎙️', voicechange: '🗣️', ai: '🤖', name: '✍️', videoedit: '🎞️', photoedit: '🖼️', audioedit: '🎧', kashmir: '🏔️'
};
const CATEGORY_ORDER = ['owner', 'customize', 'host', 'voice', 'voicechange', 'kashmir', 'video', 'prank', 'group', 'ai', 'download', 'music', 'tools', 'sticker', 'videoedit', 'photoedit', 'audioedit',
    'fun', 'islamic', 'anime', 'name', 'games', 'love', 'emotions', 'main', 'general', 'settings', 'utility', 'image', 'system', 'search', 'misc', 'textfx', 'calc', 'funzone'];
const TOP_COMMANDS = ['song', 'video', 'play', 'tiktok', 'fb', 'ig', 'ytmp3', 'ai', 'sticker', 'vv', 'tts', 'bgmusicvoice', 'prank', 'ping', 'alive', 'owner', 'menu'];
// -------------------------------------------------

const PREFIX = () => config.PREFIX || '.';
// command ke saath chhota (bracket) hint, jaise ".URL2 (Uguu)" — cmd({ menuHint: 'Uguu' })
const hintOf = (name) => { try { const c = commands.find(x => x.pattern === name); return c && c.menuHint ? ` (${c.menuHint})` : ''; } catch (_) { return ''; } };
const botName = () => String(config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃').trim();

function uptimeText() {
    let s = Math.floor(process.uptime());
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    s = s % 60;
    return `${d ? d + 'd ' : ''}${h}h ${m}m ${s}s`;
}

// Saari visible commands ko category ke hisaab se group karo
let _gcCache = null;
function groupCommands() {
    if (_gcCache && _gcCache.n === commands.length && Date.now() - _gcCache.at < 20000) return _gcCache.v;
    const v = _groupCommandsRaw();
    _gcCache = { n: commands.length, at: Date.now(), v };
    return v;
}
function _groupCommandsRaw() {
    const grouped = {};
    const seen = new Set();
    let total = 0;
    for (const c of commands) {
        if (!c.pattern || c.dontAddCommandList || typeof c.function !== 'function' || /\s/.test(c.pattern)) continue;
        let cat = String(c.category || 'misc').toLowerCase();
        if (cat === 'downloader') cat = 'download';
        // Video wali sab commands ek jagah (cartoon / movie / naat / drama / video / song-video ...)
        if (['download', 'islamic', 'anime', 'video', 'fun', 'music'].includes(cat) && /(video|vid$|vids$|drama|movie|film|cartoon|naat|clip|reel)/.test(c.pattern.toLowerCase())) cat = 'video';
        if (/prank/.test(c.pattern)) cat = 'prank';
        if (seen.has(c.pattern)) continue;   // ek pattern = ek hi baar (alias kabhi alag entry nahi banta)
        seen.add(c.pattern);
        total++;
        (grouped[cat] = grouped[cat] || []).push(c.pattern);
    }
    const cats = [...CATEGORY_ORDER.filter(c => grouped[c]),
        ...Object.keys(grouped).filter(c => !CATEGORY_ORDER.includes(c)).sort()];
    return { grouped, cats, total };
}

// Har category ko CMDS_PER_CARD ke tukdon mein todkar "card" banao
function buildCategoryCards(onlyCat) {
    const { grouped, cats: allCats, total } = groupCommands();
    const cats = onlyCat ? allCats.filter(c => c === onlyCat) : allCats;
    const cards = [];
    for (const cat of cats) {
        const list = grouped[cat].slice().sort();
        const parts = Math.ceil(list.length / CMDS_PER_CARD);
        for (let i = 0; i < parts; i++) {
            cards.push({
                cat,
                title: `${CATEGORY_ICONS[cat] || '📌'} ${cat.toUpperCase()}${parts > 1 ? ` · ${i + 1}/${parts}` : ''}`,
                commands: list.slice(i * CMDS_PER_CARD, (i + 1) * CMDS_PER_CARD)
            });
        }
    }
    return { cards, total };
}


// Native-flow buttons dikhane ke liye WhatsApp ko "biz" node chahiye (private aur group dono mein)
function relayInteractive(conn, jid, msg) {
    return conn.relayMessage(jid, msg.message, {
        messageId: msg.key.id,
        additionalNodes: [{
            tag: 'biz', attrs: {},
            content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }]
        }]
    });
}

// Agar group mein carousel na dikhe to env CAROUSEL_IN_GROUPS=false karo: group mein purana text menu chalega
const blockedInGroup = (jid) => String(jid).endsWith('@g.us') && String(process.env.CAROUSEL_IN_GROUPS || 'true').toLowerCase() === 'false';

// Header photo ek baar upload hoti hai, phir 20 minute cache (har menu par dobara upload slow tha)
const MEDIA_TTL_MS = 20 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 4000;
const mediaCache = new Map();
function getHeaderMedia(conn, prepareWAMessageMedia, timeoutMs) {
    const pic = getBotPic(conn) || {};
    let mtime = 0;
    try { if (pic.url && !/^https?:/i.test(pic.url)) mtime = fs.statSync(pic.url).mtimeMs; } catch (_) {}
    const key = `${String((conn.user && conn.user.id) || '').split(':')[0]}|${pic.url}|${mtime}`;
    const hit = mediaCache.get(key);
    if (hit && Date.now() - hit.at < MEDIA_TTL_MS) return hit.promise;
    const upload = Promise.race([
        prepareWAMessageMedia({ image: pic }, { upload: conn.waUploadToServer }).then(r => r.imageMessage),
        new Promise((_, rej) => setTimeout(() => rej(new Error('image upload timeout')), timeoutMs || UPLOAD_TIMEOUT_MS))
    ]);
    const entry = { at: Date.now(), promise: upload };
    mediaCache.set(key, entry);
    upload.catch(() => { if (mediaCache.get(key) === entry) mediaCache.delete(key); });   // fail ho to dobara try hoga
    if (mediaCache.size > 20) mediaCache.delete(mediaCache.keys().next().value);
    return upload;
}

// v33: MENU CARDS KA VIDEO HEADER — chhoti (≈45KB, 3s, 360px, bina awaaz) video, GIF-style: khud-ba-khud auto-play + loop.
// Chhoti jpeg thumbnail saath jati hai taake slow net par bhi card foran dikhe. Upload ek baar, phir 20 min cache (har number ka alag).
const CARD_VIDEO_FILE = path.join(__dirname, '..', 'data', 'assets', 'menu-card.mp4');
const CARD_VIDEO_THUMB = path.join(__dirname, '..', 'data', 'assets', 'menu-card-thumb.jpg');
const cardVideoCache = new Map();   // number -> { at, promise }
function getCardVideoMedia(conn, prepareWAMessageMedia, timeoutMs) {
    if (!fs.existsSync(CARD_VIDEO_FILE)) return Promise.reject(new Error('menu-card.mp4 nahi mili'));
    const num = String((conn.user && conn.user.id) || '').split(':')[0].split('@')[0];
    const hit = cardVideoCache.get(num);
    if (hit && Date.now() - hit.at < MEDIA_TTL_MS) return hit.promise;
    const promise = Promise.race([
        prepareWAMessageMedia({ video: { url: CARD_VIDEO_FILE }, gifPlayback: true, mimetype: 'video/mp4' }, { upload: conn.waUploadToServer }).then(r => {
            const v = r.videoMessage;
            v.gifPlayback = true;   // auto-play + loop, play dabana nahi parta
            v.mimetype = 'video/mp4';
            try { v.jpegThumbnail = fs.readFileSync(CARD_VIDEO_THUMB); } catch (_) {}
            return v;
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('card video upload timeout')), timeoutMs || 8000))
    ]);
    const entry = { at: Date.now(), promise };
    cardVideoCache.set(num, entry);
    promise.catch(() => { if (cardVideoCache.get(num) === entry) cardVideoCache.delete(num); });
    if (cardVideoCache.size > 20) cardVideoCache.delete(cardVideoCache.keys().next().value);
    return promise;
}
// Card header ke liye: pehle video, na chale to purani photo
function getCardMedia(conn, prepareWAMessageMedia) {
    return getCardVideoMedia(conn, prepareWAMessageMedia).catch(() => getHeaderMedia(conn, prepareWAMessageMedia)).catch(() => null);
}

// Owner card ki apni photo (data/assets/owner.jpg). Na mile to bot ki photo chalegi.
let ownerMediaCache = null;
function getOwnerMedia(conn, prepareWAMessageMedia, timeoutMs) {
    try {
        let f = config.OWNER_IMAGE_PATH;
        try { const mine = require('../lib/userbrand').getOwnerPicPath(conn); if (mine) f = mine; } catch (_) {}   // user ki apni .ownerpic
        if (!f || !fs.existsSync(f)) return getHeaderMedia(conn, prepareWAMessageMedia, timeoutMs);
        const key = f + '|' + fs.statSync(f).mtimeMs;
        if (ownerMediaCache && ownerMediaCache.key === key && Date.now() - ownerMediaCache.at < MEDIA_TTL_MS) return ownerMediaCache.promise;
        const promise = Promise.race([
            prepareWAMessageMedia({ image: { url: f } }, { upload: conn.waUploadToServer }).then(r => r.imageMessage),
            new Promise((_, rej) => setTimeout(() => rej(new Error('owner image upload timeout')), timeoutMs || 8000))
        ]);
        ownerMediaCache = { key, at: Date.now(), promise };
        promise.catch(() => { if (ownerMediaCache && ownerMediaCache.promise === promise) ownerMediaCache = null; });
        return promise;
    } catch (_) { return getHeaderMedia(conn, prepareWAMessageMedia); }
}

// CONNECTED message ke liye video header (config.CONNECT_VIDEO ya assets/connect.mp4). Na mile to image chalegi.
function connectVideoSource() {
    const v = String(config.CONNECT_VIDEO || '').trim();
    if (v) return /^https?:/i.test(v) ? { url: v } : (fs.existsSync(v) ? { url: path.resolve(v) } : null);
    const local = path.join(__dirname, '..', 'assets', 'connect.mp4');
    return fs.existsSync(local) ? { url: local } : null;
}

const quickReply = (text, id) => ({ name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: text, id }) });
const urlButton = (text, url) => ({ name: 'cta_url', buttonParamsJson: JSON.stringify({ display_text: text, url, merchant_url: url }) });

// Owner number hamesha international format mein: 03264931117 -> 923264931117
function ownerNumberIntl() {
    const n = String(config.OWNER_DISPLAY_NUMBER || (config.OWNER_NUMBERS && config.OWNER_NUMBERS[0]) || config.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
    if (!n) return null;
    return n.startsWith('0') ? '92' + n.slice(1) : n;
}

// Chat Owner dabane par ye message pehle se likha hua khulega (user bas send dabaye)
const OWNER_GREETING = '𝐇𝐢 𝐀𝐡𝐦𝐚𝐝 𝐒𝐡𝐚𝐡𝐳𝐚𝐝 𝐒𝐢𝐫 👋✨\n𝐈 𝐜𝐨𝐧𝐭𝐚𝐜𝐭𝐞𝐝 𝐲𝐨𝐮 𝐟𝐫𝐨𝐦 𝐲𝐨𝐮𝐫 𝐖𝐡𝐚𝐭𝐬𝐀𝐩𝐩 𝐁𝐨𝐭 🤖';

function ownerLink(withText) {
    const n = ownerNumberIntl();
    if (!n) return null;
    return 'https://wa.me/' + n + (withText ? '?text=' + encodeURIComponent(OWNER_GREETING) : '');
}

// WhatsApp contact card: sahi waid ki wajah se "Invite" ki jagah "Message" button aata hai
async function sendOwnerContact(conn, jid, quoted) {
    try {
        const n = ownerNumberIntl();
        if (!n) return false;
        const name = String(config.OWNER_NAME || 'Owner');
        const vcard = [
            'BEGIN:VCARD', 'VERSION:3.0',
            `N:;${name};;;`,
            `FN:${name}`,
            `ORG:${botName()};`,
            `TEL;type=CELL;type=VOICE;waid=${n}:+${n}`,
            'END:VCARD'
        ].join('\n');
        await conn.sendMessage(jid, { contacts: { displayName: name, contacts: [{ vcard }] } }, { quoted });
        return true;
    } catch (e) {
        console.error('owner contact error:', e && e.message);
        return false;
    }
}


// v11.2: menu cards par channel buttons ghoomte hain (card1 = channel1, card2 = channel2, card3 = channel1 ...)
// Badalna ho to Railway Variable MENU_CHANNELS="link1,link2,link3" (comma se alag)
const channelUrls = () => {
    const env = String(process.env.MENU_CHANNELS || '').split(',').map(x => x.trim()).filter(x => /^https?:/i.test(x));
    const def = ['https://whatsapp.com/channel/0029VbCx2Sb5q08a3fe3KZ42', config.FORCE_CHANNEL_1, config.CHANNEL_LINK]
        .map(x => String(x || '').trim()).filter(x => /^https?:/i.test(x));
    return [...new Set(env.length ? env : def)];
};
const channelAt = (i) => { const l = channelUrls(); return l.length ? l[i % l.length] : channelUrl(); };
const channelBtnAt = (i) => urlButton('📢 𝐕𝐈𝐄𝐖 𝐂𝐇𝐀𝐍𝐍𝐄𝐋', channelAt(i));   // v13: sirf VIEW CHANNEL (1/2 nahi)
const channelUrl = config.CHANNEL_LINK || config.FORCE_CHANNEL_1 || config.FORCE_CHANNEL_2 || 'https://whatsapp.com/channel/0029VbERUbuDzgTD9suSvE3h';
const channelButton = () => urlButton('📢 𝐕𝐈𝐄𝐖 𝐂𝐇𝐀𝐍𝐍𝐄𝐋', channelUrl());
const hasCmd = (n) => commands.some(c => c.pattern === n || (Array.isArray(c.alias) && c.alias.includes(n)));

// Ek card: image header + text + 4 link buttons (PORTFOLIO / TELEGRAM / VIEW CHANNEL / CHAT OWNER)
async function sendLinkCard(conn, mek, from, body) {
    try {
        const baileys = require('@whiskeysockets/baileys');
        const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = baileys;
        const IM = proto.Message.InteractiveMessage;
        let header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: false });
        try { header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: true, imageMessage: await getHeaderMedia(conn, prepareWAMessageMedia) }); } catch (_) {}
        const interactive = IM.create({
            header, body: IM.Body.create({ text: body }), footer: IM.Footer.create({ text: footerText() }),
            nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons: CATEGORY_LINK_BUTTONS.map(b => urlButton(b.button, b.url)) })
        });
        const msg = generateWAMessageFromContent(from, { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } } }, { quoted: mek, userJid: conn.user && conn.user.id });
        await relayInteractive(conn, from, msg);
        return true;
    } catch (e) { console.error('link card error:', e && e.message); return false; }
}

function footerText(name) { return `✦━━ ${name || botName()} · ᴠɪᴘ ᴇᴅɪᴛɪᴏɴ ━━✦`; }

// Plain-text fallback (agar carousel na chale)
function textMenu(page, pageCards, total, totalPages) {
    const p = PREFIX();
    let t = `*${botName()}*\n👑 Owner: ${config.OWNER_NAME || '-'}\n⚡ Prefix: ${p}\n📦 Commands: ${total}\n⏱️ Uptime: ${uptimeText()}\n\n`;
    for (const c of pageCards) t += `*${c.title}*\n${c.commands.map(x => `➤ ${p}${x}`).join('\n')}\n\n`;
    if (totalPages > 1) t += `📄 Page ${page}/${totalPages} — next: ${p}cmenu ${page % totalPages + 1}`;
    return t.trim();
}

// VIP small-caps / bold helpers (menu ki line style ke liye)
const SC = { a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ғ", g: "ɢ", h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ", n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", s: "s", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ" };
const smallCaps = (t) => String(t || '').split('').map(ch => SC[ch.toLowerCase()] || ch).join('');
const boldText = (t) => String(t || '').replace(/[A-Za-z]/g, ch => { const c = ch.charCodeAt(0); return String.fromCodePoint(c <= 90 ? 0x1D400 + (c - 65) : 0x1D41A + (c - 97)); });

// ---------- VIP DESIGN SYSTEM (menu / cmdlist / category view) ----------
// WhatsApp-safe Unicode: bold sans (𝐀-𝐳), bold digits (𝟎-𝟗), small caps, box drawing.
// Urdu/Arabic text ke glyphs nahi badle jate (unke stylish font nahi hote) —
// unhe borders, emoji aur spacing se sajaya jata hai. Command names plain
// ASCII hi rehte hain taake user copy karke chala sake.
const DIVIDER = '┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄';
const boxTop = (title) => `╭━━❮ ${title} ❯━━⬣`;
const boxBot = () => `╰━━━━━━━━━━━━━━━━━━⬣`;
const num2 = (n) => String(n).padStart(2, '0');
const boldDigits = (t) => String(t == null ? '' : t).replace(/[0-9]/g, d => String.fromCodePoint(0x1D7CE + (d.charCodeAt(0) - 48)));

// ---------- LOCAL UI STRINGS (.cmdlist / .chelp ke liye) ----------
// lib/language.js ko chhede baghair — nayi lines yahin ur/en/ar mein hain.
// Urdu/Arabic glyphs restyle nahi hote; Roman Urdu ko smallCaps se sajaya jata hai.
const LOCAL_STR = {
    chelp_hint: {
        ur: 'Har command ki tafseel ke liye: {p}commandshelp',
        en: 'For details of every command: {p}commandshelp',
        ar: 'لتفاصيل كل أمر: {p}commandshelp'
    },
    chelp_row: {
        ur: 'har command ki tafseel',
        en: 'details of every command',
        ar: 'تفاصيل كل أمر'
    },
    all_cmds_title: {
        ur: 'ALL COMMANDS',
        en: 'ALL COMMANDS',
        ar: 'كل الأوامر'
    }
};
const localT = (key, lang, vars) => {
    const row = LOCAL_STR[key];
    let s = (row && (row[lang] || row.ur)) || key;
    if (vars) for (const k of Object.keys(vars)) s = s.split(`{${k}}`).join(String(vars[k]));
    return s;
};
// Urdu mein Roman Urdu small-caps style; en/ar plain translated text (langLabel jaisa)
const localLabel = (key, lang, vars) => lang === 'ur' ? smallCaps(localT(key, lang, vars)) : localT(key, lang, vars);

// ---------- PROFILE (requesting user) ----------
const tz = () => config.TIME_ZONE || 'Asia/Karachi';
const timeText = () => { try { return new Date().toLocaleTimeString('en-US', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hour12: true }) + ' · ' + new Date().toLocaleDateString('en-GB', { timeZone: tz() }); } catch (_) { return new Date().toLocaleTimeString(); } };
const withTimeout = (p, ms, label) => Promise.race([Promise.resolve(p), new Promise((_, rej) => setTimeout(() => rej(new Error((label || 'op') + ' timeout')), ms))]);

// Per-session branding (menubrand) — fail ho to config ka naam
async function resolveBotName(conn) {
    try { const b = await withTimeout(require('../lib/menubrand').get(conn), 1500, 'brand'); if (b && b.bot) return b.bot; } catch (_) {}
    return botName();
}

// Requesting user ki profile info (DP alag se getProfileMedia mein)
async function getProfile(conn, mek, ctx) {
    ctx = ctx || {};
    const sender = ctx.sender || (mek && mek.key && (mek.key.participant || mek.key.remoteJid)) || '';
    const number = String(ctx.senderNumber || sender).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    const name = String(ctx.pushname || (mek && mek.pushName) || '').trim() || (number ? '+' + number : 'User');
    let role = 'Member', roleIcon = '👤';
    if (ctx.isOwner) { role = 'Owner'; roleIcon = '👑'; }
    else if (ctx.isGroup && ctx.isAdmins) { role = 'Group Admin'; roleIcon = '🛡️'; }
    const { total, cats } = groupCommands();
    return {
        sender, number, name, role, roleIcon,
        lang: langMod.getLang(number),
        bot: await resolveBotName(conn),
        mode: String(config.WORK_TYPE || 'public'),
        desc: (() => { try { return require('../lib/userbrand').peek(conn).desc || ''; } catch (_) { return ''; } })(),
        prefix: PREFIX(), uptime: uptimeText(), total, categories: cats.length, time: timeText()
    };
}

function profileText(pr) {
    const [clock, date] = String(pr.time || '').split('·').map(x => x.trim());
    const lang = pr.lang || 'ur';
    const langName = (langMod.LANGS[lang] && langMod.LANGS[lang].native) || 'اردو';
    return `✦━━━━━━━━━━━━━━━━━━━━━✦\n` +
        `     💎 *${boldText(pr.bot)}* 💎\n` +
        `     ✦ ${smallCaps('vip whatsapp bot')} ✦\n` +
        `✦━━━━━━━━━━━━━━━━━━━━━✦\n\n` +
        `${boxTop(`👤 ${boldText('PROFILE')}`)}\n` +
        `┃ 🙋 ${smallCaps('name')} ➜ *${pr.name}*\n` +
        `┃ ${pr.roleIcon} ${smallCaps('role')} ➜ *${pr.role}*\n` +
        (pr.number ? `┃ 📱 ${smallCaps('number')} ➜ ${pr.number}\n` : '') +
        `┃ 🌐 ${smallCaps('language')} ➜ ${langName}\n` +
        `${boxBot()}\n\n` +
        `${boxTop(`🤖 ${boldText('BOT INFO')}`)}\n` +
        (pr.desc ? `┃ 📝 ${pr.desc}\n` : '') +
        `┃ 🔐 ${smallCaps('mode')} ➜ ${pr.mode}\n` +
        `┃ ⚡ ${smallCaps('prefix')} ➜ ${pr.prefix}\n` +
        `┃ 📦 ${smallCaps('commands')} ➜ ${boldDigits(pr.total)}\n` +
        `┃ 📂 ${smallCaps('categories')} ➜ ${boldDigits(pr.categories)}\n` +
        `┃ ⏱️ ${smallCaps('uptime')} ➜ ${pr.uptime}\n` +
        `┃ 🕒 ${smallCaps('time')} ➜ ${clock || '-'}\n` +
        (date ? `┃ 📅 ${smallCaps('date')} ➜ ${date}\n` : '') +
        `${boxBot()}\n\n` +
        `💡 ${langMod.t('menu_tip', lang, { p: pr.prefix })}\n\n`;
}

// User ki WhatsApp DP -> uploaded imageMessage (3s timeout, 10 min cache). Na mile to null (caller bot pic use karega).
const dpCache = new Map();
async function getProfileMedia(conn, prepareWAMessageMedia, sender, label) {
    try {
        if (!sender || typeof conn.profilePictureUrl !== 'function') return null;
        const hit = dpCache.get(sender);
        if (hit && Date.now() - hit.at < (hit.media ? 10 * 60 * 1000 : 2 * 60 * 1000)) return hit.media;   // DP na mile to 2 min yaad rakho (har menu par dobara wait nahi)
        const url = await withTimeout(conn.profilePictureUrl(sender, 'image'), 2500, 'dp url').catch(() => null);
        if (!url) { dpCache.set(sender, { at: Date.now(), media: null }); return null; }
        // v11: DP gol (circle) crop + ring; na ban sake to seedha DP
        let image = { url };
        try {
            const pic = getBotPic(conn) || {};
            const circ = await require('../lib/circledp').makeCircleCard(url, pic.url, label || {});
            if (circ) image = circ;
        } catch (_) {}
        const media = (await withTimeout(prepareWAMessageMedia({ image }, { upload: conn.waUploadToServer }), 6000, 'dp upload')).imageMessage;
        dpCache.set(sender, { at: Date.now(), media });
        if (dpCache.size > 50) dpCache.delete(dpCache.keys().next().value);
        return media;
    } catch (_) { return null; }
}

const _oldChannelUrls = () => [...new Set([config.CHANNEL_LINK, config.FORCE_CHANNEL_1, config.FORCE_CHANNEL_2].map(x => String(x || '').trim()).filter(x => /^https?:/i.test(x)))];

// ---------- CARD GROUPS: WhatsApp carousel mein max 10 cards, isliye categories ko theme ke hisaab se milaya gaya ----------
// (card 1 = profile, baaki <= 9 cards). Jo category yahan nahi likhi wo khud "MORE" card mein aa jati hai.
const CARD_GROUPS = [
    { title: 'OWNER & SETTINGS', icon: '👑', cats: ['owner', 'customize', 'host', 'settings', 'main', 'general', 'system', 'pair', 'channel'] },
    { title: 'VOICE & AUDIO',    icon: '🎙️', cats: ['voice', 'voicechange', 'music', 'audioedit', 'kashmir'] },
    { title: 'VIDEO & EDIT',     icon: '🎬', cats: ['video', 'videoedit', 'photoedit'] },
    { title: 'GROUP CONTROL',    icon: '👥', cats: ['group'] },
    { title: 'AI & DOWNLOADS',   icon: '🤖', cats: ['ai', 'download', 'search'] },
    { title: 'TOOLS & STICKERS', icon: '🧰', cats: ['tools', 'utility', 'calc', 'textfx', 'name', 'image', 'sticker'] },
    { title: 'FUN & GAMES',      icon: '🎮', cats: ['fun', 'funzone', 'games', 'love', 'emotions', 'prank'] },
    { title: 'ISLAMIC & ANIME',  icon: '🕌', cats: ['islamic', 'anime'] }
];
const MORE_GROUP = { title: 'MORE', icon: '✨', cats: [] };
const MAX_CARDS = Math.max(2, parseInt(process.env.CAROUSEL_MAX_CARDS || '30', 10) || 30);   // WhatsApp kam dikhaye to Railway mein CAROUSEL_MAX_CARDS=10 karo
const LINES_PER_CARD = Math.max(8, parseInt(process.env.CAROUSEL_LINES || '26', 10) || 26); // card kitna lamba (commands ki lines)

function cardGroups(grouped, cats) {
    // Jagah ho to HAR category ka apna card (swipe karke 30 tak)
    const single = (c) => ({ title: c.toUpperCase(), icon: CATEGORY_ICONS[c] || '📌', cats: [c] });
    if (cats.length <= MAX_CARDS - 1) return cats.map(single);
    if (MAX_CARDS >= 20) {
        // thori si categories zyada hon: sabse chhoti categories ek "MORE" card mein, baaki sab ka apna card
        const keep = MAX_CARDS - 2;   // profile + MORE ke liye 2 jagah
        const smallest = new Set(cats.slice().sort((a, b) => grouped[a].length - grouped[b].length).slice(0, cats.length - keep));
        const out = cats.filter(c => !smallest.has(c)).map(single);
        out.push({ title: 'MORE', icon: '✨', cats: cats.filter(c => smallest.has(c)) });
        return out;
    }
    const used = new Set();
    const out = [];
    for (const g of CARD_GROUPS) {
        const gc = g.cats.filter(c => grouped[c]);
        gc.forEach(c => used.add(c));
        if (gc.length) out.push({ title: g.title, icon: g.icon, cats: gc });
    }
    const rest = cats.filter(c => !used.has(c));
    if (rest.length) out.push({ title: MORE_GROUP.title, icon: MORE_GROUP.icon, cats: rest });
    while (out.length > MAX_CARDS - 1) {
        const last = out.pop();
        const prev = out[out.length - 1];
        if (prev.title === 'MORE') prev.cats.push(...last.cats);
        else out[out.length - 1] = { title: 'MORE', icon: '✨', cats: [...prev.cats, ...last.cats] };
    }
    return out;
}

const sortCmds = (list) => list.slice().sort((a, b) => {
    const ta = TOP_COMMANDS.indexOf(a), tb = TOP_COMMANDS.indexOf(b);
    if (ta !== -1 || tb !== -1) return (ta === -1 ? 999 : ta) - (tb === -1 ? 999 : tb);
    return a.localeCompare(b);
});

// Ek card ki body (image-2 jaisa): "➤ .COMMAND" ki lambi list, baaki ".menu <cat>" se
function groupCardBody(g, grouped, p) {
    const lines = [boxTop(`${g.icon} ${boldText(g.title)}`)];
    let count = 0;
    const per = Math.max(4, Math.floor(LINES_PER_CARD / g.cats.length) - (g.cats.length > 1 ? 1 : 0));
    for (const cat of g.cats) {
        const list = sortCmds(grouped[cat]);
        count += list.length;
        if (g.cats.length > 1) lines.push(`┃ ✦ ${CATEGORY_ICONS[cat] || '📌'} ${boldText(cat.toUpperCase())} · ${boldDigits(list.length)}`);
        const shown = list.slice(0, per);
        for (const x of shown) lines.push(`┃ ◈ ${p}${x}${hintOf(x)}`);
        if (list.length > per) lines.push(`┃ ✦ +${list.length - per} ${smallCaps('more')} ➜ ${p}menu ${cat}`);
    }
    lines.push(`┃ 📦 ${boldDigits(count)} ${smallCaps('commands')}`);
    lines.push(boxBot());
    return lines.join('\n');
}

// Ek hi carousel (ek hi message): card 1 = profile, baaki = category groups. Har card sirf ek baar.
async function buildCarousels(conn, baileys, mek, ctx) {
    const { proto, prepareWAMessageMedia } = baileys;
    const IM = proto.Message.InteractiveMessage;
    const p = PREFIX();
    const { grouped, cats } = groupCommands();
    // v14: profile, bot photo aur user ki DP ab ek saath (pehle line se, isliye menu der se aata tha)
    const senderGuess = (ctx && ctx.sender) || (mek && mek.key && (mek.key.participant || mek.key.remoteJid)) || '';
    const [pr, botMedia, dpMedia] = await Promise.all([
        getProfile(conn, mek, ctx),
        getCardMedia(conn, prepareWAMessageMedia),   // v33: card header = chhoti auto-play video (fail ho to photo)
        getProfileMedia(conn, prepareWAMessageMedia, senderGuess, {
            name: String((ctx && ctx.pushname) || (mek && mek.pushName) || '').trim(),
            role: (ctx && ctx.isOwner) ? 'Owner' : ((ctx && ctx.isGroup && ctx.isAdmins) ? 'Group Admin' : 'Member'),
            bot: botName()
        }).catch(() => null)
    ]);
    const mkHeader = (media) => IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: !!media, ...(media ? (/^video\//i.test(String(media.mimetype || '')) ? { videoMessage: media } : { imageMessage: media }) : {}) });
    const makeCard = (media, body, buttons) => ({
        header: mkHeader(media),
        body: IM.Body.fromObject({ text: body }),
        footer: IM.Footer.fromObject({ text: footerText(pr.bot) }),
        nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons })
    });

    const all = [];
    // Card 1: PROFILE (header = user ki DP, na mile to bot pic)
    // (owner ka number/chat link menu mein nahi — sirf .ownernumber / .owner se milta hai)
    // ALL COMMANDS ke neeche COMMANDS HELP: tafseel (descriptions) wali list
    const profBtns = [quickReply('📜 ✦ 𝐀𝐋𝐋 𝐂𝐎𝐌𝐌𝐀𝐍𝐃𝐒 ✦', p + 'cmdlist'), quickReply('❓ ✦ 𝐂𝐎𝐌𝐌𝐀𝐍𝐃𝐒 𝐇𝐄𝐋𝐏 ✦', p + 'commandshelp'), channelBtnAt(0)];
    all.push(makeCard(dpMedia || botMedia, profileText(pr) + `➡️ SWIPE RIGHT FOR ALL CATEGORIES ➡️`, profBtns));

    // Baaki cards: theme groups (registry se auto — nayi command khud aa jati hai)
    let cardNo = 1;
    for (const g of cardGroups(grouped, cats)) {
        const btns = g.cats.slice().sort((a, b) => grouped[b].length - grouped[a].length).slice(0, 1)
            .map(c => quickReply(`${CATEGORY_ICONS[c] || '📂'} ${boldText(c.toUpperCase())} • ${grouped[c].length}`, `${p}menu ${c}`));
        btns.push(channelBtnAt(cardNo++));
        all.push(makeCard(botMedia, groupCardBody(g, grouped, p), btns));
    }

    return [IM.create({
        body: IM.Body.create({ text: `*${boldText(pr.bot)}*\n➡️ SWIPE ➡️` }),
        footer: IM.Footer.create({ text: footerText(pr.bot) }),
        carouselMessage: IM.CarouselMessage.fromObject({ cards: all.slice(0, MAX_CARDS), messageVersion: 1 })
    })];
}

// ---------- CATEGORY VIEW: commands sirf text me, neeche 4 link buttons (links yahan se badlein) ----------
const CATEGORY_LINK_BUTTONS = [
    { button: '🌐 PORTFOLIO (Open first site)', url: 'https://www.google.com/search?q=ahmadshahzad+portfolio' },
    { button: '✈️ TELEGRAM',                    url: 'https://t.me/ahmadteachx' },
    { button: '📢 𝐕𝐈𝐄𝐖 𝐂𝐇𝐀𝐍𝐍𝐄𝐋',               get url() { return channelAt(0); } }
];

async function sendCategoryView(conn, mek, from, cat, lang) {
    const baileys = require('@whiskeysockets/baileys');
    const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = baileys;
    const IM = proto.Message.InteractiveMessage;
    const p = PREFIX();
    lang = lang || langOf(null, mek);
    const { grouped } = groupCommands();
    if (!grouped[cat]) return false;
    const list = grouped[cat].slice().sort((a, b) => a.localeCompare(b));
    const icon = CATEGORY_ICONS[cat] || '📌';

    // lambi category kai pages mein; HAR page ke neeche 4 buttons (VIEW CHANNEL zaroor)
    const MAX = 2600;
    const mk = (i, n) => `${boxTop(`${icon} ${boldText(cat.toUpperCase())}${n > 1 ? ` · ${boldDigits(i + 1)}/${boldDigits(n)}` : ''} · ${boldDigits(list.length)}`)}\n`;
    const foot = () => boxBot();
    const chunks = [];
    let cur = '';
    for (const c of list) {
        const d = langMod.descFor(c, lang);
        const row = `┃ ◈ ${p}${c}${hintOf(c)}${d ? ' — ' + d : ''}\n`;
        if ((mk(0, 9) + cur + row + foot()).length > MAX) { chunks.push(cur); cur = ''; }
        cur += row;
    }
    chunks.push(cur);

    let media = null;
    try { media = await getHeaderMedia(conn, prepareWAMessageMedia); } catch (_) { /* image ke bina bhi chalega */ }
    for (let i = 0; i < chunks.length; i++) {
        const header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: !!(media && i === 0), ...(media && i === 0 ? { imageMessage: media } : {}) });
        const body = mk(i, chunks.length) + chunks[i] + foot() + (i < chunks.length - 1 ? `\n➡️ ${smallCaps('next page below')}` : `\n💡 ${langMod.t('menu_back_hint', lang, { p })}`);
        const interactive = IM.create({
            header,
            body: IM.Body.create({ text: body }),
            footer: IM.Footer.create({ text: footerText() }),
            nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons: CATEGORY_LINK_BUTTONS.map(b => urlButton(b.button, b.url)) })
        });
        const msg = generateWAMessageFromContent(from, {
            viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } }
        }, { quoted: mek, userJid: conn.user && conn.user.id });
        await relayInteractive(conn, from, msg);
        if (i < chunks.length - 1) await new Promise(r => setTimeout(r, 600));
    }
    return true;
}

// Ek `.menu` = ek hi carousel message. Success par true, fail par false (throw nahi karta).
// Same message-id dobara aaye (retry / double handler) to dusri baar nahi bhejta.
const sentRecently = new Map();
function alreadySent(mek, from) {
    const id = mek && mek.key && mek.key.id;
    if (!id) return false;
    const k = from + '|' + id;
    const now = Date.now();
    for (const [key, at] of sentRecently) if (now - at > 60000) sentRecently.delete(key);
    if (sentRecently.has(k)) return true;
    sentRecently.set(k, now);
    return false;
}

async function sendCarouselMenu(conn, mek, m, ctx, pageArg, catFilter) {
    const from = (ctx && ctx.from) || m.chat;
    if (blockedInGroup(from)) { sendCarouselMenu.lastFallback = await buildTextMenu(conn, mek, ctx); return false; }
    // Category par tap/type: commands text me + 4 link buttons
    if (catFilter) {
        try { if (await sendCategoryView(conn, mek, from, catFilter, langOf(ctx, mek))) return true; }
        catch (e) { console.error('category view error:', e && e.message); }
        return false;
    }
    if (alreadySent(mek, from)) return true;
    try {
        const baileys = require('@whiskeysockets/baileys');
        const list = await buildCarousels(conn, baileys, mek, ctx);
        const interactive = list[0];   // hamesha ek hi message
        const msg = baileys.generateWAMessageFromContent(from, {
            viewOnceMessage: {
                message: {
                    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
                    interactiveMessage: interactive
                }
            }
        }, { quoted: mek, userJid: conn.user && conn.user.id });
        await relayInteractive(conn, from, msg);
        return true;
    } catch (e) {
        console.error('carousel menu error:', e && e.message);
        sendCarouselMenu.lastFallback = await buildTextMenu(conn, mek, ctx);
        return false;
    }
}

// Plain-text fallback (carousel na chale): profile + categories (registry se)
async function buildTextMenu(conn, mek, ctx, lang) {
    const p = PREFIX();
    lang = lang || langOf(ctx, mek);
    const { grouped, cats } = groupCommands();
    const pr = await getProfile(conn, mek, ctx);
    let t = profileText(pr) + `${boxTop(`📂 ${boldText((lang === 'ur' ? 'CATEGORIES' : langMod.t('menu_categories', lang)).toUpperCase())}`)}\n`;
    t += cats.map((c, i) => `┃ ${boldDigits(num2(i + 1))} · ${CATEGORY_ICONS[c] || '📌'} ${p}menu ${c} ⟨${boldDigits(grouped[c].length)}⟩`).join('\n');
    t += `\n${boxBot()}\n\n📋 ${p}cmdlist ➜ ${langLabel('all commands', 'menu_all_cmds', lang)}\n📖 ${p}commandshelp ➜ ${localLabel('chelp_row', lang)}\n${langMod.t('menu_lang_hint', lang)}\n${DIVIDER}\n${footerText(pr.bot)}`;
    return t;
}

// ---------- OWNER CARD (links yahan se badlein) ----------
const OWNER_LINKS = [
    { name: 'TELEGRAM',  button: '✈️ Telegram',  url: 'https://t.me/ahmadteachx' },
    { name: 'PORTFOLIO', button: '🌐 Portfolio', url: 'https://www.google.com/search?q=ahmadshahzad+portfolio', note: '👆 Open first site' },
    { name: 'CHANNEL',   button: '📢 Join Channel', get url() { return channelUrl(); } }
];

// Body text mein links bhi hain (WhatsApp unhe khud tappable bana deta hai), buttons alag se
function ownerCardText() {
    const link = ownerLink();
    let t = `╭━━〔 👑 ${boldText('OWNER')} 〕━━⬣\n┃ ✨ *${config.OWNER_NAME || 'Owner'}*\n╰━━━━━━━━━━━━⬣\n\n`;
    if (link) t += `💬 *WHATSAPP*\n+${ownerNumberIntl()}\n${link}\n\n`;
    t += OWNER_LINKS.map(l => `*${l.name}*\n${l.url}${l.note ? '\n' + l.note : ''}`).join('\n\n');
    t += `\n━━━━━━━━━━━━━━━━━━\n${footerText()}`;
    return t;
}

async function sendOwnerCard(conn, jid, quoted, opts) {
    if (blockedInGroup(jid)) return false;
    try {
        const baileys = require('@whiskeysockets/baileys');
        const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = baileys;
        const IM = proto.Message.InteractiveMessage;
        const buttons = [];
        const UBr = require('../lib/userbrand');
        const link = UBr.rw(conn, ownerLink(true));
        if (link) buttons.push(urlButton('💬 Chat Owner', link));
        for (const l of OWNER_LINKS) buttons.push(urlButton(l.button, l.url));

        // Connect message par image zaroor chahiye: fresh login par upload slow hota hai,
        // isliye lamba timeout (25s) aur 3 koshishein. Normal menu me purana 4s timeout.
        let header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: false });
        const tries = (opts && opts.connectMode) ? 3 : 1;
        // Owner ki photo header mein. Connect par fresh login slow hota hai: lamba timeout + 3 koshishein.
        for (let t = 1; t <= tries; t++) {
            try {
                const imageMessage = await getOwnerMedia(conn, prepareWAMessageMedia, (opts && opts.connectMode) ? 25000 : undefined);
                header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: true, imageMessage });
                break;
            } catch (e) {
                console.warn(`[OWNER-IMG] image upload attempt ${t}/${tries} failed:`, e && e.message);
                if (t < tries) await new Promise(r => setTimeout(r, 1500));
            }
        }

        const interactive = IM.create({
            header,
            body: IM.Body.create({ text: require('../lib/userbrand').rw(conn, ownerCardText()) }),
            footer: IM.Footer.create({ text: footerText() }),
            nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons })
        });
        const msg = generateWAMessageFromContent(jid, {
            viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } }
        }, { quoted, userJid: conn.user && conn.user.id });
        await relayInteractive(conn, jid, msg);
        return true;
    } catch (e) {
        console.error('owner card error:', e && e.message);
        return false;
    }
}

// Saari categories ek tappable list mein (connect message ke neeche aur ".menu list" par)
async function sendCategoryPicker(conn, jid, quoted, bodyText, opts) {
    if (blockedInGroup(jid)) return false;
    try {
        const baileys = require('@whiskeysockets/baileys');
        const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = baileys;
        const IM = proto.Message.InteractiveMessage;
        const p = PREFIX();
        const { grouped, cats, total } = groupCommands();
        const channelLink = channelUrl();

        let header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: false });
        try {
            const imageMessage = await getHeaderMedia(conn, prepareWAMessageMedia);
            header = IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: true, imageMessage });
        } catch (_) { /* image ke bina bhi chalega */ }

        const send = async (body, buttons, withHeader) => {
            const interactive = IM.create({
                header: withHeader ? header : IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: false }),
                body: IM.Body.create({ text: body }),
                footer: IM.Footer.create({ text: footerText() }),
                nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons })
            });
            const msg = generateWAMessageFromContent(jid, {
                viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } }
            }, { quoted, userJid: conn.user && conn.user.id });
            await relayInteractive(conn, jid, msg);
        };

        // Connect message: sirf 2 button — Categories + View Channel
        if (opts && opts.connectMode) {
            const buttons = [quickReply('📂 Categories', p + 'menu list')];
            if (channelLink) buttons.push(urlButton('📢 View Channel', channelLink));
            await send(bodyText || `*${botName()}*\n📂 Categories (${cats.length}) · ${total} commands`, buttons, true);
            return true;
        }

        // Categories: har category ek tappable button (ek message mein max 10 button)
        const PER_MSG = 10;
        const catButtons = cats.map(c => quickReply(`${CATEGORY_ICONS[c] || '📌'} ${c.toUpperCase()} (${grouped[c].length})`, `${p}menu ${c}`));
        const chunks = [];
        for (let i = 0; i < catButtons.length; i += PER_MSG) chunks.push(catButtons.slice(i, i + PER_MSG));
        for (let i = 0; i < chunks.length; i++) {
            const body = i === 0
                ? (bodyText || `*${botName()}*\n📂 Categories (${cats.length}) · ${total} commands\n${langMod.t('menu_tap_cat', langOf(null, quoted))}`)
                : `📂 Categories (${i + 1}/${chunks.length}) 👇`;
            await send(body, chunks[i], i === 0);
        }
        return true;
    } catch (e) {
        console.error('category picker error:', e && e.message);
        return false;
    }
}

// Profile card: akela profile (DP header) — ".profile / .myprofile / .menuprofile"
async function sendProfileCard(conn, mek, from, ctx) {
    const pr = await getProfile(conn, mek, ctx);
    const text = profileText(pr);
    if (!blockedInGroup(from)) {
        try {
            const baileys = require('@whiskeysockets/baileys');
            const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = baileys;
            const IM = proto.Message.InteractiveMessage;
            let media = await getProfileMedia(conn, prepareWAMessageMedia, pr.sender, { name: pr.name, role: pr.role, bot: pr.bot });
            if (!media) { try { media = await getHeaderMedia(conn, prepareWAMessageMedia); } catch (_) {} }
            const p = PREFIX();
            const buttons = [quickReply('🏠 ✦ 𝐌𝐄𝐍𝐔 ✦', p + 'menu'), quickReply('📜 ✦ 𝐀𝐋𝐋 𝐂𝐎𝐌𝐌𝐀𝐍𝐃𝐒 ✦', p + 'cmdlist')];
            const chans = channelUrls();
            buttons.push(urlButton('📢 VIEW CHANNEL', chans[0] || channelUrl()));
            const interactive = IM.create({
                header: IM.Header.fromObject({ title: '', subtitle: '', hasMediaAttachment: !!media, ...(media ? { imageMessage: media } : {}) }),
                body: IM.Body.create({ text }),
                footer: IM.Footer.create({ text: footerText(pr.bot) }),
                nativeFlowMessage: IM.NativeFlowMessage.fromObject({ buttons })
            });
            const msg = generateWAMessageFromContent(from, { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } } }, { quoted: mek, userJid: conn.user && conn.user.id });
            await relayInteractive(conn, from, msg);
            return true;
        } catch (e) { console.error('profile card error:', e && e.message); }
    }
    await conn.sendMessage(from, { text: text + '\n' + footerText(pr.bot) }, { quoted: mek });
    return true;
}

cmd({
    pattern: 'cmenu',
    alias: ['swipemenu', 'cardmenu', 'cmenu1'],
    use: '.cmenu',
    desc: 'Swipe-able card menu (profile + categories)',
    category: 'system',
    react: '📜',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const from = ctx.from || m.chat;
    const arg = (ctx.args && ctx.args[0]) || (ctx.q || '').trim();
    const ok = await sendCarouselMenu(conn, mek, m, ctx, arg);
    if (!ok) await conn.sendMessage(from, { text: sendCarouselMenu.lastFallback || await buildTextMenu(conn, mek, ctx) }, { quoted: mek });
});

// ---------- .cmdlist: SIRF command names (koi description / hint nahi) ----------
// v29: naya full-stylish design. Registry se auto (nayi command khud aa jati hai).
//   header frame -> bot info -> quick start -> category index -> har category ka apna box (command names, copy ho sakte hain)
// Command ki tafseel ke liye .chelp dekho. Ye ek hi message mein jata hai (maxLen se lamba ho to hi tukde).
const ORNAMENT = '       ✦ ━━━━━━ ❖ ━━━━━━ ✦';
function fullListNamesMessages(maxLen, nameOverride, lang) {
    maxLen = maxLen || 60000;
    const p = PREFIX();
    lang = lang || 'ur';
    const { grouped, cats, total } = groupCommands();
    const bn = nameOverride || botName();
    const have = new Set(); cats.forEach(c => grouped[c].forEach(x => have.add(x)));
    const quick = TOP_COMMANDS.filter(x => have.has(x));
    const head = helpFrame([`   💎 *${boldText(bn)}* 💎`, `   ✦ ${smallCaps('all commands list')} ✦`]) + '\n\n' +
        `${boxTop(`🤖 ${boldText('BOT INFO')}`)}\n` +
        `┃ 👑 ${langLabel('owner', 'menu_owner', lang)} ➜ ${config.OWNER_NAME || '-'}\n` +
        `┃ ⚡ ${langLabel('prefix', 'menu_prefix', lang)} ➜ ${p}\n` +
        `┃ 📦 ${boldDigits(total)} ${langLabel('commands', 'menu_commands', lang)} · 📂 ${boldDigits(cats.length)} ${langLabel('categories', 'menu_categories', lang)}\n` +
        `┃ 🔰 ${p}menu ➜ ${langLabel('swipe cards', 'menu_swipe', lang)}  ·  ${p}profile\n` +
        `${boxBot()}\n\n` +
        (quick.length ? `${boxTop(`⚡ ${boldText('QUICK START')}`)}\n${quick.map((x, i) => i % 4 === 0 ? quick.slice(i, i + 4).map(y => p + y).join('  ·  ') : null).filter(Boolean).map(r => `┃ ${r}`).join('\n')}\n${boxBot()}\n\n` : '') +
        `${langMod.t('menu_lang_hint', lang)}\n\n` +
        `${boxTop(`📜 ${boldText(localT('all_cmds_title', lang))}`)}\n` +
        cats.map((c, i) => `┃ ${boldDigits(num2(i + 1))} · ${CATEGORY_ICONS[c] || '📌'} ${boldText(c.toUpperCase())} ⟨${boldDigits(grouped[c].length)}⟩`).join('\n') +
        `\n${boxBot()}`;
    const foot = `\n\n${ORNAMENT}\n💡 ${langMod.t('menu_tip', lang, { p })}\n📖 ${localT('chelp_hint', lang, { p })}\n\n${DIVIDER}\n${config.BOT_FOOTER || `©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 ${bn}`}`;
    const blocks = [];
    cats.forEach((cat, idx) => {
        const list = grouped[cat].slice().sort((a, b) => a.localeCompare(b));
        const top = boxTop(`${boldDigits(num2(idx + 1))} · ${CATEGORY_ICONS[cat] || '📌'} ${boldText(cat.toUpperCase())} · ${boldDigits(list.length)}`);
        const bottom = boxBot();
        // Sirf naam — plain ASCII, copy karke chal sake; na description, na hint
        const rows = list.map(x => `┃ ◈ ${p}${x}`);
        // lambi category ko poore boxes mein todo
        let cur = [];
        const flush = () => { if (cur.length) blocks.push(top + '\n' + cur.join('\n') + '\n' + bottom); cur = []; };
        let size = top.length + bottom.length + 2;
        for (const r of rows) {
            if (size + r.length + 1 > maxLen - 300) { flush(); size = top.length + bottom.length + 2; }
            cur.push(r); size += r.length + 1;
        }
        flush();
    });
    const out = [];
    let cur = head;
    for (const b of blocks) {
        if (cur.length + b.length + ORNAMENT.length + 4 > maxLen - foot.length) { out.push(cur.trimEnd()); cur = ''; }
        cur += (cur ? `\n\n${ORNAMENT}\n\n` : '\n\n') + b;
    }
    if (cur.trim()) out.push(cur.trimEnd());
    out[out.length - 1] += foot;
    return out;
}
// Connect message (inbox) aur .cmdlist dono ke liye: poori list EK hi text mein
const cmdListText = (lang, nameOverride) => fullListNamesMessages(1e9, nameOverride, lang).join('\n\n');

// ---------- FULL COMMAND LIST (registry se auto; nayi command khud aa jati hai) ----------
// Messages ki array: har message <= maxLen. Connect message aur .chelp dono yahi use karte hain.
function fullListMessages(maxLen, nameOverride, lang) {
    maxLen = maxLen || 3800;
    const p = PREFIX();
    lang = lang || 'ur';
    const { grouped, cats, total } = groupCommands();
    const bn = nameOverride || botName();
    const head = `✦━━━━━━━━━━━━━━━━━━━━✦\n      💎 *${boldText(bn)}* 💎\n` +
        `     ✦ ${smallCaps('vip whatsapp bot')} ✦\n` +
        `✦━━━━━━━━━━━━━━━━━━━━✦\n\n` +
        `${boxTop(`🤖 ${boldText('BOT INFO')}`)}\n` +
        `┃ 👑 ${langLabel('owner', 'menu_owner', lang)} ➜ ${config.OWNER_NAME || '-'}\n` +
        `┃ ⚡ ${langLabel('prefix', 'menu_prefix', lang)} ➜ ${p}\n` +
        `┃ 📦 ${boldDigits(total)} ${langLabel('commands', 'menu_commands', lang)} · 📂 ${boldDigits(cats.length)} ${langLabel('categories', 'menu_categories', lang)}\n` +
        `┃ 🔰 ${p}menu ➜ ${langLabel('swipe cards', 'menu_swipe', lang)}  ·  ${p}profile\n` +
        `${boxBot()}\n\n` +
        `${langMod.t('menu_lang_hint', lang)}\n`;
    const foot = `\n\n${DIVIDER}\n💡 ${langMod.t('menu_tip', lang, { p })}\n${config.BOT_FOOTER || footerText(bn)}`;
    const blocks = [];
    cats.forEach((cat, idx) => {
        const list = grouped[cat].slice().sort((a, b) => a.localeCompare(b));
        const top = boxTop(`${num2(idx + 1)} · ${CATEGORY_ICONS[cat] || '📌'} ${boldText(cat.toUpperCase())} · ${boldDigits(list.length)}`);
        const bottom = boxBot();
        const rows = list.map(x => {
            const d = langMod.descFor(x, lang);
            return `┃ ◈ ${p}${x}${hintOf(x)}${d ? ' — ' + d : ''}`;
        });
        // lambi category ko poore boxes mein todo
        let cur = [];
        const flush = () => { if (cur.length) blocks.push(top + '\n' + cur.join('\n') + '\n' + bottom); cur = []; };
        let size = top.length + bottom.length + 2;
        for (const r of rows) {
            if (size + r.length + 1 > maxLen - 300) { flush(); size = top.length + bottom.length + 2; }
            cur.push(r); size += r.length + 1;
        }
        flush();
    });
    const out = [];
    let cur = head;
    for (const b of blocks) {
        if (cur.length + b.length + 2 > maxLen - foot.length) { out.push(cur.trimEnd()); cur = ''; }
        cur += (cur ? '\n\n' : '\n') + b;
    }
    if (cur.trim()) out.push(cur.trimEnd());
    out[out.length - 1] += foot;
    return out;
}
const fullListText = (lang) => fullListMessages(1e9, undefined, lang).join('\n\n');

async function sendCommandList(conn, from, quoted, lang) {
    let name; try { name = await resolveBotName(conn); } catch (_) {}
    lang = lang || langOf(null, quoted);
    // v15: .cmdlist mein SIRF command names (tafseel ke liye .commandshelp)
    const parts = fullListNamesMessages(60000, name, lang);
    for (let i = 0; i < parts.length; i++) {
        await conn.sendMessage(from, { text: parts[i] }, i === 0 ? { quoted } : undefined);
        if (i < parts.length - 1) await new Promise(r => setTimeout(r, 500));
    }
    return parts.length;
}

// ---------- .chelp / .commandhelp / .commandshelp — v30: EK HI CARD (professional + stylish) ----------
//   .chelp            -> poori list EK card/message mein: header, quick guide, index, har category ka box (command ➜ tafseel)
//   .chelp music      -> sirf us category ki tafseel (ek card)
//   .chelp play       -> ek command ka detail card (alias, category, use, tafseel)
//   .chelp xyz        -> nahi mila to milti-julti commands / categories suggest karta hai
// Commands registry se auto aate hain, is liye koi command add/remove nahi hoti — sirf dikhane ka tareeqa badla hai.
// v30: poori list HAMESHA ek hi message. Lambi ho to commands ki tafseel (description) khud chhoti ki jati hai
// (48 -> 38 -> 30 -> 24 -> 18 -> 0 akshar, lafz beech mein nahi katta) jab tak sab ek message mein na aa jaye.
// Card look: message ke upar bot ki photo ka banner (externalAdReply) — fail ho to wahi text bina banner ke.
// Railway var CHELP_MAX_LEN se limit badal sakte hain (default 40000; WhatsApp ki hadd ~65536 hai).
const HELP_MAX = Math.max(1500, parseInt(process.env.CHELP_MAX_LEN || '40000', 10) || 40000);
const HELP_DESC_STEPS = [48, 38, 30, 24, 18, 0];
const clip = (t, n) => {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    if (t.length <= n) return t;
    let c = t.slice(0, Math.max(1, n - 1));
    const sp = c.lastIndexOf(' ');
    if (sp > n * 0.6) c = c.slice(0, sp);   // lafz beech mein na kate
    return c.trimEnd().replace(/[,:;\-—]+$/, '') + '…';
};
const CAT_TITLE = (c) => `${CATEGORY_ICONS[c] || '📌'} ${boldText(String(c).toUpperCase())}`;
const CAT_PLAIN = (c) => `${CATEGORY_ICONS[c] || '📌'} ${String(c).toUpperCase()}`;

function helpFrame(lines) {
    const bar = '━'.repeat(25);
    return `┏${bar}┓\n${lines.map(l => `┃ ${l}`).join('\n')}\n┗${bar}┛`;
}
function helpHeader(bn, lang, total, catCount) {
    const p = PREFIX();
    return `✧･ﾟ: *✧･ﾟ:*  💎  *:･ﾟ✧*:･ﾟ✧\n` + helpFrame([`  ◈━━ 💎 *${boldText(bn)}* 💎 ━━◈`, `        ✦ ${smallCaps('vip command help center')} ✦`]) + '\n\n' +
        `${boxTop(`🤖 ${boldText('BOT INFO')}`)}\n` +
        `┃ 👑 ${langLabel('owner', 'menu_owner', lang)} ➜ ${config.OWNER_NAME || '-'}\n` +
        `┃ ⚡ ${langLabel('prefix', 'menu_prefix', lang)} ➜ ${p}\n` +
        `┃ 📦 ${boldDigits(total)} ${langLabel('commands', 'menu_commands', lang)}  ·  📂 ${boldDigits(catCount)} ${langLabel('categories', 'menu_categories', lang)}\n` +
        `${boxBot()}\n\n` +
        `${boxTop(`🧭 ${boldText('QUICK GUIDE')}`)}\n` +
        `┃ 🔎 ${p}chelp ${smallCaps('<command>')} ➜ ${smallCaps('full detail')}\n` +
        `┃ 📂 ${p}chelp ${smallCaps('<category>')} ➜ ${smallCaps('one category')}\n` +
        `┃ ✨ ${p}chelp ${smallCaps('<word>')} ➜ ${smallCaps('search')}\n` +
        `┃ 🏠 ${p}menu ➜ ${smallCaps('swipe menu')}  ·  📜 ${p}cmdlist ➜ ${smallCaps('names only')}\n` +
        `${boxBot()}`;
}
function helpFooter(bn) {
    return `\n\n${DIVIDER}\n${config.BOT_FOOTER || footerText(bn)}`;
}
// ek category ke boxes (lambi category ko tukdon mein — sirf tab jab ek category hi maxLen se bari ho)
function helpCategoryBlocks(cat, idx, grouped, lang, maxLen, descMax) {
    const p = PREFIX();
    const list = grouped[cat].slice().sort((a, b) => a.localeCompare(b));
    const top = boxTop(`${idx != null ? boldDigits(num2(idx + 1)) + ' · ' : ''}${CAT_TITLE(cat)} ⟨${boldDigits(list.length)}⟩`);
    const bottom = boxBot();
    const blocks = [];
    let cur = [], size = top.length + bottom.length + 2;
    const flush = () => { if (cur.length) blocks.push(top + '\n' + cur.join('\n') + '\n' + bottom); cur = []; size = top.length + bottom.length + 2; };
    for (const x of list) {
        const d = descMax === 0 ? '' : clip(langMod.descFor(x, lang), descMax || 48);
        const row = `┃ ❖ ${p}${x}${hintOf(x)}${d ? ' ➜ ' + d : ''}`;
        if (size + row.length + 1 > maxLen - 300) flush();
        cur.push(row); size += row.length + 1;
    }
    flush();
    return blocks;
}
function packBlocks(head, blocks, foot, maxLen) {
    const out = [];
    let cur = head;
    for (const b of blocks) {
        if (cur.length + b.length + 2 > maxLen - foot.length) { out.push(cur.trimEnd()); cur = ''; }
        cur += (cur ? '\n\n' : '\n') + b;
    }
    if (cur.trim()) out.push(cur.trimEnd());
    if (!out.length) out.push(head);
    out[out.length - 1] += foot;
    return out;
}
function helpAllMessages(maxLen, nameOverride, lang) {
    maxLen = maxLen || HELP_MAX; lang = lang || 'ur';
    const { grouped, cats, total } = groupCommands();
    const bn = nameOverride || botName();
    const p = PREFIX();
    const index = `\n\n${boxTop(`📑 ${boldText('INDEX')}`)}\n` +
        cats.map((c, i) => `┃ ${boldDigits(num2(i + 1))} ${CAT_PLAIN(c)} ⟨${grouped[c].length}⟩`).join('\n') + `\n${boxBot()}`;
    const head = helpHeader(bn, lang, total, cats.length) + index;
    const foot = helpFooter(bn).replace(DIVIDER, `${DIVIDER}\n💡 ${smallCaps('type')} ${p}chelp ${smallCaps('<category>')} ${smallCaps('for more detail')}\n${DIVIDER}`);
    let parts = null;
    // pehle poori tafseel; ek message mein na aaye to descriptions chhoti karte jao (tukde sirf aakhri sahara)
    for (const dm of HELP_DESC_STEPS) {
        const blocks = [];
        cats.forEach((cat, idx) => blocks.push(...helpCategoryBlocks(cat, idx, grouped, lang, maxLen, dm)));
        parts = packBlocks(head, blocks, foot, maxLen);
        if (parts.length === 1) break;
    }
    return parts;
}
function findCommand(name) {
    const n = String(name || '').toLowerCase().replace(/^[^a-z0-9؀-ۿ]+/i, '');
    if (!n) return null;
    return commands.find(c => c.pattern && String(c.pattern).toLowerCase() === n && typeof c.function === 'function')
        || commands.find(c => Array.isArray(c.alias) && c.alias.some(a => String(a).toLowerCase() === n) && typeof c.function === 'function') || null;
}
function helpCommandCard(c, lang) {
    const p = PREFIX();
    const { grouped } = groupCommands();
    let cat = null; for (const k of Object.keys(grouped)) if (grouped[k].includes(c.pattern)) { cat = k; break; }
    cat = cat || String(c.category || 'misc').toLowerCase();
    const d = langMod.descFor(c.pattern, lang) || c.desc || '';
    const aliases = (Array.isArray(c.alias) ? c.alias : []).filter(a => a && a !== c.pattern).map(a => p + a);
    const use = c.use ? String(c.use).replace(/^\.(?=\w)/, p) : `${p}${c.pattern}`;
    return `${boxTop(`🔎 ${boldText('COMMAND DETAIL')}`)}\n` +
        `┃ ✦ ${smallCaps('name')} ➜ *${p}${c.pattern}*${hintOf(c.pattern)}\n` +
        `┃ 📂 ${smallCaps('category')} ➜ ${CAT_TITLE(cat)}\n` +
        (aliases.length ? `┃ 🔁 ${smallCaps('alias')} ➜ ${aliases.slice(0, 8).join(', ')}\n` : '') +
        (d ? `┃ 📝 ${smallCaps('info')} ➜ ${d}\n` : '') +
        `┃ 💡 ${smallCaps('use')} ➜ ${use}\n` +
        `${boxBot()}`;
}
function helpSuggest(q, lang) {
    const p = PREFIX();
    const n = String(q || '').toLowerCase();
    const { grouped, cats } = groupCommands();
    const hit = [];
    for (const k of cats) for (const x of grouped[k]) {
        const d = String(langMod.descFor(x, lang) || '').toLowerCase();
        if (x.toLowerCase().includes(n) || (n.length > 2 && d.includes(n))) hit.push(x);
    }
    const catHit = cats.filter(c => c.includes(n));
    let t = `${boxTop(`🔍 ${boldText('NO EXACT MATCH')}`)}\n┃ ❓ "${q}"\n`;
    if (hit.length || catHit.length) {
        if (catHit.length) t += `┃ 📂 ${smallCaps('categories')} ➜ ${catHit.slice(0, 6).map(c => `${p}chelp ${c}`).join(' · ')}\n`;
        if (hit.length) t += `┃ ✨ ${smallCaps('try')} ➜\n` + hit.slice(0, 12).map(x => `┃   ❖ ${p}${x}`).join('\n') + '\n';
    } else {
        t += `┃ 😕 ${smallCaps('koi command nahi mili')}\n┃ 📖 ${p}chelp ➜ ${smallCaps('poori list')}\n`;
    }
    return t + boxBot();
}

// Card ka banner: bot ki apni photo (user ki .setbotpic) ya data/assets/banner.jpg — chhoti JPEG thumbnail banakar cache.
const _thumbCache = new Map();   // file|mtime -> Buffer|null
async function helpThumb(conn) {
    try {
        let f = null;
        try { const pic = getBotPic(conn); if (pic && pic.url && !/^https?:/i.test(pic.url) && fs.existsSync(pic.url)) f = pic.url; } catch (_) {}
        if (!f) { const b = path.join(__dirname, '..', 'data', 'assets', 'banner.jpg'); if (fs.existsSync(b)) f = b; }
        if (!f) return null;
        const key = f + '|' + fs.statSync(f).mtimeMs;
        if (_thumbCache.has(key)) return _thumbCache.get(key);
        let buf = null;
        try {
            const sharp = require('sharp');
            buf = await sharp(f).resize({ width: 720, withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
        } catch (_) {
            const raw = fs.readFileSync(f);
            buf = raw.length <= 300 * 1024 ? raw : null;
        }
        if (_thumbCache.size > 8) _thumbCache.clear();
        _thumbCache.set(key, buf);
        return buf;
    } catch (_) { return null; }
}
// v31: BANNER HATA DIYA — .chelp ab sirf text (full VIP design), koi photo / card nahi.
// EK message bhejo; bara fail ho to chhoti (sirf names) wali — tukde kabhi nahi.
async function sendHelpCard(conn, from, quoted, text, bn, meta, fallbackText) {
    const opts = quoted ? { quoted } : undefined;
    try { await conn.sendMessage(from, { text }, opts); return 1; }
    catch (e) {
        if (!fallbackText) throw e;
        try { console.error('[chelp] bara message fail, chhota bhej raha hu:', e && e.message); } catch (_) {}
        await conn.sendMessage(from, { text: fallbackText }, opts);
        return 1;
    }
}
async function sendCommandHelp(conn, from, quoted, lang, query) {
    let name; try { name = await resolveBotName(conn); } catch (_) {}
    lang = lang || langOf(null, quoted);
    const q = String(query || '').trim().replace(/^[.!#/]+/, '').toLowerCase();
    const bn = name || botName();
    if (!q) {
        const { cats, total } = groupCommands();
        const parts = helpAllMessages(HELP_MAX, bn, lang);
        let text = parts[0];
        if (parts.length > 1) text = parts.join('\n\n');   // aakhri sahara (practically kabhi nahi): phir bhi ek hi message
        const small = helpAllMessages(Math.min(HELP_MAX, 20000), bn, lang);
        return sendHelpCard(conn, from, quoted, text, bn, { total, cats: cats.length }, small.length === 1 ? small[0] : null);
    }
    let text;
    const { grouped, cats } = groupCommands();
    const c = findCommand(q.split(/\s+/)[0]);
    const catKey = cats.includes(q) ? q : (cats.find(x => x === q.split(/\s+/)[0]) || null);
    if (catKey) {
        let parts;
        for (const dm of HELP_DESC_STEPS) {
            parts = packBlocks(helpFrame([`   ${CAT_TITLE(catKey)}`, `   ✦ ${smallCaps('command help')} ✦`]) + '\n', helpCategoryBlocks(catKey, null, grouped, lang, HELP_MAX, dm === 48 ? 140 : dm), helpFooter(bn), HELP_MAX);
            if (parts.length === 1) break;
        }
        text = parts.join('\n\n');
    }
    else if (c) text = helpCommandCard(c, lang) + helpFooter(bn);
    else text = helpSuggest(q, lang) + helpFooter(bn);
    return sendHelpCard(conn, from, quoted, text, bn, null, null);
}

module.exports = { helpAllMessages, helpCommandCard, helpSuggest, findCommand, sendLinkCard, fullListText, fullListMessages, fullListNamesMessages, cmdListText, sendCommandList, sendCommandHelp, sendProfileCard, getProfile, profileText, buildTextMenu, buildCategoryCards, buildCarousels, sendCarouselMenu, sendCategoryPicker, groupCommands, sendOwnerCard, sendOwnerContact, ownerCardText, OWNER_LINKS };
