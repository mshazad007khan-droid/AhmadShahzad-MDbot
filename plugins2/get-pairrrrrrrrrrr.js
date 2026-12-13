// plugins2/get-pairrrrrrrrrrr.js — .pair / .pair2  (v31)
// • Code HAMESHA us banday tak pahunchta hai jis ne .pair likha: auto-retry (code ban raha ho / network hiccup / chhota cooldown)
//   + send retry + fallback (quoted hataa kar, phir sender ke DM mein).
// • Card ke bilkul neeche stylish "📋 Copy Code" button (code button par bhi likha hota hai).
// • Private mode mein bhi chalta hai (allowInPrivate) — koi bhi apne number ka code le sakta hai.
const { cmd } = require('../ahmadcore');
const { sendNative, copyBtn } = require('../lib/copybtn');
const vipui = require('../lib/vipui');
const langMod = require('../lib/language');
const config = require('../config');
const axios = require('axios');
const path = require('path');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ───────────────────────── code mangna (auto-retry) ─────────────────────────
// Pairing code apne hi server ke /code route se aata hai. Alag server ho to env PAIR_API.
async function fetchPairCodeOnce(number) {
    const base = (process.env.PAIR_API || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/+$/, '');
    try {
        return await axios.get(`${base}/code`, { params: { number }, timeout: 45000 });
    } catch (e) {
        const d = e.response && e.response.data;
        const err = new Error((d && (d.message || d.error)) || e.message);
        err.userMessage = (d && (d.message || d.error)) || null;
        err.status = e.response ? e.response.status : 0;
        err.retryAfterSec = Number(d && d.retryAfterSec) || 0;
        err.network = !e.response;   // connect reset / timeout / refused
        throw err;
    }
}

// Code milne tak koshish (kul ~80s): "code ban raha hai" / network / chhota cooldown par khud dobara try.
async function getPairCode(number, onWaiting) {
    const t0 = Date.now();
    const LIMIT_MS = 80000;
    let lastErr = null, netTries = 0, cooled = 0, notified = false;
    for (let i = 0; i < 10 && Date.now() - t0 < LIMIT_MS; i++) {
        try {
            const r = await fetchPairCodeOnce(number);
            const d = r.data || {};
            if (d.code) return d;
            if (d.status === 'connection_in_progress') {
                if (!notified && onWaiting) { notified = true; try { await onWaiting(); } catch (_) {} }
                await sleep(6000);
                continue;
            }
            lastErr = new Error('NO_CODE');
            await sleep(3000);
        } catch (e) {
            lastErr = e;
            const msg = String(e.userMessage || e.message || '');
            // chhota cooldown ("Thora ruk jayein, N second baad ...") — N chhota ho to ruk kar dobara
            const m = msg.match(/(\d{1,3})\s*second/i);
            const wait = e.retryAfterSec || (m ? Number(m[1]) : 0);
            if (e.status === 429 && wait > 0 && wait <= 25 && cooled < 2) {
                cooled++;
                if (!notified && onWaiting) { notified = true; try { await onWaiting(); } catch (_) {} }
                await sleep((wait + 1) * 1000);
                continue;
            }
            // network hiccup / server 5xx — 3 baar tak
            if ((e.network || e.status >= 500) && netTries < 3) { netTries++; await sleep(2500 * netTries); continue; }
            throw e;
        }
    }
    throw lastErr || new Error('NO_CODE');
}

// ───────────────────────── design ─────────────────────────
const PAIR_STR = {
    valid: { ur: 'sirf {s}s — usi number wale phone par daalo', en: "only {s}s — enter it on that number's phone", ar: '{s} ثانية فقط — أدخله على هاتف هذا الرقم' },
    again: { ur: '"galat code" aaye to dobara .pair karo', en: 'if it says "wrong code", send .pair again', ar: 'إذا ظهر "رمز خاطئ" أرسل .pair مرة أخرى' },
    copy: { ur: 'neeche button dabao — code copy ho jayega', en: 'tap the button below — code gets copied', ar: 'اضغط الزر بالأسفل — سيتم نسخ الرمز' },
    waiting: { ur: 'Code ban raha hai… 10-20 second ruko, khud aa jayega ✨', en: 'Generating your code… wait 10-20s, it will arrive by itself ✨', ar: 'جارٍ إنشاء الرمز… انتظر 10-20 ثانية ✨' }
};
const ps = (key, lang, vars) => {
    const row = PAIR_STR[key] || {};
    let t = row[lang] || row.ur || '';
    for (const k of Object.keys(vars || {})) t = t.split(`{${k}}`).join(String(vars[k]));
    return t;
};
const plainCode = (code) => String(code).replace(/-/g, '');
const botName = () => config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
const pairFoot = () => `\n\n> ${config.BOT_FOOTER || '©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}`;

