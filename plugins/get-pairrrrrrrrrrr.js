const { cmd, commands } = require('../arslan');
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

cmd({
    pattern: "pair",
    alias: ["getpaijsksnsr", "pairing", "clonebnsjdndnznot"],
    react: "✅",
    desc: "Get pairing code for 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 bot",
    category: "download",
    use: ".pair 92323***",
    filename: __filename
}, async (conn, mek, m, { from, quoted, body, isCmd, command, args, q, isGroup, senderNumber, reply }) => {
    try {
        // LID FIX: group mein senderNumber LID digits bhi ho sakta hai — bina number
        // ke .pair us LID ke liye code mangta aur phone "number galat" kehta.
        if (isGroup && !q) {
            return await reply("❌ Group mein number likhna zaroori hai — *.pair 92323xxxxxxx*");
        }
        // Extract phone number from command
        const phoneNumber = q ? q.trim().replace(/[^0-9]/g, '') : senderNumber.replace(/[^0-9]/g, '');

        // Validate phone number format
        if (!phoneNumber || phoneNumber.length < 10 || phoneNumber.length > 15) {
            return await reply("❌ Please provide a valid phone number without `+`\nExample: `.pair 92323***`");
        }

        // Make API request to get pairing code
        const response = await fetchPairCode(phoneNumber);

        if (!response.data || !response.data.code) {
            return await reply("❌ Failed to retrieve pairing code. Please try again later.");
        }

        const pairingCode = response.data.code;
        // /code se bacha hua asal waqt (cached code par 60 nahi hota).
        const expiresInSec = Number(response.data.expiresInSec) || 60;
        const doneMessage = "> *PAIRING CODE*";

        // PAIR-401: pichli koshish 401 se mari ho to /code ke saath warning aata hai
        // (pichla code kyun mara) — code se pehle dikhao; neeche guide: code sirf usi
        // number wale phone par, 60s ke andar (warna "number ya code galat" aata hai).
        const pairLang = langMod.getLang(senderNumber);
        const pairGuide = langMod.t('pair_code_guide', pairLang);
        const pairWarn = response.data.warning ? response.data.warning + '\n\n' : '';

        // Send initial message with formatting
        await reply(`${pairWarn}${doneMessage}\n\n*Your pairing code is:* ${pairingCode}\n\n⏳ *Code sirf ${expiresInSec} second mein expire hota hai — foran WhatsApp mein daalo!* (Pehle WhatsApp mein Linked Devices khol lo.)\n\n${pairGuide}`);

        // Optional 2-second delay
        await new Promise(resolve => setTimeout(resolve, 2000));

        // Send clean code again
        await reply(`${pairingCode}`);

    } catch (error) {
        console.error("Pair command error:", error);
        await reply(error.userMessage ? `❌ ${error.userMessage}` : "❌ An error occurred while getting pairing code. Please try again later.");
    }
});

cmd({
    pattern: "pair2",
    alias: ["getpair2", "reqpair", "clonebot2"],
    react: "📉",
    desc: "Get pairing code for 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 bot",
    category: "download",
    use: ".pair 92323XXX",
    filename: __filename
}, async (conn, mek, m, { from, quoted, body, isCmd, command, args, q, isGroup, senderNumber, reply }) => {
    try {
        // Check if in group
        if (isGroup) {
            return await reply("❌ This command only works in private chat. Please message me directly.");
        }

        // Show processing reaction
        await conn.sendMessage(from, { react: { text: "⏳", key: mek.key } });

        // Extract phone number
        const phoneNumber = q ? q.trim().replace(/[^0-9]/g, '') : senderNumber.replace(/[^0-9]/g, '');

        // Validate phone number
        if (!phoneNumber || phoneNumber.length < 10 || phoneNumber.length > 15) {
            return await reply("❌ Invalid phone number format!\n\nPlease use: `.pair 92323000000000`\n(Without + sign)");
        }

        // Get pairing code from API
        const response = await fetchPairCode(phoneNumber);
        
        if (!response.data?.code) {
            return await reply("❌ Failed to get pairing code. Please try again later.");
        }

        const pairingCode = response.data.code;
        const expiresInSec = Number(response.data.expiresInSec) || 60;

        // Send image with caption
        const sentMessage = await conn.sendMessage(from, {
            image: { url: require('path').join(__dirname, '../data/assets/banner.jpg') },
            caption: `- *⍴ᥲіrіᥒg ᥴ᥆ძᥱ*\n\n Notification has been sent to your WhatsApp. Please check your phone and copy this code to pair it and get your session id.\n\n*🔢 Pairing Code*: *${pairingCode}*\n\n> *Copy it from below message 👇🏻*`
        }, { quoted: m });

        // Send clean code separately
        // PAIR-401: warning (pichla code 401 se mara) + guide — code ke saath hi rahe.
        const pair2Lang = langMod.getLang(senderNumber);
        const pair2Warn = response.data.warning ? response.data.warning + '\n\n' : '';
        await reply(`${pair2Warn}${pairingCode}\n\n⏳ Code sirf ${expiresInSec} second mein expire hota hai — foran WhatsApp mein daalo!\n\n${langMod.t('pair_code_guide', pair2Lang)}`);
        
        // Add ✅ reaction to the clean code message
        await conn.sendMessage(from, { react: { text: "✅", key: mek.key } });

    } catch (error) {
        console.error("Pair command error:", error);
        await reply(error.userMessage ? `❌ ${error.userMessage}` : "❌ An error occurred. Please try again later.");
    }
});
