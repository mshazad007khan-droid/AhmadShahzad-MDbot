// lib/media-dl.js
// API-FREE media downloader.
//   1) yt-dlp (local binary, auto-downloaded once from GitHub if missing)
//   2) @distube/ytdl-core / ytdl-core  (pure node, YouTube only)
// No third-party "converter" websites involved.
//
// Optional env:
//   YTDLP_PATH        full path of a yt-dlp binary you already have
//   YTDLP_COOKIES     path to cookies.txt (helps when YouTube shows "confirm you're not a bot")
//   YTDLP_EXTRA_ARGS  extra args, space separated

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { spawn, spawnSync } = require('child_process');
const { runMediaJob, mediaBusy, queueState } = require('./media-queue');
const janitor = require('./ram-janitor');
const dlCleanup = require('./download-cleanup');

const MEDIA_VERSION = 'Media v3 + Media Stable v1 + Download Fast v1';
const BIN_DIR = path.join(__dirname, 'bin');
const IS_WIN = process.platform === 'win32';
const BIN_NAME = IS_WIN ? 'yt-dlp.exe' : 'yt-dlp';
const MAX_BYTES = 64 * 1024 * 1024; // Media Stable v1: 100MB file RAM hadd paar kar deti thi
// AREA-4 FIX: bound any single download stage so a hung source fails fast
// instead of leaving the user waiting for minutes with no reply.
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label || 'TIMEOUT')), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ─────────────── [SPEED] timing logs (Fix4) ───────────────
// Har command ki stage timing sirf console par: search/card/download/
// client winner/merge/upload ms + bytes + cache hit. User ko kuch nahi jata.
function speedLog(cmd, fields) {
    try {
        const parts = Object.entries(fields || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
            .map(([k, v]) => `${k}=${v}`);
        console.log(`[SPEED] ${cmd} ${parts.join(' ')}`);
    } catch (_) {}
}
// Hedge defaults (Family3): 8/10s hedge stall mein bohat der thi — yt-dlp
// atka ho to user 8-10s khaali intezar karta tha. Ab audio 3s / video 3.5s /
// search 2s: hedge par SIRF Piped/API race shuru hota hai (SoundCloud/
// ytdl-core last-resort sequential hi rehte hain) aur winner aate hi loser
// AbortSignal se kill ho jata hai, is liye jaldi hedge bandwidth nahi khata.
const HEDGE_DEFAULTS = { audio: 2000, video: 2500, search: 1200 }; // Download Fast v1
const HEDGE_ENV = { audio: 'AUDIO_HEDGE_MS', video: 'VIDEO_HEDGE_MS', search: 'SEARCH_HEDGE_MS' };
function hedgeMs(kind) {
    const v = Number(process.env[HEDGE_ENV[kind]]);
    return v > 0 ? v : HEDGE_DEFAULTS[kind];
}
// Full video heights (Fix4): 480-after-360 hata diya (360 fail/TOO_BIG ho to
// 480 aur bari hogi — bekaar koshish). Lambi video (>35 min, drama/movie)
// seedha 240p se shuru: file aadhi, download+upload dono tez.
function fullVideoHeights(durationSec) {
    return Number(durationSec) > 35 * 60 ? [240, 144] : [360, 240, 144];
}

function ffmpegLocation() {
    try { return require('@ffmpeg-installer/ffmpeg').path; } catch (_) {}
    return 'ffmpeg';
}

// ─────────────── yt-dlp binary ───────────────
let ytdlpPromise = null;

function works(bin) {
    try {
        const r = spawnSync(bin, ['--version'], { timeout: 8000 });
        return r.status === 0;
    } catch (_) { return false; }
}

async function downloadYtDlp(dest) {
    let asset = 'yt-dlp_linux';
    if (IS_WIN) asset = 'yt-dlp.exe';
    else if (process.platform === 'darwin') asset = 'yt-dlp_macos';
    else if (process.arch === 'arm64') asset = 'yt-dlp_linux_aarch64';

    // v31: nightly build pehle (YouTube badalne par fix sab se pehle yahin aata hai); na mile to stable
    const urls = [
        `https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/${asset}`,
        `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`
    ];
    if (process.env.YTDLP_CHANNEL === 'stable') urls.reverse();
    let url = urls[0];
    console.log(`[MEDIA-DL] Downloading yt-dlp (${asset}) ...`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part';
    try {
        let res = null, lastE = null;
        for (const u of urls) {
            try { res = await axios.get(u, { responseType: 'stream', timeout: 90000, maxRedirects: 10 }); url = u; break; }
            catch (e) { lastE = e; console.warn('[MEDIA-DL] yt-dlp download fail:', u.split('/')[4], e.message); }
        }
        if (!res) throw lastE || new Error('yt-dlp download failed');
        await new Promise((resolve, reject) => {
            const w = fs.createWriteStream(tmp);
            res.data.pipe(w);
            w.on('finish', resolve);
            w.on('error', reject);
            res.data.on('error', reject);
        });
        fs.renameSync(tmp, dest);
    } catch (e) {
        // FIX: fail hone par .part file reh jati thi — tmp saaf karo
        try { fs.unlinkSync(tmp); } catch (_) {}
        throw e;
    }
    if (!IS_WIN) fs.chmodSync(dest, 0o755);
}

// Naye yt-dlp ko YouTube ke liye ek JavaScript runtime chahiye (warna formats nahi milte).
// Bot Node.js par chalta hai, isliye wahi runtime yt-dlp ko de dete hain.
let JS_RUNTIME_ARGS = [];
let EJS_STATUS = 'unknown'; // remote | bundled-or-unknown | unsupported
function ytDlpCacheDir() {
    const base = process.env.DATA_DIR || path.join(os.tmpdir(), 'ahmadshahzad-md');
    return path.join(base, 'yt-dlp-cache');
}
function nodeMajor() { return parseInt(String(process.versions.node || '0').split('.')[0], 10) || 0; }
function detectJsRuntime(bin) {
    try {
        const r = spawnSync(bin, ['--help'], { timeout: 8000, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
        const help = String(r.stdout || '') + String(r.stderr || '');
        if (/--js-runtimes/.test(help)) {
            JS_RUNTIME_ARGS = ['--js-runtimes', 'node:' + process.execPath];
            // EJS solver: --remote-components option maujood ho to hamesha lagao.
            // Pehle literal 'ejs:github' help mein dhoondte thay — help text
            // badalte hi solver khamoshi se band ho jata tha aur YouTube
            // "Requested format is not available" dene lagta tha.
            if (/--remote-components/.test(help) && process.env.YTDLP_NO_REMOTE_EJS !== '1') {
                JS_RUNTIME_ARGS.push('--remote-components', 'ejs:github');
                EJS_STATUS = 'remote (ejs:github)';
            } else EJS_STATUS = 'bundled-or-unknown';
            try { fs.mkdirSync(ytDlpCacheDir(), { recursive: true }); } catch (_) {}
            JS_RUNTIME_ARGS.push('--cache-dir', ytDlpCacheDir());
            return;
        }
        EJS_STATUS = 'unsupported (purana yt-dlp)';
    } catch (_) { EJS_STATUS = 'unknown'; }
    JS_RUNTIME_ARGS = [];
}

function ensureYtDlp() {
    if (ytdlpPromise) return ytdlpPromise;
    ytdlpPromise = (async () => {
        const candidates = [process.env.YTDLP_PATH, path.join(BIN_DIR, BIN_NAME), 'yt-dlp', 'yt-dlp_linux'].filter(Boolean);
        for (const c of candidates) if (works(c)) { detectJsRuntime(c); return c; }

        const dest = path.join(BIN_DIR, BIN_NAME);
        await downloadYtDlp(dest);
        if (works(dest)) { detectJsRuntime(dest); return dest; }
        throw new Error('YTDLP_UNAVAILABLE');
    })().catch(err => { ytdlpPromise = null; throw err; });
    return ytdlpPromise;
}

// ─────────────── YouTube cookies — canonical resolver ───────────────
// Railway variables mein cookies dali hon to bhi YouTube IP block karta tha,
// kyunke sirf kuch naam support thay aur galat naam / galat format par
// cookies khamoshi se ignore ho jati thin. Ab ek hi jagah (yahan) se:
//   • saare naam (neeche COOKIE_ENV_ALL — sab auto-detect, YTDLP_COOKIES bhi)
//   • har value auto-detect: file path / base64 / plain cookies.txt text
//   • volume locations: DATA_DIR / SESSION_DIR / RAILWAY_VOLUME_MOUNT_PATH / ./ / data/
//   • strict validation: Netscape header + youtube/google domain + kam se kam
//     1 auth cookie (SID/HSID/SSID/SAPISID/__Secure-1PSID/__Secure-3PSID)
// Cookie CONTENT kabhi log/reply/file/test mein nahi likhte — sirf source
// ka naam aur cookie lines ki tadad.
const AUTH_COOKIE_NAMES = ['SID', 'HSID', 'SSID', 'SAPISID', 'APISID', '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'];
// YTDLP_COOKIES bhi baaki sab ki tarah auto-detect hai (path / text / base64).
const COOKIE_ENV_PATH_ONLY = ['YTDLP_COOKIES'];
const COOKIE_ENV_AUTO = [
    'YTDLP_COOKIES_B64', 'COOKIES_B64', 'YT_COOKIES_B64', 'YOUTUBE_COOKIES_B64',
    'YTDLP_COOKIES_TEXT', 'COOKIES_TXT', 'YT_COOKIES_TEXT',
    'YT_COOKIES', 'COOKIES', 'YT_COOKIE', 'YOUTUBE_COOKIES',
    'COOKIES_FILE', 'YT_COOKIES_FILE'
];
const COOKIE_ENV_ALL = [...COOKIE_ENV_PATH_ONLY, ...COOKIE_ENV_AUTO];

let cookiesTmp = null;
let cookiesSource = null;
let cookiesCacheKey = null;
let cookiesCache = null;

// Base64 decode: whitespace/newline aur base64url (- _) dono chalain —
// online encoder se copy ki hui value aksar inhi ki wajah se reject hoti thi.
function decodeB64(s) {
    try {
        const clean = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
        if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) return '';
        return Buffer.from(clean, 'base64').toString('utf8');
    } catch (_) { return ''; }
}

function cookiesSourceName() { cookiesFile(); return cookiesSource; }
// Railway Raw Editor se copy karte hue value ke gird quotes lag jayen to
// bhi cookies chalni chahiyein, "missing" nahi kehna chahiye.
function stripQuotes(v) {
    const s = String(v || '').trim();
    return (s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'")))) ? s.slice(1, -1).trim() : s;
}
// Purana loose check — sirf ye batata hai ke text cookies jaisa lagta hai ya nahi.
function looksLikeCookies(s) { return /youtube\.com|google\.com|Netscape HTTP Cookie File/i.test(String(s || '')); }

// Netscape cookies.txt ko sakhti se check karo.
// count = non-comment cookie lines; auth = kam se kam 1 login cookie.
function validateCookiesText(text) {
    const s = String(text || '');
    const lines = s.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const hasHeader = /#\s*Netscape HTTP Cookie File/i.test(s);
    const hasDomain = /(^|[\s.])((www\.)?youtube\.com|google\.com)\b/i.test(s);
    const authNames = [];
    let expiredAuth = 0;
    let liveAuth = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const line of lines) {
        const fields = line.split(/\t+/).length >= 6 ? line.split(/\t+/) : line.split(/\s+/);
        const name = fields[5] || '';
        if (AUTH_COOKIE_NAMES.includes(name)) {
            if (!authNames.includes(name)) authNames.push(name);
            const exp = Number(fields[4]) || 0;
            if (exp > 0 && exp < nowSec) expiredAuth++;
            else liveAuth++;
        }
    }
    const hasAuth = authNames.length > 0;
    // Kuch exporters header nahi likhte — tab-format + youtube/google domain +
    // auth cookie ho to bhi valid mano (yt-dlp header ke baghair bhi parh leta hai).
    const tabFormat = lines.some(l => l.split('\t').length >= 7);
    if ((!hasHeader && !tabFormat) || !hasDomain) return { ok: false, count: lines.length, reason: 'INVALID_FORMAT' };
    if (!hasAuth) return { ok: false, count: lines.length, reason: 'NO_AUTH_COOKIE', authNames, expiredAuth };
    // Media v3: saari auth cookies expiry guzar chuki hon to ye cookies mar
    // chuki hain — inhen "lagi hui" kehna aur rotated copy ko env par
    // jeetne dena hi wo regression tha jis se .song chalte chalte ruk gaya.
    if (liveAuth === 0) return { ok: false, count: lines.length, reason: 'EXPIRED_AUTH_COOKIE', authNames, expiredAuth };
    return { ok: true, count: lines.length, reason: 'OK', authNames, expiredAuth };
}

function validateCookiesFile(file) {
    try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size <= 50) return { ok: false, count: 0, reason: 'INVALID_FORMAT' };
        return validateCookiesText(fs.readFileSync(file, 'utf8'));
    } catch (_) { return { ok: false, count: 0, reason: 'PATH_NOT_FOUND' }; }
}

// Ek line ki value file ka path lagti hai? (tab/newline wala text kabhi path nahi)
function looksLikePathValue(v) {
    const s = String(v || '').trim();
    if (!s || s.length > 512 || s.includes('\n') || s.includes('\t')) return false;
    return s.endsWith('.txt') || s.includes('/') || s.includes('\\');
}

function cookieFileLocations() {
    const locs = [];
    const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db');
    const sessionDir = process.env.SESSION_DIR;
    const vol = process.env.RAILWAY_VOLUME_MOUNT_PATH;
    if (dataDir) locs.push({ file: path.join(dataDir, 'cookies.txt'), label: 'DATA_DIR/cookies.txt' });
    if (sessionDir) locs.push({ file: path.join(sessionDir, 'cookies.txt'), label: 'SESSION_DIR/cookies.txt' });
    if (vol) locs.push({ file: path.join(vol, 'cookies.txt'), label: 'RAILWAY_VOLUME_MOUNT_PATH/cookies.txt' });
    locs.push({ file: path.join(__dirname, '..', 'cookies.txt'), label: './cookies.txt' });
    locs.push({ file: path.join(__dirname, '..', 'data', 'cookies.txt'), label: 'data/cookies.txt' });
    return locs;
}

// Saare sources check karo — pehli VALID cookies jeet-ti hai. Kuch valid na
// mile to pehli mili hui ghalti (uske source ke saath) wapas do, taake
// .dltest sahi wajah bata sake (galat naam? ghalat format? auth cookie nahi?).
function resolveCookies() {
    // Cache: env + candidate files badle hon to hi dobara resolve karo.
    let fp = '';
    for (const name of COOKIE_ENV_ALL) fp += name + '=' + (process.env[name] || '') + '\n';
    for (const loc of cookieFileLocations()) {
        try { const st = fs.statSync(loc.file); fp += loc.file + ':' + st.size + ':' + st.mtimeMs + '\n'; } catch (_) { fp += loc.file + ':-\n'; }
    }
    const key = crypto.createHash('sha256').update(fp).digest('hex');
    if (cookiesCache && cookiesCacheKey === key) return cookiesCache;

    let firstFailure = null;
    const fail = (source, count, reason) => {
        if (!firstFailure) firstFailure = { file: null, source, count, reason };
        return null;
    };
    const okFile = (file, source, count, v) => ({ file, source, count, reason: 'OK', authNames: (v && v.authNames) || [], expiredAuth: (v && v.expiredAuth) || 0 });
    const okText = (text, source) => {
        const v = validateCookiesText(text);
        if (!v.ok) return fail(source, v.count, v.reason);
        try {
            const f = path.join(os.tmpdir(), 'aman-yt-cookies.txt');
            fs.writeFileSync(f, text, { mode: 0o600 });
            cookiesTmp = f;
            return okFile(f, source, v.count, v);
        } catch (_) { return fail(source, v.count, 'INVALID_FORMAT'); }
    };

    // 1) YTDLP_COOKIES — pehle path-only tha: Railway mein cookies ka text ya
    // base64 daalne par sirf PATH_NOT_FOUND milta tha aur cookies khamoshi se
    // zaya ho jati thin. Ab baaki env vars jaisa auto-detect: maujood path ho
    // to file, warna plain cookies.txt text, warna base64. Jo value waqai
    // path lagti hai aur maujood nahi, us par ab bhi PATH_NOT_FOUND hi hai.
    // (Base64 mein '/' aa sakta hai, is liye path-check text/base64 ke BAAD.)
    const p = stripQuotes(process.env.YTDLP_COOKIES || '');
    if (p) {
        if (fs.existsSync(p)) {
            const v = validateCookiesFile(p);
            if (v.ok) { cookiesCache = okFile(p, 'YTDLP_COOKIES (path)', v.count, v); cookiesCacheKey = key; return cookiesCache; }
            fail('YTDLP_COOKIES (path)', v.count, v.reason);
        } else if (looksLikeCookies(p)) {
            const r = okText(p, 'YTDLP_COOKIES (text)');
            if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
        } else {
            let decoded = '';
            decoded = decodeB64(p);
            if (decoded && decoded !== p && looksLikeCookies(decoded)) {
                const r = okText(decoded, 'YTDLP_COOKIES (base64)');
                if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
            } else if (looksLikePathValue(p)) {
                fail('YTDLP_COOKIES (path)', 0, 'PATH_NOT_FOUND');
            } else {
                fail('YTDLP_COOKIES', 0, 'INVALID_FORMAT');
            }
        }
    }
    // 2) baaki env vars — auto-detect: path / plain text / base64
    for (const name of COOKIE_ENV_AUTO) {
        const raw0 = process.env[name];
        if (!raw0 || !String(raw0).trim()) continue;
        const raw = stripQuotes(String(raw0).replace(/\\n/g, '\n'));
        // Media v3: base64/text PEHLE check karo, path baad mein. Base64 mein
        // '/' aata hai, is liye chhoti base64 value path lag kar PATH_NOT_FOUND
        // par ruk jati thi aur cookies "missing" ho jati thin.
        if (looksLikeCookies(raw)) {
            const r = okText(raw, name + ' (text)');
            if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
            continue;
        }
        // Base64? (B64 wale mein seedha text bhi ho sakta hai — wo upar check ho gaya)
        let decoded = '';
        decoded = decodeB64(raw);
        if (decoded && decoded !== raw && looksLikeCookies(decoded)) {
            const r = okText(decoded, name + ' (base64)');
            if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
            continue;
        }
        if (looksLikePathValue(raw)) {
            if (fs.existsSync(raw)) {
                const v = validateCookiesFile(raw);
                if (v.ok) { cookiesCache = okFile(raw, name + ' (path)', v.count, v); cookiesCacheKey = key; return cookiesCache; }
                fail(name + ' (path)', v.count, v.reason);
            } else fail(name + ' (path)', 0, 'PATH_NOT_FOUND');
            continue;
        }
        fail(name, 0, 'INVALID_FORMAT');
    }
    // 3) file locations (volume / repo)
    for (const loc of cookieFileLocations()) {
        let st = null;
        try { st = fs.statSync(loc.file); } catch (_) {}
        if (!st || !st.isFile() || st.size <= 50) continue;
        const v = validateCookiesText(fs.readFileSync(loc.file, 'utf8'));
        if (v.ok) { cookiesCache = okFile(loc.file, loc.label, v.count, v); cookiesCacheKey = key; return cookiesCache; }
        fail(loc.label, v.count, v.reason);
    }

    cookiesCache = firstFailure || { file: null, source: null, count: 0, reason: 'MISSING' };
    cookiesCacheKey = key;
    return cookiesCache;
}


// ─────────────── Cookie rotation persistence (Media v2) ───────────────
// yt-dlp exit par cookie file dobara likhta hai (YouTube __Secure-*PSIDTS
// rotate karta hai). Pehle har process ko copy milti thi aur copy delete ho
// jati thi — rotated cookies zaya, aur env wali purani cookies hi har baar
// dobara istemal hoti thin, yahan tak ke wo mar jati thin. Ab: copy badli ho
// aur valid ho to DATA_DIR mein save kar lo; resolver wahi rotated file tab
// use karta hai jab uska source-hash maujooda env cookies se match kare
// (env mein nayi cookies dalte hi purani rotated khud ignore ho jati hai).
function rotatedCookiesPaths() {
    const base = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(os.tmpdir(), 'ahmadshahzad-md');
    return { file: path.join(base, 'yt-cookies-rotated.txt'), meta: path.join(base, 'yt-cookies-rotated.json') };
}
function cookieContentHash(text) { return crypto.createHash('sha256').update(String(text || '')).digest('hex'); }
function saveRotatedCookies(originalText, rotatedText) {
    try {
        if (!originalText || !rotatedText || originalText === rotatedText) return false;
        const v = validateCookiesText(rotatedText);
        if (!v.ok) return false;
        const { file, meta } = rotatedCookiesPaths();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Chain: original pehle se rotated file thi to source-hash wahi purana
        // (env wala) rakho, warna agli baar resolver env par wapis gir jayega.
        let sourceHash = cookieContentHash(originalText);
        try {
            const prevMeta = JSON.parse(fs.readFileSync(meta, 'utf8'));
            const prevText = fs.readFileSync(file, 'utf8');
            if (prevMeta && prevMeta.sourceHash && cookieContentHash(prevText) === sourceHash) sourceHash = prevMeta.sourceHash;
        } catch (_) {}
        fs.writeFileSync(file, rotatedText, { mode: 0o600 });
        fs.writeFileSync(meta, JSON.stringify({ sourceHash, at: Date.now() }), { mode: 0o600 });
        // Mongo State v1: rotated cookies MongoDB mein bhi — redeploy par
        // volume gaya to bhi taaza cookies wapas aa jayen. Value log nahi.
        try { require('./mongo-state').setValue('yt-cookies-rotated', { text: rotatedText, sourceHash, at: Date.now() }); } catch (_) {}
        cookiesCache = null; cookiesCacheKey = null; // agla resolve rotated uthaye
        console.log('[MEDIA-DL] cookies rotated — nayi cookies save kar li hain');
        return true;
    } catch (_) { return false; }
}
// Mongo State v1: boot sync ke baad Mongo mein pari rotated cookies
// local file par restore karo (sirf tab jab Mongo wali nayi ho).
try {
    const mongoState = require('./mongo-state');
    mongoState.registerKey('yt-cookies-rotated', null);
    mongoState.onSync(() => {
        try {
            const blob = mongoState.getValue('yt-cookies-rotated');
            if (!blob || !blob.text || !blob.sourceHash) return;
            const { file, meta } = rotatedCookiesPaths();
            let localAt = 0;
            try { localAt = Number(JSON.parse(fs.readFileSync(meta, 'utf8')).at) || 0; } catch (_) {}
            if (Number(blob.at) <= localAt) return;
            if (!validateCookiesText(blob.text).ok) return;
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, blob.text, { mode: 0o600 });
            fs.writeFileSync(meta, JSON.stringify({ sourceHash: blob.sourceHash, at: blob.at }), { mode: 0o600 });
            cookiesCache = null; cookiesCacheKey = null;
            console.log('[MEDIA-DL] rotated cookies MongoDB se restore ho gayin');
        } catch (_) {}
    });
} catch (_) {}
function rotatedCookiesFor(baseFile) {
    try {
        const { file, meta } = rotatedCookiesPaths();
        if (!baseFile || path.resolve(baseFile) === path.resolve(file)) return null;
        const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
        const baseText = fs.readFileSync(baseFile, 'utf8');
        if (!m || m.sourceHash !== cookieContentHash(baseText)) return null;
        const text = fs.readFileSync(file, 'utf8');
        const v = validateCookiesText(text);
        return v.ok ? { file, count: v.count, authNames: v.authNames, expiredAuth: v.expiredAuth } : null;
    } catch (_) { return null; }
}

