// lib/vidhelper.js — YouTube search + download helper (cartoon / movie / romance / couple / islamic video commands)
const mediaDl = require('./media-dl');
const config = require('../config');
const path = require('path');

const BOT = () => config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => a.map(v => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(x => x[1]);

// kai queries try karo; duration filter ke andar wali videos mein se RANDOM chuno (har baar nayi)
// FIX: pehle bare yts() (scraping) use hota tha — block hone par pool khaali
// rehta tha aur yt-dlp fallback sirf tab chalta tha jab poora pool khaali ho.
// Ab shared mediaDl.searchYouTube har query par: yt-search (15s timeout),
// fail ho to yt-dlp search (cookies ke saath). Poori search par budgetMs ka
// overall budget hai — slow network par command hang nahi karega.
async function findVideo(queries, { minSec = 0, maxSec = 1e9, random = true, top = 8, budgetMs = 60000 } = {}) {
    // Queries PARALLEL chalti hain — pehle ek ke baad ek har query apna
    // poora search time khati thi, is liye couple/romantic/cartoon slow the.
    const deadline = Date.now() + Math.max(1000, budgetMs || 60000);
    const lists = await Promise.all((queries || []).map(async q => {
        const remain = deadline - Date.now();
        if (remain <= 0) return [];
        try { return await mediaDl.withTimeout(mediaDl.searchYouTube(q), remain, 'SEARCH_TIMEOUT') || []; }
        catch (e) { console.warn('[VIDHELPER] search failed:', q, e.message); return []; }
    }));
    const seen = new Set();
    let pool = [];
    for (const vids of lists) {
        for (const v of vids) {
            const key = v.videoId || v.url;
            if (seen.has(key)) continue;
            seen.add(key);
            if (v.seconds >= minSec && v.seconds <= maxSec) pool.push(v);
        }
    }
    if (!pool.length) return null;
    pool = pool.slice(0, Math.max(top, 3));
    return random ? pick(pool) : pool[0];
}

const fmtViews = (n) => Number(n || 0).toLocaleString();

// ─────────────── movie jaisa loading + document mime ───────────────
// .movie ka loading yehi hai: ek status message jo download → upload → done par
// edit hota hai. Ye helpers wahi pattern cartoon/couple/romance/islamicvid/
// videosong/drama par bhi lagate hain (sendShort/sendLong/drama.js se use hota hai).
async function sendStatus(conn, chat, quoted, text) {
    try {
        const sent = await conn.sendMessage(chat, { text }, { quoted });
        return sent && sent.key;
    } catch (_) { return null; }
}
function editStatus(conn, chat, key, text) {
    if (!key) return;
    conn.sendMessage(chat, { text, edit: key }).catch(() => {});
}

const MIME_FOR_EXT = { mp4: 'video/mp4', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mov: 'video/quicktime', webm: 'video/webm', mpg: 'video/mpeg', mpeg: 'video/mpeg', ogv: 'video/ogg' };
function mimeForExt(e) { return MIME_FOR_EXT[String(e || 'mp4').toLowerCase().replace(/^\./, '')] || 'video/mp4'; }

function infoCaption(icon, title, v, extra = []) {
    const desc = String(v.description || '').replace(/\s+/g, ' ').trim();
    const lines = [
        `╭━❰ ${icon} ${title} ❱━━━━━━╮`,
        `┃`,
        `┃ 🎞️ *${v.title}*`,
        `┃`,
        `┃ ⏱️ Duration   : ${v.timestamp || 'Unknown'}`,
        `┃ 📺 Channel    : ${(v.author && v.author.name) || 'Unknown'}`,
        `┃ 👁️ Views      : ${fmtViews(v.views)}`,
        v.ago ? `┃ 📅 Uploaded   : ${v.ago}` : null,
        desc ? `┃` : null,
        desc ? `┃ 📝 ${desc.slice(0, 140)}${desc.length > 140 ? '…' : ''}` : null,
        ...extra.map(x => `┃ ${x}`),
        `┃`,
        `╰━━━━━━━━━━━━━━━━━━━━━━━╯`,
        `⚡ ${BOT()}`
    ].filter(Boolean);
    return lines.join('\n');
}

// chhoti video -> buffer; lambi (movie/episode) -> file
async function sendShort(conn, chat, quoted, v, caption, maxHeight = 480, afterCard = null) {
    // v32: status message ka intezar nahi — download foran shuru (status bas edit hota hai)
    const statusP = sendStatus(conn, chat, quoted, `⬇️ *Downloading:* ${v.title}`);
    const { buffer } = await mediaDl.downloadVideo(v.url, maxHeight);
    const statusKey = await statusP;
    if (afterCard) await afterCard;   // card pehle, video baad mein (order wahi)
    if (buffer.length > mediaDl.MAX_BYTES) throw new Error('TOO_BIG');
    editStatus(conn, chat, statusKey, `⬆️ *Upload ho rahi hai:* ${v.title}`);
    await conn.sendMessage(chat, { video: await require('./safevideo').fix(buffer), mimetype: 'video/mp4', caption }, { quoted });
    editStatus(conn, chat, statusKey, `✅ *${v.title}* — bhej di gayi!`);
}
async function sendLong(conn, chat, quoted, v, caption, maxBytes = 400 * 1024 * 1024) {
    const statusKey = await sendStatus(conn, chat, quoted, `⬇️ *Downloading:* ${v.title}`);
    let dl = null;
    try {
        // FIX: 360p pehle + har height 8 min mein bandhi (pehle 480p koshish poora
        // 15 min budget kha jati thi) + lambi download par 15 min overall timeout
        dl = await mediaDl.withTimeout(mediaDl.downloadFullVideoFile(v.url, { maxBytes, heights: [360, 480, 240, 144], timeoutMs: 8 * 60 * 1000 }), 15 * 60 * 1000, 'DOWNLOAD_TIMEOUT');
        const cap = `${caption}\n📦 ${(dl.size / 1048576).toFixed(0)} MB · ${dl.height}p`;
        const ext = (path.extname(dl.path || '').replace(/^\./, '') || 'mp4');
        const fileName = String(v.title).replace(/[\\/:*?"<>|]/g, '').slice(0, 80) + '.' + ext;
        editStatus(conn, chat, statusKey, `⬆️ *Upload ho rahi hai:* ${v.title}`);
        // FIX: lambi video (movie) DOCUMENT mein — pehle video bhejti thi (compress/fail),
        // document sirf fail hone par milta tha. Ab document pehle, video sirf backup.
        try { await conn.sendMessage(chat, { document: { url: dl.path }, mimetype: mimeForExt(ext), fileName, caption: cap }, { quoted }); }
        catch (e) {
            console.warn('[VIDHELPER] document send failed, video fallback:', e.message);
            await conn.sendMessage(chat, { video: { url: dl.path }, mimetype: 'video/mp4', caption: cap }, { quoted });
        }
        editStatus(conn, chat, statusKey, `✅ *${v.title}* — bhej di gayi!`);
    } finally { if (dl && dl.cleanup) dl.cleanup(); }
}

module.exports = { findVideo, infoCaption, sendShort, sendLong, sendStatus, editStatus, mimeForExt, pick, shuffle, BOT };
