// plugins2/friend-pack.js — v22
// Dost ke bot (AHMED-MD / SHADOW-MD) se li gayi kaam ki commands, aap ke bot ke style mein dobara likhi gayi.
// Sab offline chalti hain (koi API key / bahar ki website nahi) — is liye kabhi "API down" nahi hongi.
//
//  🔤 TEXT  : tobase64 frombase64 tobinary frombinary tohex fromhex tomorse frommorse rot13 hash urlencode urldecode
//             camelcase snakecase capitalize reversewords reversecase wordcount countchar vowelcount palindrome
//             owoify leet mock smallcaps emojify clap textstats jsonformat timestamp charcode acronym shuffle repeat
//  🎮 GAMES : guess (number guess) · scramble (word unscramble) · ttt (tic-tac-toe 2 players) · rps · slot
//  😂 FUN   : lovecalc iqrate luckrate trustrate stupidcheck rizz excuse dadjoke catfact dogfact randomnumber randomword bmi
//  👥 GROUP : membercount randommember promoteall totag amiadmin gcjid
//
// Koi command pehle se aap ke bot mein ho to yahan wali register NAHI hoti (aap ki purani hi chalti rahegi).
const crypto = require('crypto');
const { cmd, findCommand } = require('../ahmadcore');
const config = require('../config');

const P = () => config.PREFIX || '.';
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rnd = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const numOf = (j) => String(j || '').split('@')[0].split(':')[0];

// pehle se maujood naam chhor do (aap ki purani command override na ho)
function add(names, info, fn) {
    const list = (Array.isArray(names) ? names : [names]).filter(n => !findCommand(n));
    if (!list.length) return;
    cmd({ ...info, pattern: list[0], alias: list.slice(1), filename: __filename }, fn);
}

// quoted text ya q
function inputText(m, q) {
    const t = String(q || '').trim();
    if (t) return t;
    const qt = m && m.quoted;
    return String((qt && (qt.text || qt.body || qt.caption || qt.conversation)) || '').trim();
}
const need = (reply, ex) => reply(`✍️ Text likho ya kisi message par reply karo.\nMisal: *${P()}${ex}*`);

// ═══════════════════ 🔤 TEXT TOOLS ═══════════════════
const textCmd = (names, desc, ex, fn) => add(names, { desc, category: 'tools', use: `${P()}${ex}` }, async (conn, mek, m, { q, reply }) => {
    const t = inputText(m, q);
    if (!t) return need(reply, ex);
    try { const out = fn(t); return reply(String(out).slice(0, 6000) || '—'); }
    catch (e) { return reply('❌ ' + (e.message || e)); }
});

textCmd(['tobase64', 'base64', 'b64'], 'Text ko Base64 mein badlo', 'tobase64 hello', t => Buffer.from(t, 'utf8').toString('base64'));
textCmd(['frombase64', 'debase64', 'unbase64'], 'Base64 ko wapas text', 'frombase64 aGVsbG8=', t => {
    const out = Buffer.from(t.replace(/\s+/g, ''), 'base64').toString('utf8');
    if (!out) throw new Error('Ghalat Base64');
    return out;
});
textCmd(['tobinary', 'binary'], 'Text ko binary (0/1) mein', 'tobinary hi', t => [...Buffer.from(t, 'utf8')].map(b => b.toString(2).padStart(8, '0')).join(' '));
textCmd(['frombinary', 'debinary'], 'Binary ko wapas text', 'frombinary 01101000 01101001', t => {
    const bits = t.replace(/[^01]/g, '');
    if (!bits || bits.length % 8) throw new Error('Binary 8-8 bits ke groups mein honi chahiye');
    return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))).toString('utf8');
});
textCmd(['tohex', 'hex'], 'Text ko HEX mein', 'tohex hello', t => Buffer.from(t, 'utf8').toString('hex'));
textCmd(['fromhex', 'dehex'], 'HEX ko wapas text', 'fromhex 68656c6c6f', t => {
    const h = t.replace(/[^0-9a-f]/gi, '');
    if (!h || h.length % 2) throw new Error('Ghalat HEX');
    return Buffer.from(h, 'hex').toString('utf8');
});

