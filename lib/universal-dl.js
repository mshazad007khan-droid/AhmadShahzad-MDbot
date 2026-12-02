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
    if (/(terabox|1024terabox|mirrobox|nephobox|freemibox|4funbox|teraboxapp|terabox\.com|1024tera|dubox|terasharelink)/i.test(u)) return { kind: 'terabox', label: 'Terabox' };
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
// yt-dlp mein Terabox extractor nahi hai.
// 2026-12-02 LIVE (sandbox se curl karke check kiya): pehle wale 4 public APIs
// SAB band hain —
//   ryzendesu + agatz 302 karke ad-click/tracker page par bhej dete hain (us
//   redirect chain se bot traffic par kabhi 401 bhi aata hai — user ko wahi
//   "request failed with status code 401" dikha),
//   siputzx 404 "Route not found on upstream nodes",
//   vreden 522/timeout (uska host bhi galat tha — tiktok-dl api.vreden.my.id
//   use karta hai, yahan vreden.my.id tha; dono hi dead hain).
// Is liye ab: 1) Terabox ka apna public share API (shorturlinfo -> share/list
// -> dlink) seedha, 2) fallback alfian API (zinda hai, 200 deta hai).
// Dono par deepUrls extraction + bounded timeout — koi naya dependency nahi.
//
// 2026-12-02 FIX (issue B — asal link se reproduce karke mila):
//   ROOT CAUSE: alfian ka asli response shape `list: [{download_link,
//   fast_download_link, direct_link, thumbnail, thumbs...}]` hai —
//   teraboxApiLink sirf `data.files[]` dhoondhta tha, is liye null deta tha,
//   aur deepUrls fallback mein `isVideoLink` thumbnail URL ko video samajh
//   leta tha (URL mein `ft=video` hota hai), to bot thumbnail download
//   karne ki koshish karta tha aur Terabox 400 deta tha ("invalid file
//   suffix=pdf") — user ko "Terabox abhi bhi nahi chal raha" dikha, jabke
//   alfian theek tha aur asli download_link response mein maujood tha.
//   Fix: alfian ka `list[]` shape seedha parse karo; deepUrls fallback se
//   thumbnail/self URLs nikalo. Mazeed: direct path mein shorturlinfo
//   aksar errno -3 deta hai LEKIN shareid+uk phir bhi sahi hote hain
//   (share/list us se errno 0 deta hai) — pehle sakht errno===0 check
//   direct path ko har link par maar deta tha. Ab shareid+uk milen to
//   aage barho. share/list mein dlink nahi hota, is liye /api/download
//   (sekey=randsk, sign, timestamp) best-effort try karo — bina login
//   cookie ke wo aksar errno -6 deta hai, to us surat mein alfian hi
//   asli rasta hai.
//
// 2026-12-02 FIX (issue C — video link par chemistry PDF mil gayi):
//   ROOT CAUSE: alfian stale-cache quirk — ghalat/missing surl par bhi
//   alfian `success` + purani cached file de deta hai; bot ne alfian ki
//   pehli entry bina check kiye bhej di. Ab download se PEHLE
//   teraboxGetShare() share verify karta hai aur teraboxMatchAlfian()
//   alfian file ka naam share se milata hai; mismatch/invalid share par
//   TERABOX_MISMATCH / TERABOX_FAILED (fail closed, ghalat file kabhi
//   nahi). teraboxSurl ab #surl= fragment bhi pakarta hai.
function teraboxSurl(url) {
    const s = String(url || '');
    // /s/<code> — surl ke shuru mein "1" API ka hissa hai, mat hatao
    // (bina "1" ke shorturlinfo errno 2 deta hai — live check kiya).
    // /v/<code> bhi wahi surl hai; /sharing/link?surl= bhi (query ya
    // fragment mein), aur /wap/share/filelist?surl= bhi.
    const m = s.match(/\/s\/([A-Za-z0-9_-]+)/) || s.match(/\/v\/([A-Za-z0-9_-]+)/) || s.match(/[?&#]surl=([A-Za-z0-9_-]+)/i);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; }
}
// Mirror/alag domain ki link ko canonical terabox.com link banao — alfian
// kuch mirrors (misal dubox.com) ko "Invalid TeraBox URL" keh kar reject
// karta hai, jabke wahi surl terabox.com par theek chalta hai.
function teraboxNormalize(url) {
    const surl = teraboxSurl(url);
    if (!surl) return String(url || '');
    return `https://www.terabox.com/s/${surl}`;
}
const TB_API_HEADERS = { Referer: 'https://www.terabox.com/' };

// ---------- Terabox share validation (issue C) ----------
// ROOT CAUSE (issue C, 2026-12-02): alfian upstream quirk — ghalat ya
// missing surl par bhi alfian `success` ke saath PURANI cached file de
// deta hai (live dekha: bogus surl par bhi wahi chemistry PDF mili jo
// asal share ki thi). Bot alfian ki file ko bina check kiye bhej deta
// tha, is liye user ko video ke link par PDF mil gaya.
// FIX: download se PEHLE Terabox ki apni share API (shorturlinfo ->
// share/list) se confirm karo ke share maujood hai aur asal files kya
// hain; alfian se aayi file ka naam share ki files se match karo.
// Mismatch / invalid share / share API na khule to FAIL CLOSED — ghalat
// file kabhi mat bhejo. Is ki qeemat: share API down ho to .terabox
// us waqt fail karega, chahe alfian chal raha ho.
function teraboxFileExt(name) {
    const m = String(name || '').split(/[?#]/)[0].match(/\.([A-Za-z0-9]{1,10})$/);
    return m ? m[1].toLowerCase() : '';
}
// Naam compare ke liye normalize: case/space/underscore/dash farq na kare
// ("My Video (2024).mp4" == "my_video_2024.mp4"), lekin extension aur
// asal lafz lazmi same hon — sirf extension milna kaafi NAHI (PDF vs
// MP4 ka farq yahi pakarta hai).
function teraboxNormName(name) {
    return String(name || '').toLowerCase().replace(/%[0-9a-f]{2}/gi, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function teraboxNamesMatch(a, b) {
    if (!a || !b) return false;
    const na = teraboxNormName(a), nb = teraboxNormName(b);
    if (!na || !nb || na === nb) return na === nb && na !== '';
    // Extension lazmi same ho (na ho to bhi reject — bina ext naam par bharosa nahi)
    const ea = teraboxFileExt(a), eb = teraboxFileExt(b);
    if (!ea || ea !== eb) return false;
    const squash = (s) => s.replace(/[^a-z0-9]/g, '');
    return squash(na) !== '' && squash(na) === squash(nb);
}
function teraboxEntryName(e) {
    if (!e || typeof e !== 'object') return null;
    return e.server_filename || e.name || null;
}
// Share ki file list (folder share ho to andar ki files bhi, ek level,
// zyada se zyada 5 folders) — sirf files, folders nahi.
function teraboxShareFiles(list, fetchSub) {
    const files = [];
    const seen = new Set();
    const addFile = (e) => {
        if (!e || e.isdir) return;
        const name = teraboxEntryName(e);
        if (!name) return;
        const key = e.fs_id || name;
        if (seen.has(key)) return;
        seen.add(key);
        files.push({ server_filename: name, fs_id: e.fs_id, path: e.path, size: e.size, dlink: e.dlink || null });
    };
    const dirs = [];
    for (const e of (Array.isArray(list && list.list) ? list.list : [])) {
        if (e && e.isdir) dirs.push(e);
        else addFile(e);
    }
    return { files, dirs };
}
// shorturlinfo + share/list se share verify karo. Kamyaabi par
// { info, files } — info mein shareid/uk/randsk/sign/timestamp (direct
// download ke liye), files mein share ki ASAL files. Fail par:
//   TERABOX_NO_SURL — link mein surl hi nahi (ghalat link)
//   TERABOX_SHARE_INVALID — share maujood nahi / expire / khali / private
//   (network error bhi isi tarah fail-closed: bina verify kiye aage nahi)
async function teraboxGetShare(url) {
    const surl = teraboxSurl(url);
    if (!surl) {
        const err = new Error('TERABOX_NO_SURL');
        err.details = ['link mein Terabox surl nahi mila (/s/, /v/ ya ?surl=)'];
        throw err;
    }
    let info;
    try {
        info = await getJson(`https://www.terabox.com/api/shorturlinfo?app_id=250528&shorturl=${enc(surl)}`, { timeout: 15000, headers: TB_API_HEADERS });
    } catch (e) {
        const err = new Error('TERABOX_SHARE_INVALID');
        err.details = ['share check nahi ho saka (shorturlinfo: ' + e.message + ')'];
        throw err;
    }
    // errno -3 par bhi shareid+uk sahi milte hain (live check: share/list
    // us se errno 0 deta hai) — sirf tab fail karo jab shareid/uk na milen.
    if (!info || !info.shareid || !info.uk) {
        const err = new Error('TERABOX_SHARE_INVALID');
        err.details = ['shorturlinfo errno ' + (info && info.errno) + ' (shareid/uk nahi mila — share maujood nahi ya expire)'];
        throw err;
    }
    const listUrl = (extra) => `https://www.terabox.com/share/list?app_id=250528&shareid=${info.shareid}&uk=${info.uk}&root=1&channel=chunlei&clienttype=0&web=1${extra || ''}`;
    let list;
    try {
        list = await getJson(listUrl(), { timeout: 15000, headers: TB_API_HEADERS });
    } catch (e) {
        const err = new Error('TERABOX_SHARE_INVALID');
        err.details = ['share check nahi ho saka (share/list: ' + e.message + ')'];
        throw err;
    }
    if (!list || list.errno !== 0 || !Array.isArray(list.list) || !list.list.length) {
        const err = new Error('TERABOX_SHARE_INVALID');
        err.details = ['share/list errno ' + (list && list.errno) + ' — share maujood nahi, expire, ya khali hai'];
        throw err;
    }
    const { files, dirs } = teraboxShareFiles(list);
    // Folder share: pehle 5 folders ke andar ki files bhi lo (ek level)
    for (const dir of dirs.slice(0, 5)) {
        try {
            const sub = await getJson(listUrl(`&dir=${enc(dir.path)}`), { timeout: 15000, headers: TB_API_HEADERS });
            if (sub && sub.errno === 0 && Array.isArray(sub.list)) {
                for (const e of sub.list) {
                    if (!e || e.isdir) continue;
                    const name = teraboxEntryName(e);
                    if (name && !files.some((f) => f.fs_id === e.fs_id || f.server_filename === name)) {
                        files.push({ server_filename: name, fs_id: e.fs_id, path: e.path, size: e.size, dlink: e.dlink || null });
                    }
                }
            }
        } catch (_) { /* ek folder na khule to baaki files se kaam chalao */ }
    }
    if (!files.length) {
        const err = new Error('TERABOX_SHARE_INVALID');
        err.details = ['share mein koi file nahi mili (sirf folder?)'];
        throw err;
    }
    return { info, files };
}
// share/list se mili entry ke liye /api/download se asli dlink lo.
// Bina login cookie ke aksar errno -6 milta hai — us surat mein null.
async function teraboxApiDownload(info, fsId) {
    try {
        const q = `app_id=250528&shareid=${info.shareid}&uk=${info.uk}&sekey=${enc(info.randsk || '')}&fid_list=${enc('[' + fsId + ']')}&channel=chunlei&clienttype=0&web=1&sign=${info.sign || ''}&timestamp=${info.timestamp || ''}`;
        const d = await getJson(`https://www.terabox.com/api/download?${q}`, { timeout: 12000, headers: TB_API_HEADERS });
        if (d && d.errno === 0) {
            const dl = d.dlink;
            if (typeof dl === 'string' && isHttp(dl)) return dl;
            if (Array.isArray(dl) && dl.length) {
                const first = dl[0];
                if (typeof first === 'string' && isHttp(first)) return first;
                if (first && typeof first.dlink === 'string' && isHttp(first.dlink)) return first.dlink;
            }
        }
        throw new Error('api/download errno ' + (d && d.errno));
    } catch (e) { throw e; }
}
async function downloadTeraboxDirect(url, share) {
    // share pehle se verify ho (downloadTerabox se) to dobara share/list
    // mat karo; warna khud verify karo — bina verify kiye kabhi nahi.
    const verified = share || await teraboxGetShare(url);
    const { info, files } = verified;
    const entry = files[0];
    // share/list mein dlink field nahi hota — /api/download se lo.
    let dlink = entry && entry.dlink;
    if (!dlink && entry && entry.fs_id) {
        try { dlink = await teraboxApiDownload(info, entry.fs_id); }
        catch (e) { throw new Error('no dlink (' + e.message + ' — shayad login/cookie chahiye)'); }
    }
    if (!dlink) throw new Error('no dlink (shayad login/cookie chahiye)');
    const { buffer, contentType, filename } = await fetchBuffer(dlink, { timeout: 90000, referer: 'https://www.terabox.com/' });
    // Share ka naam authoritative hai — dlink URL se nikla basename
    // (aksar generic hota hai) us par haavi na ho.
    const fname = entry.server_filename || filename || 'terabox-file';
    // Issue C guard: dlink share ki file ka hai — agar server ne header
    // mein kisi aur extension wali file di to ghalat file mat bhejo.
    const gotExt = teraboxFileExt(filename), wantExt = teraboxFileExt(entry.server_filename);
    if (gotExt && wantExt && gotExt !== wantExt) {
        const err = new Error('TERABOX_MISMATCH');
        err.expected = entry.server_filename;
        err.got = filename;
        err.details = [`direct download ne "${filename}" di, share mein "${entry.server_filename}" hai`];
        throw err;
    }
    return { kind: /\.(mp4|mkv|webm|mov)(\?|$)/i.test(fname) || /video/i.test(contentType) ? 'video' : 'document', buffer, filename: fname, mimetype: contentType.split(';')[0] || 'application/octet-stream', source: 'terabox-direct' };
}
// Alfian response ka ASLI shape (live check 2026-12-02):
//   { status:'success', errno:0, list:[{ name, server_filename, size,
//     download_link, fast_download_link, direct_link, thumbnail, thumbs,
//     stream_url, m3u8_url, ... }] }
// Kabhi data ke andar bhi aa sakta hai: { data:{ list:[...] } } ya
// { data:{ files:[{ download_link }] } }. Pehle list/files entries mein
// se pehli asli download link lo (folder entry jisme link na ho, skip).
// NOTE: thumbnail/thumbs/stream URLs yahan kabhi nahi lene — thumbnail
// URL mein `ft=video` hota hai aur deepUrls fallback usay video samajh
// kar 400 par fail ho jata tha (yahi asal bug tha).
// Alfian response ke TAMAM candidates — matching ke liye pehli entry
// lena ghalat hai (stale cache mein pehli entry hi purani file hoti hai).
// Har entry: { link, filename, size }. Folder entry (link nahi) skip.
function teraboxApiEntries(d) {
    if (!d || typeof d !== 'object') return [];
    const out = [];
    const roots = [d, (d.data && typeof d.data === 'object') ? d.data : null].filter(Boolean);
    for (const root of roots) {
        // Seedha fields (purana shape)
        for (const k of ['fast_download_link', 'download_link', 'downloadUrl', 'download_url', 'dlink', 'url', 'link']) {
            if (typeof root[k] === 'string' && isHttp(root[k])) {
                out.push({ link: root[k], filename: root.server_filename || root.name || null, size: root.size || null });
                break;
            }
        }
        // list[] / files[] entries (alfian ka asli shape)
        for (const arrKey of ['list', 'files']) {
            const arr = root[arrKey];
            if (!Array.isArray(arr)) continue;
            for (const f of arr) {
                if (!f || typeof f !== 'object') continue;
                for (const k of ['fast_download_link', 'download_link', 'direct_link']) {
                    if (typeof f[k] === 'string' && isHttp(f[k])) {
                        out.push({ link: f[k], filename: f.server_filename || f.name || null, size: f.size || null });
                        break;
                    }
                }
            }
        }
    }
    return out;
}
function teraboxApiLink(d) {
    const entries = teraboxApiEntries(d);
    return entries.length ? entries[0] : null;
}
// Alfian entries mein se woh chuno jo share ki kisi file se naam se
// milti ho. Koi match na ho to null — caller TERABOX_MISMATCH dega,
// pehli entry ko andha-dhund kabhi mat lo (issue C).
function teraboxMatchAlfian(shareFiles, alfianEntries) {
    if (!Array.isArray(shareFiles) || !shareFiles.length) return null;
    for (const cand of (alfianEntries || [])) {
        if (!cand || !cand.link) continue;
        let name = cand.filename;
        if (!name) {
            try { const p = new URL(cand.link).pathname.split('/').filter(Boolean).pop(); if (p && p.includes('.')) name = decodeURIComponent(p); } catch (_) {}
        }
        if (!name) continue;
        const hit = shareFiles.find((f) => teraboxNamesMatch(name, f.server_filename));
        if (hit) return { link: cand.link, filename: hit.server_filename, alfianName: name, size: cand.size || null };
    }
    return null;
}
async function downloadTerabox(url) {
    const errs = [];
    const canon = teraboxNormalize(url);
    // 1) PEHLE share verify karo — bina is ke alfian ko haath bhi mat
    // lagao. Invalid share / share API down ho to yahin honestly fail
    // (TERABOX_FAILED, details mein share-check wajah) — alfian ki
    // unverified file bhejne se behtar hai (issue C).
    let share;
    try {
        share = await teraboxGetShare(canon);
    } catch (e) {
        const err = new Error('TERABOX_FAILED');
        err.details = ['share check: ' + e.message + (e.details ? ' — ' + e.details.join('; ') : '')];
        throw err;
    }
    // 2) Direct path (share ki file ka dlink — pehle se verified)
    try {
        return await downloadTeraboxDirect(canon, share);
    } catch (e) {
        if (e.message === 'TERABOX_MISMATCH') throw e;
        errs.push('direct: ' + e.message);
    }
    // 3) Alfian fallback — lekin sirf woh file jo share se match kare.
    // Alfian kabhi kabhi 400/5xx ya timeout deta hai (flaky) — ek dafa
    // retry karo; MISMATCH par retry mat karo (stale cache wahi file
    // dobara dega) — seedha honestly fail karo.
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const api = `https://api.alfian.web.id/terabox?url=${enc(canon)}`;
            const d = await getJson(api, { timeout: 20000 });
            if (d && d.error) throw new Error('alfian: ' + String(d.error).slice(0, 120));
            let entries = teraboxApiEntries(d);
            if (!entries.length) {
                // Aakhri sahara: deepUrls — lekin thumbnail aur alfian ki
                // apni original_url kabhi na lo (thumbnail `ft=video`
                // ki wajah se video lagta hai aur 400 deta hai). In
                // candidates ka naam URL se niklega aur share se match
                // hona LAZMI hai, warna neeche mismatch fail hoga.
                const links = deepUrls(d).filter((l) => !/\/thumbnail\//i.test(l) && !/api\.alfian\.web\.id/i.test(l));
                const cands = links.filter((l) => isVideoLink(l) || /\.(mp4|mkv|zip|rar|pdf|apk|mp3)(\?|$)/i.test(l) || /download|dlink|dl-worker|teraboxdl|cdn|file/i.test(l));
                entries = (cands.length ? cands : links).map((l) => ({ link: l, filename: null, size: null }));
            }
            const matched = teraboxMatchAlfian(share.files, entries);
            if (!matched) {
                const got = (entries[0] && (entries[0].filename || entries[0].link)) || 'unknown';
                const err = new Error('TERABOX_MISMATCH');
                err.expected = share.files.map((f) => f.server_filename).join(', ');
                err.got = got;
                err.details = [`alfian ne "${String(got).slice(0, 80)}" di, share mein "${err.expected.slice(0, 120)}" hai — ghalat file bhejne ki bajaye rok diya`];
                throw err;
            }
            const { buffer, contentType, filename } = await fetchBuffer(matched.link, { timeout: 90000 });
            const gotExt = teraboxFileExt(filename), wantExt = teraboxFileExt(matched.filename);
            if (gotExt && wantExt && gotExt !== wantExt) {
                const err = new Error('TERABOX_MISMATCH');
                err.expected = matched.filename;
                err.got = filename;
                err.details = [`download ne "${filename}" di, share mein "${matched.filename}" hai`];
                throw err;
            }
            const fname = matched.filename || filename || 'terabox-file';
            return { kind: /\.(mp4|mkv|webm|mov)(\?|$)/i.test(matched.link) || /\.(mp4|mkv|webm|mov)(\?|$)/i.test(fname) || /video/i.test(contentType) ? 'video' : 'document', buffer, filename: fname, mimetype: contentType.split(';')[0] || 'application/octet-stream', source: 'terabox-api' };
        } catch (e) {
            if (e.message === 'TERABOX_MISMATCH') throw e;
            errs.push('alfian: ' + e.message);
            if (attempt === 1) await new Promise((r) => setTimeout(r, 1500));
        }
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

module.exports = { detect, downloadMediaFire, downloadTerabox, downloadTeraboxDirect, teraboxSurl, teraboxNormalize, teraboxApiLink, teraboxApiEntries, teraboxGetShare, teraboxNamesMatch, teraboxMatchAlfian, downloadMovieBox, downloadUniversal, MAX_BYTES };
