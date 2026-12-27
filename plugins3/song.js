// plugins/song.js
// 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — Song download: LOCAL yt-dlp / ytdl-core first (no API), public APIs only as last fallback

const { cmd } = require('../ahmadcore');
const config = require('../config');
const axios = require('axios');
const yts = require('yt-search');
const mediaDl = require('../lib/media-dl');
const langMod = require('../lib/language');

const CONFIG = {
    apiTimeout: 8000,
    downloadTimeout: 45000,
    maxAudioSize: 100 * 1024 * 1024,
    // AREA-4 FIX: poori download koshish ka budget — is se zyada lage to user ko
    // fail-fast jawab mile, ghanton hang nahi. (Neeche withTimeout dekho.)
    downloadBudgetMs: 180000,
    searchTimeout: 15000,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

// AREA-4 FIX: yt-search ke paas apna timeout nahi hota — hang ho jaye to
// command kabhi khatam nahi hoti thi. Har search ko time-box karo.
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label || 'TIMEOUT')), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// AREA-4 FIX: chhota search cache (10 min) — wahi gana dobara mange par
// dobara YouTube search + download ki zaroorat nahi padti.
const searchCache = new Map();
function cachedSearch(key) {
    const hit = searchCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.video;
    return null;
}
function cacheSearch(key, video) {
    searchCache.set(key, { at: Date.now(), video });
    if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value);
}

function getCobaltConfig() {
    const configuredUrl = String(process.env.COBALT_API_URL || '').trim();
    if (!configuredUrl) return null;
    try {
        const base = new URL(configuredUrl);
        if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
            console.warn('[AHMAD SHAHZAD MUSIC] COBALT_API_URL must be an HTTP(S) instance URL without embedded credentials.');
            return null;
        }
        base.pathname = '/';
        base.search = '';
        base.hash = '';
        const headers = {};
        if (process.env.COBALT_API_KEY) headers.Authorization = `Api-Key ${process.env.COBALT_API_KEY}`;
        return { url: base.toString(), headers };
    } catch (_) {
        console.warn('[AHMAD SHAHZAD MUSIC] COBALT_API_URL is not a valid URL.');
        return null;
    }
}

// ═══════════════════════════════════════════
//  MULTI-API AUDIO URL — 2026 working APIs
// ═══════════════════════════════════════════
async function getAudioUrl(youtubeUrl) {
    const enc = encodeURIComponent(youtubeUrl);
    const cobalt = getCobaltConfig();

    const apis = [
        // Use only a Cobalt instance the operator is authorized to access.
        ...(cobalt ? [{
            name: 'Cobalt (configured instance)',
            method: 'POST',
            url: cobalt.url,
            data: { url: youtubeUrl, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '320' },
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', ...cobalt.headers },
            parse: d => ['tunnel', 'redirect'].includes(d?.status) && d?.url
                ? { download: d.url, title: String(d.filename || '').replace(/\.(?:mp3|ogg|wav|opus)$/i, '') || null }
                : null
        }] : []),
        // 2. Loader.to (reliable)
        {
            name: 'Loader.to',
            method: 'GET',
            url: `https://loader.to/ajax/download.php?format=mp3&url=${enc}`,
            parse: d => d?.id ? { download: `https://loader.to/ajax/progress.php?id=${d.id}`, title: d.title, needsFetch: true, id: d.id } : null
        },
        // 3. Y2Mate API
        {
            name: 'Y2Mate',
            method: 'POST',
            url: 'https://api.y2mate.com/api/convert',
            data: { url: youtubeUrl, format: 'mp3', quality: '320' },
            headers: { 'Content-Type': 'application/json' },
            parse: d => d?.downloadUrl ? { download: d.downloadUrl, title: d.title } : null
        },
        // 4. Direct cobalt mirror
        {
            name: 'Cobalt-Mirror',
            method: 'POST',
            url: 'https://co.wuk.sh/api/json',
            data: { url: youtubeUrl, isAudioOnly: true },
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            parse: d => d?.url ? { download: d.url, title: null } : null
        },
        // 5. YTMP3 via Vercel (community)
        {
            name: 'YTMP3-Community',
            method: 'GET',
            url: `https://yt-api-psi.vercel.app/api/ytmp3?url=${enc}`,
            parse: d => (d?.url || d?.download) ? { download: d.url || d.download, title: d.title } : null
        },
        // 6. Ryzen API
        {
            name: 'Ryzen',
            method: 'GET',
            url: `https://api.ryzendesu.vip/api/downloader/ytmp3?url=${enc}`,
            parse: d => d?.url ? { download: d.url, title: d.title } : null
        },
        // 7. Optional — AlyaChan (Railway env)
        ...(process.env.ALYACHAN_API_KEY ? [{
            name: 'AlyaChan',
            method: 'GET',
            url: `https://api.alyachan.pro/api/ytmp3?url=${enc}&apikey=${encodeURIComponent(process.env.ALYACHAN_API_KEY)}`,
            parse: d => {
                const u = d?.result?.url || d?.result?.downloadUrl || d?.data?.url || d?.url;
                return u ? { download: u, title: d?.result?.title || d?.data?.title } : null;
            }
        }] : [])
    ];

    // Media v2: APIs ek ke baad ek nahi, PARALLEL race — pehle har dead API
    // 8s khaati thi (6 APIs = ~48s sirf fallback mein). Jo pehle sahi link
    // de wahi jeet-ta hai.
    const tryApi = async (api) => {
        const cfg = {
            method: api.method || 'GET',
            url: api.url,
            timeout: CONFIG.apiTimeout,
            headers: {
                'User-Agent': CONFIG.userAgent,
                'Accept': 'application/json',
                ...(api.headers || {})
            }
        };
        if (api.data) cfg.data = api.data;
        const res = await axios(cfg);
        const result = api.parse(res.data);
        if (!result?.download) throw new Error(api.name + ': no download field');
        if (result.needsFetch && result.id) {
            const final = await resolveLoaderTo(result.id);
            if (!final) throw new Error(api.name + ': loader progress fail');
            return { download: final, title: result.title };
        }
        console.log(`[AHMAD SHAHZAD MUSIC] ✅ ${api.name} returned an audio link.`);
        return result;
    };
    try {
        return await Promise.any(apis.map(api => tryApi(api).catch(err => {
            console.warn(`[AHMAD SHAHZAD MUSIC] ${api.name} failed (${err.code || err.response?.status || err.message || 'request error'}).`);
            throw err;
        })));
    } catch (_) { /* sab fail — neeche wala error */ }

    throw new Error('ALL_AUDIO_APIS_FAILED');
}