const MORSE = { a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....', i: '..', j: '.---', k: '-.-', l: '.-..', m: '--', n: '-.', o: '---', p: '.--.', q: '--.-', r: '.-.', s: '...', t: '-', u: '..-', v: '...-', w: '.--', x: '-..-', y: '-.--', z: '--..', 0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '.': '.-.-.-', ',': '--..--', '?': '..--..', '!': '-.-.--', '/': '-..-.', '@': '.--.-.', '-': '-....-', '(': '-.--.', ')': '-.--.-', ':': '---...', "'": '.----.', '"': '.-..-.', '=': '-...-', '+': '.-.-.', '&': '.-...' };
const UNMORSE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
textCmd(['tomorse', 'morse'], 'Text ko Morse code mein', 'tomorse sos', t => t.toLowerCase().split(' ').map(w => [...w].map(c => MORSE[c] || '').filter(Boolean).join(' ')).join(' / '));
textCmd(['frommorse', 'demorse'], 'Morse code ko text', 'frommorse ... --- ...', t => t.trim().split(/\s*\/\s*|\s{3,}/).map(w => w.split(/\s+/).map(c => UNMORSE[c] || '').join('')).join(' ').toUpperCase());
textCmd(['rot13'], 'ROT13 cipher (dobara lagao to wapas)', 'rot13 hello', t => t.replace(/[a-z]/gi, c => { const b = c <= 'Z' ? 65 : 97; return String.fromCharCode((c.charCodeAt(0) - b + 13) % 26 + b); }));
textCmd(['hash', 'md5', 'sha256'], 'Text ka MD5 / SHA1 / SHA256 hash', 'hash hello', t => ['md5', 'sha1', 'sha256'].map(a => `*${a.toUpperCase()}:*\n${crypto.createHash(a).update(t).digest('hex')}`).join('\n\n'));
textCmd(['urlencode', 'encodeurl'], 'URL encode', 'urlencode a b&c', t => encodeURIComponent(t));
textCmd(['urldecode', 'decodeurl'], 'URL decode', 'urldecode a%20b', t => decodeURIComponent(t));
textCmd(['camelcase'], 'hello world -> helloWorld', 'camelcase hello world', t => t.toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, c) => c.toUpperCase()));
textCmd(['snakecase'], 'Hello World -> hello_world', 'snakecase Hello World', t => t.trim().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase());
textCmd(['capitalize', 'titlecase'], 'Har lafz ka pehla harf bara', 'capitalize hello world', t => t.toLowerCase().replace(/(^|\s)(\S)/g, (_, s, c) => s + c.toUpperCase()));
textCmd(['reversewords'], 'Lafzon ki tarteeb ulti', 'reversewords main ghar ja raha', t => t.split(/\s+/).reverse().join(' '));
textCmd(['reversecase', 'swapcase'], 'Chhote harf bare, bare chhote', 'reversecase HeLLo', t => [...t].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join(''));
textCmd(['wordcount', 'countwords'], 'Lafz ginno', 'wordcount kuch bhi likho', t => `📝 *Words:* ${t.split(/\s+/).filter(Boolean).length}`);
textCmd(['countchar', 'charcount'], 'Harf ginno', 'countchar hello', t => `🔡 *Characters:* ${[...t].length}\n🔤 *Bina space:* ${[...t.replace(/\s/g, '')].length}`);
textCmd(['vowelcount'], 'Vowels (a e i o u) ginno', 'vowelcount education', t => `🅰️ *Vowels:* ${(t.match(/[aeiou]/gi) || []).length}\n🅱️ *Consonants:* ${(t.match(/[b-df-hj-np-tv-z]/gi) || []).length}`);
textCmd(['palindrome'], 'Ulta seedha same hai?', 'palindrome madam', t => {
    const c = t.toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, '');
    return c && c === [...c].reverse().join('') ? `✅ *"${t}"* palindrome HAI 🔁` : `❌ *"${t}"* palindrome NAHI hai`;
});
textCmd(['owoify', 'owo'], 'Text ko OwO style', 'owoify hello friend', t => t.replace(/[rl]/g, 'w').replace(/[RL]/g, 'W').replace(/n([aeiou])/gi, 'ny$1').replace(/ove/g, 'uv') + ' ' + pick(['OwO', 'UwU', '>w<', '^w^', '(｡♥‿♥｡)']));
textCmd(['leet', '1337'], 'Text ko h4ck3r style', 'leet hacker', t => t.replace(/[aeiostlg]/gi, c => ({ a: '4', e: '3', i: '1', o: '0', s: '5', t: '7', l: '1', g: '9' })[c.toLowerCase()]));
textCmd(['mock', 'spongebob'], 'mOcKiNg TeXt', 'mock tum bohat smart ho', t => { let i = 0; return [...t].map(c => /[a-z]/i.test(c) ? (i++ % 2 ? c.toUpperCase() : c.toLowerCase()) : c).join(''); });
const SMALL = 'ᴀʙᴄᴅᴇғɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ';
textCmd(['smallcaps', 'tinycaps'], 'ᴛᴇxᴛ ᴋᴏ sᴍᴀʟʟ ᴄᴀᴘs', 'smallcaps ahmad', t => [...t].map(c => { const i = c.toLowerCase().charCodeAt(0) - 97; return i >= 0 && i < 26 ? [...SMALL][i] : c; }).join(''));
textCmd(['emojify'], 'Text ko 🇪🇲🇴🇯🇮 harf', 'emojify hello', t => [...t.toLowerCase()].map(c => /[a-z]/.test(c) ? String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 97) + '​' : c === ' ' ? '   ' : /[0-9]/.test(c) ? c + '️⃣' : c).join(''));
textCmd(['clap', 'claptext'], 'Har 👏 lafz 👏 ke 👏 beech 👏 taali', 'clap ye bohat zabardast hai', t => t.split(/\s+/).join(' 👏 '));
textCmd(['textstats', 'textinfo'], 'Text ki poori stats', 'textstats kuch bhi', t => {
    const words = t.split(/\s+/).filter(Boolean);
    const lines = t.split('\n').length;
    const avg = words.length ? (words.reduce((a, w) => a + w.length, 0) / words.length).toFixed(1) : 0;
    const longest = words.reduce((a, w) => w.length > a.length ? w : a, '');
    return `📊 *TEXT STATS*\n\n🔡 Characters: ${[...t].length}\n📝 Words: ${words.length}\n📄 Lines: ${lines}\n📏 Avg word: ${avg}\n🏆 Lamba lafz: ${longest}\n⏱️ Parhne ka waqt: ~${Math.max(1, Math.round(words.length / 200))} min`;
});
textCmd(['jsonformat', 'prettyjson', 'jsonbeauty'], 'JSON ko saaf format karo', 'jsonformat {"a":1}', t => '```' + JSON.stringify(JSON.parse(t), null, 2) + '```');
textCmd(['charcode', 'unicode'], 'Har harf ka Unicode code', 'charcode abc', t => [...t].slice(0, 60).map(c => `${c} → U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} (${c.codePointAt(0)})`).join('\n'));
textCmd(['acronym'], 'Lafzon ke pehle harf', 'acronym as soon as possible', t => t.split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase()).join(''));
textCmd(['shuffletext', 'shuffle'], 'Lafz ulte pulte', 'shuffle ek do teen char', t => { const w = t.split(/\s+/); for (let i = w.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [w[i], w[j]] = [w[j], w[i]]; } return w.join(' '); });

