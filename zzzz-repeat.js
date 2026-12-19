// AhmadShahzad-MD — .repeat (reply wala)
// Kisi sentence par reply karke .repeat <number> likho, wahi sentence utni
// dafa alag alag messages mein aa jayega. Purani text wali form
// (.repeat 5 hello) bhi waise hi chalti hai. Baqi kuch nahi chheda.
const { cmd } = require('../arslan');
const config = require('../config');

const P = () => config.PREFIX || '.';
// BAN-SAFE (number ban se bachne ke liye): pehle 350ms gap + 1000 messages tak the — itni tez, ek jaisi messages ki
// bauchhaar WhatsApp ka spam detector foran pakadta hai. Ab insani raftar: har message ke beech 1.2–2.6s ka random gap,
// har 15 messages ke baad 20–35s ka lamba break, aur ek baar mein max 200 (env REPEAT_MAX se badal sakte hain, hard cap 500).
const MAX_REPLY = Math.min(500, Math.max(1, Number(process.env.REPEAT_MAX) || 200));
const running = new Map(); // chat -> token, .repeat stop ke liye
const MAX_TEXT = 1000;  // text form: ek hi message hai (lines), isliye 1000 theek
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const BATCH = 15;       // har 15 messages ke baad...
const gapAfter = (i) => ((i + 1) % BATCH === 0 ? rnd(20000, 35000) : rnd(1200, 2600));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// Gap ke dauraan .repeat stop aaye to foran ruk jao, poora gap na kaato
async function waitGap(ms, token) {
    const end = Date.now() + ms;
    while (!token.stop && Date.now() < end) await sleep(Math.min(250, end - Date.now()));
}

// Quoted message ka text har shakl se nikaalo (conversation / extended / caption / wrapper)
function unwrap(msg) {
    let cur = msg;
    for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
        const inner = cur.ephemeralMessage?.message
            || cur.viewOnceMessage?.message
            || cur.viewOnceMessageV2?.message
            || cur.viewOnceMessageV2Extension?.message
            || cur.documentWithCaptionMessage?.message;
        if (!inner) break;
        cur = inner;
    }
    return cur || {};
}
function quotedText(mek, m) {
    const fromM = m && m.quoted && (m.quoted.text || m.quoted.body || m.quoted.caption || m.quoted.conversation);
    if (fromM && String(fromM).trim()) return String(fromM).trim();
    const ci = mek?.message?.extendedTextMessage?.contextInfo
        || mek?.message?.imageMessage?.contextInfo
        || mek?.message?.videoMessage?.contextInfo
        || mek?.message?.documentMessage?.contextInfo;
    const q = unwrap(ci?.quotedMessage);
    const t = q.conversation
        || q.extendedTextMessage?.text
        || q.imageMessage?.caption
        || q.videoMessage?.caption
        || q.documentMessage?.caption
        || '';
    return String(t || '').trim();
}

cmd({
    pattern: 'repeat',
    alias: ['repeattext'],
    desc: 'Reply wale sentence ko utni dafa repeat karo: .repeat 5',
    category: 'textfx',
    use: '.repeat 5 (sentence par reply karke)',
    react: '🔁',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const q = String((ctx && ctx.q) || '').trim();
    const reply = ctx.reply;
    const from = ctx.from || mek?.key?.remoteJid;

    // Form 0: .repeat stop -> chal raha repeat band
    if (/^stop$/i.test(q)) {
        const token = running.get(from);
        if (token) { token.stop = true; return reply('🛑 Repeat band kar diya.'); }
        return reply('ℹ️ Is chat mein koi repeat nahi chal raha.');
    }

    // Form 1: reply + sirf number  ->  wahi sentence utni dafa, alag messages
    const onlyNum = q.match(/^(\d{1,4})$/);
    if (onlyNum) {
        const sentence = quotedText(mek, m);
        if (!sentence) return reply(`📝 Kisi sentence par *reply* karke likho: *${P()}repeat 5*`);
        const n = Math.min(Math.max(parseInt(onlyNum[1], 10) || 0, 1), MAX_REPLY);
        if (running.has(from)) return reply(`⏳ Is chat mein repeat pehle se chal raha hai. Band karne ke liye *${P()}repeat stop*`);
        const token = { stop: false };
        running.set(from, token);
        try {
            for (let i = 0; i < n; i++) {
                if (token.stop) break;
                await conn.sendMessage(from, { text: sentence });
                if (i < n - 1) await waitGap(gapAfter(i), token);
            }
        } finally {
            if (running.get(from) === token) running.delete(from);
        }
        return;
    }

    // Form 2: purani wali .repeat 5 hello  ->  ek message mein lines (waise hi)
    const withText = q.match(/^(\d{1,4})\s+([\s\S]+)$/);
    if (withText) {
        const n = Math.min(Math.max(parseInt(withText[1], 10) || 0, 1), MAX_TEXT);
        return reply(Array(n).fill(withText[2].trim()).join('\n').slice(0, 60000));
    }

    // Form 3: reply hai magar number nahi / ghalat input
    return reply(`📝 *Use:* sentence par reply karke *${P()}repeat 5*\nYa: *${P()}repeat 5 hello*\nMax *${MAX_REPLY}* dafa (reply wali form), text wali form mein *1000* lines, band karne ke liye *${P()}repeat stop*`);
});