// Purani signature: resolved path ya null. Source/count/reason ke liye cookiesStatus().
function cookiesFile() {
    const r = resolveCookies();
    cookiesSource = r.file ? r.source : null;
    return r.file || null;
}

// Base resolve ke upar rotated overlay: env cookies se bani rotated file
// maujood ho to wahi asal cookies hain (source label mein 'rotated' dikhta hai).
const _resolveCookiesBase = resolveCookies;
resolveCookies = function () {
    const r = _resolveCookiesBase();
    if (!r.file || r.rotated) return r;
    const rot = rotatedCookiesFor(r.file);
    if (!rot) return r;
    return { ...r, file: rot.file, source: r.source + ' (rotated)', count: rot.count, authNames: rot.authNames, expiredAuth: rot.expiredAuth, rotated: true };
};

// { found, source, count, reason } — source sirf naam/label, content kabhi nahi.
function cookiesStatus() {
    const r = resolveCookies();
    // Media v3: .dltest saaf bataye env variable hai ya nahi (sirf naam,
    // value kabhi nahi) aur rotated copy istemal hui ya ignore.
    const envNames = COOKIE_ENV_ALL.filter(n => String(process.env[n] || '').trim());
    let rotatedStatus = r.rotated ? 'used' : 'none';
    if (!r.rotated) {
        try { const rp = rotatedCookiesPaths(); if (fs.existsSync(rp.file) || fs.existsSync(rp.meta)) rotatedStatus = 'ignored'; } catch (_) {}
    }
    return { found: r.reason === 'OK', source: r.source || null, count: r.count || 0, reason: r.reason, authNames: r.authNames || [], expiredAuth: r.expiredAuth || 0, rotated: !!r.rotated, envPresent: envNames.length > 0, envNames, rotatedStatus };
}

// keep the binary fresh (YouTube changes often) — called at most once per 12h on failure
let lastUpdate = 0;
async function tryUpdateYtDlp() {
    if (Date.now() - lastUpdate < 3 * 3600 * 1000) return false;
    lastUpdate = Date.now();
    try {
        const bin = await ensureYtDlp();
        let r;
        try { r = await run(bin, ['--update-to', process.env.YTDLP_CHANNEL === 'stable' ? 'stable' : 'nightly'], 90000); }
        catch (_) { r = await run(bin, ['-U'], 90000); }
        const updated = /updated yt-dlp|updating to/i.test(String(r.out) + String(r.err));
        if (updated) console.log('[MEDIA-DL] yt-dlp updated');
        return updated;
    } catch (_) { return false; }
}

// Fail hone par yt-dlp update karke ek baar dobara try (YouTube aksar badalta rehta hai)
// AREA-4 FIX: timeout / network / too-big par update+retry bekaar hai — wo dobara
// utna hi time khata hai. Sirf extractor/bot-block jaisi ghalti par retry karo.
async function withUpdateRetry(fn) {
    try { return await fn(); }
    catch (e) {
        if (/ABORTED|TOO_BIG|YTDLP_UNAVAILABLE|TIMEOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|Requested format is not available|sign in to confirm|not a bot/i.test(e.message + JSON.stringify(e.details || []))) throw e; // no-formats/bot-block par update+retry sirf waqt zaya karta hai
        if (await tryUpdateYtDlp()) return await fn();
        throw e;
    }
}

// yt-dlp badi file par download chhod deta hai (exit 0, file nahi) — usay saaf error banao
async function runDl(bin, args, timeoutMs, signal) {
    const r = await run(bin, args, timeoutMs, signal);
    if (/larger than max-filesize/i.test(String(r.out) + String(r.err))) throw new Error('TOO_BIG');
    return r;
}

function run(bin, args, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) return reject(new Error('ABORTED'));
        // v32: har yt-dlp process ko cookies ki APNI copy do. yt-dlp exit par cookie file
        // dobara likhta hai — kai commands ek saath chalen to ek hi file par race hoti thi
        // (aadhi likhi file parh kar "invalid cookies" / random fail). Copy bahut chhoti hai.
        let ckCopy = null;
        let ckOriginalText = null;
        const ci = args.indexOf('--cookies');
        if (ci !== -1 && args[ci + 1]) {
            try {
                ckOriginalText = fs.readFileSync(args[ci + 1], 'utf8');
                ckCopy = path.join(os.tmpdir(), 'ytck-' + crypto.randomBytes(5).toString('hex') + '.txt');
                fs.copyFileSync(args[ci + 1], ckCopy);
                args = args.slice(); args[ci + 1] = ckCopy;
            } catch (_) { ckCopy = null; ckOriginalText = null; }
        }
        const cleanCk = () => {
            if (ckCopy) {
                // yt-dlp ne cookies rotate ki hon to save kar lo (Media v2) —
                // warna env wali purani cookies har baar dobara marti thin.
                try { saveRotatedCookies(ckOriginalText, fs.readFileSync(ckCopy, 'utf8')); } catch (_) {}
                try { fs.unlinkSync(ckCopy); } catch (_) {}
                ckCopy = null;
            }
        };
        const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        // Fix4: race loser ka yt-dlp/ffmpeg process asal mein maro — pehle
        // winner ke baad bhi loser poora download karta rehta tha (bandwidth).
        const onAbort = () => { try { p.kill('SIGKILL'); } catch (_) {} };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} cleanCk(); reject(new Error('TIMEOUT')); }, timeoutMs);
        p.stdout.on('data', d => { out += d; if (out.length > 200000) out = out.slice(-100000); });
        p.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
        p.on('error', e => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); cleanCk(); reject(e); });
        p.on('close', code => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            cleanCk();
            if (signal && signal.aborted) return reject(new Error('ABORTED'));
            if (code === 0) resolve({ out, err });
            else {
                // WARNING lines asal wajah batati hain (PO token / n-challenge /
                // solver) — pehle --no-warnings ki wajah se har client error
                // ek jaisa lagta tha. Warning + aakhri error dono rakho.
                const lines = err.trim().split('\n').map(x => x.trim()).filter(Boolean);
                const warns = lines.filter(x => /^WARNING:/i.test(x)).slice(-2);
                const last = lines[lines.length - 1] || '';
                const msg = [...warns, last].filter((x, i, a) => x && a.indexOf(x) === i).join(' | ');
                reject(Object.assign(new Error(`yt-dlp exit ${code}: ${msg}`), { stderr: err }));
            }
        });
    });
}