add(['repeat', 'repeattext'], { desc: 'Text ko n baar dohrao (max 50)', category: 'tools', use: `${P()}repeat 5 hello` }, async (conn, mek, m, { args, reply }) => {
    const n = Math.min(50, Math.max(1, parseInt(args[0], 10) || 0));
    const t = args.slice(1).join(' ');
    if (!parseInt(args[0], 10) || !t) return reply(`✍️ Misal: *${P()}repeat 5 hello*`);
    return reply(Array(n).fill(t).join('\n').slice(0, 6000));
});

add(['timestamp', 'unixtime', 'epoch'], { desc: 'Abhi ka waqt / unix timestamp badlo', category: 'tools', use: `${P()}timestamp 1700000000` }, async (conn, mek, m, { q, reply }) => {
    const tz = process.env.TZ || 'Asia/Karachi';
    const t = String(q || '').trim();
    let d;
    if (!t) d = new Date();
    else if (/^\d{9,13}$/.test(t)) d = new Date(t.length > 10 ? Number(t) : Number(t) * 1000);
    else d = new Date(t);
    if (isNaN(d)) return reply('❌ Ghalat waqt. Misal: `.timestamp 1700000000` ya `.timestamp 2026-12-05`');
    return reply(`🕒 *TIMESTAMP*\n\n📅 ${d.toLocaleString('en-GB', { timeZone: tz })} (${tz})\n🌐 ISO: ${d.toISOString()}\n🔢 Unix: ${Math.floor(d.getTime() / 1000)}\n⏱️ Millis: ${d.getTime()}`);
});

