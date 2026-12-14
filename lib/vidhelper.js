// lib/vidhelper.js — YouTube search + download helper (cartoon / movie / romance / couple / islamic video commands)
const mediaDl = require('./media-dl');
const config = require('../config');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const BOT = () => config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => a.map(v => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(x => x[1]);

// kai queries try karo; duration filter ke andar wali videos mein se RANDOM chuno (har baar nayi)
// FIX: pehle bare yts() (scraping) use hota tha — block hone par pool khaali
// rehta tha aur yt-dlp fallback sirf tab chalta tha jab poora pool khaali ho.
// Ab shared mediaDl.searchYouTube har query par: yt-search (15s timeout),
// fail ho to yt-dlp search (cookies ke saath). Poori search par budgetMs ka
// overall budget hai — slow network par command hang nahi karega.
const sleepMs = (ms) => new Promise(r => setTimeout(r, ms));
// Family3: card/status ka wait final send se pehle max 800ms — card parallel
// chalta hai, slow thumbnail audio/video ko kabhi nahi rokta (card baad mein
// aa jaye to order ulta ho sakta hai, lekin media foran jata hai).
const capWait = (p, ms = 800) => Promise.race([Promise.resolve(p).catch(() => {}), sleepMs(ms)]);

async function findVideo(queries, { minSec = 0, maxSec = 1e9, random = true, top = 8, budgetMs = 60000 } = {}) {
    const _ts = Date.now();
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
async function sendShort(conn, chat, quoted, v, caption, maxHeight = 360, afterCard = null, speed = {}) {
    // v32: status message ka intezar nahi — download foran shuru (status bas edit hota hai)
    const statusP = sendStatus(conn, chat, quoted, `⬇️ *Downloading:* ${v.title}`);
    const _t0 = Date.now();
    const dl = await mediaDl.downloadVideo(v.url, maxHeight);
    const buffer = dl.buffer;
    const downloadMs = Date.now() - _t0;
    const statusKey = await Promise.race([statusP, sleepMs(800).then(() => null)]);
    if (afterCard) await capWait(afterCard, 800);   // card pehle (max 800ms wait), video baad mein
    if (buffer.length > mediaDl.MAX_BYTES) throw new Error('TOO_BIG');
    editStatus(conn, chat, statusKey, `⬆️ *Upload ho rahi hai:* ${v.title}`);
    // downloadVideo pehle hi WhatsApp-safe mp4 deta hai — safevideo.fix dobara
    // ffmpeg chala kar har video slow karta tha, is liye seedha buffer bhejo.
    const _ts = Date.now();
    await conn.sendMessage(chat, { video: buffer, mimetype: 'video/mp4', caption }, { quoted });
    // Ek hi [SPEED] line per command: search/download/upload + cache/pool
    mediaDl.speedLog(speed.cmd || 'category', { searchMs: speed.searchMs, downloadMs, uploadMs: Date.now() - _ts, totalMs: (speed.searchMs || 0) + (Date.now() - _t0), bytes: buffer.length, cache: dl.cached || 'miss', pool: speed.pool || 'miss' });
    editStatus(conn, chat, statusKey, `✅ *${v.title}* — bhej di gayi!`);
}
async function sendLong(conn, chat, quoted, v, caption, maxBytes = 400 * 1024 * 1024) {
    const _t0 = Date.now();
    // Fix4: download status message se PEHLE shuru (status parallel, max 3s wait).
    const statusP = sendStatus(conn, chat, quoted, `⬇️ *Downloading:* ${v.title}`);
    let dl = null;
    try {
        // Fix4 heights: [360,240,144]; >35min seedha 240p (480-after-360 khatam).
        dl = await mediaDl.withTimeout(mediaDl.downloadFullVideoFile(v.url, { maxBytes, heights: mediaDl.fullVideoHeights(v.seconds), durationSec: v.seconds, timeoutMs: 8 * 60 * 1000 }), 15 * 60 * 1000, 'DOWNLOAD_TIMEOUT');
        const statusKey = await Promise.race([statusP, sleepMs(3000).then(() => null)]);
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
        mediaDl.speedLog('sendLong', { totalMs: Date.now() - _t0, bytes: dl.size, height: dl.height });
        editStatus(conn, chat, statusKey, `✅ *${v.title}* — bhej di gayi!`);
    } finally { if (dl && dl.cleanup) dl.cleanup(); }
}


// ─────────────── WARM POOL: category videos pehle se tayyar ───────────────
// .cartoon/.couple/.romance/.sad/.islamicvid command par search+download ka
// intezar khatam: background mein har category ki kuch videos pehle se
// download rakhi hoti hain, command par foran wahi bheji jati hai aur
// peeche refill ho jata hai. Disk cap sakht hai (Railway free volume):
// kul <= WARM_POOL_MAX_MB (default 300MB), per-file <= 25MB, TTL 6 ghante,
// purani pehle bahar (LRU). WARM_POOL=0 se band.
const POOL_CATS = {
    cartoon:    { queries: ['cartoon episode urdu', 'tom and jerry full episode', 'doraemon episode hindi', 'mr bean cartoon episode'], minSec: 120, maxSec: 30 * 60 },
    romance:    { queries: ['romantic whatsapp status video', 'romantic song status 30 second', 'love status video hindi', 'romantic couple status video'], minSec: 8, maxSec: 8 * 60 },
    couple:     { queries: ['cute couple video status', 'couple goals video status', 'couple love status whatsapp video', 'cute couple moments video'], minSec: 8, maxSec: 8 * 60 },
    sad:        { queries: ['sad status video', 'sad urdu poetry status', 'sad song status', 'broken heart status video'], minSec: 8, maxSec: 8 * 60 },
    islamicvid: { queries: ['islamic status video', 'beautiful naat sharif video', 'quran recitation beautiful video', 'madina video status'], minSec: 15, maxSec: 25 * 60 },
    naat:       { queries: ['beautiful naat sharif', 'naat sharif video', 'madina naat status'], minSec: 15, maxSec: 25 * 60 },
    videosong:  { queries: ['new hindi song video', 'latest punjabi song video', 'pakistani drama ost video'], minSec: 60, maxSec: 12 * 60 }
};
const POOL_PER_CAT = Math.max(1, Number(process.env.WARM_POOL_PER_CAT) || 3);
const POOL_MAX_BYTES = Math.max(50, Number(process.env.WARM_POOL_MAX_MB) || 300) * 1024 * 1024;
const POOL_FILE_MAX = 25 * 1024 * 1024;
const POOL_TTL_MS = 6 * 3600 * 1000;
const poolLastServed = new Map();   // cat -> videoId (lagatar wahi video na aaye)
const poolFilling = new Set();

function poolDir() {
    const base = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(os.tmpdir(), 'ahmadshahzad-md');
    return path.join(base, 'warm-pool');
}
function poolManifestPath() { return path.join(poolDir(), 'manifest.json'); }
function loadPool() {
    try { const j = JSON.parse(fs.readFileSync(poolManifestPath(), 'utf8')); return Array.isArray(j.items) ? j.items : []; }
    catch (_) { return []; }
}
function savePool(items) {
    try { fs.mkdirSync(poolDir(), { recursive: true }); fs.writeFileSync(poolManifestPath(), JSON.stringify({ items })); } catch (_) {}
}
// TTL + kul cap: purani (LRU) pehle bahar. Pure function — tests ke liye.
function prunePoolItems(items, now = Date.now(), maxBytes = POOL_MAX_BYTES, ttlMs = POOL_TTL_MS) {
    let kept = (items || []).filter(i => i && i.file && now - (i.at || 0) < ttlMs && (i.size || 0) <= POOL_FILE_MAX);
    kept.sort((a, b) => (a.at || 0) - (b.at || 0));   // purani pehle
    let total = kept.reduce((n, i) => n + (i.size || 0), 0);
    while (total > maxBytes && kept.length) { total -= kept[0].size || 0; kept.shift(); }
    return kept;
}
function prunePoolFiles() {
    const before = loadPool();
    const kept = prunePoolItems(before);
    const keptFiles = new Set(kept.map(i => i.file));
    for (const i of before) if (!keptFiles.has(i.file)) { try { fs.unlinkSync(path.join(poolDir(), i.file)); } catch (_) {} }
    if (kept.length !== before.length) savePool(kept);
    return kept;
}
// Pool se ek item chuno — pichhli baar wali video dobara na aaye agar choice ho.
function pickPoolItem(items, cat, lastId) {
    const list = (items || []).filter(i => i.cat === cat);
    if (!list.length) return null;
    const fresh = list.filter(i => i.id !== lastId);
    return pick(fresh.length ? fresh : list);
}
// Command par: pool hit ho to { buffer, v } foran, warna null. Refill peeche.
function takeFromPool(cat) {
    if (process.env.WARM_POOL === '0' || !POOL_CATS[cat]) return null;
    try {
        // Family3 pool-hit minimal: command par sirf manifest parho + file
        // bhejo. Poori prune (TTL/cap/file delete) refill ke peeche hoti hai,
        // yahan sirf expired item skip hota hai.
        const now = Date.now();
        const items = loadPool().filter(i => i && now - (i.at || 0) < POOL_TTL_MS);
        const item = pickPoolItem(items, cat, poolLastServed.get(cat));
        if (!item) { refillCategory(cat).catch(() => {}); return null; }
        const file = path.join(poolDir(), item.file);
        const buffer = fs.readFileSync(file);
        if (buffer.length < 5000) throw new Error('pool file khaali');
        savePool(items.filter(i => i !== item));
        try { fs.unlinkSync(file); } catch (_) {}
        poolLastServed.set(cat, item.id);
        console.log(`[WARM-POOL] hit ${cat} ${(buffer.length / 1048576).toFixed(1)}MB`);
        refillCategory(cat).catch(() => {});
        return { buffer, v: item.v };
    } catch (e) {
        console.warn('[WARM-POOL] take fail:', e.message);
        return null;
    }
}
async function refillCategory(cat, _deps) {
    if (process.env.WARM_POOL === '0' || !POOL_CATS[cat] || poolFilling.has(cat)) return;
    poolFilling.add(cat);
    const deps = _deps || {};
    const find = deps.findVideo || findVideo;
    const dl = deps.downloadVideo || ((url) => mediaDl.downloadVideo(url, 360));
    try {
        const cfg = POOL_CATS[cat];
        let attempts = 0;
        while (attempts < POOL_PER_CAT + 2) {
            const items = prunePoolFiles();
            if (items.filter(i => i.cat === cat).length >= POOL_PER_CAT) break;
            attempts++;
            const v = await find(shuffle(cfg.queries).slice(0, 3), { minSec: cfg.minSec, maxSec: cfg.maxSec, random: true, budgetMs: 45000 });
            if (!v || !v.url) break;
            const id = v.videoId || v.url;
            if (items.some(i => i.id === id) || poolLastServed.get(cat) === id) continue;
            const { buffer } = await dl(v.url);
            if (!buffer || buffer.length < 5000 || buffer.length > POOL_FILE_MAX) continue;
            fs.mkdirSync(poolDir(), { recursive: true });
            const file = cat + '-' + crypto.randomBytes(5).toString('hex') + '.mp4';
            fs.writeFileSync(path.join(poolDir(), file), buffer);
            const now = loadPool();
            now.push({ cat, id, file, size: buffer.length, at: Date.now(), v: { title: v.title, url: v.url, videoId: v.videoId, thumbnail: v.thumbnail, timestamp: v.timestamp, seconds: v.seconds, author: v.author } });
            savePool(prunePoolItems(now));
            console.log(`[WARM-POOL] refilled ${cat} (${(buffer.length / 1048576).toFixed(1)}MB)`);
        }
    } catch (e) { console.warn('[WARM-POOL] refill fail', cat, e.message); }
    finally { poolFilling.delete(cat); }
}
// Startup par background warm-up: 20s baad, ek-ek category (bandwidth/CPU
// par bojh nahi), phir har 30 min mein refill check.
let poolStarted = false;
function startWarmPool() {
    if (poolStarted || process.env.WARM_POOL === '0') return;
    poolStarted = true;
    const warm = async () => { for (const cat of Object.keys(POOL_CATS)) { try { await refillCategory(cat); } catch (_) {} } };
    const t1 = setTimeout(() => { warm().catch(() => {}); }, 20000); if (t1.unref) t1.unref();
    const t2 = setInterval(() => { warm().catch(() => {}); }, 30 * 60 * 1000); if (t2.unref) t2.unref();
}
startWarmPool();

module.exports = { findVideo, capWait, takeFromPool, refillCategory, startWarmPool, prunePoolItems, pickPoolItem, POOL_CATS, POOL_MAX_BYTES, POOL_FILE_MAX, infoCaption, sendShort, sendLong, sendStatus, editStatus, mimeForExt, pick, shuffle, BOT };