// baseArgs() se cookie source sirf tab log ho jab badle (har download par
// dobara nahi) — sirf env ka naam + cookie lines ki tadad, content kabhi nahi.
let lastCookiesLogKey = null;

// ─────────────── PO Token provider (bgutil, Media v2) ───────────────
// YouTube datacenter IP par cookies ke bawajood rokta hai: web/mweb clients
// ko GVS PO token chahiye, warna formats skip ho jate hain ("Requested format
// is not available"). bgutil provider (yt-dlp maintainer ka plugin + Node
// server, Dockerfile mein isi service ke andar bundle hai — alag paid
// service nahi) token bana kar deta hai. Server lazily yahin se spawn hota
// hai, sirf 127.0.0.1 par. POT_PROVIDER_URL env ho to bahar wala provider,
// POT_DISABLE=1 ho to band. Provider na mile to purani POT-free ladder chalti
// hai — download kabhi provider ki wajah se rukta nahi.
const POT_PORT = Number(process.env.POT_PORT) || 4416;
let potState = { status: 'unknown', url: null, version: null }; // unknown|ready|missing|disabled|failed
let potPromise = null;
let potChild = null;
function potServerMain() {
    const homes = [process.env.BGUTIL_SERVER_HOME, '/opt/bgutil-ytdlp-pot-provider/server',
        path.join(__dirname, '..', 'bgutil-ytdlp-pot-provider', 'server')].filter(Boolean);
    for (const h of homes) {
        const main = path.join(h, 'build', 'main.js');
        try { if (fs.existsSync(main)) return main; } catch (_) {}
    }
    return null;
}
async function potPing(url, timeoutMs = 1500) {
    try {
        const r = await axios.get(url.replace(/\/$/, '') + '/ping', { timeout: timeoutMs });
        return (r && r.data && (r.data.version || r.data.server_uptime !== undefined)) ? r.data : null;
    } catch (_) { return null; }
}
function ensurePotProvider() {
    if (potPromise) return potPromise;
    potPromise = (async () => {
        if (process.env.POT_DISABLE === '1') { potState = { status: 'disabled', url: null, version: null }; return potState; }
        const external = String(process.env.POT_PROVIDER_URL || '').trim();
        if (external) {
            const ping = await potPing(external);
            potState = ping ? { status: 'ready', url: external.replace(/\/$/, ''), version: ping.version || '?' }
                            : { status: 'failed', url: external, version: null };
            return potState;
        }
        const url = `http://127.0.0.1:${POT_PORT}`;
        let ping = await potPing(url, 800);
        if (ping) { potState = { status: 'ready', url, version: ping.version || '?' }; return potState; }
        const main = potServerMain();
        if (!main) { potState = { status: 'missing', url: null, version: null }; return potState; }
        try {
            potChild = spawn(process.execPath, ['--max-old-space-size=128', main, '--port', String(POT_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
            // Stable v1: bgutil RAM khata hai — 10 min istemal na ho to band, agli download par khud uth jayega
            const __potIdle = setTimeout(() => { try { if (potChild) potChild.kill(); } catch (_) {} }, 2 * 60 * 1000); // Media Stable v1: job ke baad jaldi band, RAM wapas
            if (__potIdle.unref) __potIdle.unref();
            potChild.stdout.on('data', () => {});
            potChild.stderr.on('data', d => console.warn('[MEDIA-DL] POT provider:', String(d).slice(0, 160)));
            potChild.on('exit', (code) => {
                console.warn('[MEDIA-DL] POT provider band ho gaya (code ' + code + ')');
                potChild = null; potPromise = null;
                if (potState.status === 'ready') potState = { status: 'failed', url: null, version: null };
            });
            if (potChild.unref) potChild.unref();
        } catch (e) {
            potState = { status: 'failed', url: null, version: null };
            console.warn('[MEDIA-DL] POT provider start fail:', e.message);
            return potState;
        }
        for (let i = 0; i < 12; i++) {
            await new Promise(r => setTimeout(r, 500));
            ping = await potPing(url, 800);
            if (ping) {
                potState = { status: 'ready', url, version: ping.version || '?' };
                console.log(`[MEDIA-DL] PO token provider ready (bgutil v${potState.version}, ${url})`);
                return potState;
            }
        }
        potState = { status: 'failed', url: null, version: null };
        console.warn('[MEDIA-DL] POT provider jawab nahi de raha — POT-free clients chalenge');
        return potState;
    })().catch(() => { potState = { status: 'failed', url: null, version: null }; return potState; });
    return potPromise;
}
function potStatus() { return { ...potState }; }
function potReady() { return potState.status === 'ready' && !!potState.url; }

function baseArgs() {
    const args = [
        '--no-playlist', '--no-progress', // --no-warnings NAHI: warnings asal wajah (PO token/solver) batati hain
        '--socket-timeout', '10', '--retries', '2', '--fragment-retries', '3', '--extractor-retries', '1', '--concurrent-fragments', '8', '--buffer-size', '64K', '--throttled-rate', '100K', '--no-mtime', '--no-write-thumbnail', '--no-write-info-json',
        '--max-filesize', String(MAX_BYTES),
        '--ffmpeg-location', ffmpegLocation(),
        ...JS_RUNTIME_ARGS
    ];
    const ck = cookiesFile();
    if (ck) {
        // yt-dlp exit par cookies file wapas likhta hai — parallel downloads
        // ek hi file share karein to file kharab/rotate ho sakti hai. Har
        // call ko apni copy do (chhoti file, tmp khud saaf hota rehta hai).
        let ckUse = ck;
        try {
            ckUse = path.join(os.tmpdir(), 'aman-yt-cookies-' + crypto.randomBytes(6).toString('hex') + '.txt');
            fs.copyFileSync(ck, ckUse);
            fs.chmodSync(ckUse, 0o600);
        } catch (_) { ckUse = ck; }
        args.push('--cookies', ckUse);
        const cs = cookiesStatus();
        const key = (cs.source || '') + '|' + cs.count;
        if (key !== lastCookiesLogKey) {
            lastCookiesLogKey = key;
            console.log(`[MEDIA-DL] cookies: ${cs.source}, ${cs.count} cookies`);
        }
    } else {
        lastCookiesLogKey = null;
    }
    if (potReady()) args.push('--extractor-args', `youtubepot-bgutilhttp:base_url=${potState.url}`);
    if (process.env.YTDLP_PROXY) args.push('--proxy', process.env.YTDLP_PROXY);   // datacenter IP block ho to residential/proxy
    if (process.env.YTDLP_EXTRA_ARGS) args.push(...process.env.YTDLP_EXTRA_ARGS.split(/\s+/).filter(Boolean));
    return args;
}

async function withTmpDir(fn) {
    const dir = path.join(os.tmpdir(), 'ahmad-dl-' + crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    try { return await fn(dir); }
    finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

function pickOutput(dir, exts) {
    const files = fs.readdirSync(dir)
        .filter(f => exts.some(e => f.toLowerCase().endsWith(e)))
        .map(f => ({ f, s: fs.statSync(path.join(dir, f)).size }))
        .sort((a, b) => b.s - a.s);
    return files[0] ? path.join(dir, files[0].f) : null;
}

// ─────────────── WhatsApp-playable mp4 ───────────────
// "This video is not available because something is wrong with the video file" ka matlab aksar ye hota hai ke
// file AV1/VP9 codec ya webm/mkv me hai. WhatsApp ko H.264 (yuv420p) + AAC mp4 chahiye.
// Ye function codec check karta hai: theek ho to sirf faststart remux, warna H.264/AAC me convert.
function parseProbe(txt) {
    const v = String(txt || '').match(/Stream #[^\n]*Video:\s*([a-z0-9_]+)[^\n]*/i);
    const a = String(txt || '').match(/Stream #[^\n]*Audio:\s*([a-z0-9_]+)/i);
    return {
        vcodec: v ? v[1].toLowerCase() : null,
        vline: v ? v[0].toLowerCase() : '',
        acodec: a ? a[1].toLowerCase() : null
    };
}
// Fix4: probe async — spawnSync poora bot (baaki commands/messages) rok deta tha.
function probeStreamsAsync(file) {
    return new Promise(resolve => {
        let txt = '';
        try {
            const p = spawn(ffmpegLocation(), ['-hide_banner', '-i', file], { stdio: ['ignore', 'pipe', 'pipe'] });
            const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} }, 10000);
            p.stdout.on('data', d => { txt += d; });
            p.stderr.on('data', d => { txt += d; });
            p.on('error', () => { clearTimeout(timer); resolve(parseProbe('')); });
            p.on('close', () => { clearTimeout(timer); resolve(parseProbe(txt)); });
        } catch (_) { resolve(parseProbe('')); }
    });
}

function isFaststartMp4(file) {
    try {
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(1024 * 1024);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const head = buf.slice(0, n).toString('latin1');
        const moov = head.indexOf('moov'), mdat = head.indexOf('mdat');
        return moov !== -1 && (mdat === -1 || moov < mdat);
    } catch (_) { return false; }
}

async function makeWhatsAppMp4(file, signal) {
    const _tm = Date.now();
    const dir = path.dirname(file);
    const out = path.join(dir, 'wa_' + crypto.randomBytes(3).toString('hex') + '.mp4');
    const info = await probeStreamsAsync(file);
    const h264ok = info.vcodec === 'h264' && /yuv420p/.test(info.vline) && !/yuv420p10|yuv444|yuv422/.test(info.vline);
    const aacok = !info.acodec || info.acodec === 'aac';
    // Fix4: pehle se H.264/AAC mp4 hai to faststart remux bhi skip — WhatsApp
    // moov-aakhir wali mp4 bhi chala leta hai, remux har video par seconds
    // khata tha (bari file par zyada). Sirf codec ghalat ho tab ffmpeg.
    if (h264ok && aacok && /\.mp4$/i.test(file)) {
        return file;
    }
    const common = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?'];
    let args;
    if (h264ok && aacok) {
        args = [...common, '-c', 'copy', '-movflags', '+faststart', out];
    } else {
        console.log(`[MEDIA-DL] converting ${info.vcodec}/${info.acodec} -> h264/aac for WhatsApp`);
        args = [...common,
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
            '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
            '-movflags', '+faststart', out];
    }
    try {
        await run(ffmpegLocation(), args, 5 * 60 * 1000, signal);
        if (fs.existsSync(out) && fs.statSync(out).size > 5000) return out;
    } catch (e) {
        console.warn('[MEDIA-DL] WhatsApp mp4 convert failed:', String(e.message).slice(0, 160));
    }
    return file; // convert na ho saka to original hi bhej do
}

// AREA-4 FIX: pehle 6 clients ek ke baad ek try hote the — har client poora
// download timeout (audio 90s / video 180s) kha sakta tha, yani fail hone par
// 9–18 minute sirf client ladder mein. Ab 4 clients (default, android,
// android_vr, tv — jo datacenter block par aksar kaam karte hain); plain
// 'android' client datacenter IP par sab se zyada kaam karta hai, is liye wo
// default ke foran baad hai.
// Datacenter IPs are often refused by the default YouTube client ("confirm you're not a bot").
// Other player clients frequently still work without cookies, so we try them one by one.
// v31: 'android' client ab aksar PO-token maangta hai (fail) — android_vr / tv / web_safari / mweb pehle; env YT_CLIENTS="a,b,c" se badal sakte ho
// Cookies ke saath sirf web-family clients cookies istemal karte hain —
// android clients cookies ignore karte hain, is liye cookies hon to
// web/mweb/web_safari pehle.
// PO token: Media v2 mein bgutil provider isi service ke andar bundle hai
// (Dockerfile) aur media-dl use lazily spawn karta hai — neeche POT section dekho.
// Media v2 ladder (yt-dlp 2026.12 defaults + PO Token Guide):
//  • default (null) = yt-dlp khud chunta hai: cookies hon to tv_downgraded+web,
//    na hon to tv_samsung+visionos.
//  • PO token provider ready ho to mweb pehle wale hisson mein (guide ki
//    sifarish: mweb + GVS PO token), phir POT-free clients.
//  • Provider na ho to mweb/web bilkul nahi (GVS token ke baghair unke
//    formats skip ho jate hain) — sirf POT-free: android_vr, web_embedded,
//    tv_samsung, visionos, tv, web_safari (HLS).
const YT_CLIENTS_POT = [null, 'mweb', 'android_vr', 'web_embedded', 'tv_samsung', 'visionos', 'web_safari', 'tv'];
const YT_CLIENTS_POT_COOKIES = [null, 'mweb', 'tv_samsung', 'visionos', 'android_vr', 'web_embedded', 'web_safari', 'tv'];
const YT_CLIENTS = [null, 'android_vr', 'web_embedded', 'tv_samsung', 'visionos', 'web_safari', 'tv'];
const YT_CLIENTS_COOKIES = [null, 'android_vr', 'web_embedded', 'tv_samsung', 'visionos', 'tv', 'web_safari'];
function clientLadder(opts = {}) {
    if (process.env.YT_CLIENTS) return [null, ...process.env.YT_CLIENTS.split(',').map(x => x.trim()).filter(Boolean)];
    const cookies = opts.cookies !== undefined ? !!opts.cookies : !!cookiesFile();
    const pot = opts.pot !== undefined ? !!opts.pot : potReady();
    return pot ? (cookies ? YT_CLIENTS_POT_COOKIES : YT_CLIENTS_POT)
               : (cookies ? YT_CLIENTS_COOKIES : YT_CLIENTS);
}

// Format selectors — ek hi jagah, download aur .dltest dono yahi use karte
// hain (pehle .dltest ka selector asli download se alag tha).
// Live .dltest (2026-12-14): cookies + search theek, lekin android_vr/tv par
// "Requested format is not available" — ye clients aksar sirf storyboard /
// SABR formats dete hain, ya audio par abr/height jaisi field hi nahi hoti.
// Is liye: (1) caps par <=? (field na ho to bhi format reject na ho),
// (2) chain ke aakhir mein ba / b / bv*+ba / worst[acodec!=none] jaisi
// ultimate fallbacks — koi bhi playable format ho to selector dead-end
// nahi hoga. Storyboard (acodec/vcodec dono none) jaan-boojh kar bahar hai:
// wo download ho bhi jaye to bekaar file hai, client fail hi sahi hai.
const AUDIO_FORMAT = 'ba[ext=m4a][abr<=?128]/ba[ext=opus][abr<=?128]/ba[ext=m4a][abr<=?160]/ba[ext=opus][abr<=?160]/ba[abr<=?160]/ba/b[ext=mp4]/b/bv*+ba/worst[acodec!=none]/worst[vcodec!=none]';
function videoFormat(maxHeight = 720) {
    const h = maxHeight;
    return maxHeight <= 480
        ? `b[vcodec^=avc1][height<=?${h}][ext=mp4]/bv*[vcodec^=avc1][height<=?${h}]+ba[ext=m4a]/b[height<=?${h}][ext=mp4]/bv*[height<=?${h}][ext=mp4]+ba[ext=m4a]/b[height<=?${h}]/bv*[height<=?${h}]+ba/bv*+ba/b/worst[vcodec!=none]`
        : `bv*[vcodec^=avc1][height<=?${h}]+ba[ext=m4a]/b[vcodec^=avc1][height<=?${h}][ext=mp4]/bv*[height<=?${h}][ext=mp4]+ba[ext=m4a]/b[height<=?${h}][ext=mp4]/b[height<=?${h}]/bv*[height<=?${h}]+ba/bv*+ba/b/worst[vcodec!=none]`;
}

function isYoutubeUrl(u) { return /(?:youtube\.com|youtu\.be|music\.youtube\.com)/i.test(String(u || '')); }

// budgetMs: poori ladder ka overall budget. fn(extraArgs, remainingMs) ko
// bacha hua waqt milta hai taake har client apna timeout usi mein bandhe —
// pehle har client poora 90/180s kha sakta tha (fail = kai minute).
async function tryClients(url, fn, budgetMs = 0, signal) {
    const list = isYoutubeUrl(url) ? clientLadder() : [null];
    const deadline = budgetMs ? Date.now() + budgetMs : 0;
    const errors = [];
    for (const c of list) {
        if (signal && signal.aborted) throw new Error('ABORTED');
        const remain = deadline ? deadline - Date.now() : 0;
        if (deadline && remain < 8000) { errors.push('client ladder budget khatam'); break; }
        try {
            const r = await fn(c ? ['--extractor-args', `youtube:player_client=${c}`] : [], remain, signal);
            if (r && typeof r === 'object') r._client = c || 'default';
            return r;
        } catch (e) {
            errors.push(`${c || 'default'}: ${String(e.message).slice(0, 600)}`);
            console.warn(`[MEDIA-DL] client ${c || 'default'} failed:`, String(e.message).slice(0, 160));
            // "Requested format is not available" (storyboard/SABR-only jawab)
            // par break NAHI karte — ye usi client ka masla hai, agla client
            // playable formats de sakta hai. Ye error foran aata hai, is liye
            // ladder par waqt bhi zaya nahi hota.
            // Client badalne se ye theek nahi hote: timeout / size / network /
            // private-ya-removed video par agla client bhi utna hi time khayega.
            if (/ABORTED|TIMEOUT|TOO_BIG|larger than max-filesize|YTDLP_UNAVAILABLE|private video|video unavailable|has been removed|members-only/i.test(e.message)) break;
        }
    }
    const err = new Error(errors[errors.length - 1] || 'yt-dlp failed');
    err.details = errors;
    throw err;
}

// ─────────────── yt-dlp: audio / video ───────────────
async function ytdlpAudio(url, signal) {
    const bin = await ensureYtDlp();
    await ensurePotProvider();
    return tryClients(url, (extra, remain, sig) => withTmpDir(async dir => {
        // AREA-4 FIX: pehle `-x --audio-format mp3 --audio-quality 0` poora audio
        // download karke ffmpeg se dobara mp3 mein encode karta tha (slow + CPU).
        // Ab seedha best audio stream (m4a/opus) download hota hai — WhatsApp
        // audio ke tor par m4a/opus bhej sakta hai (song.js ka mimeMap ye cover karta hai).
        await runDl(bin, [
            ...baseArgs(), ...extra,
            '-f', AUDIO_FORMAT,
            '-o', path.join(dir, 'audio.%(ext)s'),
            url
        ], remain ? Math.min(75000, remain) : 75000, sig);
        const file = pickOutput(dir, ['.mp3', '.m4a', '.opus', '.ogg', '.webm', '.aac', '.mp4', '.mkv']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        return { buffer: fs.readFileSync(file), ext: path.extname(file).slice(1) };
    }), 90000, signal);
}

async function ytdlpVideo(url, maxHeight = 720, signal) {
    const bin = await ensureYtDlp();
    await ensurePotProvider();
    return tryClients(url, (extra, remain, sig) => withTmpDir(async dir => {
        // Chhoti video (<=480p) par progressive mp4 pehle: ek hi stream, merge
        // nahi, is liye status/couple/romantic videos boht tez aati hain.
        // 720p par merged H.264 quality pehle (jaisa pehle tha).
        const fmt = videoFormat(maxHeight);
        await runDl(bin, [
            ...baseArgs(), ...extra,
            '-f', fmt,
            '--merge-output-format', 'mp4',
            '-o', path.join(dir, 'video.%(ext)s'),
            url
        ], remain ? Math.min(150000, remain) : 150000, sig);
        let file = pickOutput(dir, ['.mp4', '.mkv', '.webm', '.mov']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        file = await makeWhatsAppMp4(file, sig);
        return { buffer: fs.readFileSync(file), ext: 'mp4' };
    }), 180000, signal);
}

// ─────────────── ytdl-core fallback (YouTube only) ───────────────
function loadYtdlCore() {
    for (const name of ['@distube/ytdl-core', 'ytdl-core']) {
        try { return require(name); } catch (_) {}
    }
    return null;
}

async function ytdlCoreAudio(url) {
    const ytdl = loadYtdlCore();
    if (!ytdl) throw new Error('YTDL_CORE_MISSING');
    const ffmpeg = require('fluent-ffmpeg');
    ffmpeg.setFfmpegPath(ffmpegLocation());

    return withTmpDir(async dir => {
        const out = path.join(dir, 'audio.mp3');
        // AREA-4 FIX: ytdl-core/ffmpeg ke paas pehle koi timeout nahi tha — hang
        // hone par command kabhi khatam nahi hoti thi. 90s cap.
        await withTimeout(new Promise((resolve, reject) => {
            const stream = ytdl(url, { filter: 'audioonly', quality: 'highestaudio', highWaterMark: 1 << 25 });
            stream.on('error', reject);
            ffmpeg(stream)
                .audioBitrate(192)
                .format('mp3')
                .on('error', reject)
                .on('end', resolve)
                .save(out);
        }), 90000, 'TIMEOUT');
        const buffer = fs.readFileSync(out);
        if (buffer.length < 5000) throw new Error('TOO_SMALL');
        return { buffer, ext: 'mp3' };
    });
}


async function ytdlCoreVideo(url) {
    const ytdl = loadYtdlCore();
    if (!ytdl) throw new Error('YTDL_CORE_MISSING');
    return withTmpDir(async dir => {
        const out = path.join(dir, 'video.mp4');
        // AREA-4 FIX: ytdl-core video download bhi bina timeout ke hang ho sakta tha. 120s cap.
        await withTimeout(new Promise((resolve, reject) => {
            // itag 22 (720p) / 18 (360p) = audio+video ek hi mp4 mein (H.264 + AAC)
            const stream = ytdl(url, { quality: '22/18', filter: f => f.hasVideo && f.hasAudio && f.container === 'mp4', highWaterMark: 1 << 25 });
            const w = fs.createWriteStream(out);
            stream.on('error', reject);
            w.on('error', reject);
            w.on('finish', resolve);
            stream.pipe(w);
        }), 120000, 'TIMEOUT');
        const file = await makeWhatsAppMp4(out);
        const buffer = fs.readFileSync(file);
        if (buffer.length < 5000) throw new Error('TOO_SMALL');
        return { buffer, ext: 'mp4' };
    });
}


// ─────────────── LAST RESORT: public download APIs / Piped (jab YouTube server IP block kare) ───────────────
// YouTube datacenter IP block kar de to yt-dlp/ytdl-core dono fail hote hain. Tab ye alag servers se
// direct mp4 link maangta hai aur file khud download karta hai. (Cookies lagana sab se pakka hal hai.)
function ytId(u) {
    const m = String(u || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
}
function findUrlDeep(o, depth = 0) {
    if (!o || depth > 5) return null;
    if (typeof o === 'string') return /^https?:\/\/\S+/i.test(o) && /(googlevideo|\.mp4|download|dl\.|cdn|stream|file)/i.test(o) ? o : null;
    if (Array.isArray(o)) { for (const x of o) { const r = findUrlDeep(x, depth + 1); if (r) return r; } return null; }
    if (typeof o === 'object') {
        for (const k of ['download_url', 'downloadUrl', 'dl', 'url', 'link', 'mp4', 'video', 'result', 'data', 'download']) {
            if (k in o) { const r = findUrlDeep(o[k], depth + 1); if (r) return r; }
        }
        for (const k of Object.keys(o)) { const r = findUrlDeep(o[k], depth + 1); if (r) return r; }
    }
    return null;
}
async function fetchToFile(link, dest, maxBytes, signal) {
    const res = await axios.get(link, { responseType: 'stream', timeout: 45000, maxRedirects: 8, signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    let got = 0;
    await new Promise((resolve, reject) => {
        const w = fs.createWriteStream(dest);
        // FIX: TOO_BIG par sirf res.data destroy hoti thi, write stream nahi — dono destroy karo
        res.data.on('data', c => { got += c.length; if (got > maxBytes) { res.data.destroy(new Error('TOO_BIG')); w.destroy(); } });
        res.data.pipe(w);
        w.on('finish', resolve); w.on('error', reject); res.data.on('error', reject);
    });
    // FIX: await ke baad dobara check — destroy race mein got phir bhi barh sakta hai
    if (got > maxBytes) throw new Error('TOO_BIG');
    if (got < 20000) throw new Error('TOO_SMALL');
}
// Providers ko ek ke baad ek nahi, PARALLEL chalao: jo pehle link de aur
// download ho jaye wahi jeet-ta hai. Pehle har dead provider 25s khata tha,
// is liye fallback akela minute-minute le jata tha. downloadFn(link, name)
// file download karke result deta hai; fail ho to agla link try hota hai.
async function raceProviders(tries, budgetMs, downloadFn, signal) {
    const t0 = Date.now();
    const errors = [];
    const pending = new Map();
    for (const t of tries) {
        const p = (async () => {
            const link = await t.get(signal);
            if (!link) throw new Error('no link');
            return { name: t.name, link };
        })();
        p.catch(() => {});
        pending.set(t.name, p);
    }
    while (pending.size) {
        if (budgetMs && Date.now() - t0 > budgetMs) { errors.push('time budget khatam'); break; }
        const waitMs = budgetMs ? Math.max(1000, budgetMs - (Date.now() - t0)) : 30000;
        let settled;
        try {
            settled = await Promise.race([
                ...[...pending.entries()].map(([name, p]) => p.then(v => ({ name, v }), e => ({ name, e }))),
                new Promise(r => setTimeout(() => r({ timeout: true }), waitMs))
            ]);
        } catch (_) { break; }
        if (settled.timeout) { errors.push('time budget khatam'); break; }
        pending.delete(settled.name);
        if (settled.e) { errors.push(`${settled.name}: ${String(settled.e.message).slice(0, 80)}`); continue; }
        try {
            return await downloadFn(settled.v.link, settled.v.name, signal);
        } catch (e) { errors.push(`${settled.name}: ${String(e.message).slice(0, 80)}`); }
    }
    const err = new Error('API_FALLBACK_FAILED'); err.details = errors; throw err;
}

// Piped stream caps (Family3): audio <=128k, video height cap ke andar
// progressive mp4. Pehle audio sab se bada bitrate (aksar 160k+) aur video
// 720p uncapped aata tha — file bari, download+upload dono slow.
function pipedKbps(v) { const b = Number(v && v.bitrate) || 0; return b > 1000 ? b / 1000 : b; }
function pickPipedAudio(streams) {
    const list = (streams || []).filter(v => v && v.url);
    if (!list.length) return null;
    const capped = list.filter(v => pipedKbps(v) <= 128).sort((a, b) => pipedKbps(b) - pipedKbps(a));
    if (capped.length) return capped[0];
    return list.sort((a, b) => pipedKbps(a) - pipedKbps(b))[0]; // cap ke andar kuch na ho to sab se halki
}
function pickPipedVideo(streams, maxHeight = 720) {
    const cap = Math.max(144, Number(maxHeight) || 720);
    const list = (streams || []).filter(v => v && v.url && !v.videoOnly && /mp4/i.test(v.mimeType || v.format || ''));
    const capped = list.filter(v => (v.height || 0) > 0 && v.height <= cap).sort((a, b) => b.height - a.height);
    return capped[0] || null; // cap se oopar wali nahi — yt-dlp/doosra provider maujood hai
}
async function apiFallbackVideo(url, maxBytes = MAX_BYTES, budgetMs = 0, signal, maxHeight = 720) {
    const t0 = Date.now();
    const id = ytId(url);
    const enc = encodeURIComponent(url);
    const tries = [];
    if (id) {
        // 2026-12-14 live check: pipedapi.kavin.rocks (521) aur
        // pipedapi.adminforge.de (410 Gone) dead hain — sirf private.coffee
        // zinda hai (200 + streams). Dead hosts race mein waqt khate thay.
        for (const host of ['https://api.piped.private.coffee']) {
            tries.push({ name: 'piped ' + host.replace('https://', ''), get: async (sig) => {
                const r = await axios.get(`${host}/streams/${id}`, { timeout: 10000, signal: sig });
                const pick = pickPipedVideo(r.data.videoStreams || [], maxHeight);
                return pick && pick.url;
            } });
        }
    }
    // 2026-12-14 live check (test video par): backend1.tioo.eu.org zinda hai
    // lekin {"status":true} bina mp4 link ke deta hai — findUrlDeep fallback
    // rakha hai taake shape badle to bhi link mil jaye. Baaki purane providers
    // dead mile (eliteprotech/yupra/izumiiiii: Vercel deployment gone;
    // okatsu: upstream fail; siputzx: route 404; vreden/princetechn/
    // giftedtech: connection fail; ryzendesu: token redirect 401) — hata
    // diye, warna har fallback mein dead providers ka intezar hota tha.
    for (const t of [
        { name: 'backend1.tioo.eu.org', get: async (sig) => { const d = (await axios.get(`https://backend1.tioo.eu.org/YouTube?url=${enc}`, { timeout: 8000, signal: sig })).data; return (d && d.status && d.mp4) || findUrlDeep(d); } }
    ]) tries.push(t);
    for (const base of [
        ...String(process.env.YT_API_URLS || '').split(',').map(x => x.trim()).filter(Boolean).map(x => x.replace('{url}', enc))   // apni API: YT_API_URLS="https://x/api?url={url},..."
    ]) tries.push({ name: base.split('/')[2], get: async (sig) => findUrlDeep((await axios.get(base, { timeout: 8000, signal: sig })).data) });
    try {   // ruhend-scraper (package me pehle se hai)
        const rs = require('ruhend-scraper');
        if (rs && rs.ytmp4) tries.push({ name: 'ruhend-scraper', get: async () => findUrlDeep(await rs.ytmp4(url)) });
    } catch (_) {}

    return raceProviders(tries, budgetMs || 60000, (link, name, sig) => withTmpDir(async dir => {
        const raw = path.join(dir, 'api.mp4');
        await fetchToFile(link, raw, maxBytes, sig);
        const file = await makeWhatsAppMp4(raw, sig);
        return { buffer: fs.readFileSync(file), ext: 'mp4', source: name };
    }), signal);
}

// ─────────────── public API ───────────────
async function soundcloudAudio(query, signal) {
    const bin = await ensureYtDlp();
    return withTmpDir(async dir => {
        await runDl(bin, [
            ...baseArgs(),
            '-f', 'bestaudio/best',
            '-x', '--audio-format', 'mp3', '--audio-quality', '0',
            '-o', path.join(dir, 'audio.%(ext)s'),
            `scsearch1:${query}`
        ], 90000, signal);
        const file = pickOutput(dir, ['.mp3', '.m4a', '.opus', '.ogg', '.webm']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        return { buffer: fs.readFileSync(file), ext: path.extname(file).slice(1), source: 'soundcloud' };
    });
}

async function apiFallbackAudio(url, maxBytes = MAX_BYTES, budgetMs = 60000, signal) {
    const t0 = Date.now();
    const id = ytId(url);
    const enc = encodeURIComponent(url);
    const tries = [];
    if (id) {
        // Sirf zinda Piped host (2026-12-14 live check — baaki dead, video wala note dekho)
        for (const host of ['https://api.piped.private.coffee']) {
            tries.push({ name: 'piped ' + host.replace('https://', ''), get: async (sig) => {
                const r = await axios.get(`${host}/streams/${id}`, { timeout: 10000, signal: sig });
                const pick = pickPipedAudio(r.data.audioStreams || []);
                return pick && pick.url;
            } });
        }
    }
    // backend1 zinda lekin aksar bina link ke jawab deta hai — findUrlDeep fallback.
    // Baaki purane providers dead mile (2026-12-14) — hata diye.
    tries.push({ name: 'backend1.tioo.eu.org', get: async (sig) => { const d = (await axios.get(`https://backend1.tioo.eu.org/YouTube?url=${enc}`, { timeout: 8000, signal: sig })).data; return (d && d.status && (d.mp3 || d.audio || d.mp4)) || findUrlDeep(d); } });

    // Providers parallel race — dead provider ab poora fallback nahi rokta.
    return raceProviders(tries, budgetMs || 60000, (link, name, sig) => withTmpDir(async dir => {
        const raw = path.join(dir, 'api.audio');
        await fetchToFile(link, raw, maxBytes, sig);
        return { buffer: fs.readFileSync(raw), ext: 'mp3', source: name };
    }), signal);
}

// ─────────────── yt-dlp search (yt-search fail ho to) ───────────────
// yt-search (scraping) YouTube block hone par aksar fail ho jata hai — tab
// .song/.video seedha "search timeout" de kar ruk jate the. yt-dlp ka apna
// search (ytsearch1:) alag raasta hai aur aksar tab bhi chalta hai jab
// scraping band ho. Fail ho to null — caller phir purana error dikhaye.
function mapSearchEntry(e, query) {
    const dur = Number(e.duration || 0) || 0;
    const mm = Math.floor(dur / 60), ss = String(Math.floor(dur % 60)).padStart(2, '0');
    return {
        videoId: e.id,
        url: e.webpage_url || ('https://www.youtube.com/watch?v=' + e.id),
        title: e.title || String(query),
        thumbnail: e.thumbnail || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null),
        timestamp: dur ? `${mm}:${ss}` : 'Unknown',
        seconds: dur,
        views: Number(e.view_count || 0) || 0,
        author: { name: e.uploader || e.channel || 'Unknown' }
    };
}

// v32: ek se zyada natije (default 8). Pehle ytsearch1 se sirf 1 video milti thi —
// .romantic/.couple/.sad jaise commands duration filter lagate hain, aur wo ek video
// filter mein fail ho to "video nahi mili" aa jata tha. Ab pool bada hota hai.
async function searchViaYtDlpMany(query, n = 8) { return runMediaJob('search', () => searchViaYtDlpManyJob(query, n)); }
async function searchViaYtDlpManyJob(query, n = 8) {
    const bin = await ensureYtDlp();
    await ensurePotProvider();
    const q = `ytsearch${Math.max(1, Math.min(15, n))}:` + String(query || '').trim();
    const attempts = [
        [...baseArgs(), '--flat-playlist', '--dump-single-json', '--no-playlist', '--no-warnings', q],
        [...baseArgs(), '--extractor-args', 'youtube:player_client=android_vr', '--flat-playlist', '--dump-single-json', '--no-playlist', '--no-warnings', q]
    ];
    for (const args of attempts) {
        try {
            const r = await run(bin, args, 20000);
            const j = JSON.parse(String(r.out || '').trim());
            const list = ((j && j.entries) || []).filter(e => e && e.id).map(e => mapSearchEntry(e, query));
            if (list.length) return list;
            return [];
        } catch (_) { /* agla attempt */ }
    }
    return [];
}

async function searchViaYtDlp(query) {
    // FIX: pehle ye search BINA cookies / BINA JS-runtime chalti thi — IP block
    // hone par yt-search ki tarah ye bhi fail ho jati thi. Ab baseArgs (cookies +
    // JS runtime) ke saath chalti hai, aur fail ho to android_vr se ek aur koshish.
    const list = await searchViaYtDlpMany(query, 1);
    return list[0] || null;
}

// Pehla non-khaali jawab jeete. primary pehle shuru hota hai; agar wo delayMs mein
// na aaye (slow / hang) to secondary BHI shuru ho jata hai — ek ke fail hone ka intezar
// nahi. Dono khaali / fail hon to []. (Fast hone par secondary kabhi chalta hi nahi.)
function firstNonEmpty(primary, secondary, delayMs) {
    const norm = (r) => Array.isArray(r) ? r : (r ? [r] : []);
    return new Promise(resolve => {
        let done = false, pending = 0, startedSecond = false, timer = null;
        const finish = (v) => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve(v); } };
        const start = (fn) => {
            pending++;
            Promise.resolve().then(fn).then(r => { const a = norm(r); if (a.length) finish(a); }).catch(() => {}).then(() => {
                pending--;
                if (done) return;
                if (!startedSecond) startSecond();
                else if (pending === 0) finish([]);
            });
        };
        const startSecond = () => { if (startedSecond || done) return; startedSecond = true; start(secondary); };
        start(primary);
        timer = setTimeout(startSecond, delayMs);
    });
}

// Search cache (10 min) — wahi query dobara aaye to search dobara nahi.
const searchCache = new Map();
function cachedSearchResults(key) {
    const hit = searchCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.videos;
    return null;
}
function cacheSearchResults(key, videos) {
    searchCache.set(key, { at: Date.now(), videos });
    if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value);
}

// Ek hi jagah se YouTube search. _deps sirf tests ke liye hai. Cookies hon to
// yt-dlp search pehle, na hon to yt-search pehle; jo pehle ho wo slow ho
// (3.5s+) to doosra raasta bhi saath shuru (hedged) — pehle sequential order
// mein ek fail path 15-60s zaya karta tha. Results 10 min cache hote hain.
async function searchYouTube(query, _deps) {
    const deps = _deps || {};
    const ytSearch = deps.ytSearch || require('yt-search');
    const viaYtDlp = deps.viaYtDlp || ((q) => searchViaYtDlpMany(q, 8));
    const _ts = Date.now();
    const key = String(query || '').trim().toLowerCase();
    const useCache = !deps.ytSearch && !deps.viaYtDlp;
    if (useCache) { const hit = cachedSearchResults(key); if (hit) return hit; }
    const viaYts = async () => {
        try {
            const r = await withTimeout(ytSearch(String(query)), 15000, 'SEARCH_TIMEOUT');
            return (r && r.videos && r.videos.length) ? r.videos : [];
        } catch (_) { return []; }
    };
    const viaDlp = () => viaYtDlp(query);
    const videos = cookiesFile() ? await firstNonEmpty(viaDlp, viaYts, hedgeMs('search')) : await firstNonEmpty(viaYts, viaDlp, hedgeMs('search'));
    if (videos.length && useCache) cacheSearchResults(key, videos);
    return videos;
}

// YouTube bot-block (403 / sign-in / cookies / rate-limit) — is par ytdl-core
// bhi wahi ghalti karega (uske paas cookies nahi hotin), is liye use skip karo.
// downloadAudio / downloadVideo / downloadFullVideoFile — teeno yahi check use karte hain.
const BOT_BLOCK_RE = /sign in to confirm|not a bot|login required|cookies|HTTP Error 4(03|29)|Status code: 4(03|29)|rate-limit|too many requests/i;
function isBotBlockError(e) {
    return BOT_BLOCK_RE.test(String((e && e.message) || '') + ' ' + JSON.stringify((e && e.details) || []));
}
function isNoFormatsError(e) {
    return /Requested format is not available/i.test(String((e && e.message) || '') + ' ' + JSON.stringify((e && e.details) || []));
}
// Hedged race: primary foran shuru; hedgeMs mein na aaye to fallbacks bhi
// saath shuru — jo pehle kamyab ho wahi jeete. Pehle sab sequential tha:
// YouTube block ho to .song minutes baad aata tha.
function raceHedged(primaryFn, fallbackFns, hedgeMs, lastResortFns) {
    // Fix4: har entrant ko AbortSignal milta hai — winner aate hi losers ke
    // yt-dlp/ffmpeg process kill ho jate hain (bandwidth/CPU bachta hai).
    // lastResortFns (SoundCloud/ytdl-core) race mein NAHI chalte: primary+API
    // dono fail hon tab ek-ek karke sequential chalte hain (fallback rakha
    // hai, sirf demote kiya hai — pehle ye parallel race mein primary ko
    // slow karte the).
    return new Promise((resolve, reject) => {
        const errors = [];
        const controllers = [];
        let done = false, pending = 0, fallbacksStarted = false, lastResortStarted = false, timer = null;
        const finishErr = () => { const e = new Error('LOCAL_DOWNLOAD_FAILED'); e.details = errors; reject(e); };
        const win = (name, r) => {
            done = true;
            if (timer) clearTimeout(timer);
            for (const c of controllers) { try { c.abort(); } catch (_) {} }
            if (r && typeof r === 'object') r._winner = name;
            resolve(r);
        };
        const start = (name, fn, after) => {
            pending++;
            const ctl = new AbortController();
            controllers.push(ctl);
            Promise.resolve().then(() => fn(ctl.signal)).then(r => {
                if (!done && r && r.buffer) win(name, r);
                else if (!done) errors.push(name + ': khaali result');
            }).catch(e => { if (!done) errors.push(...((e && e.details) || [name + ': ' + ((e && e.message) || e)])); })
            .then(() => {
                pending--;
                if (done) return;
                if (after) after();
                else if (!fallbacksStarted) startFallbacks();
                else if (pending === 0) startLastResort();
            });
        };
        const startFallbacks = () => {
            if (fallbacksStarted || done) return;
            fallbacksStarted = true;
            if (!fallbackFns.length) { if (pending === 0) startLastResort(); return; }
            for (const [name, fn] of fallbackFns) start(name, fn);
        };
        const startLastResort = () => {
            if (lastResortStarted || done) return;
            lastResortStarted = true;
            const list = (lastResortFns || []).slice();
            if (!list.length) { finishErr(); return; }
            const next = () => {
                if (done) return;
                const item = list.shift();
                if (!item) { finishErr(); return; }
                start(item[0], item[1], next);
            };
            next();
        };
        start('yt-dlp', primaryFn);
        if (fallbackFns.length) timer = setTimeout(startFallbacks, Math.max(0, hedgeMs));
    });
}
// ─────────────── DISK CACHE (Family3): repeat song/video = sirf upload ───────────────
// RAM cache restart par khatam ho jata tha. Ab DATA_DIR/media-cache mein file
// + index.json (key -> ext, normalized query -> video meta). Wahi gaana/video
// dobara mange par search BHI skip (query index) aur download bhi — sirf
// WhatsApp upload ka waqt lagta hai. Cap: kul MEDIA_CACHE_MAX_MB (default
// 300MB, LRU purani pehle bahar), audio <=25MB, video <=64MB, TTL 7 din.
// MEDIA_CACHE=0 se band. Movie/drama (full file) is cache mein nahi aati.
const MEDIA_CACHE_TTL = 7 * 24 * 3600 * 1000;
function mediaCacheDir() {
    const base = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(os.tmpdir(), 'ahmadshahzad-md');
    return path.join(base, 'media-cache');
}
function normalizeQuery(q) {
    return String(q || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
function mediaCacheKey(kind, url, height) {
    const id = ytId(url);
    const ident = id || crypto.createHash('sha256').update(String(url || '')).digest('hex').slice(0, 24);
    return kind === 'video' ? `video:${height || 720}:${ident}` : `audio:${ident}`;
}
function mediaCacheIndexPath() { return path.join(mediaCacheDir(), 'index.json'); }
// Download Fast v1: index memory mein cache (mtime check) — har cache
// lookup par poori index.json parse karna faltu dair thi.
let _idxCache = null, _idxMtime = 0;
function readMediaIndex() {
    try {
        const mt = fs.statSync(mediaCacheIndexPath()).mtimeMs;
        if (_idxCache && mt === _idxMtime) return _idxCache;
        const j = JSON.parse(fs.readFileSync(mediaCacheIndexPath(), 'utf8'));
        _idxCache = { entries: j.entries || {}, queries: j.queries || {} };
        _idxMtime = mt;
        return _idxCache;
    } catch (_) { return _idxCache || { entries: {}, queries: {} }; }
}
function writeMediaIndex(idx) {
    try {
        fs.mkdirSync(mediaCacheDir(), { recursive: true });
        const tmp = mediaCacheIndexPath() + '.tmp-' + crypto.randomBytes(4).toString('hex');
        fs.writeFileSync(tmp, JSON.stringify(idx));
        fs.renameSync(tmp, mediaCacheIndexPath());
        _idxCache = idx;
        try { _idxMtime = fs.statSync(mediaCacheIndexPath()).mtimeMs; } catch (_) {}
    } catch (_) {}
}
function mediaCacheFile(key) { return path.join(mediaCacheDir(), crypto.createHash('sha256').update(key).digest('hex') + '.bin'); }
function diskCacheGet(key) {
    if (process.env.MEDIA_CACHE === '0' || !key) return null;
    try {
        const idx = readMediaIndex();
        const e = idx.entries[key];
        if (!e || Date.now() - (e.at || 0) > MEDIA_CACHE_TTL) return null;
        const file = mediaCacheFile(key);
        const size = fs.statSync(file).size;
        if (size < 5000) return null;
        try { const now = new Date(); fs.utimesSync(file, now, now); } catch (_) {} // LRU touch
        // Download Fast v1: file path do, buffer sirf maangne par bane —
        // cache hit par poori file RAM mein load karna hi dair + RAM tha.
        // WhatsApp send {url: file} se stream karta hai.
        const hit = { file, size, ext: e.ext || 'mp4', cached: 'disk' };
        let _buf = null;
        Object.defineProperty(hit, 'buffer', { enumerable: true, get() { if (!_buf) _buf = fs.readFileSync(file); return _buf; } });
        return hit;
    } catch (_) { return null; }
}
function diskCacheSet(key, res) {
    if (process.env.MEDIA_CACHE === '0' || !key || !res || (!res.file && !res.buffer)) return;
    const cap = key.startsWith('audio:') ? 25 * 1024 * 1024 : 64 * 1024 * 1024;
    const resSize = res.size || (res.buffer && res.buffer.length) || 0;
    if (resSize < 5000 || resSize > cap) return;
    try {
        fs.mkdirSync(mediaCacheDir(), { recursive: true });
        const file = mediaCacheFile(key);
        if (!(res.file && path.resolve(res.file) === path.resolve(file))) {
            const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
            if (res.file) fs.copyFileSync(res.file, tmp); else fs.writeFileSync(tmp, res.buffer);
            fs.renameSync(tmp, file);
        }
        const idx = readMediaIndex();
        idx.entries[key] = { ext: res.ext || 'mp4', at: Date.now(), size: resSize };
        // Kul cap: purani (mtime) pehle bahar
        const maxBytes = Math.max(50, Number(process.env.MEDIA_CACHE_MAX_MB) || 300) * 1024 * 1024;
        let total = Object.values(idx.entries).reduce((n, e) => n + (e.size || 0), 0);
        if (total > maxBytes) {
            const byAge = Object.keys(idx.entries).map(k => {
                let mt = idx.entries[k].at || 0;
                try { mt = fs.statSync(mediaCacheFile(k)).mtimeMs; } catch (_) {}
                return { k, mt };
            }).sort((a, b) => a.mt - b.mt);
            for (const { k } of byAge) {
                if (total <= maxBytes || k === key) continue;
                total -= idx.entries[k].size || 0;
                delete idx.entries[k];
                try { fs.unlinkSync(mediaCacheFile(k)); } catch (_) {}
            }
            for (const qk of Object.keys(idx.queries)) if (!idx.entries[idx.queries[qk].key]) delete idx.queries[qk];
        }
        writeMediaIndex(idx);
    } catch (_) {}
}
// Query se seedha cache (search se PEHLE): hit ho to { buffer, ext, video }.
function mediaCacheLookupQuery(kind, query, height) {
    if (process.env.MEDIA_CACHE === '0') return null;
    const nq = normalizeQuery(query);
    if (!nq) return null;
    try {
        const idx = readMediaIndex();
        const q = idx.queries[`${kind}:${kind === 'video' ? (height || 720) + ':' : ''}${nq}`];
        if (!q || !q.video) return null;
        const hit = diskCacheGet(q.key);
        return hit ? { ...hit, video: q.video } : null;
    } catch (_) { return null; }
}
// Download ke baad query -> video+file yaad rakho (agli baar search skip).
function mediaCacheRememberQuery(kind, query, video, res, height) {
    if (process.env.MEDIA_CACHE === '0' || !video || !video.url || !res || (!res.file && !res.buffer)) return;
    const nq = normalizeQuery(query);
    if (!nq) return;
    const key = mediaCacheKey(kind, video.url, height);
    diskCacheSet(key, res);
    try {
        const idx = readMediaIndex();
        if (!idx.entries[key]) return;
        idx.queries[`${kind}:${kind === 'video' ? (height || 720) + ':' : ''}${nq}`] = {
            key, at: Date.now(),
            video: { title: video.title, url: video.url, videoId: video.videoId || ytId(video.url), thumbnail: video.thumbnail || video.image || null, timestamp: video.timestamp, seconds: video.seconds, author: video.author }
        };
        writeMediaIndex(idx);
    } catch (_) {}
}

async function downloadAudioUncached(url, opts = {}) { return runMediaJob('audio', () => downloadAudioJob(url, opts)); }
async function downloadAudioJob(url, opts = {}) {
    // .song FAST: yt-dlp foran shuru; 4s mein na aaye to Piped/API +
    // SoundCloud bhi saath race karte hain — YouTube block ho tab bhi gaana
    // seconds mein aata hai, minutes mein nahi. ytdl-core sirf tab jab
    // ghalti bot-block/no-formats NA ho (warna wahi ghalti, 90s zaya).
    const fallbacks = [
        ['api', async (signal) => { const r = await apiFallbackAudio(url, MAX_BYTES, 30000, signal); console.log('[MEDIA-DL] audio via fallback:', r.source); return r; }]
    ];
    // Fix4: SoundCloud/ytdl-core sequential last resort (race se bahar).
    const lastResort = [];
    if (opts.fallbackQuery) lastResort.push(['soundcloud', (signal) => soundcloudAudio(opts.fallbackQuery, signal)]);
    lastResort.push(['ytdl-core', async () => withTimeout(ytdlCoreAudio(url), 20000, 'TIMEOUT')]);
    return raceHedged((signal) => withUpdateRetry(() => ytdlpAudio(url, signal)), fallbacks, hedgeMs('audio'), lastResort);
}

// v32: audio cache + same-time dedupe. Group mein wahi gaana kai log mangte hain —
// pehle har bar dobara download hota tha. Ab 10 min tak (max 12 gaane / 80 MB) RAM mein
// rehta hai aur agar wahi gaana abhi download ho raha ho to sab usi ka intezar karte hain.
const AUDIO_CACHE_TTL = 10 * 60 * 1000;
const AUDIO_CACHE_MAX = 4;
const AUDIO_CACHE_BYTES = 16 * 1024 * 1024; // Fast v3: 24->16MB (disk cache asal hai)
const audioCache = new Map();      // videoId -> { at, res }
const audioInflight = new Map();   // videoId -> Promise
function audioCacheTrim() {
    let total = 0;
    for (const [k, v] of audioCache) { if (Date.now() - v.at > AUDIO_CACHE_TTL) audioCache.delete(k); else total += (v.res.size || (v.res.buffer && v.res.buffer.length) || 0); }
    while (audioCache.size > AUDIO_CACHE_MAX || total > AUDIO_CACHE_BYTES) {
        const k = audioCache.keys().next().value;
        if (k === undefined) break;
        const _e = audioCache.get(k); total -= (_e.res.size || (_e.res.buffer && _e.res.buffer.length) || 0);
        audioCache.delete(k);
    }
}
async function downloadAudio(url, opts = {}) {
    const _t0 = Date.now();
    const id = ytId(url);
    // Download Fast v1: is user ke download ke 10 min baad sirf is gaane ki
    // RAM cache saaf (disk cache rehta hai). Download kabhi rukta nahi.
    const scheduleClean = () => { if (id) dlCleanup.scheduleDownloadCleanup(opts.userKey || 'audio', () => { audioCache.delete(id); }); };
    if (!id) return downloadAudioUncached(url, opts);
    const hit = audioCache.get(id);
    if (hit && Date.now() - hit.at < AUDIO_CACHE_TTL) { scheduleClean(); speedLog('audio-cache', { ms: Date.now() - _t0, cache: 'ram' }); return { ...hit.res, cached: 'ram' }; }
    const disk = diskCacheGet(mediaCacheKey('audio', url));
    if (disk) { scheduleClean(); speedLog('audio-cache', { ms: Date.now() - _t0, cache: 'disk', bytes: disk.size }); return { ...disk }; }
    if (audioInflight.has(id)) return audioInflight.get(id).then(r => ({ ...r }));
    const p = downloadAudioUncached(url, opts).then(res => {
        if (res && res.buffer && res.buffer.length <= 25 * 1024 * 1024) { audioCache.set(id, { at: Date.now(), res }); audioCacheTrim(); }
        diskCacheSet(mediaCacheKey('audio', url), res);
        return res;
    }).finally(() => { audioInflight.delete(id); });
    audioInflight.set(id, p);
    return p.then(r => { scheduleClean(); speedLog('audio-download', { ms: Date.now() - _t0, cache: 'miss' }); return { ...r, cached: r.cached || 'miss' }; });
}

async function downloadVideoInner(url, maxHeight) { return runMediaJob('video', () => downloadVideoJob(url, maxHeight)); }
async function downloadVideoJob(url, maxHeight) {
    const capH = Math.min(maxHeight || 480, 480); // Media Stable v1 cap
    // Video FAST: yt-dlp ladder foran shuru; 6s mein na aaye to API/Piped
    // fallback bhi saath race karta hai (cookies hon ya na hon). Pehle
    // sequential order mein blocked YouTube poora budget kha jata tha.
    const tryYtDlp = async (signal) => {
        const ladder = [capH, 480, 360, 240].filter((h, i, a) => h <= capH && a.indexOf(h) === i);
        let last;
        for (const h of ladder) {
            try { return await withUpdateRetry(() => ytdlpVideo(url, h, signal)); }
            catch (e) {
                last = e;
                console.warn(`[MEDIA-DL] yt-dlp video ${h}p failed:`, e.message);
                if (!/TOO_BIG/.test(e.message + JSON.stringify(e.details || []))) break;
            }
        }
        throw last || new Error('yt-dlp failed');
    };
    const fallbacks = [];
    const lastResort = [];
    if (isYoutubeUrl(url)) {
        fallbacks.push(['api', async (signal) => { const r = await apiFallbackVideo(url, MAX_BYTES, 30000, signal, capH); console.log('[MEDIA-DL] video via API:', r.source); return r; }]);
        // Fix4: ytdl-core sequential last resort (race se bahar).
        lastResort.push(['ytdl-core', async () => withTimeout(ytdlCoreVideo(url), 30000, 'TIMEOUT')]);
    }
    return raceHedged(tryYtDlp, fallbacks, hedgeMs('video'), lastResort);
}

// ─────────────── download cache (30 min, RAM cap) ───────────────
// Wahi gana/video dobara mange par dobara download nahi — foran cache se.
// Sirf buffer results; lambi movie/drama file cache nahi hoti.
const dlCache = new Map();
let dlCacheBytes = 0;
const DL_CACHE_MAX_BYTES = 32 * 1024 * 1024; // Fast v3: 48->32MB (disk cache asal hai, RAM cache sirf garam copy)
function dlCacheGet(key) {
    const hit = dlCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > 30 * 60 * 1000) { dlCacheBytes -= hit.result.buffer.length; dlCache.delete(key); return null; }
    dlCache.delete(key); dlCache.set(key, hit); // LRU refresh
    return hit.result;
}
function dlCacheSet(key, result) {
    if (!result || result.file || !result.buffer || result.buffer.length > 32 * 1024 * 1024) return; // disk hit RAM mein nahi
    const old = dlCache.get(key);
    if (old) dlCacheBytes -= old.result.buffer.length;
    dlCache.set(key, { at: Date.now(), result });
    dlCacheBytes += result.buffer.length;
    while (dlCacheBytes > DL_CACHE_MAX_BYTES && dlCache.size > 1) {
        const k = dlCache.keys().next().value;
        dlCacheBytes -= dlCache.get(k).result.buffer.length;
        dlCache.delete(k);
    }
}
const videoInflight = new Map();
async function downloadVideo(url, maxHeight, opts = {}) {
    const _t0 = Date.now();
    const key = mediaCacheKey('video', url, maxHeight || 720);
    const scheduleClean = () => dlCleanup.scheduleDownloadCleanup(opts.userKey || 'video', () => {
        const e = dlCache.get(key);
        if (e) { dlCacheBytes -= (e.result.size || (e.result.buffer && e.result.buffer.length) || 0); dlCache.delete(key); }
    });
    const hit = dlCacheGet(key);
    if (hit) { scheduleClean(); speedLog('video-cache', { ms: Date.now() - _t0, cache: 'ram' }); return { ...hit, cached: 'ram' }; }
    const disk = diskCacheGet(key);
    if (disk) { scheduleClean(); speedLog('video-cache', { ms: Date.now() - _t0, cache: 'disk', bytes: disk.size }); return { ...disk }; }
    if (videoInflight.has(key)) return videoInflight.get(key).then(r => ({ ...r }));
    const p = downloadVideoInner(url, maxHeight).then(r => {
        dlCacheSet(key, r);
        diskCacheSet(key, r);
        return r;
    }).finally(() => { videoInflight.delete(key); });
    videoInflight.set(key, p);
    return p.then(r => { scheduleClean(); speedLog('video-download', { ms: Date.now() - _t0, cache: 'miss' }); return { ...r, cached: r.cached || 'miss' }; });
}

// Fail ki wajah ko chat ke liye asaan hint mein badalta hai.
// lang: user ki .botlanguage ('ur' default — purani Roman Urdu hint, lafz-ba-lafz).
// Na diya jaye to 'ur' (purane callers ka behaviour badalta nahi).
const EXPLAIN_STR = {
    too_big: {
        ur: 'Video bohat bari hai (WhatsApp limit).',
        en: 'Video is too big (WhatsApp limit).',
        ar: 'الفيديو كبير جدًا (حد واتساب).'
    },
    ytdlp_missing: {
        ur: 'yt-dlp server par install nahi hua (shayad GitHub khul nahi raha). .dltest chalao.',
        en: 'yt-dlp is not installed on the server (GitHub may be unreachable). Run .dltest.',
        ar: 'لم يتم تثبيت yt-dlp على الخادم (ربما تعذّر الوصول إلى GitHub). شغّل .dltest.'
    },
    // Aam user ko env/cookies dalne ko kabhi nahi kehna — wo owner ka kaam
    // hai, detail sirf hidden .dltestowner mein milti hai.
    ip_block: {
        ur: 'YouTube ne server ka IP block kiya hai. Owner ko batao.',
        en: 'YouTube has blocked the server IP. Tell the owner.',
        ar: 'حجب يوتيوب عنوان IP الخاص بالخادم. أخبر المالك.'
    },
    ip_block_loaded: {
        ur: 'YouTube ne abhi roka hai — cookies purani lag rahi hain ya IP block hai. Owner ko batao.',
        en: 'YouTube has blocked this for now — the cookies look old or the IP is blocked. Tell the owner.',
        ar: 'حجب يوتيوب هذا الآن — تبدو ملفات تعريف الارتباط قديمة أو أن عنوان IP محجوب. أخبر المالك.'
    },
    cookies_old: {
        ur: 'Cookies purani lag rahi hain, owner ko batao.',
        en: 'The cookies look old — tell the owner.',
        ar: 'تبدو ملفات تعريف الارتباط قديمة — أخبر المالك.'
    },
    no_formats: {
        ur: 'YouTube abhi video nahi de raha. Thodi der baad try karo.',
        en: 'YouTube is not giving this video right now. Try again later.',
        ar: 'يوتيوب لا يعيد أي صيغ قابلة للتشغيل (Storyboard/SABR فقط) — حجب IP/ملفات تعريف الارتباط.'
    },
    cookie_reason: {
        ur: '\n⚠️ Cookies ka masla — wajah: ',
        en: '\n⚠️ Cookie problem — reason: ',
        ar: '\n⚠️ مشكلة في ملفات تعريف الارتباط — السبب: '
    },
    js_runtime: {
        ur: 'Server ka Node purana hai — Node 22 par redeploy karo, phir chalega.',
        en: 'Server Node is too old — redeploy on Node 22 and it will work.',
        ar: 'إصدار yt-dlp قديم أو لم يتم العثور على بيئة JS. أعد نشر البوت (سيتم تحديث yt-dlp).'
    },
    private_video: {
        ur: 'Video private/removed/region-blocked hai.',
        en: 'Video is private/removed/region-blocked.',
        ar: 'الفيديو خاص/محذوف/محجوب في منطقتك.'
    },
    ffmpeg: {
        ur: 'ffmpeg missing hai. .dltest chalao.',
        en: 'ffmpeg is missing. Run .dltest.',
        ar: 'ffmpeg مفقود. شغّل .dltest.'
    },
    no_output: {
        ur: 'Download se file nahi bani (link ya format support nahi). .dltest chalao.',
        en: 'The download produced no file (link or format not supported). Run .dltest.',
        ar: 'لم ينتج التنزيل أي ملف (الرابط أو الصيغة غير مدعومة). شغّل .dltest.'
    },
    yt_block: {
        ur: 'YouTube se video nahi mili (YouTube ne block kiya ya library purani hai). .dltest chalao.',
        en: 'Video not found on YouTube (YouTube blocked it or the library is old). Run .dltest.',
        ar: 'لم يتم العثور على الفيديو على يوتيوب (حجبه يوتيوب أو المكتبة قديمة). شغّل .dltest.'
    },
    network: {
        ur: 'Server se internet/site nahi khul rahi (network ya timeout). .dltest chalao.',
        en: 'The server cannot reach the internet/site (network or timeout). Run .dltest.',
        ar: 'لا يستطيع الخادم الوصول إلى الإنترنت/الموقع (شبكة أو مهلة). شغّل .dltest.'
    },
    reason: { ur: 'Wajah:', en: 'Reason:', ar: 'السبب:' },
    dltest: { ur: '\n.dltest chalao.', en: '\nRun .dltest.', ar: '\nشغّل .dltest.' }
};
function explainErrorInner(e, lang) {
    const L = (lang === 'en' || lang === 'ar') ? lang : 'ur';
    const ex = (k) => (EXPLAIN_STR[k] && EXPLAIN_STR[k][L]) || EXPLAIN_STR[k].ur;
    const why = String((e && e.message) || '') + ' ' + JSON.stringify((e && e.details) || []);
    // Asli wajah wali line chuno — aakhri detail aksar dead API provider ki
    // "no link" hoti thi, jo user ko ghalat wajah dikhati thi. yt-dlp client
    // error / format / bot-block wali line pehle rakho.
    const detailList = (e && Array.isArray(e.details)) ? e.details.map(d => String(d)) : [];
    const informative = detailList.find(d => /Requested format is not available|Sign in to confirm|not a bot|HTTP Error|yt-dlp exit/i.test(d))
        || detailList.find(d => !/: no link$|API_FALLBACK|skipped \(YouTube bot-block/i.test(d))
        || detailList[detailList.length - 1] || (e && e.message) || '';
    // User ko raw yt-dlp warning/provider tail NAHI bhejna (bohat lamba
    // message jata tha) — poori detail sirf server log mein.
    if (informative) console.warn('[MEDIA-DL] error detail:', String(informative).slice(0, 500));
    const tail = '';

    if (/MEDIA_QUEUE_FULL|MEDIA_RAM_HIGH/.test(why)) return '⏳ Abhi bohat si videos chal rahi hain, thodi dair baad try karo.';
    if (/TOO_BIG|larger than max-filesize/i.test(why)) return ex('too_big');
    if (/YTDLP_UNAVAILABLE/i.test(why)) return ex('ytdlp_missing') + tail;
    // Formats hi nahi mile (storyboard/SABR-only) — cookies lagi hon to
    // "cookies lagao" kehna ghalat hai (.dltest ne 23 cookies confirm ki thin).
    if (/Requested format is not available/i.test(why)) {
        const cs = cookiesStatus();
        return ex('no_formats') + tail;
    }
    if (/sign in to confirm|not a bot|login required|cookies|HTTP Error 4(03|29)|rate-limit|too many requests|requested content is not available/i.test(why)) {
        // BUG FIX: cs.found sirf tab true hai jab cookies bilkul valid hon.
        // Cookies env mein hon lekin auth expiry guzri ho / auth cookie na ho
        // / format kharab ho to found=false ho jata tha aur user ko
        // "cookies missing" wali wajah milti thi, halanke .dltest cookies
        // dikha raha tha. Ab: cookies maujood hon (env/source/count) to
        // wajah kabhi "missing" nahi — purani cookies ka shak batao.
        // Asli reason code sirf owner ki .dltestowner report mein.
        const cs = cookiesStatus();
        if (cs.found) return ex('ip_block_loaded') + tail;
        if (cs.envPresent || cs.source || cs.count > 0) return ex('cookies_old') + tail;
        return ex('ip_block') + tail;
    }
    if (/n challenge|nsig|js runtime|javascript runtime|ejs|Signature solving/i.test(why)) return ex('js_runtime') + tail;
    if (/Private video|members-only|Video unavailable|has been removed|not available in your country/i.test(why)) return ex('private_video') + tail;
    if (/ffmpeg|ffprobe/i.test(why)) return ex('ffmpeg') + tail;
    if (/NO_OUTPUT_FILE/i.test(why)) return ex('no_output') + tail;
    if (/YTDL_CORE_MISSING|Status code: 4(10|29)|Could not extract functions/i.test(why)) return ex('yt_block') + tail;
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|getaddrinfo|Temporary failure in name resolution|Name or service not known|timed out|TIMEOUT/i.test(why)) return ex('network') + tail;
    return (tail ? ex('reason') + tail : '') + ex('dltest');
}

// User-facing error hamesha SHORT: max 2 lines / 220 chars. Raw detail log mein.
function explainError(e, lang) {
    const msg = String(explainErrorInner(e, lang) || '').trim();
    const lines = msg.split('\n').filter(Boolean).slice(0, 2).join('\n');
    return lines.length > 220 ? lines.slice(0, 217).trimEnd() + '...' : lines;
}

// .dltest error ki class — taake report sirf raw error na de, wajah bhi bataye.
// cookiesFound: cookies lagi hui hon aur phir bhi sign-in/bot-block aaye to
// matlab cookies purani/rotate ho gayi hain ya IP sakht block hai.
function classifyDiagError(msg, cookiesFound) {
    const why = String(msg || '');
    if (/YTDLP_UNAVAILABLE|yt-dlp.*(not found|no such file)|spawn .*ENOENT/i.test(why)) return 'ytdlp';
    if (/cookies are no longer valid|cookies.*(expired|invalid)|login required|sign in to confirm|not a bot|confirm you.?re not a bot/i.test(why))
        return cookiesFound ? 'cookies_or_ip' : 'ip_block_no_cookies';
    if (/HTTP Error 4(03|29)|Status code: 4(03|29)|rate-limit|too many requests|requested content is not available/i.test(why))
        return cookiesFound ? 'cookies_or_ip' : 'ip_block_no_cookies';
    if (/n challenge|nsig|js runtime|javascript runtime|ejs|Signature solving|no supported JavaScript runtime/i.test(why)) return 'js_runtime';
    if (/Private video|members-only|Video unavailable|has been removed|not available in your country/i.test(why)) return 'private_video';
    if (/ffmpeg|ffprobe/i.test(why)) return 'ffmpeg';
    if (/n challenge|nsig|Signature solving|EJS|remote-components/i.test(why) && /fail|unable|error|not available/i.test(why)) return 'js_runtime';
    if (/Requested format is not available/i.test(why)) return 'no_formats';
    if (/NO_OUTPUT_FILE/i.test(why)) return 'format';
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|getaddrinfo|Temporary failure in name resolution|Name or service not known/i.test(why)) return 'network';
    if (/TIMEOUT|timed out/i.test(why)) return 'timeout';
    return 'unknown';
}

const DIAG_VERDICT = {
    ok: '🏁 Natija: sab theek hai — song/video commands chalne chahiyein.',
    cookies_missing: '🏁 Natija: cookies ka masla hai — cookies lagi hi nahi. Browser se fresh cookies.txt export karke YTDLP_COOKIES_B64 mein daalo.',
    cookies_bad: '🏁 Natija: cookies ka masla hai — format/auth cookie theek nahi. Nayi cookies.txt export karke dobara lagao.',
    cookies_or_ip: '🏁 Natija: cookies lagi hain phir bhi YouTube rok raha hai — cookies purani/rotate ho gayi hain ya server IP sakht block hai. Fake account se fresh cookies export karo aur export ke baad wo browser session istemal na karo.',
    ip_block_no_cookies: '🏁 Natija: IP block lagta hai aur cookies bhi nahi lagi — cookies lagana zaroori hai (YTDLP_COOKIES_B64).',
    ytdlp: '🏁 Natija: yt-dlp ka masla hai — server par yt-dlp nahi mila/install nahi hua. Redeploy karo.',
    js_runtime: '🏁 Natija: Node purana hai — Node 22 par redeploy karo, phir song/video chalenge.',
    network: '🏁 Natija: network ka masla hai — server se YouTube/internet nahi khul raha.',
    timeout: '🏁 Natija: YouTube jawab hi nahi de raha (timeout) — IP block ya network slow hai. Thodi dair baad dobara .dltest chalao.',
    private_video: '🏁 Natija: test video private/removed/region-blocked hai — doosra link de kar .dltest chalao.',
    format: '🏁 Natija: format ka masla hai — download se file nahi bani. Doosra link try karo.',
    no_formats: '🏁 Natija: YouTube playable formats hi nahi de raha (sirf storyboard/SABR) — ye selector ka masla nahi, IP/cookies par rok hai. Fake account se fresh cookies export karo aur export ke baad wo browser session istemal na karo; phir bhi ho to server IP sakht block hai.',
    ffmpeg: '🏁 Natija: ffmpeg ka masla hai — redeploy karo.',
    search_fail: '🏁 Natija: search fail ho rahi hai — cookies/IP block ki wajah se .song/.drama ko video mil hi nahi rahi hogi.',
    unknown: '🏁 Natija: wajah pakki nahi — oopar wali error line screenshot bhej do.'
};

// .dltest: yt-dlp / ffmpeg / JS runtime / cookies ki haalat + search test +
// asli YouTube info test (download kiye bina). HAMESHA report wapas karta hai
// (throw nahi karta) aur kul waqt bandha hua hai (~45s max) — pehle
// ensureYtDlp() install par minutes latak sakta tha, sirf default client test
// hota tha (doosra client chal raha ho to bhi "fail" dikhta tha), search test
// tha hi nahi, aur natija (verdict) bhi nahi milta tha.
// _deps sirf tests ke liye hai (network bina logic check ho sake).
async function diagnose(url, _deps) {
    const deps = _deps || {};
    const t0 = Date.now();
    const out = ['🔧 ' + MEDIA_VERSION];
    const secs = (t) => ((Date.now() - t) / 1000).toFixed(1) + 's';
    const cs = (() => { try { return (deps.cookiesStatus || cookiesStatus)(); } catch (_) { return { found: false, source: null, count: 0, reason: 'MISSING' }; } })();
    let bin = null;
    let ytClass = null;   // YouTube test fail ki class
    let searchOk = null;  // null = test nahi hua
    try {
        // 1) yt-dlp binary (install latke to 15s mein jawab — report rukti nahi)
        const tBin = Date.now();
        try {
            bin = await withTimeout((deps.ensureYtDlp || ensureYtDlp)(), 15000, 'YTDLP_TIMEOUT');
            out.push('✅ yt-dlp: ' + bin + ' (' + secs(tBin) + ')');
        } catch (e) {
            ytClass = /YTDLP_TIMEOUT/.test(e.message) ? 'timeout' : 'ytdlp';
            out.push('❌ yt-dlp nahi mila/install nahi hua (' + secs(tBin) + '): ' + String(e.message).slice(0, 120));
        }
        if (bin) {
            try {
                const v = await withTimeout((deps.run || run)(bin, ['--version'], 5000), 6000, 'TIMEOUT');
                out.push('   version: ' + String(v.out || v.err || '?').trim().slice(0, 40));
            } catch (_) { out.push('   version: pata nahi chala'); }
            const nm = nodeMajor();
            out.push(JS_RUNTIME_ARGS.length
                ? `✅ JS runtime: node v${process.versions.node}${nm >= 22 ? '' : ' ⚠️ (yt-dlp ko Node >=22 chahiye — Railway Node purana hai!)'}, EJS solver: ${EJS_STATUS}`
                : `⚠️ JS runtime: node v${process.versions.node} hai lekin yt-dlp ko --js-runtimes nahi mila (purana yt-dlp?), EJS solver: ${EJS_STATUS}`);
            const pot = deps.potStatus ? deps.potStatus() : await withTimeout(ensurePotProvider(), 8000, 'POT_TIMEOUT').catch(() => potStatus());
            out.push(pot.status === 'ready'
                ? `✅ PO token: bgutil provider ready (v${pot.version}) — mweb client token ke saath chalega`
                : pot.status === 'disabled'
                    ? 'ℹ️ PO token: POT_DISABLE=1 se band hai — POT-free clients (android_vr/web_embedded) chalenge'
                    : pot.status === 'missing'
                        ? '⚠️ PO token: provider bundle nahi mila (Dockerfile build check karo) — POT-free clients chalenge'
                        : '⚠️ PO token: provider jawab nahi de raha — POT-free clients chalenge');
            if (nm && nm < 22 && !ytClass) ytClass = 'js_runtime';
        }
        // 2) ffmpeg (async — pehle spawnSync poora bot rok deta tha)
        try {
            const f = ffmpegLocation();
            await withTimeout((deps.run || run)(f, ['-version'], 5000), 6000, 'TIMEOUT');
            out.push('✅ ffmpeg theek');
        } catch (_) { out.push('❌ ffmpeg nahi chala'); if (!ytClass) ytClass = 'ffmpeg'; }
        // 3) cookies (sirf source + count — content kabhi nahi)
        const envNamesDiag = cs.envNames || COOKIE_ENV_ALL.filter(n => String(process.env[n] || '').trim());
        out.push(`🍪 env cookies variable: ${envNamesDiag.length ? 'hai (' + envNamesDiag.join(', ') + ')' : 'NAHI hai'} | rotated copy: ${cs.rotatedStatus || (cs.rotated ? 'used' : 'none')}`);
        out.push(cs.found
            ? `✅ cookies: lagi hui hain (${cs.source}, ${cs.count} cookies, auth: ${(cs.authNames || []).join(', ') || 'koi nahi'}${cs.expiredAuth ? `, ⚠️ ${cs.expiredAuth} auth cookie expiry guzar chuki` : ''})`
            : cs.reason === 'MISSING'
                ? 'ℹ️ cookies: nahi (YouTube block kare to zaroori — YTDLP_COOKIES_B64 mein cookies.txt ka base64 daalo)'
                : cs.reason === 'INVALID_FORMAT'
                    ? `⚠️ cookies: ${cs.source || '?'} — format theek nahi (Netscape cookies.txt chahiye: header + youtube/google domain)`
                    : cs.reason === 'EXPIRED_AUTH_COOKIE'
                        ? `⚠️ cookies: ${cs.source || '?'} — auth cookies ki expiry guzar chuki hai (${cs.count} cookies) — fresh export karke YTDLP_COOKIES_B64 update karo`
                    : cs.reason === 'NO_AUTH_COOKIE'
                        ? `⚠️ cookies: ${cs.source || '?'} — login cookie (SID/HSID) nahi mili (${cs.count} cookies) — browser se dobara export karo`
                        : `⚠️ cookies: ${cs.source || '?'} — file nahi mili (${cs.reason})`);
        // 4) search test — .song/.drama ki pehli seedhi yahi hai
        if (bin) {
            const tS = Date.now();
            try {
                const list = await withTimeout((deps.searchMany || ((q) => searchViaYtDlpMany(q, 5)))('naat'), 15000, 'SEARCH_TIMEOUT');
                searchOk = Array.isArray(list) && list.length > 0;
                out.push(searchOk
                    ? `✅ Search test: ${list.length} results mile (${secs(tS)})`
                    : `❌ Search test: 0 results (${secs(tS)})`);
            } catch (e) {
                searchOk = false;
                out.push(`❌ Search test fail (${secs(tS)}): ` + String(e.message).slice(0, 120));
            }
        }
        // 5) YouTube info test — asli download wali client ladder se (budget 25s),
        //    taake pata chale kaun sa client chala. Pehle sirf default client
        //    test hota tha aur 60s tak latakta tha.
        if (bin && url) {
            const tY = Date.now();
            let usedClient = 'default';
            try {
                const testFn = deps.tryClients || tryClients;
                await withTimeout(testFn(url, (extra, remain) => {
                    const m = String((extra || []).join(' ')).match(/player_client=([\w]+)/);
                    usedClient = m ? m[1] : 'default';
                    return (deps.run || run)(bin, [...baseArgs(), ...extra, '--simulate', '-f', AUDIO_FORMAT, '--no-playlist', url],
                        remain ? Math.max(8000, Math.min(25000, remain)) : 25000);
                }, 25000), 30000, 'TIMEOUT');
                out.push(`✅ YouTube test: video info mil gayi (client: ${usedClient}, ${secs(tY)}) — download chal sakta hai`);
                ytClass = null;
            } catch (e) {
                const detailList = (e.details && e.details.length) ? e.details : [String(e.message || e)];
                const details = detailList.join(' | ');
                ytClass = classifyDiagError(details, cs.found);
                // Har client ki ghalti dikhao (pehle tail slice se shuru ke
                // web clients kat jate thay aur sirf android_vr/tv dikhte thay).
                const lines = detailList.slice(0, 8).map(d =>
                    '   • ' + String(d).replace(/\s+/g, ' ').replace(/https?:\/\/\S+/g, '<link>').slice(0, 450));
                if (detailList.length > 8) lines.push(`   • …aur ${detailList.length - 8} errors`);
                out.push(`❌ YouTube test fail (${secs(tY)}, wajah: ${ytClass}, ${detailList.length} client errors):\n` + lines.join('\n'));
            }
        }
    } catch (e) {
        // Kuch bhi ho jaye, report lazmi wapas jaye gi.
        out.push('❌ Test ke darmiyan error: ' + String((e && e.message) || e).slice(0, 160));
        if (!ytClass) ytClass = classifyDiagError(String((e && e.message) || e), cs.found);
    }
    // 6) Natija (verdict) — sab se ahem line, hamesha aakhir mein.
    let verdict;
    if (!bin) verdict = ytClass === 'timeout' ? DIAG_VERDICT.timeout : DIAG_VERDICT.ytdlp;
    else if (ytClass) verdict = DIAG_VERDICT[ytClass] || DIAG_VERDICT.unknown;
    else if (searchOk === false) verdict = !cs.found
        ? (cs.reason === 'MISSING' ? DIAG_VERDICT.cookies_missing : DIAG_VERDICT.cookies_bad)
        : DIAG_VERDICT.search_fail;
    else verdict = DIAG_VERDICT.ok;
    out.push(verdict);
    out.push(`⏱️ Kul waqt: ${secs(t0)}`);
    const report = new String(out.join('\n'));
    report.cookies = cs;
    return report;
}

// ─────────────── FULL-LENGTH video to a FILE (no RAM buffer, quality ladder) ───────────────
// Tries 480p -> 360p -> 240p -> 144p until the file fits `maxBytes`.
// Never uses any "converter" website, so you always get the real, full video.
function baseArgsFile(maxBytes) {
    return baseArgs().map((a, i, arr) => (arr[i - 1] === '--max-filesize' ? String(maxBytes) : a));
}

function probeDuration(file) {
    try {
        const r = spawnSync(ffmpegLocation(), ['-i', file], { encoding: 'utf8', timeout: 30000 });
        const m = String((r.stderr || '') + (r.stdout || '')).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (!m) return 0;
        return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    } catch (_) { return 0; }
}
// Fix4: async version — spawnSync poora bot rok deta tha.
function probeDurationAsync(file) {
    return new Promise(resolve => {
        let txt = '';
        try {
            const p = spawn(ffmpegLocation(), ['-i', file], { stdio: ['ignore', 'pipe', 'pipe'] });
            const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} }, 30000);
            p.stdout.on('data', d => { txt += d; });
            p.stderr.on('data', d => { txt += d; });
            p.on('error', () => { clearTimeout(timer); resolve(0); });
            p.on('close', () => {
                clearTimeout(timer);
                const m = txt.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
                resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0);
            });
        } catch (_) { resolve(0); }
    });
}

async function downloadFullVideoFile(url, opts = {}) { return runMediaJob('full-video', () => downloadFullVideoJob(url, opts)); }
async function downloadFullVideoJob(url, opts = {}) {
    const _t0 = Date.now();
    const maxBytes = opts.maxBytes || 250 * 1024 * 1024;
    // Fix4: [360,240,144] (480-after-360 khatam); >35min seedha 240p.
    const ladder = opts.heights || fullVideoHeights(opts.durationSec);
    // Fix4: asal overall budget — pehle har client ko poora timeoutMs milta
    // tha (ladder x clients = ghante). Ab har height ko bacha hua budget.
    const overallMs = opts.budgetMs || 15 * 60 * 1000;
    const deadline = Date.now() + overallMs;
    const bin = await ensureYtDlp();
    await ensurePotProvider();
    const dir = path.join(os.tmpdir(), 'ahmad-full-' + crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} };
    const errors = [];
    for (const h of ladder) {
        const _th = Date.now();
        try {
            for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true });
            const heightBudget = Math.min(opts.timeoutMs || 8 * 60 * 1000, Math.max(0, deadline - Date.now()));
            if (heightBudget < 8000) { errors.push(`${h}p: budget khatam`); break; }
            const dlRes = await tryClients(url, (extra, remain, sig) => runDl(bin, [
                ...baseArgsFile(maxBytes), ...extra,
                '-f', videoFormat(h),
                '--merge-output-format', 'mp4',
                '-o', path.join(dir, 'video.%(ext)s'),
                url
            ], remain ? Math.min(heightBudget, remain) : heightBudget, sig).then(r => r || {}), heightBudget);
            let file = pickOutput(dir, ['.mp4', '.mkv', '.webm', '.mov']);
            if (!file) throw new Error('NO_OUTPUT_FILE');
            file = await makeWhatsAppMp4(file);
            const size = fs.statSync(file).size;
            if (size > maxBytes) throw new Error('TOO_BIG');
            speedLog('full-download', { ms: Date.now() - _t0, heightMs: Date.now() - _th, bytes: size, height: h, winner: 'yt-dlp', client: dlRes && dlRes._client, cache: 'miss' });
            return { path: file, size, height: h, duration: await probeDurationAsync(file), cleanup };
        } catch (e) {
            errors.push(`${h}p: ${e.message} ${JSON.stringify(e.details || [])}`);
            console.warn(`[MEDIA-DL] full video ${h}p failed:`, e.message);
        }
    }
    if (isYoutubeUrl(url)) {
        // Bot-block par ytdl-core skip — uske paas cookies nahi, wahi ghalti karega.
        if (isBotBlockError({ message: errors.join(' ') }) || isNoFormatsError({ message: errors.join(' ') })) {
            errors.push('ytdl-core: skipped (YouTube bot-block, cookies wali yt-dlp hi chalegi)');
        } else {
            try {
                const r = await ytdlCoreVideo(url);
                // FIX: buffer wala fallback 100 MB par cap — is se zyada RAM mein na lo
                if (r.buffer.length > 100 * 1024 * 1024) { errors.push('ytdl-core: TOO_BIG'); }
                else {
                    const file = path.join(dir, 'core.mp4');
                    fs.writeFileSync(file, r.buffer);
                    speedLog('full-download', { ms: Date.now() - _t0, bytes: r.buffer.length, winner: r.source || 'fallback', cache: 'miss' });
                    return { path: file, size: r.buffer.length, height: 360, duration: await probeDurationAsync(file), cleanup };
                }
            } catch (e) { errors.push('ytdl-core: ' + e.message); }
        }
        try {
            // FIX: apiFallbackVideo ko 60s budget do (warna fallback ghanton latka rehta tha)
            const r = await apiFallbackVideo(url, maxBytes, 60000);
            // FIX: buffer wala fallback 100 MB par cap
            if (r.buffer.length > 100 * 1024 * 1024) { errors.push('api: TOO_BIG'); }
            else {
                const file = path.join(dir, 'api_full.mp4');
                fs.writeFileSync(file, r.buffer);
                speedLog('full-download', { ms: Date.now() - _t0, bytes: r.buffer.length, winner: r.source || 'fallback', cache: 'miss' });
                    return { path: file, size: r.buffer.length, height: 360, duration: await probeDurationAsync(file), cleanup };
            }
        } catch (e) { errors.push(...(e.details || ['api: ' + e.message])); }
    }
    cleanup();
    tryUpdateYtDlp();
    const err = new Error('LOCAL_DOWNLOAD_FAILED');
    err.details = errors;
    throw err;
}

