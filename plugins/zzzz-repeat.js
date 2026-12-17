// AhmadShahzad-MD — .repeat (reply wala)
// Kisi sentence par reply karke .repeat <number> likho, wahi sentence utni
// dafa alag alag messages mein aa jayega. Purani text wali form
// (.repeat 5 hello) bhi waise hi chalti hai. Baqi kuch nahi chheda.
const { cmd } = require('../arslan');
const config = require('../config');

const P = () => config.PREFIX || '.';
const MAX_REPLY = 20;   // reply form: zyada se zyada 20 messages (spam/ban se bachao)
const MAX_TEXT = 50;    // purani text form ki had waise hi
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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

    // Form 1: reply + sirf number  ->  wahi sentence utni dafa, alag messages
    const onlyNum = q.match(/^(\d{1,3})$/);
    if (onlyNum) {
        const sentence = quotedText(mek, m);
        if (!sentence) return reply(`📝 Kisi sentence par *reply* karke likho: *${P()}repeat 5*`);
        const n = Math.min(Math.max(parseInt(onlyNum[1], 10) || 0, 1), MAX_REPLY);
        for (let i = 0; i < n; i++) {
            await conn.sendMessage(from, { text: sentence });
            if (i < n - 1) await sleep(350);
        }
        return;
    }

    // Form 2: purani wali .repeat 5 hello  ->  ek message mein lines (waise hi)
    const withText = q.match(/^(\d{1,3})\s+([\s\S]+)$/);
    if (withText) {
        const n = Math.min(Math.max(parseInt(withText[1], 10) || 0, 1), MAX_TEXT);
        return reply(Array(n).fill(withText[2].trim()).join('\n').slice(0, 3000));
    }

    // Form 3: reply hai magar number nahi / ghalat input
    return reply(`📝 *Use:* sentence par reply karke *${P()}repeat 5*\nYa: *${P()}repeat 5 hello*`);
});
