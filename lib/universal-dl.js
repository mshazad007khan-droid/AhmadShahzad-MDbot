// lib/universal-dl.js — ek hi jagah se har tarah ka download
//   .mediafire / .terabox / .moviebox / .dl / .autodl  (plugins/universal-dl.js)
// Masla: har downloader ka apna tareeqa tha aur aksar ek hi dead API par
// tikka hota tha (jaise .mediafire sirf backend1.tioo.eu.org par — wo band
// ho to command hi mar jati thi). Yahan har site ke liye pehle DIRECT
// tareeqa, phir fallback — sab timeout ke saath, taake command hang na ho.
//
// yt-dlp (2026.11.23) mein Terabox / MediaFire / MovieBox ka extractor NAHI
// hai (check kiya gaya), is liye unke liye scrape/API tareeqe hain.
// YouTube / TikTok / Instagram / Facebook / Twitter / Pinterest yt-dlp se chalte hain.
const axios = require('axios');
const mediaDl = require('./media-dl');

const UA_DESK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_MOB = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const MAX_BYTES = mediaDl.MAX_BYTES || 100 * 1024 * 1024;

const enc = encodeURIComponent;
const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

// ---------- link pehchano ----------
function detect(url) {
    const u = String(url || '').trim();
    if (/mediafire\.com\//i.test(u)) return { kind: 'mediafire', label: 'MediaFire' };
    if (/(terabox|1024terabox|mirrobox|nephobox|freemibox|4funbox|teraboxapp|terabox\.com|1024tera)/i.test(u)) return { kind: 'terabox', label: 'Terabox' };
    if (/moviebox/i.test(u)) return { kind: 'moviebox', label: 'MovieBox' };
    if (/tiktok\.com|tiktokv\.com/i.test(u)) return { kind: 'tiktok', label: 'TikTok' };
    if (/instagram\.com/i.test(u)) return { kind: 'instagram', label: 'Instagram' };
    if (/facebook\.com|fb\.watch|fb\.com/i.test(u)) return { kind: 'facebook', label: 'Facebook' };
    if (/(twitter\.com|x\.com)\//i.test(u)) return { kind: 'twitter', label: 'Twitter/X' };
    if (/pinterest\.|pin\.it\//i.test(u)) return { kind: 'pinterest', label: 'Pinterest' };
    if (mediaDl.isYoutubeUrl(u)) return { kind: 'youtube', label: 'YouTube' };
    if (/\.(mp4|mkv|webm|mov|mp3|m4a|opus|ogg|jpg|jpeg|png|webp|gif|pdf|zip|rar|apk)(\?|$)/i.test(u)) return { kind: 'file', label: 'Direct file' };
    return { kind: 'generic', label: 'Web video' };
}

// ---------- helpers ----------
async function getText(url, { timeout = 20000, headers = {} } = {}) {
    const r = await axios.get(url, { timeout, maxRedirects: 5, maxContentLength: 5 * 1024 * 1024, maxBodyLength: 5 * 1024 * 1024, headers: { 'User-Agent': UA_DESK, Accept: 'text/html,application/json,*/*', ...headers }, validateStatus: (s) => s >= 200 && s < 400 });
    return typeof r.data === 'string' ? r.data : JSON.stringify(r.data || '');
}
async function getJson(url, { timeout = 20000, headers = {} } = {}) {
    const r = await axios.get(url, { timeout, maxRedirects: 5, maxContentLength: 2 * 1024 * 1024, maxBodyLength: 2 * 1024 * 1024, headers: { 'User-Agent': UA_DESK, Accept: 'application/json, text/plain, */*', ...headers }, validateStatus: (s) => s >= 200 && s < 400 });
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}
async function fetchBuffer(url, { timeout = 60000, referer } = {}) {
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout, maxRedirects: 6, maxContentLength: MAX_BYTES, maxBodyLength: MAX_BYTES, headers: { 'User-Agent': UA_DESK, ...(referer ? { Referer: referer } : {}), Accept: '*/*' } });
    const buf = Buffer.from(r.data);
    const ct = String(r.headers['content-type'] || '');
    if (buf.length < 1000 || /text\/html/i.test(ct)) throw new Error('bad media response');
    return { buffer: buf, contentType: ct, filename: filenameFromHeaders(r.headers, url) };
}
function filenameFromHeaders(headers, url) {
    const cd = String(headers['content-disposition'] || '');
    const m = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
    if (m) { try { return decodeURIComponent(m[1].trim()); } catch (_) { return m[1].trim(); } }
    try { const p = new URL(url).pathname.split('/').filter(Boolean).pop(); if (p && p.includes('.')) return decodeURIComponent(p); } catch (_) {}
    return null;
}
// JSON ke andar se direct file/video links nikalo (API ka format kuch bhi ho)
function deepUrls(obj, out = [], depth = 0) {
    if (depth > 7 || obj == null) return out;
    if (typeof obj === 'string') { if (isHttp(obj)) out.push(obj); return out; }
    if (Array.isArray(obj)) { for (const v of obj) deepUrls(v, out, depth + 1); return out; }
    if (typeof obj === 'object') for (const k of Object.keys(obj)) deepUrls(obj[k], out, depth + 1);
    return out;
}
const isVideoLink = (u) => /\.(mp4|mkv|webm|mov)(\?|$)|video|tiktokcdn|akamaized|\/play/i.test(u) && !/\.(jpe?g|png|webp|gif|mp3)(\?|$)/i.test(u);
const isImageLink = (u) => /\.(jpe?g|png|webp)(\?|$)/i.test(u);

// ---------- MediaFire ----------
// 1) Seedha page scrape (bot-script.js wala tareeqa — MediaFire page mein
//    asli download link hota hai). 2) tioo API fallback.
async function downloadMediaFire(url) {
    const errs = [];
    try {
        const html = await getText(url, { headers: { Referer: 'https://www.mediafire.com/' } });
        const clean = (s) => s.replace(/\\\//g, '/').replace(/&amp;/g, '&');
        const m = html.match(/href="(https:\/\/download\d*\.mediafire\.com[^"]+)"/i)
            || html.match(/"(https:\/\/download[^"]*mediafire\.com[^"]*)"/i)
            || html.match(/href='(https:\/\/download[^']*mediafire\.com[^']*)'/i);
        if (m) {
            const dl = clean(m[1]);
            const { buffer, contentType, filename } = await fetchBuffer(dl, { referer: 'https://www.mediafire.com/' });
            return { kind: 'document', buffer, filename: filename || 'mediafire-file', mimetype: contentType.split(';')[0] || 'application/octet-stream', source: 'mediafire-direct' };
        }
        errs.push('scrape: download link nahi mila');
    } catch (e) { errs.push('scrape: ' + e.message); }
    // Fallback: tioo API (ported .mediafire bhi yahi use karta tha)
    try {
        const d = await getJson(`https://backend1.tioo.eu.org/MediaFire?url=${enc(url)}`);
        if (d && d.status && d.url) {
            const { buffer, contentType } = await fetchBuffer(d.url, { referer: 'https://www.mediafire.com/' });
            return { kind: 'document', buffer, filename: d.filename || 'mediafire-file', mimetype: d.mimetype || contentType.split(';')[0] || 'application/octet-stream', source: 'mediafire-api' };
        }
        errs.push('api: ' + (d && (d.message || 'no url') || 'bad response'));
    } catch (e) { errs.push('api: ' + e.message); }
    const err = new Error('MEDIAFIRE_FAILED');
    err.details = errs;
    throw err;
}

// ---------- Terabox ----------
// yt-dlp mein Terabox extractor nahi hai, is liye public downloader APIs
// (wahi hosts jo bot TikTok ke liye use karta hai). Format kuch bhi ho,
// deepUrls se direct link nikal lete hain.
const TERABOX_APIS = [
    (u) => `https://api.ryzendesu.vip/api/downloader/terabox?url=${enc(u)}`,
    (u) => `https://api.siputzx.my.id/api/d/terabox?url=${enc(u)}`,
    (u) => `https://vreden.my.id/api/terabox?url=${enc(u)}`,
    (u) => `https://api.agatz.xyz/api/terabox?url=${enc(u)}`
];
async function downloadTerabox(url) {
    const errs = [];
    for (const mk of TERABOX_APIS) {
        const api = mk(url);
        try {
            const d = await getJson(api, { timeout: 20000 });
            const links = deepUrls(d);
            const cands = links.filter((l) => isVideoLink(l) || /\.(mp4|mkv|zip|rar|pdf|apk|mp3)(\?|$)/i.test(l) || /download|d\.|cdn|file/i.test(l));
            const pick = cands[0] || links[0];
            if (!pick) { errs.push(api.split('?')[0] + ': no link'); continue; }
            const { buffer, contentType, filename } = await fetchBuffer(pick, { timeout: 90000 });
            return { kind: /\.(mp4|mkv|webm|mov)(\?|$)/i.test(pick) || /video/i.test(contentType) ? 'video' : 'document', buffer, filename: filename || 'terabox-file', mimetype: contentType.split(';')[0] || 'application/octet-stream', source: 'terabox-api' };
        } catch (e) { errs.push(api.split('?')[0] + ': ' + e.message); }
    }
    const err = new Error('TERABOX_FAILED');
    err.details = errs;
    throw err;
}

// ---------- MovieBox ----------
// MovieBox ka koi public download API nahi — link se film ka naam nikalo
// aur wahi engine chalao jo .movie use karta hai (Internet Archive + YouTube full movie).
async function downloadMovieBox(queryOrUrl) {
    const movieDl = require('./movie-dl');
    const vh = require('./vidhelper');
    // FIX: film 100 MB se bohat bari hoti hai — universal 100 MB cap (MAX_BYTES)
    // yahan galat tha: Archive se har asli film TOO_BIG se marti thi aur YouTube
    // fallback mein yt-dlp --max-filesize 100 MB download hi nahi karne deta tha.
    // Film ki limit movie-dl wali hai (default 1.5 GB, WhatsApp document limit 2 GB).
    const MOVIE_CAP = movieDl.MAX_BYTES || 1500 * 1024 * 1024;
    let name = String(queryOrUrl || '').trim();
    if (/^https?:\/\//i.test(name)) {
        try {
            const parts = new URL(name).pathname.split('/').filter(Boolean);
            const slug = parts[parts.length - 1] || parts[0] || '';
            name = decodeURIComponent(slug).replace(/[-_]+/g, ' ').replace(/\.(html?|php)$/i, '').replace(/\b(moviebox|movie|watch|free|online|hd|4k)\b/gi, '').trim();
        } catch (_) {}
    }
    if (!name) throw new Error('MOVIEBOX_NO_TITLE');
    const errs = [];
    try {
        const found = await movieDl.findMovie(name);
        if (found && found.url) {
            const file = await movieDl.downloadFile(found.url, { expectedSize: found.size || 0 });
            if (file && file.path && file.size) {
                if (file.size > MOVIE_CAP) { try { file.cleanup && file.cleanup(); } catch (_) {} throw new Error('TOO_BIG'); }
                return { kind: 'video', filePath: file.path, size: file.size, cleanup: file.cleanup, filename: `${name}.mp4`, mimetype: 'video/mp4', title: found.title || name, source: 'moviebox-archive' };
            }
        }
    } catch (e) { errs.push('archive: ' + e.message); }
    try {
        const v = await vh.findVideo([`${name} full movie`, name], { minSec: 40 * 60, maxSec: 4 * 3600 });
        if (v) {
            const d = await mediaDl.downloadFullVideoFile(v.url, { maxBytes: MOVIE_CAP });
            return { kind: 'video', filePath: d.path, size: d.size, cleanup: d.cleanup, filename: `${name}.mp4`, mimetype: 'video/mp4', title: v.title || name, source: 'moviebox-youtube' };
        }
        errs.push('youtube: not found');
    } catch (e) { errs.push('youtube: ' + e.message); }
    const err = new Error('MOVIEBOX_FAILED');
    err.details = errs;
    throw err;
}

// ---------- Universal: koi bhi link ----------
async function downloadUniversal(url) {
    const { kind, label } = detect(url);
    if (kind === 'mediafire') { const r = await downloadMediaFire(url); r.label = label; return r; }
    if (kind === 'terabox') { const r = await downloadTerabox(url); r.label = label; return r; }
    if (kind === 'moviebox') { const r = await downloadMovieBox(url); r.label = label; return r; }
    if (kind === 'youtube') {
        const d = await mediaDl.downloadVideo(url, 720);
        return { kind: 'video', buffer: d.buffer, filename: 'youtube-video.mp4', mimetype: 'video/mp4', label, source: 'youtube' };
    }
    if (kind === 'tiktok') {
        const tt = require('./tiktok-dl');
        const info = await tt.getTikTok(url);
        if (info.video && info.video.length) {
            const { buffer } = await tt.fetchVideoBuffer(info.video);
            if (buffer.length > MAX_BYTES) throw new Error('TOO_BIG');
            return { kind: 'video', buffer, filename: 'tiktok.mp4', mimetype: 'video/mp4', title: info.title, label, source: 'tiktok-api' };
        }
        if (info.images && info.images.length) {
            return { kind: 'images', urls: info.images.slice(0, 10), title: info.title, label, source: 'tiktok-api' };
        }
        const d = await mediaDl.downloadAnyVideo(url);
        return { kind: 'video', buffer: d.buffer, filename: 'tiktok.mp4', mimetype: 'video/mp4', label, source: 'tiktok-ytdlp' };
    }
    if (kind === 'instagram') {
        try {
            const d = await mediaDl.downloadAnyVideo(url);
            return { kind: 'video', buffer: d.buffer, filename: 'instagram.mp4', mimetype: 'video/mp4', label, source: 'instagram-ytdlp' };
        } catch (e) {
            const d = await getJson(`https://api-aswin-sparky.koyeb.app/api/downloader/igdl?url=${enc(url)}`);
            const items = d && d.status && Array.isArray(d.data) && d.data.length ? d.data : null;
            if (!items) throw e;
            const first = items[0];
            const furl = first.url || first.download;
            if (!furl) throw e;
            const { buffer, contentType } = await fetchBuffer(furl);
            const isVid = /video/i.test(String(first.type || '')) || /video/i.test(contentType);
            return { kind: isVid ? 'video' : 'image', buffer, filename: isVid ? 'instagram.mp4' : 'instagram.jpg', mimetype: contentType.split(';')[0] || (isVid ? 'video/mp4' : 'image/jpeg'), label, source: 'instagram-api' };
        }
    }
    if (kind === 'facebook' || kind === 'twitter' || kind === 'pinterest') {
        const d = await mediaDl.downloadAnyVideo(url);
        return { kind: 'video', buffer: d.buffer, filename: `${kind}.mp4`, mimetype: 'video/mp4', label, source: kind + '-ytdlp' };
    }
    if (kind === 'file') {
        const { buffer, contentType, filename } = await fetchBuffer(url);
        const isVid = /video/i.test(contentType);
        const isImg = /image/i.test(contentType);
        return { kind: isVid ? 'video' : isImg ? 'image' : 'document', buffer, filename: filename || 'file', mimetype: contentType.split(';')[0] || 'application/octet-stream', label, source: 'direct' };
    }
    // generic: yt-dlp se koshish (bohat si sites chal jati hain)
    const d = await mediaDl.downloadAnyVideo(url);
    return { kind: 'video', buffer: d.buffer, filename: 'video.mp4', mimetype: 'video/mp4', label, source: 'generic-ytdlp' };
}

module.exports = { detect, downloadMediaFire, downloadTerabox, downloadMovieBox, downloadUniversal, MAX_BYTES };