// ═══════════════════ 😂 FUN ═══════════════════
const targetName = (m, mentionedJid, q, pushname) => {
    const j = (mentionedJid && mentionedJid[0]) || (m && m.quoted && (m.quoted.sender || m.quoted.participant));
    if (j) return { text: '@' + numOf(j), mentions: [j] };
    const t = String(q || '').trim();
    return { text: t || pushname || 'Aap', mentions: [] };
};
const rateCmd = (names, desc, emoji, label, comment) => add(names, { desc, category: 'fun', use: `${P()}${names[0]} @user` }, async (conn, mek, m, { from, q, pushname, mentionedJid }) => {
    const t = targetName(m, mentionedJid, q, pushname);
    const v = rnd(0, 100);
    const bar = '█'.repeat(Math.round(v / 10)) + '░'.repeat(10 - Math.round(v / 10));
    return conn.sendMessage(from, { text: `${emoji} *${label}*\n\n👤 ${t.text}\n${bar} *${v}%*\n\n${comment(v)}`, mentions: t.mentions }, { quoted: mek });
});
rateCmd(['iqrate', 'iq'], 'Kisi ka IQ meter (mazaq)', '🧠', 'IQ METER', v => v > 80 ? 'Einstein ka rishtedar 🤓' : v > 50 ? 'Theek thak dimagh 🙂' : v > 20 ? 'Thora sa update chahiye 😅' : 'Dimagh abhi download ho raha hai ⏳');
rateCmd(['luckrate', 'luck'], 'Aaj ki qismat kitni hai', '🍀', 'LUCK METER', v => v > 70 ? 'Aaj lottery ka din hai 🎰' : v > 40 ? 'Normal din 🙂' : 'Aaj ghar mein raho 😂');
rateCmd(['trustrate', 'trust'], 'Kitna bharosa kar sakte ho', '🤝', 'TRUST METER', v => v > 70 ? 'Aankh band karke bharosa ✅' : v > 40 ? 'Soch samajh ke 🤔' : 'Door raho 🚩');
rateCmd(['stupidcheck', 'stupid'], 'Bewakoofi meter (mazaq)', '🤪', 'STUPID METER', v => v > 70 ? 'Certified bewakoof 🏆' : v > 40 ? 'Kabhi kabhi 😜' : 'Samajhdar insaan 😎');

add(['lovecalc', 'lovecalculator', 'lovetest'], { desc: 'Do naamon ka love % (mazaq)', category: 'fun', use: `${P()}lovecalc Ali + Sara` }, async (conn, mek, m, { q, reply }) => {
    const parts = String(q || '').split(/\s*(?:\+|&|and|aur|,)\s*/i).filter(Boolean);
    if (parts.length < 2) return reply(`💘 Do naam likho.\nMisal: *${P()}lovecalc Ali + Sara*`);
    const key = parts.slice(0, 2).map(s => s.toLowerCase().trim()).sort().join('|');
    const v = parseInt(crypto.createHash('md5').update(key).digest('hex').slice(0, 4), 16) % 101;   // har dafa same jawab
    const bar = '❤️'.repeat(Math.round(v / 10)) + '🤍'.repeat(10 - Math.round(v / 10));
    const msg = v > 80 ? 'Rab ne bana di jodi 💍' : v > 60 ? 'Bohat pyari jodi 😍' : v > 40 ? 'Koshish jari rakho 💪' : v > 20 ? 'Sirf dosti theek hai 🤝' : 'Bhai rehne do 😂';
    return reply(`💘 *LOVE CALCULATOR*\n\n${parts[0]} ❤️ ${parts[1]}\n${bar}\n*${v}%* — ${msg}`);
});

