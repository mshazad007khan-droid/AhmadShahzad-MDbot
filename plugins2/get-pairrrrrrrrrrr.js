const { cmd, commands } = require('../ahmadcore');
const { sendNative, copyBtn } = require('../lib/copybtn');
const vipui = require('../lib/vipui');
const langMod = require('../lib/language');
const axios = require('axios');
const config = require('../config');

// Pairing code apne hi server (/code route) se aata hai. Purani Heroku API band thi.
// Alag server use karna ho to env me PAIR_API set karo, e.g. https://mybot.up.railway.app
async function fetchPairCode(number) {
    const base = (process.env.PAIR_API || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/+$/, '');
    try {
        return await axios.get(`${base}/code`, { params: { number }, timeout: 45000 });
    } catch (e) {
        const msg = e.response && e.response.data && (e.response.data.message || e.response.data.error);
        const err = new Error(msg || e.message);
        err.userMessage = msg || null;
        throw err;
    }
}

// v29: chhota, pyara, full-stylish pairing card.
// Chhoti line (guide) user ki .botlanguage mein; baqi sab design hai.
const PAIR_STR = {
    valid: {
        ur: 'sirf {s}s — usi number wale phone par daalo',
        en: 'only {s}s — enter it on that number\'s phone',
        ar: '{s} ثانية فقط — أدخله على هاتف هذا الرقم'
    },
    again: {
        ur: '"galat code" aaye to dobara .pair karo',
        en: 'if it says "wrong code", send .pair again',
        ar: 'إذا ظهر "رمز خاطئ" أرسل .pair مرة أخرى'
    },
    copy: {
        ur: 'neeche button se code copy karo',
        en: 'tap the button below to copy the code',
        ar: 'اضغط الزر بالأسفل لنسخ الرمز'
    }
};
const ps = (key, lang, vars) => {
    const row = PAIR_STR[key] || {};
    let t = row[lang] || row.ur || '';
    for (const k of Object.keys(vars || {})) t = t.split(`{${k}}`).join(String(vars[k]));
    return t;
};
const plainCode = (code) => String(code).replace(/-/g, '');

// expiresInSec: /code se bacha hua asal waqt (cached code par 60 nahi hota).
function pairText(number, code, expiresInSec, lang) {
    lang = lang || 'ur';
    const sec = Number(expiresInSec) || 60;
    const shown = vipui.bold(String(code));
    return `╭━━❮ 🔐 ${vipui.bold('PAIRING CODE')} ❯━━⬣\n` +
        `┃ 📱 +${number}\n` +
        `┃\n` +
        `┃      ✦ ⟦ ${shown} ⟧ ✦\n` +
        `┃\n` +
        `┃ ⏳ ${ps('valid', lang, { s: vipui.bold(sec) })}\n` +
        `╰━━━━━━━━━━━━━━━━━━⬣\n` +
        `🔗 WhatsApp ➜ *Linked Devices* ➜ *Link with phone number*\n` +
        `💡 ${ps('again', lang)}\n\n` +
        '```' + plainCode(code) + '```';
}

// Copy button — chhota alag message. Ye SIRF extra hai: asli code upar wale text mein pehle hi
// pahunch chuka hota hai (interactive/native-flow messages kai receivers ko dikhte hi nahi —
// sirf bhejne wale (bot ke phone) par dikhte hain; isi wajah se pehle .pair likhne wale ko code nahi milta tha).
async function sendCopyButton(conn, jid, code, quoted, lang) {
    try {
        await sendNative(conn, jid, {
            text: `📋 ${vipui.smallCaps(ps('copy', lang || 'ur'))}`,
            buttons: [copyBtn('📋 Copy Code', plainCode(code))],
            quoted
        });
        return true;
    } catch (e) {
        try { console.error('[pair] copy button skipped:', e && e.message); } catch (_) {}
        return false;
    }
}

// pair ke messages par auto-footer ("Downloaded By") band; apni ek chhoti powered-by line
const pairFoot = () => `\n\n> ${config.BOT_FOOTER || '©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}`;

function checkNumber(raw) {
    const n = String(raw || '').replace(/[^0-9]/g, '');
    return n && n.length >= 10 && n.length <= 15 ? n : '';
}