function pairText(number, code, expiresInSec, lang) {
    const sec = Number(expiresInSec) || 60;
    return `╔═══════════════════════╗\n` +
        `║  🔐 *${vipui.bold('PAIRING CODE')}* 🔐\n` +
        `║  ✦ ${botName()} ✦\n` +
        `╚═══════════════════════╝\n\n` +
        `╭━━━━━━━━━━━━━━━━━━━⬣\n` +
        `┃ 📱 ${vipui.smallCaps('number')} ➜ +${number}\n` +
        `┃\n` +
        `┃    ✦ ⟦ *${vipui.bold(String(code))}* ⟧ ✦\n` +
        `┃\n` +
        `┃ ⏳ ${ps('valid', lang, { s: vipui.bold(sec) })}\n` +
        `╰━━━━━━━━━━━━━━━━━━━⬣\n` +
        `🔗 WhatsApp ➜ *Linked Devices* ➜ *Link with phone number*\n` +
        `💡 ${ps('again', lang)}\n\n` +
        '```' + plainCode(code) + '```';
}

// ───────────────────────── bhejna (har haal mein) ─────────────────────────
function altJids(mek, ctx) {
    const out = [];
    const add = (j) => { if (j && typeof j === 'string' && !out.includes(j)) out.push(j); };
    const k = (mek && mek.key) || {};
    add(ctx.from);
    // requester ka DM (phone number / LID dono) — group ya kisi wajah se `from` fail ho to yahan
    const sn = String(ctx.senderNumber || '').replace(/\D/g, '');
    if (sn && sn.length >= 10 && sn.length <= 15) add(sn + '@s.whatsapp.net');
    add(k.participantAlt); add(k.remoteJidAlt); add(k.participantPn); add(k.senderPn);
    add(k.participant); add(k.remoteJid);
    return out.filter(j => !/status@broadcast|@newsletter/.test(j));
}
// content kisi bhi tareeqe se pahunchna chahiye: (quoted ke saath) -> (bina quoted) -> agla jid
async function deliver(conn, jids, content, quoted) {
    let lastErr = null;
    for (let j = 0; j < jids.length; j++) {
        for (let a = 0; a < 3; a++) {
            try {
                return await conn.sendMessage(jids[j], content, a === 0 && quoted ? { quoted } : undefined);
            } catch (e) {
                lastErr = e;
                try { console.error(`[pair] send fail (${jids[j]} try ${a + 1}):`, e && e.message); } catch (_) {}
                await sleep(700 * (a + 1));
            }
        }
    }
    throw lastErr || new Error('SEND_FAILED');
}

// Card ke neeche stylish Copy button. Ye sirf extra hai — code upar wale text mein pehle hi pahunch chuka hota hai.
async function sendCopyButton(conn, jid, code, quoted, lang) {
    const shown = plainCode(code);
    for (let a = 0; a < 2; a++) {
        try {
            await sendNative(conn, jid, {
                text: `╭━━━━━━━━━━━━━━━━━━━⬣\n┃ 📋 ${vipui.smallCaps(ps('copy', lang || 'ur'))}\n┃ 🔑 *${vipui.bold(shown)}*\n╰━━━━━━━━━━━━━━━━━━━⬣`,
                footer: `✦ ${vipui.smallCaps('tap to copy')} • ${botName()} ✦`,
                buttons: [copyBtn(`📋 𝐂𝐎𝐏𝐘 𝐂𝐎𝐃𝐄  ➜  ${shown}`, shown)],
                quoted
            });
            return true;
        } catch (e) {
            try { console.error('[pair] copy button skipped:', e && e.message); } catch (_) {}
            await sleep(800);
        }
    }
    return false;
}

function checkNumber(raw) {
    let n = String(raw || '').replace(/[^0-9]/g, '');
    if (n.startsWith('00')) n = n.slice(2);
    if (n.startsWith('0') && n.length === 11) n = '92' + n.slice(1);   // 03xx... -> 923xx...
    return n && n.length >= 10 && n.length <= 15 ? n : '';
}