const RIZZ = ['Kya tum WiFi ho? Kyunke mujhe connection mehsoos ho raha hai 📶', 'Tumhari muskurahat ka charger kahan milta hai? Mera din full charge ho gaya 🔋', 'Google se pucha duniya ki sabse khoobsurat cheez — usne tumhari profile khol di 😌', 'Main photographer nahi, phir bhi tumhare saath apni picture dekh sakta hoon 📸', 'Tum chai ho kya? Har subah tumhari yaad aati hai ☕', 'Map le kar chalna padega — tumhari aankhon mein kho gaya 🗺️', 'Tumhara naam Google Maps pe hona chahiye — sab ki manzil tum ho 📍', 'Kya tum parking ticket ho? Kyunke tum par "fine" likha hai 😏'];
const EXCUSES = ['Net nahi chal raha tha 📶', 'Phone ki battery khatam ho gayi thi 🔋', 'Ammi ne kaam bhej diya tha 🛒', 'Light chali gayi thi 💡', 'Main so gaya tha, alarm nahi baja ⏰', 'Rastay mein traffic bohat tha 🚗', 'Mera dost hospital mein tha 🏥', 'Message deliver hi nahi hua ✔️', 'Bus nikal gayi thi 🚌', 'Baarish bohat thi ☔'];
const DADJOKES = ['Doctor: Aap ko aaram chahiye. Mareez: Phir ye bill dekh ke kaise milega? 😂', 'Teacher: Tum late kyun aaye? Student: Sign board pe likha tha "School ahead, go slow" 🐢', 'Computer ko thand kyun lagti hai? Kyunke wo Windows khula chhorta hai 🪟', 'Kal maine ek kitab parhi anti-gravity par — haath se chhoot hi nahi rahi thi 📖', 'Mobile ne charger se kya kaha? Tum na ho to main mar jaun 🔌', 'Machhar ne doosre machhar se kaha: Aaj party hai, khoon mera taraf se 🦟', 'Biwi: Mere liye chaand tod laoge? Shohar: Pehle ghar ka bulb to badal loon 💡', 'Pappu exam mein so gaya. Teacher: Kyun? Pappu: Paper ne kaha tha "Attempt all questions in peace" 😴'];
const CATFACTS = ['Billi din ka 70% hissa sote hue guzarti hai 😴', 'Billi meetha swaad mehsoos nahi kar sakti 🍬', 'Billi ki naak ka nishan insaan ke fingerprint ki tarah unique hota hai 🐾', 'Billi apne qad se 6 guna oonchi chhalang laga sakti hai 🦘', 'Billi ke kaan mein 32 muscles hote hain 👂', 'Billiyan sirf insaanon se baat karne ke liye "meow" karti hain 🐱'];
const DOGFACTS = ['Kutte ki soonghne ki taqat insaan se 10,000 se 100,000 guna zyada hai 👃', 'Kutte ki naak ka nishan bhi unique hota hai 🐶', 'Kutte kuch rang dekh sakte hain — neela aur peela 💙💛', 'Kutte apne malik ka mood pehchan lete hain ❤️', 'Kutte paseena paon ke talwon se nikalte hain 🐾', 'Basenji nasal ke kutte bhonkte nahi, gaate hain 🎵'];
const WORDS = ['apple', 'banana', 'pakistan', 'karachi', 'lahore', 'computer', 'whatsapp', 'football', 'cricket', 'mountain', 'river', 'teacher', 'doctor', 'garden', 'window', 'pencil', 'rainbow', 'elephant', 'tiger', 'butterfly', 'chocolate', 'airplane', 'library', 'diamond', 'kitchen', 'monkey', 'orange', 'planet', 'rocket', 'summer', 'winter', 'friend', 'family', 'mobile', 'camera', 'guitar', 'island', 'jungle', 'market', 'school'];

add(['rizz', 'pickupline', 'flirtline'], { desc: 'Random pickup line 😏', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`😏 *RIZZ*\n\n${pick(RIZZ)}`));
add(['excuse', 'bahana'], { desc: 'Late hone ka bahana 😅', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`🙈 *BAHANA*\n\n${pick(EXCUSES)}`));
add(['dadjoke', 'pjoke'], { desc: 'Purana wala joke 😂', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`😂 *JOKE*\n\n${pick(DADJOKES)}`));
add(['catfact'], { desc: 'Billi ke baare mein fact 🐱', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`🐱 *CAT FACT*\n\n${pick(CATFACTS)}`));
add(['dogfact'], { desc: 'Kutte ke baare mein fact 🐶', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`🐶 *DOG FACT*\n\n${pick(DOGFACTS)}`));
add(['randomword', 'rword'], { desc: 'Random English lafz', category: 'fun' }, async (conn, mek, m, { reply }) => reply(`🔤 *Random word:* ${pick(WORDS)}`));
add(['randomnumber', 'rnum', 'random'], { desc: 'Random number: .randomnumber 1 100', category: 'fun', use: `${P()}randomnumber 1 100` }, async (conn, mek, m, { args, reply }) => {
    let a = parseInt(args[0], 10), b = parseInt(args[1], 10);
    if (isNaN(a)) { a = 1; b = 100; } else if (isNaN(b)) { b = a; a = 1; }
    if (a > b) [a, b] = [b, a];
    return reply(`🎲 *Random number* (${a}–${b}): *${rnd(a, b)}*`);
});

