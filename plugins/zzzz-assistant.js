// AhmadShahzad-MD — .assistant (Assistant v1)
// .assistant on  -> is paired account ki private chats assistant sambhalega:
//                   aane wale DM ka professional jawab khud jayega.
// .assistant off -> band.  .assistant -> status.
// Sirf private chat (group/status/newsletter nahi). Pehle jawab mein saaf
// likha jata hai ke ye AhmadShahzad-MD Assistant hai, account owner ki taraf
// se jawab de raha hai — Meta AI ka badge/profile/green system message
// WhatsApp ka apna hai, wo bot nahi laga sakta aur fake bhi nahi karta.
// Owner khud kisi chat mein message bheje to assistant us chat mein 30 minute
// ruk jata hai (human takeover). Baqi kuch nahi chheda.
const fs = require('fs');
const path = require('path');
const { cmd } = require('../arslan');
const config = require('../config');
const settingsStore = require('../lib/settings-store');

const VERSION = 'Assistant v1';
const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'assistant.json');
const COOLDOWN_MS = 20000;          // ek chat mein do auto-jawab ke beech kam az kam 20s
const TAKEOVER_PAUSE_MS = 30 * 60000; // owner khud likhe to 30 minute assistant chup
const MAX_PER_CHAT_DAY = 30;
const MAX_PER_ACCOUNT_DAY = 200;
const MAX_PER_ACCOUNT_HOUR = 60;

const P = () => config.PREFIX || '.';
const botKey = (conn) => String((conn && conn.user && conn.user.id) || 'default').split(':')[0].split('@')[0];

function loadAll() { return settingsStore.loadJson(FILE, {}); }
function isOn(conn) { const s = loadAll()[botKey(conn)]; return !!(s && s.on); }
function setOn(conn, value) {
    const all = loadAll();
    all[botKey(conn)] = { on: !!value, since: Date.now() };
    const r = settingsStore.saveJson(FILE, all);
    if (!r.ok) console.error('[ASSISTANT] save failed:', r.code || '', r.message);
    return r.ok;
}

// --- AI: wahi free chain jo .ai/.chat use karta hai (Pollinations, no key) ---
const SYSTEM = 'You are a professional assistant replying on behalf of the WhatsApp account owner, inside AhmadShahzad-MD Assistant. You are NOT Meta AI and NOT a human; never claim to be either. Reply in the same language and script the sender used (Roman Urdu -> Roman Urdu, English -> English, Urdu script -> Urdu script). Be polite, professional and short (1-4 sentences). Answer the message helpfully. If you do not know something personal about the owner, or the matter needs the owner personally (money, meetings, promises), say politely that the owner will reply personally soon. Never invent facts about the owner.';
const BAD_REPLY = /legacy text api|being sunset|IMPORTANT NOTICE|queue full|rate limit|<html|Cloudflare|Just a moment/i;
const okText = (t) => { t = String(t || '').replace(/\r/g, '').trim(); return t.length > 1 && !BAD_REPLY.test(t.slice(0, 600)) ? t : null; };

async function askAIReal(prompt) {
    const axios = require('axios');
    const UA = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' };
    const attempts = [
        async () => {
            const r = await axios.post('https://text.pollinations.ai/openai', {
                model: 'openai', private: true,
                messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }]
            }, { timeout: 45000, headers: { 'Content-Type': 'application/json', ...UA } });
            return okText(r.data && r.data.choices && r.data.choices[0] && r.data.choices[0].message && r.data.choices[0].message.content);
        },
        async () => {
            const url = `https://text.pollinations.ai/${encodeURIComponent(prompt.slice(0, 1500))}?model=openai&private=true&system=${encodeURIComponent(SYSTEM)}`;
            const r = await axios.get(url, { timeout: 45000, headers: UA, responseType: 'text', transformResponse: x => x });
            return okText(r.data);
        },
        async () => {
            const r = await axios.get(`https://text.pollinations.ai/${encodeURIComponent(prompt.slice(0, 1500))}?model=mistral&private=true&system=${encodeURIComponent(SYSTEM)}`,
                { timeout: 45000, headers: UA, responseType: 'text', transformResponse: x => x });
            return okText(r.data);
        }
    ];
    let lastErr = null;
    for (const fn of attempts) {
        try { const t = await fn(); if (t) return t; } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('AI empty');
}
let askAI = askAIReal;

// --- state (memory) ---
const attached = new WeakSet();
const greeted = new Set();       // bot|chat — disclosure ja chuka
const lastReplyAt = new Map();   // bot|chat -> ts
const pausedUntil = new Map();   // bot|chat -> ts (human takeover)
const sentIds = new Set();       // assistant ke apne bheje message ids
const counters = new Map();      // key -> count (day/hour caps)
const fallbackAt = new Map();    // bot|chat -> ts (AI fail fallback, 1/hour)

function bump(key, max) {
    const n = (counters.get(key) || 0) + 1;
    if (n > max) return false;
    counters.set(key, n);
    if (counters.size > 5000) counters.clear();
    return true;
}

function unwrap(msg) {
    let cur = msg;
    for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
        const inner = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message
            || cur.viewOnceMessageV2?.message || cur.documentWithCaptionMessage?.message;
        if (!inner) break;
        cur = inner;
    }
    return cur || {};
}
function textOf(mek) {
    const m = unwrap(mek && mek.message);
    return String(m.conversation || m.extendedTextMessage?.text
        || m.imageMessage?.caption || m.videoMessage?.caption || '').trim();
}
function isPrivateChat(jid) {
    return typeof jid === 'string'
        && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))
        && jid !== 'status@broadcast';
}

