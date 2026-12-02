// plugins/video.js — YouTube video download, LOCAL (yt-dlp), no API needed
const yts = require('yt-search');
const { cmd } = require('../ahmadcore');
const { fakevCard } = require('../lib/fakevCard');
const mediaDl = require('../lib/media-dl');
const vh = require('../lib/vidhelper');

// AREA-4 FIX: yt-search ke paas apna timeout nahi hota aur poori download
// chain (API-first + yt-dlp client ladder + ytdl-core) pehle minute-minute
// hang karti thi. Search 15s mein, download 180s mein bandha hai — is se
// zyada lage to user ko foran saaf jawab mile, hang nahi.
const SEARCH_TIMEOUT_MS = 15000;
const DOWNLOAD_BUDGET_MS = 180000;

function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label || 'TIMEOUT')), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Chhota search cache (10 min) — wahi video dobara mange par dobara search nahi.
const searchCache = new Map();
function cachedSearch(key) {
    const hit = searchCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.video;
    return null;
}

async function findVideo(query) {
    if (/youtube\.com|youtu\.be/i.test(query)) {
        try {
            const r = await withTimeout(yts(query), SEARCH_TIMEOUT_MS, 'SEARCH_TIMEOUT');
            if (r?.videos?.[0]) return r.videos[0];
        } catch (_) { /* slow search — URL hi kaafi hai */ }
        return { url: query, title: 'YouTube Video', timestamp: 'Unknown', thumbnail: null };
    }
    const cached = cachedSearch(query.toLowerCase());
    if (cached) return cached;
    // yt-search fail ho to yt-dlp search try karo — scraping band hone par bhi aksar chalta hai.
    let vid = null;
    try {
        const search = await withTimeout(yts(query), SEARCH_TIMEOUT_MS, 'SEARCH_TIMEOUT');
        vid = search.videos && search.videos[0];
    } catch (_) { /* neeche yt-dlp search */ }
    if (!vid) vid = await mediaDl.searchViaYtDlp(query);
    if (!vid) throw new Error('SEARCH_TIMEOUT');
    searchCache.set(query.toLowerCase(), { at: Date.now(), video: vid });
    if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value);
    return vid;
}

cmd({
    pattern: 'video',
    alias: ['vid', 'playvideo', 'ytmp4', 'mp4'],
    desc: 'Download YouTube video',
    category: 'download',
    react: '🎬',
    use: '.video <name or youtube link>',
    filename: __filename
}, async (conn, mek, m, { from, reply, text }) => {
    try {
        const query = String(text || '').trim();
        if (!query) return reply('❌ Example:\n.video pasoori');

        const vid = await findVideo(query);
        if (!vid) return reply('❌ No video found');

        // keep long videos away from the server (WhatsApp/limits)
        if (vid.seconds && vid.seconds > 20 * 60) {
            return reply('❌ Video 20 minute se lambi hai. Chhoti video try karo.');
        }

        const caption = vh.infoCaption('🎬', 'VIDEO FOUND', vid, ['⚡ Video bhej raha hoon…']);

        if (vid.thumbnail) {
            await conn.sendMessage(from, { image: { url: vid.thumbnail }, caption }, { quoted: mek }).catch(() => reply(caption));
        } else {
            await reply(caption);
        }

        // Video height pehle se 720p par capped hai (media-dl format ladder);
        // yahan sirf overall budget lagaya hai taake hang na ho.
        const { buffer } = await withTimeout(mediaDl.downloadVideo(vid.url, 720), DOWNLOAD_BUDGET_MS, 'DOWNLOAD_TIMEOUT');
        if (buffer.length > mediaDl.MAX_BYTES) return reply('❌ Video bohat bari hai (100MB+).');

        await conn.sendMessage(from, {
            video: buffer,
            mimetype: 'video/mp4',
            caption: `╭━━━〔 🎬 𝐕𝐈𝐃𝐄𝐎 〕━━━╮\n┃ ${vid.title}\n╰━━━━━━━━━━━━━━━━━━━━╯`
        }, { quoted: mek });
    } catch (err) {
        console.error('[VIDEO]', (err.details && err.details.join(' | ')) || err.message);
        if (err.message === 'SEARCH_TIMEOUT') return reply('❌ Search mein zyada waqt lag gaya. Dobara try karo.');
        if (err.message === 'DOWNLOAD_TIMEOUT') return reply('❌ Video download mein zyada waqt lag gaya (3 minute). Server slow hai ya YouTube block kar raha hai — thori der baad dobara try karo, ya `.nettest` chalao.');
        const why = mediaDl.explainError(err);
        reply('❌ Video download nahi ho saki.' + (why ? '\n\n💡 ' + why : '\nThori der baad try karo.'));
    }
});