// ═══════════════════════════════════════════
//  LOADER.TO — secondary fetch for real URL
// ═══════════════════════════════════════════
async function resolveLoaderTo(id) {
    for (let i = 0; i < 6; i++) {
        try {
            await sleep(1000);
            const r = await axios.get(`https://loader.to/ajax/progress.php?id=${id}`, { timeout: 10000 });
            const d = r.data;
            if (d?.download_url) return d.download_url;
            if (d?.progress >= 1000 || d?.success) return d?.download_url || null;
        } catch (_) {}
    }
    return null;
}

function extractVideoId(url) {
    const m = String(url).match(/(?:youtu\.be\/|v=)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
}

// ═══════════════════════════════════════════
//  DOWNLOAD AUDIO BUFFER (unchanged)
// ═══════════════════════════════════════════
async function downloadAudioBuffer(audioUrl) {
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const res = await axios.get(audioUrl, {
                responseType: 'arraybuffer',
                timeout: CONFIG.downloadTimeout,
                maxRedirects: 10,
                maxContentLength: CONFIG.maxAudioSize,
                headers: {
                    'User-Agent': CONFIG.userAgent,
                    'Accept': 'audio/*, application/octet-stream, */*',
                    'Accept-Encoding': 'identity'
                }
            });

            const ct = String(res.headers['content-type'] || '').toLowerCase();
            const buf = Buffer.from(res.data);

            if (buf.length < 5000) throw new Error('Too small');
            if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
                throw new Error('Invalid content-type');
            }

            const head = buf.subarray(0, 80).toString('utf8').trim().toLowerCase();
            if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{"error')) {
                throw new Error('HTML/JSON error payload');
            }
            return buf;
        } catch (err) {
            lastError = err;
            console.error(`[AHMAD SHAHZAD MUSIC] Download attempt ${attempt} failed (${err.code || err.response?.status || 'request error'}).`);
            if (attempt < 2) await sleep(1000);
        }
    }
    throw lastError || new Error('Download failed');
}

// ═══════════════════════════════════════════
//  SEARCH
// ═══════════════════════════════════════════
async function searchSong(query) {
    // AREA-4 FIX: YouTube link par yts() baghair timeout ke hang ho sakta tha.
    // Pehle time-boxed search try karo (title/thumbnail ke liye); slow ho to
    // URL se seedha kaam chalao, search ka wait na karo.
    if (/youtube\.com|youtu\.be/i.test(query)) {
        try {
            const r = await withTimeout(yts(query), 4000, 'SEARCH_TIMEOUT');   // v32: link par sirf 4s (title/thumbnail ke liye)
            if (r?.videos?.[0]) return r.videos[0];
        } catch (_) { /* slow search — URL hi kaafi hai */ }
        return { url: query, title: 'YouTube Audio', timestamp: 'Unknown', author: { name: 'Unknown' } };
    }
    const key = query.toLowerCase();
    const cached = cachedSearch(key);
    if (cached) return cached;
    // Cookies-first search (lib/media-dl.js searchYouTube): cookies lagi hon to
    // yt-dlp search pehle (cookies ke saath — yt-search scraping IP block par
    // 15s zaya karke fail hota hai), warna purana order (yt-search pehle).
    // Kuch na mile to SEARCH_TIMEOUT.
    const results = await mediaDl.searchYouTube(query);
    if (results && results.length) { cacheSearch(key, results[0]); return results[0]; }
    throw new Error('SEARCH_TIMEOUT');
}