const DISCLOSURE = '🤖 *AhmadShahzad-MD Assistant*\nAssalam-o-Alaikum! Main is account ke owner ki taraf se jawab dene wala assistant hoon.';

async function maybeAssistant(conn, mek, opts = {}) {
    const now = opts.now || Date.now();
    const from = (mek && mek.key && mek.key.remoteJid) || '';
    try {
        if (!isPrivateChat(from)) return 'skip-not-private';
        const text = textOf(mek);
        if (!text) return 'skip-no-text';
        const bk = botKey(conn);
        const ck = `${bk}|${from}`;

        if (mek.key.fromMe) {
            // Assistant ka apna jawab ya bot command -> kuch nahi.
            if (sentIds.has(mek.key.id)) return 'skip-own-reply';
            if (text.startsWith(P())) return 'skip-own-command';
            // Owner ne khud likha -> is chat mein 30 minute assistant chup.
            pausedUntil.set(ck, now + TAKEOVER_PAUSE_MS);
            return 'human-takeover-pause';
        }

        if (!isOn(conn)) return 'skip-off';
        if (text.startsWith(P())) return 'skip-command';
        if ((pausedUntil.get(ck) || 0) > now) return 'skip-paused';
        if (now - (lastReplyAt.get(ck) || 0) < COOLDOWN_MS) return 'skip-cooldown';

        const day = new Date(now).toISOString().slice(0, 10);
        const hour = new Date(now).toISOString().slice(0, 13);
        if (!bump(`${ck}|${day}`, MAX_PER_CHAT_DAY)) return 'skip-chat-cap';
        if (!bump(`${bk}|${hour}`, MAX_PER_ACCOUNT_HOUR)) return 'skip-hour-cap';
        if (!bump(`${bk}|${day}`, MAX_PER_ACCOUNT_DAY)) return 'skip-day-cap';
        lastReplyAt.set(ck, now);

        const first = !greeted.has(ck);
        let answer = null;
        try { answer = await (opts.ask || askAI)(text.slice(0, 1500)); } catch (e) {
            console.warn('[ASSISTANT] AI fail:', e && e.message);
        }
        if (!answer) {
            // AI down ho to ghanta mein ek dafa professional fallback, spam nahi.
            if (now - (fallbackAt.get(ck) || 0) < 3600000) return 'ai-fail-silent';
            fallbackAt.set(ck, now);
            answer = 'Shukriya, aap ka message mil gaya hai. Owner jald khud jawab dein ge.';
        }
        const body = (first ? DISCLOSURE + '\n\n' : '') + String(answer).slice(0, 2000);
        const sent = await conn.sendMessage(from, { text: body }, { quoted: mek });
        if (sent && sent.key && sent.key.id) {
            sentIds.add(sent.key.id);
            if (sentIds.size > 1000) sentIds.delete(sentIds.values().next().value);
        }
        greeted.add(ck);
        try { (global.ahmadLog || console.log)(`[ASSISTANT] reply -> ${from}`, 'info'); } catch (_) {}
        return 'replied';
    } catch (e) {
        console.warn('[ASSISTANT] error:', e && e.message);
        return 'error';
    }
}

function attach(conn) {
    if (!conn || !conn.ev || typeof conn.ev.on !== 'function' || attached.has(conn)) return false;
    attached.add(conn);
    conn.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type && type !== 'notify') return; // history/append par jawab nahi
        for (const mek of messages || []) {
            try { await maybeAssistant(conn, mek); } catch (_) {}
        }
    });
    return true;
}

async function assistantCommand(conn, mek, ctx) {
    const reply = ctx.reply;
    if (!ctx.isCreator) return reply('⛔ Ye command sirf is number ke owner ke liye hai jis par bot pair hai.');
    attach(conn); // restart ke baad pehli .assistant par listener dobara lag jata hai
    const a0 = String(((ctx.args || [])[0]) || '').toLowerCase();
    const bk = botKey(conn);

    if (a0 === 'on' || a0 === 'true') {
        if (!setOn(conn, true)) return reply('❌ Setting save nahi hui.');
        for (const k of [...greeted]) if (k.startsWith(bk + '|')) greeted.delete(k);
        return reply(`✅ *Assistant ON* (${VERSION})\n\nAb jo bhi aap ko *private chat* mein message karega, assistant professional jawab khud dega. Pehle jawab mein saaf likha jayega ke ye AhmadShahzad-MD Assistant hai.\n\n• Group/status mein jawab nahi jayega\n• Aap khud kisi chat mein likhen ge to wahan assistant 30 minute ruk jayega\n• Band karne ke liye: *${P()}assistant off*`);
    }
    if (a0 === 'off' || a0 === 'false') {
        return setOn(conn, false) ? reply(`✅ *Assistant OFF* (${VERSION})`) : reply('❌ Setting save nahi hui.');
    }
    return reply(`🤖 *ASSISTANT* (${VERSION}): ${isOn(conn) ? 'ON ✅' : 'OFF ❌'}\n\n\`${P()}assistant on\` — private chats assistant sambhale\n\`${P()}assistant off\` — band karo`);
}

cmd({
    pattern: 'assistant',
    alias: ['autoassistant', 'assistent'],
    desc: 'Private chats ke liye professional auto assistant on/off',
    category: 'ai',
    react: '🤖',
    use: '.assistant on | off',
    filename: __filename
}, async (conn, mek, m, ctx) => assistantCommand(conn, mek, ctx));

module.exports = {
    maybeAssistant, attach, assistantCommand, isOn, VERSION,
    _setAskAI: (fn) => { askAI = fn || askAIReal; },
    _state: { greeted, lastReplyAt, pausedUntil, sentIds, counters, fallbackAt }
};