add(['bmi'], { desc: 'BMI nikalo: .bmi <wazan kg> <qad cm>', category: 'tools', use: `${P()}bmi 70 175` }, async (conn, mek, m, { args, reply }) => {
    const w = parseFloat(args[0]), h = parseFloat(args[1]);
    if (!(w > 0 && h > 0)) return reply(`⚖️ Misal: *${P()}bmi 70 175*  (wazan kg, qad cm)`);
    const bmi = w / Math.pow(h / 100, 2);
    const cat = bmi < 18.5 ? 'Underweight 🥗' : bmi < 25 ? 'Normal ✅' : bmi < 30 ? 'Overweight ⚠️' : 'Obese 🚨';
    return reply(`⚖️ *BMI*\n\nWazan: ${w} kg · Qad: ${h} cm\n*BMI: ${bmi.toFixed(1)}* — ${cat}\n\n_Sirf andaza hai, doctor ki raaye zaroor lein._`);
});

add(['rps', 'rockpaperscissors'], { desc: 'Pathar kaghaz qainchi: .rps rock', category: 'game', use: `${P()}rps rock` }, async (conn, mek, m, { args, reply }) => {
    const MAP = { rock: '🪨', paper: '📄', scissors: '✂️', pathar: '🪨', kaghaz: '📄', qainchi: '✂️', r: '🪨', p: '📄', s: '✂️' };
    const you = MAP[String(args[0] || '').toLowerCase()];
    if (!you) return reply(`✊ Misal: *${P()}rps rock* / *paper* / *scissors*`);
    const bot = pick(['🪨', '📄', '✂️']);
    const win = { '🪨': '✂️', '📄': '🪨', '✂️': '📄' };
    const res = you === bot ? '🤝 Barabar!' : win[you] === bot ? '🎉 Aap jeet gaye!' : '😎 Bot jeet gaya!';
    return reply(`✊ *ROCK PAPER SCISSORS*\n\nAap: ${you}\nBot: ${bot}\n\n${res}`);
});

add(['slot', 'slots', 'slotmachine'], { desc: 'Slot machine 🎰', category: 'game' }, async (conn, mek, m, { reply }) => {
    const S = ['🍒', '🍋', '🍇', '🍉', '⭐', '💎', '7️⃣'];
    const r = [pick(S), pick(S), pick(S)];
    const res = r[0] === r[1] && r[1] === r[2] ? (r[0] === '7️⃣' ? '💰💰 JACKPOT! 💰💰' : '🎉 Teeno same — jeet gaye!') : (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) ? '😊 Do same — thora sa jeete!' : '😢 Haar gaye, dobara try karo';
    return reply(`🎰 *SLOT MACHINE*\n\n┃ ${r.join(' ┃ ')} ┃\n\n${res}`);
});

// ═══════════════════ 🎮 GAMES (jawab bina dot ke) ═══════════════════
const games = new Map();   // chat -> { type, ... , ts }
const GAME_TTL = 5 * 60 * 1000;
const liveGame = (chat) => { const g = games.get(chat); if (g && Date.now() - g.ts > GAME_TTL) { games.delete(chat); return null; } return g; };

add(['guess', 'guessnumber', 'numberguess'], { desc: '1-100 number guess karo (jawab sirf number likh kar)', category: 'game' }, async (conn, mek, m, { from, args, reply }) => {
    if (String(args[0] || '').toLowerCase() === 'stop') { games.delete(from); return reply('🛑 Game band.'); }
    if (liveGame(from)) return reply(`⏳ Is chat mein pehle se game chal rahi hai. Band: *${P()}guess stop*`);
    games.set(from, { type: 'guess', n: rnd(1, 100), tries: 0, ts: Date.now() });
    return reply('🔢 *NUMBER GUESS*\n\nMaine 1 se 100 ke beech ek number socha hai.\nSirf number likho (dot ke baghair) — 10 koshishein! ⏳ 5 min');
});

add(['scramble', 'unscramble', 'wordgame'], { desc: 'Bikhre harf se lafz banao', category: 'game' }, async (conn, mek, m, { from, args, reply }) => {
    if (String(args[0] || '').toLowerCase() === 'stop') { const g = games.get(from); games.delete(from); return reply(g && g.type === 'scramble' ? `🛑 Band. Jawab tha: *${g.word}*` : '🛑 Game band.'); }
    if (liveGame(from)) return reply(`⏳ Is chat mein pehle se game chal rahi hai. Band: *${P()}scramble stop*`);
    const word = pick(WORDS);
    let mix = word;
    for (let i = 0; i < 10 && mix === word; i++) mix = [...word].sort(() => Math.random() - 0.5).join('');
    games.set(from, { type: 'scramble', word, ts: Date.now() });
    return reply(`🔀 *WORD SCRAMBLE*\n\n👉 *${mix.toUpperCase()}*\n\nSahi lafz likho (dot ke baghair). Hint: ${word.length} harf, pehla *${word[0].toUpperCase()}*\nHaar maano: *${P()}scramble stop*`);
});