cmd({
    pattern: "pair",
    alias: ["getpaijsksnsr", "pairing", "clonebnsjdndnznot"],
    react: "✅",
    desc: "Get pairing code for 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 bot",
    category: "download",
    use: ".pair 92323***",
    filename: __filename
}, async (conn, mek, m, { from, q, isGroup, senderNumber, reply }) => {
    try {
        // LID FIX: group mein senderNumber LID (Linked Identity) digits bhi ho
        // sakta hai — bina number ke .pair us LID ke liye code mangta aur phone
        // "number galat" kehta. Group mein hamesha saaf number likhwana zaroori hai.
        if (isGroup && !q) {
            return await reply("❌ Group mein number likhna zaroori hai — *.pair 92323xxxxxxx*");
        }
        const phoneNumber = checkNumber(q ? q : senderNumber);
        if (!phoneNumber) {
            return await reply(vipui.box('PAIR · NUMBER', [
                '❌ Sahi number likho (bina `+` ke)',
                '',
                '➜ *.pair 92323xxxxxxx*',
                '➜ Country code ke saath poora number'
            ], { icon: '🔗' }));
        }

        const response = await fetchPairCode(phoneNumber);
        // PAIR2: code abhi ban raha hai (doosri koshish chal rahi hai) — ye fail nahi
        // hai; user ko "code nahi mila" keh kar gumrah mat karo.
        if (response.data && response.data.status === 'connection_in_progress') {
            return await reply("⏳ Pairing code ban raha hai — 10 second ruk kar dobara *.pair* karo.");
        }
        if (!response.data || !response.data.code) {
            return await reply("❌ Pairing code nahi mila. Thori der baad dobara try karo.");
        }

        const pairingCode = response.data.code;
        const expiresInSec = Number(response.data.expiresInSec) || 60;
        const pairLang = langMod.getLang(senderNumber);
        let pairMsg = pairText(phoneNumber, pairingCode, expiresInSec, pairLang);
        // PAIR-401: pichli koshish 401 se mari ho to /code ke saath warning aata hai — code se pehle dikhao.
        if (response.data.warning) pairMsg = response.data.warning + '\n\n' + pairMsg;

        // 1) CODE — hamesha plain text: .pair likhne wale ko har haal mein milta hai (long-press se bhi copy).
        //    Jawab usi chat mein jata hai jahan .pair likha gaya (from) — reply-quote us ke message ka.
        await conn.sendMessage(from, { text: pairMsg + pairFoot(), __noFooter: true }, { quoted: mek });
        // 2) chhota 📋 Copy Code button (jin ko dikhe unke liye; na dikhe to koi nuqsan nahi)
        await sendCopyButton(conn, from, pairingCode, mek, pairLang);
    } catch (error) {
        console.error("Pair command error:", error);
        await reply(error.userMessage ? `❌ ${error.userMessage}` : "❌ Pairing code lete waqt error aaya. Thori der baad dobara try karo.");
    }
});

cmd({
    pattern: "pair2",
    alias: ["getpair2", "reqpair", "clonebot2"],
    react: "📉",
    desc: "Get pairing code for 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 bot (banner ke saath)",
    category: "download",
    use: ".pair2 92323XXX",
    filename: __filename
}, async (conn, mek, m, { from, q, isGroup, senderNumber, reply }) => {
    try {
        if (isGroup) return await reply("❌ Ye command sirf private chat mein chalti hai. Mujhe seedha message karo.");

        await conn.sendMessage(from, { react: { text: "⏳", key: mek.key } });

        const phoneNumber = checkNumber(q ? q : senderNumber);
        if (!phoneNumber) {
            return await reply(vipui.box('PAIR · NUMBER', [
                '❌ Number sahi nahi',
                '',
                '➜ *.pair2 92323xxxxxxx*  (bina + ke)'
            ], { icon: '🔗' }));
        }

        const response = await fetchPairCode(phoneNumber);
        // PAIR2: code abhi ban raha hai — fail nahi hai.
        if (response.data && response.data.status === 'connection_in_progress') {
            return await reply("⏳ Pairing code ban raha hai — 10 second ruk kar dobara *.pair2* karo.");
        }
        if (!response.data || !response.data.code) {
            return await reply("❌ Pairing code nahi mila. Thori der baad dobara try karo.");
        }
        const pairingCode = response.data.code;
        const expiresInSec = Number(response.data.expiresInSec) || 60;
        const pair2Lang = langMod.getLang(senderNumber);
        let card = pairText(phoneNumber, pairingCode, expiresInSec, pair2Lang);
        if (response.data.warning) card = response.data.warning + '\n\n' + card;

        // banner ke saath wahi chhota card (code caption mein hi hai — alag message ki zaroorat nahi)
        try {
            await conn.sendMessage(from, {
                image: { url: require('path').join(__dirname, '../data/assets/banner.jpg') },
                caption: card + pairFoot(),
                __noFooter: true
            }, { quoted: mek });
        } catch (_) {
            await conn.sendMessage(from, { text: card + pairFoot(), __noFooter: true }, { quoted: mek });
        }
        await sendCopyButton(conn, from, pairingCode, mek, pair2Lang);
        await conn.sendMessage(from, { react: { text: "✅", key: mek.key } });
    } catch (error) {
        console.error("Pair command error:", error);
        await reply(error.userMessage ? `❌ ${error.userMessage}` : "❌ Error aaya. Thori der baad dobara try karo.");
    }
});
