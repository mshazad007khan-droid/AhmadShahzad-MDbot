// plugins/video.js — YouTube video download, LOCAL (yt-dlp), no API needed
const yts = require('yt-search');
const { cmd } = require('../ahmadcore');
const { fakevCard } = require('../lib/fakevCard');
const mediaDl = require('../lib/media-dl');
const vh = require('../lib/vidhelper');
const langMod = require('../lib/language');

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
            const r = await withTimeout(yts(query), 4000, 'SEARCH_TIMEOUT');   // v32: link par sirf 4s
            if (r?.videos?.[0]) return r.videos[0];
        } catch (_) { /* slow search — URL hi kaafi hai */ }
        return { url: query, title: 'YouTube Video', timestamp: 'Unknown', thumbnail: null };
    }
    const cached = cachedSearch(query.toLowerCase());
    if (cached) return cached;
    // v32: shared hedged search (cookies hon to yt-dlp pehle, slow ho to yt-search saath) — pehle yt-search ka 15s timeout poora hota tha
    const found = await mediaDl.searchYouTube(query);
    const vid = found && found[0];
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
}, async (conn, mek, m, { from, reply, text, senderNumber }) => {
    // User ki .botlanguage (default Urdu) — is command ki replies isi mein
    const LANG = langMod.getLang(senderNumber);
    const t = (k, vars) => langMod.t(k, LANG, vars);
    const _t0 = Date.now();
    try {
        const query = String(text || '').trim();
        if (!query) return reply(t('video_usage'));

        const wantH = Math.min(1080, Math.max(144, Number(process.env.VIDEO_HEIGHT) || 480));
        // Family3 disk cache: wahi video pehle aa chuki ho to search bhi skip.
        const pre = /youtube\.com|youtu\.be/i.test(query) ? null : mediaDl.mediaCacheLookupQuery('video', query, wantH);
        const vid = pre ? pre.video : await findVideo(query);
        if (pre) { try { mediaDl.scheduleDownloadCleanup(senderNumber, () => {}); } catch (_) {} }
        const searchMs = Date.now() - _t0;
        if (!vid) return reply(t('video_not_found'));

        // keep long videos away from the server (WhatsApp/limits)
        if (vid.seconds && vid.seconds > 20 * 60) {
            return reply(t('video_too_long'));
        }

        const caption = vh.infoCaption('🎬', 'VIDEO FOUND', vid, [t('video_sending')]);

        // Family3: download PEHLE shuru, card parallel; card wait max 800ms.
        const _td = Date.now();
        const downloadP = pre ? Promise.resolve(pre) : withTimeout(mediaDl.downloadVideo(vid.url, wantH, { userKey: senderNumber }), DOWNLOAD_BUDGET_MS, 'DOWNLOAD_TIMEOUT');
        const _tc = Date.now();
        const cardP = (vid.thumbnail
            ? conn.sendMessage(from, { image: { url: vid.thumbnail }, caption }, { quoted: mek }).catch(() => reply(caption))
            : Promise.resolve(reply(caption))).then(() => Date.now() - _tc).catch(() => Date.now() - _tc);
        const dlRes = await downloadP;
        const downloadMs = Date.now() - _td;
        const dlSize = dlRes.size || (dlRes.buffer && dlRes.buffer.length) || 0;
        if (dlSize > mediaDl.MAX_BYTES) return reply(t('video_too_big'));
        const cardMs = await Promise.race([cardP, new Promise(r => setTimeout(() => r(-1), 800))]);

        const _tu = Date.now();
        await conn.sendMessage(from, {
            video: dlRes.file ? { url: dlRes.file } : dlRes.buffer,
            mimetype: 'video/mp4',
            caption: `╭━━━〔 🎬 𝐕𝐈𝐃𝐄𝐎 〕━━━╮\n┃ ${vid.title}\n╰━━━━━━━━━━━━━━━━━━━━╯`
        }, { quoted: mek });
        if (!pre) mediaDl.mediaCacheRememberQuery('video', query, vid, dlRes.file ? { file: dlRes.file, size: dlSize, ext: 'mp4' } : { buffer: dlRes.buffer, ext: 'mp4' }, wantH);
        mediaDl.speedLog('video', { searchMs, cardMs, downloadMs, uploadMs: Date.now() - _tu, totalMs: Date.now() - _t0, bytes: dlSize, height: wantH, cache: dlRes.cached || 'miss' });
    } catch (err) {
        console.error('[VIDEO]', (err.details && err.details.join(' | ')) || err.message);
        if (err.message === 'SEARCH_TIMEOUT') return reply(t('search_timeout'));
        if (err.message === 'DOWNLOAD_TIMEOUT') return reply(t('video_download_timeout'));
        const why = mediaDl.explainError(err, LANG);
        reply(t('video_failed') + (why ? '\n\n💡 ' + why : t('failed_retry')));
    }
});
