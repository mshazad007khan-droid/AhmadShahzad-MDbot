// plugins/autoreact-chat.js
// Chat / group messages par automatic random emoji reaction.
//   .autoreact on   -> chalu
//   .autoreact off  -> band
//   .autoreact      -> abhi ki setting
// Alias: .autoreacts  .areact   (sirf owner)
// Setting data/autoreact.json mein save hoti hai (MongoDB ki zaroorat nahi).

const fs = require('fs');
const path = require('path');
const { cmd } = require('../ahmadcore');
const settingsStore = require('../lib/settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'autoreact.json');
const EMOJIS = ['❤️', '😍', '🔥', '👍', '😂', '🥰', '✨', '💯', '😎', '🤩', '🙏', '😊', '💖', '🎉'];
const COOLDOWN_MS = 4000;      // ek chat mein do reactions ke beech kam az kam itna waqt

function loadAll() { return settingsStore.loadJson(FILE, {}); }
function saveAll(all) {
    const r = settingsStore.saveJson(FILE, all);
    if (!r.ok) console.error('[AUTOREACT] save failed:', r.code || '', r.message);
    return r.ok;
}

const botKey = (conn) => String((conn.user && conn.user.id) || 'default').split(':')[0].split('@')[0];
const isOn = (conn) => loadAll()[botKey(conn)] === true;
function setOn(conn, value) {
    const all = loadAll();
    all[botKey(conn)] = !!value;
    return saveAll(all);
}

const lastReact = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SKIP_TYPES = new Set(['reactionMessage', 'protocolMessage', 'senderKeyDistributionMessage', 'pollUpdateMessage', 'keepInChatMessage']);

// main.js har aane wale message par ise bulata hai
async function maybeAutoReact(conn, mek, info = {}) {
    const from = (mek && mek.key && mek.key.remoteJid) || '';
    try {
        if (!isOn(conn)) return;
        if (!from || from === 'status@broadcast' || from.endsWith('@newsletter') || from.endsWith('@broadcast')) return;
        if (info.isCmd) return;   // commands par react nahi
        // fromMe par react NAHI rokte — yehi issue E ka root cause tha:
        // self-bot hai (paired account owner ka apna WhatsApp hai), is liye
        // owner ke apne phone se bheja gaya har message fromMe hota hai aur
        // purana guard (`mek.key.fromMe` skip) us par kabhi react hi nahi
        // hone deta tha — `.autoreact on` save ho jata tha, hook dusron ke
        // messages par chalta tha, lekin owner ko kabhi kuch dikhta hi nahi
        // tha. Bot ke apne bheje gaye messages waise bhi emitOwnEvents:false
        // ki wajah se dobara upsert nahi hote, is liye react loop ka khatra nahi.
        // type na mile to message keys se nikalo — pehli key messageContextInfo
        // bhi ho sakti hai (real Baileys messages mein aksar pehle aati hai),
        // is liye sirf content wali key dhoondho (getContentType jaisa),
        // warna reactionMessage/protocolMessage wale skip kaam nahi karte.
        const type = info.type || Object.keys(mek.message || {}).find(k => k === 'conversation' || k.includes('Message'));
        if (!type || SKIP_TYPES.has(type)) return;

        const now = Date.now();
        if (now - (lastReact.get(from) || 0) < COOLDOWN_MS) return;
        lastReact.set(from, now);
        if (lastReact.size > 500) lastReact.delete(lastReact.keys().next().value);

        await sleep(400 + Math.floor(Math.random() * 1100));
        const emoji = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
        // React bhejte waqt transient Baileys error aaye to ek dafa dobara —
        // pehle pehli fail par sirf console.warn hota tha aur react chup-chaap gum ho jata tha.
        try {
            await conn.sendMessage(from, { react: { text: emoji, key: mek.key } });
        } catch (e1) {
            await sleep(1500);
            await conn.sendMessage(from, { react: { text: emoji, key: mek.key } });
        }
        try { (global.ahmadLog || console.log)(`[AUTOREACT] ${emoji} -> ${from}`, 'info'); } catch (_) {}
    } catch (e) {
        console.warn('[AUTOREACT] react fail', from, e && e.message);
    }
}

cmd({
    pattern: 'autoreact',
    alias: ['autoreacts', 'areact'],
    desc: 'Har message par random emoji auto reaction on/off',
    category: 'settings',
    use: '.autoreact on | off',
    filename: __filename
}, async (conn, mek, m, { args, isCreator, reply }) => {
    if (!isCreator) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*');
    const a0 = String(args[0] || '').toLowerCase();

    if (a0 === 'on' || a0 === 'true') {
        if (!setOn(conn, true)) return reply('❌ Setting save nahi hui.');
        // Foran ek test react taake owner ko dikhe ke autoreact chal raha hai.
        try { await conn.sendMessage(mek.key.remoteJid, { react: { text: '❤️', key: mek.key } }); } catch (_) {}
        return reply('✅ *AutoReact ON*\nAb har message par random emoji react hoga.');
    }
    if (a0 === 'off' || a0 === 'false') {
        return setOn(conn, false) ? reply('✅ *AutoReact OFF*') : reply('❌ Setting save nahi hui.');
    }
    return reply(`*AUTOREACT:* ${isOn(conn) ? 'ON ✅' : 'OFF ❌'}\n\n\`.autoreact on\`\n\`.autoreact off\``);
});

module.exports = { maybeAutoReact };