// ═══════════════════════════════════════════
//  .play / .song COMMAND
// ═══════════════════════════════════════════
cmd({
    pattern: 'song',
    alias: ['play', 'ytmp3', 'mp3', 'gana', 'music', 'audio'],
    desc: 'Download song audio',
    category: 'download',
    react: '🎵',
    use: '.play <song name>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const query = (ctx.q || '').trim();
    // User ki .botlanguage (default Urdu) — is command ki replies isi mein
    const LANG = langMod.getLang(ctx.senderNumber);
    const t = (k, vars) => langMod.t(k, LANG, vars);
    if (!query) {
        return ctx.reply(t('song_usage', { bot: config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃' }));
    }

    conn.sendMessage(ctx.from, { react: { text: '⏳', key: mek.key } }).catch(() => {});

    let localReason = '';
    const _t0 = Date.now();
    try {
        // Family3 disk cache: wahi gaana pehle aa chuka ho to search bhi skip,
        // sirf card + audio upload. Link par purana raasta.
        const pre = /youtube\.com|youtu\.be/i.test(query) ? null : mediaDl.mediaCacheLookupQuery('audio', query);
        const video = pre ? pre.video : await searchSong(query);
        if (pre) { try { mediaDl.scheduleDownloadCleanup(ctx.senderNumber, () => {}); } catch (_) {} }
        const searchMs = Date.now() - _t0;

        const songCaption =
            `🎵 *${config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}*\n\n` +
            `📌 ${video.title}\n` +
            `🎤 ${video.author?.name || 'Unknown'}\n` +
            `⏱️ ${video.timestamp || 'Unknown'}\n\n` +
            `⬇️ Preparing audio…`;
        const thumbnail = video.thumbnail || video.image || video.thumbnails?.[0]?.url;
        const baseName = (video.title || 'AHMAD SHAHZAD-Song').replace(/[\\/:*?"<>|]/g, '').slice(0, 100) || 'AHMAD SHAHZAD-Song';

        // AREA-4 FIX: poori download koshish (local yt-dlp/ytdl-core + API fallbacks)
        // ek budget mein bandhi hai. Budget khatam ho to user ko foran jawab mile —
        // pehle har fallback apna poora timeout kha kar minute-minute hang karta tha.
        // (Background mein chalti koshish apne timeouts par khud ruk jati hai.)
        const acquireAudio = (async () => {
            if (pre) return { buffer: pre.file ? null : pre.buffer, file: pre.file || null, size: pre.size || null, ext: pre.ext, finalTitle: baseName, cached: 'disk' };
            let buf = null;
            let e = 'mp3';
            let title = baseName;
            // 1) LOCAL (no API): yt-dlp / ytdl-core
            let cachedFlag = 'miss';
            try {
                const local = await mediaDl.downloadAudio(video.url, { fallbackQuery: video.title, userKey: ctx.senderNumber });
                buf = local.file ? null : local.buffer; var localFile = local.file || null; var localSize = local.size || null;
                e = local.ext || 'mp3';
                cachedFlag = local.cached || 'miss';
            } catch (localErr) {
                localReason = (localErr.details || [localErr.message]).slice(-3).join('\n');
                console.warn('[AHMAD SHAHZAD MUSIC] Local download failed, trying API fallbacks:', (localErr.details || [localErr.message]).join(' | '));
            }

            // 2) LAST RESORT: public APIs (only if local method failed)
            if (!buf) {
                let audioData;
                try { audioData = await getAudioUrl(video.url); }
                catch (apiErr) { apiErr.localReason = localReason; throw apiErr; }
                buf = await downloadAudioBuffer(audioData.download);
                e = 'mp3';
                if (audioData.title) title = String(audioData.title).replace(/[\\/:*?"<>|]/g, '').slice(0, 100) || baseName;
            }
            return { buffer: buf, file: (typeof localFile !== 'undefined' ? localFile : null), size: (typeof localSize !== 'undefined' ? localSize : null), ext: e, finalTitle: title, cached: cachedFlag };
        })();
        // Family3: download PEHLE shuru, card parallel; card wait max 800ms —
        // thumbnail audio ko kabhi nahi rokta.
        const _tc = Date.now();
        const cardP = (async () => {
            if (thumbnail) {
                try {
                    await conn.sendMessage(ctx.from, { image: { url: thumbnail }, caption: songCaption }, { quoted: mek });
                } catch (thumbnailError) {
                    console.warn('[AHMAD SHAHZAD MUSIC] Thumbnail send failed:', thumbnailError.message);
                    await conn.sendMessage(ctx.from, { text: songCaption }, { quoted: mek });
                }
            } else {
                await conn.sendMessage(ctx.from, { text: songCaption }, { quoted: mek });
            }
        })().then(() => Date.now() - _tc).catch(() => Date.now() - _tc);
        const _td = Date.now();
        const acquired = await withTimeout(acquireAudio, CONFIG.downloadBudgetMs, 'DOWNLOAD_TIMEOUT');
        const downloadMs = Date.now() - _td;
        const cardMs = await Promise.race([cardP, sleep(800).then(() => -1)]);
        let buffer = acquired.buffer;
        const dlSize = acquired.size || (buffer && buffer.length) || 0;
        let ext = acquired.ext;
        let finalTitle = acquired.finalTitle;

        if (dlSize > mediaDl.MAX_BYTES) throw new Error('TOO_LARGE');

        const mimeMap = { mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg; codecs=opus', ogg: 'audio/ogg', webm: 'audio/webm' };

        const _tu = Date.now();
        await conn.sendMessage(ctx.from, {
            audio: acquired.file ? { url: acquired.file } : buffer,
            mimetype: mimeMap[ext] || 'audio/mpeg',
            fileName: `${finalTitle}.${ext}`,
            ptt: false
        }, { quoted: mek });
        if (!pre) mediaDl.mediaCacheRememberQuery('audio', query, video, acquired.file ? { file: acquired.file, size: dlSize, ext } : { buffer, ext });
        mediaDl.speedLog('song', { searchMs, cardMs, downloadMs, uploadMs: Date.now() - _tu, totalMs: Date.now() - _t0, bytes: dlSize, cache: acquired.cached || 'miss' });

        conn.sendMessage(ctx.from, { react: { text: '✅', key: mek.key } }).catch(() => {});
    } catch (error) {
        console.error('[AHMAD SHAHZAD SONG ERROR]', error.code || error.response?.status || error.message || 'Unknown error');
        conn.sendMessage(ctx.from, { react: { text: '❌', key: mek.key } }).catch(() => {});

        if (error.message === 'TOO_LARGE') return ctx.reply(t('song_too_big'));
        if (error.message === 'NO_RESULT') return ctx.reply(t('song_not_found'));
        if (error.message === 'SEARCH_TIMEOUT') return ctx.reply(t('search_timeout'));
        if (error.message === 'DOWNLOAD_TIMEOUT') return ctx.reply(t('song_download_timeout'));
        if (error.message === 'ALL_AUDIO_APIS_FAILED') {
            const why = String(error.localReason || localReason || '');
            let hint = '';
            if (/sign in to confirm|not a bot|cookies/i.test(why)) {
                // Bot-block + cookies nahi lagi to sirf generic hint na do —
                // asli wajah (MISSING / INVALID_FORMAT / NO_AUTH_COOKIE /
                // PATH_NOT_FOUND) bhi dikhao. Cookies lagi hon to purani hint.
                const cs = mediaDl.cookiesStatus();
                // Media v2 BUG FIX: pehle ye ulta tha — cookies LAGI hon to
                // "YTDLP_COOKIES_B64 set karein" wala message jata tha, halanke
                // user cookies pehle se daal chuka hota tha.
                // Cookies env mein hon (chahe auth expiry guzri ho) to wajah
                // kabhi "cookies missing" nahi — purani cookies ka shak.
                hint = (cs.found || cs.envPresent || cs.source || cs.count > 0)
                    ? t('song_hint_blocked_loaded')
                    : t('song_hint_ipblock_reason');
            }
            else if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|getaddrinfo|Unable to download/i.test(why)) hint = t('song_hint_network');
            else if (/YTDLP_UNAVAILABLE|ENOENT|spawn/i.test(why)) hint = t('song_hint_ytdlp');
            else if (/ffmpeg|ffprobe/i.test(why)) hint = t('song_hint_ffmpeg');
            // Raw yt-dlp detail user ko nahi — sirf log mein (lambi wajah .dltest mein hai).
            if (why) console.warn('[AHMAD SHAHZAD MUSIC] fail detail:', why.slice(0, 500));
            return ctx.reply(
                t('song_failed_title') + '\n\n' +
                (hint ? hint + '\n\n' : '') +
                t('song_hint_nettest')
            );
        }
        return ctx.reply(t('song_failed_generic'));
    }
});

console.log('[AhmadShahzad-MD] Song command loaded');