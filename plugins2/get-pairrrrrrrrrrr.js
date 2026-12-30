const { cmd, commands } = require('../ahmadcore');
const { sendCopy } = require('../lib/copybtn');
const vipui = require('../lib/vipui');
const langMod = require('../lib/language');
const axios = require('axios');

// Pairing code apne hi server (/code route) se aata hai. Purani Heroku API band thi.
// Alag server use karna ho to env me PAIR_API set karo, e.g. https://mybot.up.railway.app
async function fetchPairCodeOnce(number) {
    const base = (process.env.PAIR_API || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/+$/, '');
    try {
        return await axios.get(`${base}/code`, { params: { number }, timeout: 45000 });
    } catch (e) {
        const msg = e.response && e.response.data && (e.response.data.message || e.response.data.error);
        const err = new Error(msg || e.message);
        err.userMessage = msg || null;
        err.status = e.response && e.response.status;
        err.retryAfterSec = e.response && e.response.data && e.response.data.retryAfterSec;
        throw err;
    }
}
// Panel Media Fix v1: .pair par kabhi code ki jagah error aa jata tha
// (connection_in_progress / cooldown / ek pal ki fail). Ab andar hi dobara
// koshish — user ko ek hi baar sahi code mile, error nahi. Pairing ka
// tareeqa/identity bilkul nahi chera, sirf /code dobara manga jata hai.
async function fetchPairCode(number) {
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const r = await fetchPairCodeOnce(number);
            if (r.data && r.data.code) return r;
            if (r.data && r.data.status === 'connection_in_progress' && attempt < 3) {
                await new Promise(res => setTimeout(res, 6000));
                continue;
            }
            return r;
        } catch (e) {
            lastErr = e;
            const waitSec = Number(e.retryAfterSec) ||
                (String(e.userMessage || '').match(/(\d+)\s*second/) || [])[1];
            const transient = !e.status || e.status >= 500 || e.status === 429;
            if (!transient || attempt >= 3) throw e;
            const waitMs = Math.min(25000, Math.max(4000, (Number(waitSec) || 5) * 1000 + 1000));
            await new Promise(res => setTimeout(res, waitMs));
        }
    }
    throw lastErr || new Error('Pairing code nahi mila');
}

// v14: VIP design — number, bada code, steps, aur copy ke liye code-block
// expiresInSec: /code se bacha hua asal waqt (cached code par 60 nahi hota).
function pairText(number, code, expiresInSec) {
    const shown = vipui.bold(String(code));
    const validSec = Number(expiresInSec) || 60;
    return vipui.box('PAIRING CODE', [
        `📱 ${vipui.smallCaps('number')} ➜ +${number}`,
        '',
        `      ✦ ⟦ ${shown} ⟧ ✦`,
        '',
        `⏳ ${vipui.smallCaps('valid')} ➜ sirf ${validSec} second — foran daalo`,
        `📲 ${vipui.smallCaps('pehle')} WhatsApp mein Linked Devices khol lo, phir code daalo`
    ], { icon: '🔐' }) +
        `\n\n📲 *${vipui.smallCaps('how to link')}*\n` +
        `1️⃣ WhatsApp ➜ ⋮ ➜ *Linked Devices*\n` +
        `2️⃣ *Link with phone number*\n` +
        `3️⃣ Ye code daalo 👇\n\n` +
        '```' + code + '```';
}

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
        // PAIR-401: pichli koshish 401 se mari ho to /code ke saath warning aata hai
        // (pichla code kyun mara) — code se pehle dikhao; neeche guide: code sirf usi
        // number wale phone par, 60s ke andar (warna "number ya code galat" aata hai).
        const pairLang = langMod.getLang(senderNumber);
        let pairMsg = pairText(phoneNumber, pairingCode, expiresInSec);
        if (response.data.warning) pairMsg = response.data.warning + '\n\n' + pairMsg;
        pairMsg += '\n\n' + langMod.t('pair_code_guide', pairLang);
        // ek hi message, neeche 📋 Copy Code button (na dikhe to code-block mein aata hai)
        await sendCopy(conn, from, {
            text: pairMsg,
            copies: [{ label: '📋 Copy Code', value: String(pairingCode).replace(/-/g, '') }],
            quoted: mek
        });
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

        // banner ke saath VIP caption
        try {
            await conn.sendMessage(from, {
                image: { url: require('path').join(__dirname, '../data/assets/banner.jpg') },
                caption: pairText(phoneNumber, pairingCode, expiresInSec)
            }, { quoted: mek });
        } catch (_) {
            await reply(pairText(phoneNumber, pairingCode, expiresInSec));
        }

        // code alag message mein, 📋 Copy Code button ke saath
        // PAIR-401: warning (pichla code 401 se mara) + guide yahan — caption lambi na ho.
        const pair2Lang = langMod.getLang(senderNumber);
        let pair2Msg = `🔢 *${vipui.smallCaps('pairing code')}*\n\n\`\`\`${pairingCode}\`\`\``;
        if (response.data.warning) pair2Msg = response.data.warning + '\n\n' + pair2Msg;
        pair2Msg += '\n\n' + langMod.t('pair_code_guide', pair2Lang);
        await sendCopy(conn, from, {
            text: pair2Msg,
            copies: [{ label: '📋 Copy Code', value: String(pairingCode).replace(/-/g, '') }],
            quoted: mek
        });
        await conn.sendMessage(from, { react: { text: "✅", key: mek.key } });
    } catch (error) {
        console.error("Pair command error:", error);
        await reply(error.userMessage ? `❌ ${error.userMessage}` : "❌ Error aaya. Thori der baad dobara try karo.");
    }
});