const TTT_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const tttBoard = (b) => { const e = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣']; const c = b.map((v, i) => v || e[i]); return `${c[0]}${c[1]}${c[2]}\n${c[3]}${c[4]}${c[5]}\n${c[6]}${c[7]}${c[8]}`; };
add(['ttt', 'tictactoe', 'xo'], { desc: 'Tic-tac-toe 2 players: .ttt @user', category: 'game', use: `${P()}ttt @user` }, async (conn, mek, m, { from, sender, args, mentionedJid, reply }) => {
    if (String(args[0] || '').toLowerCase() === 'stop') { games.delete(from); return reply('🛑 Tic-tac-toe band.'); }
    if (liveGame(from)) return reply(`⏳ Is chat mein pehle se game chal rahi hai. Band: *${P()}ttt stop*`);
    const opp = (mentionedJid && mentionedJid[0]) || (m.quoted && (m.quoted.sender || m.quoted.participant));
    if (!opp || numOf(opp) === numOf(sender)) return reply(`❌ Kisi ko mention karo: *${P()}ttt @user* (ya uske message par reply)`);
    const g = { type: 'ttt', b: Array(9).fill(null), p: [sender, opp], turn: 0, ts: Date.now() };
    games.set(from, g);
    return conn.sendMessage(from, { text: `❌⭕ *TIC TAC TOE*\n\n❌ @${numOf(sender)}\n⭕ @${numOf(opp)}\n\n${tttBoard(g.b)}\n\nBaari: @${numOf(sender)} — 1 se 9 tak number likho`, mentions: [sender, opp] }, { quoted: mek });
});

cmd({ on: 'body', allowUnprefixedInGroups: true, dontAddCommandList: true, filename: __filename }, async (conn, mek, m, { from, body, isCmd, sender }) => {
    if (isCmd || !body) return;
    const g = liveGame(from);
    if (!g) return;
    const t = String(body).trim().toLowerCase();
    if (g.type === 'guess') {
        if (!/^\d{1,3}$/.test(t)) return;
        const n = parseInt(t, 10);
        g.tries++; g.ts = Date.now();
        if (n === g.n) { games.delete(from); return conn.sendMessage(from, { text: `🎉 *SAHI JAWAB!* Number tha *${g.n}* — ${g.tries} koshish mein 🏆`, }, { quoted: mek }); }
        if (g.tries >= 10) { games.delete(from); return conn.sendMessage(from, { text: `😢 10 koshishein khatam. Number tha *${g.n}*` }, { quoted: mek }); }
        return conn.sendMessage(from, { text: `${n < g.n ? '⬆️ Bara number' : '⬇️ Chhota number'} socho — ${10 - g.tries} koshish baqi` }, { quoted: mek });
    }
    if (g.type === 'scramble') {
        if (!/^[a-z]+$/.test(t)) return;
        if (t === g.word) { games.delete(from); return conn.sendMessage(from, { text: `🎉 *SAHI!* Lafz tha *${g.word.toUpperCase()}* 🏆` }, { quoted: mek }); }
        return;
    }
    if (g.type === 'ttt') {
        if (!/^[1-9]$/.test(t)) return;
        const cur = g.p[g.turn];
        if (numOf(sender) !== numOf(cur) && !(mek.key && mek.key.fromMe && numOf(cur) === numOf(conn.user && conn.user.id))) return;
        const i = parseInt(t, 10) - 1;
        if (g.b[i]) return conn.sendMessage(from, { text: '❌ Ye khana bhara hua hai, koi aur number' }, { quoted: mek });
        g.b[i] = g.turn === 0 ? '❌' : '⭕'; g.ts = Date.now();
        const won = TTT_LINES.some(l => l.every(x => g.b[x] === g.b[i]));
        if (won) { games.delete(from); return conn.sendMessage(from, { text: `${tttBoard(g.b)}\n\n🏆 @${numOf(cur)} jeet gaya!`, mentions: [cur] }, { quoted: mek }); }
        if (g.b.every(Boolean)) { games.delete(from); return conn.sendMessage(from, { text: `${tttBoard(g.b)}\n\n🤝 Draw!` }, { quoted: mek }); }
        g.turn = 1 - g.turn;
        const nx = g.p[g.turn];
        return conn.sendMessage(from, { text: `${tttBoard(g.b)}\n\nBaari: @${numOf(nx)}`, mentions: [nx] }, { quoted: mek });
    }
});

// ═══════════════════ 👥 GROUP ═══════════════════
add(['membercount', 'members', 'gcmembers'], { desc: 'Group ke members ginno', category: 'group' }, async (conn, mek, m, { isGroup, participants, groupMetadata, reply }) => {
    if (!isGroup) return reply('❌ Ye command sirf group mein chalti hai.');
    const ps = participants || (groupMetadata && groupMetadata.participants) || [];
    const admins = ps.filter(p => p.admin).length;
    return reply(`👥 *${(groupMetadata && groupMetadata.subject) || 'Group'}*\n\n👤 Total: *${ps.length}*\n🛡️ Admins: *${admins}*\n🙋 Members: *${ps.length - admins}*`);
});

add(['randommember', 'randompick', 'pickone'], { desc: 'Group se koi random banda chuno', category: 'group' }, async (conn, mek, m, { from, isGroup, participants, reply }) => {
    if (!isGroup) return reply('❌ Ye command sirf group mein chalti hai.');
    const ps = (participants || []).map(p => p.id).filter(Boolean);
    if (!ps.length) return reply('❌ Members nahi mile.');
    const j = pick(ps);
    return conn.sendMessage(from, { text: `🎯 *Random pick:* @${numOf(j)} 🎉`, mentions: [j] }, { quoted: mek });
});

add(['promoteall'], { desc: 'Sab members ko admin banao (admin only)', category: 'group' }, async (conn, mek, m, { from, isGroup, isAdmins, isBotAdmins, participants, reply }) => {
    if (!isGroup) return reply('❌ Ye command sirf group mein chalti hai.');
    if (!isAdmins) return reply('❌ Sirf group admin ye kar sakta hai.');
    if (!isBotAdmins) return reply('❌ Pehle bot ko admin banao.');
    const ids = (participants || []).filter(p => !p.admin).map(p => p.id);
    if (!ids.length) return reply('ℹ️ Sab pehle se admin hain.');
    let ok = 0;
    for (let i = 0; i < ids.length; i += 20) {
        try { await conn.groupParticipantsUpdate(from, ids.slice(i, i + 20), 'promote'); ok += ids.slice(i, i + 20).length; } catch (_) {}
        await new Promise(r => setTimeout(r, 1200));
    }
    return reply(`✅ ${ok}/${ids.length} members admin ban gaye.`);
});

add(['totag', 'tagmsg'], { desc: 'Reply kiye message ko sab ko tag karke dobara bhejo (admin)', category: 'group' }, async (conn, mek, m, { from, isGroup, isAdmins, participants, reply }) => {
    if (!isGroup) return reply('❌ Ye command sirf group mein chalti hai.');
    if (!isAdmins) return reply('❌ Sirf group admin ye kar sakta hai.');
    if (!m.quoted) return reply(`↩️ Kisi message par reply karke *${P()}totag* likho.`);
    const mentions = (participants || []).map(p => p.id).filter(Boolean);
    try {
        const key = { remoteJid: from, id: m.quoted.id, participant: m.quoted.participant, fromMe: false };
        if (m.quoted.message) return await conn.sendMessage(from, { forward: { key, message: m.quoted.message }, mentions, contextInfo: { mentionedJid: mentions } });
    } catch (_) {}
    const t = m.quoted.text || m.quoted.body || m.quoted.caption || '📢';
    return conn.sendMessage(from, { text: t, mentions });
});

add(['amiadmin', 'checkadmin'], { desc: 'Kya aap aur bot admin hain?', category: 'group' }, async (conn, mek, m, { isGroup, isAdmins, isBotAdmins, reply }) => {
    if (!isGroup) return reply('❌ Ye command sirf group mein chalti hai.');
    return reply(`🛡️ *ADMIN CHECK*\n\n👤 Aap: ${isAdmins ? '✅ Admin' : '❌ Admin nahi'}\n🤖 Bot: ${isBotAdmins ? '✅ Admin' : '❌ Admin nahi'}`);
});

add(['gcjid', 'groupjid', 'chatid'], { desc: 'Is chat / group ki JID', category: 'group' }, async (conn, mek, m, { from, reply }) => reply(`🆔 *Chat JID:*\n${from}`));

module.exports = {};
