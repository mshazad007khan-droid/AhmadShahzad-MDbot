// lib/vipui.js (v14) — poore bot ka ek jaisa VIP design (box, rows, status wrapper)
// Koi network / baileys dependency nahi: sirf text banata hai, isliye kahin bhi safe hai.

const SC = { a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ', j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ' };
const smallCaps = (t) => String(t == null ? '' : t).split('').map(ch => SC[ch.toLowerCase()] || ch).join('');
const bold = (t) => String(t == null ? '' : t).replace(/[A-Za-z0-9]/g, (ch) => {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) return String.fromCodePoint(0x1D400 + (c - 65));
    if (c >= 97 && c <= 122) return String.fromCodePoint(0x1D41A + (c - 97));
    return String.fromCodePoint(0x1D7CE + (c - 48));
});

const TOP = '╭━━━━━━━━━━━━━━━━━━━━━╮';
const BOT = '╰━━━━━━━━━━━━━━━━━━━━━╯';

// box('PAIRING CODE', ['a', 'b'], { icon: '🔐', footer: 'text' })
function box(title, rows, opts = {}) {
    const icon = opts.icon || '✨';
    const out = [`╭━━━━〔 ${icon} ${bold(String(title).toUpperCase())} ${icon} 〕━━━━╮`];
    for (const r of rows || []) {
        if (r === '' || r == null) { out.push('┃'); continue; }
        String(r).split('\n').forEach(l => out.push(`┃ ${l}`));
    }
    out.push(`╰━━━━━━━━━━━━━━━━━━━━━━━━╯`);
    if (opts.footer) out.push(opts.footer);
    return out.join('\n');
}
// kv('Name', 'Ahmad', '🙋')  ->  "🙋 ɴᴀᴍᴇ ➜ Ahmad"
const kv = (k, v, icon) => `${icon ? icon + ' ' : '◈ '}${smallCaps(k)} ➜ ${v}`;

// Chhote status messages (❌ ✅ ⚠️ ℹ️ ...) ko khud sundar frame mein daalta hai.
// Sirf wo text jo kisi status emoji se shuru ho, chhota ho, aur jis mein pehle se box na ho.
const STATUS = [
    ['❌', 'ERROR', '❌'], ['✅', 'DONE', '✅'], ['⚠️', 'WARNING', '⚠️'], ['⛔', 'DENIED', '⛔'], ['ℹ️', 'INFO', 'ℹ️'],
    ['📭', 'EMPTY', '📭'], ['🛑', 'STOPPED', '🛑'], ['⏳', 'PLEASE WAIT', '⏳'], ['🗑️', 'REMOVED', '🗑️'], ['💡', 'TIP', '💡']
];
function wrapStatus(text) {
    const t = String(text == null ? '' : text);
    if (!t || t.length > 700 || /[╭┏╔┃╰┗]/.test(t) || t.includes('```')) return t;
    const hit = STATUS.find(s => t.startsWith(s[0]));
    if (!hit) return t;
    const body = t.slice(hit[0].length).replace(/^[\s:*_-]+/, '').trim();
    if (!body) return t;
    const lines = body.split('\n').map(l => l.trim() === '' ? '┃' : `┃ ${l}`);
    return `╭━━〔 ${hit[2]} ${bold(hit[1])} 〕━━╮\n${lines.join('\n')}\n╰━━━━━━━━━━━━━━━━━━╯`;
}

module.exports = { smallCaps, bold, box, kv, wrapStatus, TOP, BOT };