// Any site yt-dlp supports (Instagram, Facebook, TikTok, X, ...) — returns mp4
async function downloadAnyVideo(url) {
    return downloadVideo(url, 480);
}

// Download Fast v1: restart par khoye 10-min timer ki jagah boot temp safai
try { dlCleanup.bootTempSweep(); } catch (_) {}
// Janitor: RAM caches saaf (disk cache mehfooz — dobara download nahi hoga)
janitor.registerCleaner('media-ram-cache', () => {
    try { audioCache.clear(); } catch (_) {}
    try { dlCache.clear(); dlCacheBytes = 0; } catch (_) {}
    try { searchCache.clear(); } catch (_) {}
});
module.exports = { MEDIA_VERSION, clientLadder, ensurePotProvider, potStatus, saveRotatedCookies, rotatedCookiesFor, validateCookiesText, withTimeout, makeWhatsAppMp4, isFaststartMp4, diagnose, classifyDiagError, explainError, ensureYtDlp, ffmpegLocation, isYoutubeUrl, downloadAudio, downloadVideo, downloadAnyVideo, downloadFullVideoFile, probeDuration, apiFallbackVideo, apiFallbackAudio, searchViaYtDlp, searchViaYtDlpMany, searchYouTube, firstNonEmpty, cookiesFile, cookiesSourceName, cookiesStatus, isBotBlockError, isNoFormatsError, raceHedged, nodeMajor, speedLog, HEDGE_DEFAULTS, hedgeMs, pickPipedAudio, pickPipedVideo, normalizeQuery, mediaCacheKey, diskCacheGet, diskCacheSet, mediaCacheLookupQuery, mediaCacheRememberQuery, fullVideoHeights, mediaBusy, queueState, janitorStatus: janitor.janitorStatus, cleanupStatus: dlCleanup.cleanupStatus, scheduleDownloadCleanup: dlCleanup.scheduleDownloadCleanup, probeStreamsAsync, probeDurationAsync, COOKIE_ENV_ALL, YT_CLIENTS, YT_CLIENTS_COOKIES, YT_CLIENTS_POT, YT_CLIENTS_POT_COOKIES, AUDIO_FORMAT, videoFormat, MAX_BYTES };