// ek hi flow: .pair (text card) aur .pair2 (banner ke saath)
async function runPair(conn, mek, ctx, { withBanner, name }) {
    const { q, isGroup, senderNumber, sender, senderAlt } = ctx;
    const lang = langMod.getLang(senderNumber);
    const jids = altJids(mek, ctx);
    const say = (text) => deliver(conn, jids, { text, __noFooter: true }, mek).catch(() => {});

    // group mein / LID-only chat mein number likhwana zaroori (warna LID digits ke liye code mangta)
    const lidOnly = /@lid$/.test(String(sender || '')) && !/@s\.whatsapp\.net/.test(String(senderAlt || ''));
    if (!q && (isGroup || lidOnly)) {
        return say(vipui.box('PAIR · NUMBER', ['❌ Number likhna zaroori hai', '', `➜ *.${name} 92323xxxxxxx*`, '➜ Country code ke saath, bina + ke'], { icon: '🔗' }));
    }
    const phoneNumber = checkNumber(q ? q : senderNumber);
    if (!phoneNumber) {
        return say(vipui.box('PAIR · NUMBER', ['❌ Sahi number likho (bina `+` ke)', '', `➜ *.${name} 92323xxxxxxx*`, '➜ Country code ke saath poora number'], { icon: '🔗' }));
    }

    try { await conn.sendMessage(ctx.from, { react: { text: '⏳', key: mek.key } }); } catch (_) {}

    let data;
    try {
        data = await getPairCode(phoneNumber, () => say(`⏳ ${ps('waiting', lang)}`));
    } catch (error) {
        console.error('Pair command error:', error && (error.userMessage || error.message));
        try { await conn.sendMessage(ctx.from, { react: { text: '❌', key: mek.key } }); } catch (_) {}
        return say(vipui.box('PAIR · ERROR', [error.userMessage ? `❌ ${error.userMessage}` : '❌ Pairing code nahi mila.', '', '🔁 Thori der baad dobara *.' + name + '* karo'], { icon: '⚠️' }));
    }

    const code = data.code;
    const expiresInSec = Number(data.expiresInSec) || 60;
    let card = pairText(phoneNumber, code, expiresInSec, lang);
    if (data.warning) card = data.warning + '\n\n' + card;   // pichla code 401 se mara ho to warning pehle

    // 1) CODE CARD — hamesha plain text (har receiver ko milta hai, long-press se bhi copy)
    let sent = false;
    if (withBanner) {
        try {
            await conn.sendMessage(ctx.from, { image: { url: path.join(__dirname, '../data/assets/banner.jpg') }, caption: card + pairFoot(), __noFooter: true }, { quoted: mek });
            sent = true;
        } catch (_) { /* neeche plain text */ }
    }
    if (!sent) await deliver(conn, jids, { text: card + pairFoot(), __noFooter: true }, mek);

    // 2) card ke bilkul neeche Copy button (jis jid par card gaya, usi par)
    await sendCopyButton(conn, ctx.from, code, mek, lang);
    try { await conn.sendMessage(ctx.from, { react: { text: '✅', key: mek.key } }); } catch (_) {}
}

cmd({
    pattern: 'pair',
    alias: ['getpaijsksnsr', 'pairing', 'clonebnsjdndnznot'],
    react: '🔐',
    desc: 'Get pairing code for 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 bot (card + Copy button)',
    category: 'download',
    use: '.pair 92323***',
    allowInPrivate: true,
    filename: __filename
}, async (conn, mek, m, ctx) => {
    try { await runPair(conn, mek, ctx, { withBanner: false, name: 'pair' }); }
    catch (e) { console.error('[pair] fatal:', e && e.message); try { await ctx.reply('❌ Pairing code lete waqt error aaya. Thori der baad dobara *.pair* karo.'); } catch (_) {} }
});

cmd({
    pattern: 'pair2',
    alias: ['getpair2', 'reqpair', 'clonebot2'],
    react: '📉',
    desc: 'Get pairing code (banner ke saath)',
    category: 'download',
    use: '.pair2 92323XXX',
    allowInPrivate: true,
    filename: __filename
}, async (conn, mek, m, ctx) => {
    try { await runPair(conn, mek, ctx, { withBanner: true, name: 'pair2' }); }
    catch (e) { console.error('[pair2] fatal:', e && e.message); try { await ctx.reply('❌ Error aaya. Thori der baad dobara *.pair2* karo.'); } catch (_) {} }
});
