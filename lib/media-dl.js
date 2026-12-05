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

const BIN_DIR = path.join(__dirname, 'bin');
const IS_WIN = process.platform === 'win32';
const BIN_NAME = IS_WIN ? 'yt-dlp.exe' : 'yt-dlp';
const MAX_BYTES = 100 * 1024 * 1024;
// AREA-4 FIX: bound any single download stage so a hung source fails fast
// instead of leaving the user waiting for minutes with no reply.
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label || 'TIMEOUT')), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
    console.log(`[MEDIA-DL] Downloading yt-dlp (${asset}) ...`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part';
    try {
        const res = await axios.get(url, { responseType: 'stream', timeout: 90000, maxRedirects: 10 });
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
function detectJsRuntime(bin) {
    try {
        const r = spawnSync(bin, ['--help'], { timeout: 8000, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
        if (/--js-runtimes/.test(String(r.stdout || ''))) {
            JS_RUNTIME_ARGS = ['--js-runtimes', 'node:' + process.execPath];
            return;
        }
    } catch (_) {}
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
//   • saare naam (neeche COOKIE_ENV_ALL — YTDLP_COOKIES path-only, baaki auto-detect)
//   • har value auto-detect: file path / base64 / plain cookies.txt text
//   • volume locations: DATA_DIR / SESSION_DIR / RAILWAY_VOLUME_MOUNT_PATH / ./ / data/
//   • strict validation: Netscape header + youtube/google domain + kam se kam
//     1 auth cookie (SID/HSID/SSID/SAPISID/__Secure-1PSID/__Secure-3PSID)
// Cookie CONTENT kabhi log/reply/file/test mein nahi likhte — sirf source
// ka naam aur cookie lines ki tadad.
const AUTH_COOKIE_NAMES = ['SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID'];
// YTDLP_COOKIES pehle jaisa path-only rahe; baaki sab auto-detect.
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

function cookiesSourceName() { cookiesFile(); return cookiesSource; }
// Purana loose check — sirf ye batata hai ke text cookies jaisa lagta hai ya nahi.
function looksLikeCookies(s) { return /youtube\.com|google\.com|Netscape HTTP Cookie File/i.test(String(s || '')); }

// Netscape cookies.txt ko sakhti se check karo.
// count = non-comment cookie lines; auth = kam se kam 1 login cookie.
function validateCookiesText(text) {
    const s = String(text || '');
    const lines = s.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const hasHeader = /#\s*Netscape HTTP Cookie File/i.test(s);
    const hasDomain = /(^|[\s.])((www\.)?youtube\.com|google\.com)\b/i.test(s);
    let hasAuth = false;
    for (const line of lines) {
        const fields = line.split(/\t+/).length >= 6 ? line.split(/\t+/) : line.split(/\s+/);
        const name = fields[5] || '';
        if (AUTH_COOKIE_NAMES.includes(name)) { hasAuth = true; break; }
    }
    if (!hasHeader || !hasDomain) return { ok: false, count: lines.length, reason: 'INVALID_FORMAT' };
    if (!hasAuth) return { ok: false, count: lines.length, reason: 'NO_AUTH_COOKIE' };
    return { ok: true, count: lines.length, reason: 'OK' };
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
    const okFile = (file, source, count) => ({ file, source, count, reason: 'OK' });
    const okText = (text, source) => {
        const v = validateCookiesText(text);
        if (!v.ok) return fail(source, v.count, v.reason);
        try {
            const f = path.join(os.tmpdir(), 'aman-yt-cookies.txt');
            fs.writeFileSync(f, text, { mode: 0o600 });
            cookiesTmp = f;
            return okFile(f, source, v.count);
        } catch (_) { return fail(source, v.count, 'INVALID_FORMAT'); }
    };

    // 1) YTDLP_COOKIES — path-only (pehle jaisa)
    const p = String(process.env.YTDLP_COOKIES || '').trim();
    if (p) {
        if (fs.existsSync(p)) {
            const v = validateCookiesFile(p);
            if (v.ok) { cookiesCache = okFile(p, 'YTDLP_COOKIES (path)', v.count); cookiesCacheKey = key; return cookiesCache; }
            fail('YTDLP_COOKIES (path)', v.count, v.reason);
        } else fail('YTDLP_COOKIES (path)', 0, 'PATH_NOT_FOUND');
    }
    // 2) baaki env vars — auto-detect: path / plain text / base64
    for (const name of COOKIE_ENV_AUTO) {
        const raw0 = process.env[name];
        if (!raw0 || !String(raw0).trim()) continue;
        const raw = String(raw0).trim().replace(/\\n/g, '\n');
        if (looksLikePathValue(raw)) {
            if (fs.existsSync(raw)) {
                const v = validateCookiesFile(raw);
                if (v.ok) { cookiesCache = okFile(raw, name + ' (path)', v.count); cookiesCacheKey = key; return cookiesCache; }
                fail(name + ' (path)', v.count, v.reason);
            } else fail(name + ' (path)', 0, 'PATH_NOT_FOUND');
            continue;
        }
        if (looksLikeCookies(raw)) {
            const r = okText(raw, name + ' (text)');
            if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
            continue;
        }
        // Base64? (B64 wale mein seedha text bhi ho sakta hai — wo upar check ho gaya)
        let decoded = '';
        try { decoded = Buffer.from(raw, 'base64').toString('utf8'); } catch (_) { decoded = ''; }
        if (decoded && decoded !== raw && looksLikeCookies(decoded)) {
            const r = okText(decoded, name + ' (base64)');
            if (r) { cookiesCache = r; cookiesCacheKey = key; return cookiesCache; }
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
        if (v.ok) { cookiesCache = okFile(loc.file, loc.label, v.count); cookiesCacheKey = key; return cookiesCache; }
        fail(loc.label, v.count, v.reason);
    }

    cookiesCache = firstFailure || { file: null, source: null, count: 0, reason: 'MISSING' };
    cookiesCacheKey = key;
    return cookiesCache;
}

// Purani signature: resolved path ya null. Source/count/reason ke liye cookiesStatus().
function cookiesFile() {
    const r = resolveCookies();
    cookiesSource = r.file ? r.source : null;
    return r.file || null;
}

// { found, source, count, reason } — source sirf naam/label, content kabhi nahi.
function cookiesStatus() {
    const r = resolveCookies();
    return { found: r.reason === 'OK', source: r.source || null, count: r.count || 0, reason: r.reason };
}

// keep the binary fresh (YouTube changes often) — called at most once per 12h on failure
let lastUpdate = 0;
async function tryUpdateYtDlp() {
    if (Date.now() - lastUpdate < 12 * 3600 * 1000) return false;
    lastUpdate = Date.now();
    try {
        const bin = await ensureYtDlp();
        const r = await run(bin, ['-U'], 90000);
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
        if (/TOO_BIG|YTDLP_UNAVAILABLE|TIMEOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(e.message + JSON.stringify(e.details || []))) throw e;
        if (await tryUpdateYtDlp()) return await fn();
        throw e;
    }
}

// yt-dlp badi file par download chhod deta hai (exit 0, file nahi) — usay saaf error banao
async function runDl(bin, args, timeoutMs) {
    const r = await run(bin, args, timeoutMs);
    if (/larger than max-filesize/i.test(String(r.out) + String(r.err))) throw new Error('TOO_BIG');
    return r;
}

function run(bin, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} reject(new Error('TIMEOUT')); }, timeoutMs);
        p.stdout.on('data', d => { out += d; if (out.length > 200000) out = out.slice(-100000); });
        p.stderr.on('data', d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
        p.on('error', e => { clearTimeout(timer); reject(e); });
        p.on('close', code => {
            clearTimeout(timer);
            if (code === 0) resolve({ out, err });
            else reject(Object.assign(new Error(`yt-dlp exit ${code}: ${err.trim().split('\n').pop() || ''}`), { stderr: err }));
        });
    });
}

function baseArgs() {
    const args = [
        '--no-playlist', '--no-warnings', '--no-progress',
        '--socket-timeout', '15', '--retries', '3', '--concurrent-fragments', '4', '--no-mtime',
        '--max-filesize', String(MAX_BYTES),
        '--ffmpeg-location', ffmpegLocation(),
        ...JS_RUNTIME_ARGS
    ];
    const ck = cookiesFile();
    if (ck) args.push('--cookies', ck);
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
function probeStreams(file) {
    try {
        const r = spawnSync(ffmpegLocation(), ['-hide_banner', '-i', file], { encoding: 'utf8', timeout: 30000, maxBuffer: 10 * 1024 * 1024 });
        const txt = String((r.stderr || '') + (r.stdout || ''));
        const v = txt.match(/Stream #[^\n]*Video:\s*([a-z0-9_]+)[^\n]*/i);
        const a = txt.match(/Stream #[^\n]*Audio:\s*([a-z0-9_]+)/i);
        return {
            vcodec: v ? v[1].toLowerCase() : null,
            vline: v ? v[0].toLowerCase() : '',
            acodec: a ? a[1].toLowerCase() : null
        };
    } catch (_) { return { vcodec: null, vline: '', acodec: null }; }
}

async function makeWhatsAppMp4(file) {
    const dir = path.dirname(file);
    const out = path.join(dir, 'wa_' + crypto.randomBytes(3).toString('hex') + '.mp4');
    const info = probeStreams(file);
    const h264ok = info.vcodec === 'h264' && /yuv420p/.test(info.vline) && !/yuv420p10|yuv444|yuv422/.test(info.vline);
    const aacok = !info.acodec || info.acodec === 'aac';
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
        await run(ffmpegLocation(), args, 5 * 60 * 1000);
        if (fs.existsSync(out) && fs.statSync(out).size > 5000) return out;
    } catch (e) {
        console.warn('[MEDIA-DL] WhatsApp mp4 convert failed:', String(e.message).slice(0, 160));
    }
    return file; // convert na ho saka to original hi bhej do
}

// AREA-4 FIX: pehle 6 clients ek ke baad ek try hote the — har client poora
// download timeout (audio 90s / video 180s) kha sakta tha, yani fail hone par
// 9–18 minute sirf client ladder mein. Ab sirf 3 clients (default, android_vr,
// tv — jo datacenter block par aksar kaam karte hain); baaki 3 hata diye.
// Datacenter IPs are often refused by the default YouTube client ("confirm you're not a bot").
// Other player clients frequently still work without cookies, so we try them one by one.
const YT_CLIENTS = [null, 'android_vr', 'tv'];

function isYoutubeUrl(u) { return /(?:youtube\.com|youtu\.be|music\.youtube\.com)/i.test(String(u || '')); }

async function tryClients(url, fn) {
    const list = isYoutubeUrl(url) ? YT_CLIENTS : [null];
    const errors = [];
    for (const c of list) {
        try {
            return await fn(c ? ['--extractor-args', `youtube:player_client=${c}`] : []);
        } catch (e) {
            errors.push(`${c || 'default'}: ${String(e.message).slice(0, 200)}`);
            console.warn(`[MEDIA-DL] client ${c || 'default'} failed:`, String(e.message).slice(0, 160));
            // Client badalne se ye theek nahi hote: timeout / size / network /
            // private-ya-removed video par agla client bhi utna hi time khayega.
            if (/TIMEOUT|TOO_BIG|larger than max-filesize|YTDLP_UNAVAILABLE|private video|video unavailable|has been removed|members-only/i.test(e.message)) break;
        }
    }
    const err = new Error(errors[errors.length - 1] || 'yt-dlp failed');
    err.details = errors;
    throw err;
}

// ─────────────── yt-dlp: audio / video ───────────────
async function ytdlpAudio(url) {
    const bin = await ensureYtDlp();
    return tryClients(url, extra => withTmpDir(async dir => {
        // AREA-4 FIX: pehle `-x --audio-format mp3 --audio-quality 0` poora audio
        // download karke ffmpeg se dobara mp3 mein encode karta tha (slow + CPU).
        // Ab seedha best audio stream (m4a/opus) download hota hai — WhatsApp
        // audio ke tor par m4a/opus bhej sakta hai (song.js ka mimeMap ye cover karta hai).
        await runDl(bin, [
            ...baseArgs(), ...extra,
            '-f', 'bestaudio[ext=m4a]/bestaudio[ext=opus]/bestaudio/best',
            '-o', path.join(dir, 'audio.%(ext)s'),
            url
        ], 90000);
        const file = pickOutput(dir, ['.mp3', '.m4a', '.opus', '.ogg', '.webm']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        return { buffer: fs.readFileSync(file), ext: path.extname(file).slice(1) };
    }));
}

async function ytdlpVideo(url, maxHeight = 720) {
    const bin = await ensureYtDlp();
    return tryClients(url, extra => withTmpDir(async dir => {
        await runDl(bin, [
            ...baseArgs(), ...extra,
            '-f', `bv*[vcodec^=avc1][height<=${maxHeight}]+ba[ext=m4a]/b[vcodec^=avc1][height<=${maxHeight}][ext=mp4]/bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${maxHeight}][ext=mp4]/b[height<=${maxHeight}]/b`,
            '--merge-output-format', 'mp4',
            '-o', path.join(dir, 'video.%(ext)s'),
            url
        ], 180000);
        let file = pickOutput(dir, ['.mp4', '.mkv', '.webm', '.mov']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        file = await makeWhatsAppMp4(file);
        return { buffer: fs.readFileSync(file), ext: 'mp4' };
    }));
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

// ─────────────── v22: PARALLEL API engine ───────────────
// PURANA BUG: 12+ APIs ek ek karke (har ek 15-25s timeout) aur 60s ka budget — pehli 2-3 dead APIs par hi
// budget khatam, achi APIs tak baari hi nahi aati thi (.song/.video "fail" ho jate the). Ab SAB APIs se link
// EK SAATH maango; jo link pehle aaye usay download karo; wo kharab nikle to agla aaya hua link.
async function raceLinks(tries, consume, budgetMs = 90000, perTryMs = 25000) {
    const t0 = Date.now();
    const errors = [];
    const pending = new Map();
    tries.forEach((t, i) => {
        pending.set(i, withTimeout(Promise.resolve().then(() => t.get()), perTryMs, 'TIMEOUT')
            .then(link => ({ i, t, link }), err => ({ i, t, err })));
    });
    while (pending.size) {
        const left = budgetMs - (Date.now() - t0);
        if (left <= 0) { errors.push('time budget khatam'); break; }
        const r = await Promise.race([...pending.values(), new Promise(res => setTimeout(() => res({ timeout: true }), left))]);
        if (r.timeout) { errors.push('time budget khatam'); break; }
        pending.delete(r.i);
        if (r.err || !r.link) { errors.push(`${r.t.name}: ${r.err ? String(r.err.message).slice(0, 80) : 'no link'}`); continue; }
        try { const out = await consume(r.link, r.t); if (out) return out; }
        catch (e) { errors.push(`${r.t.name}: ${String(e.message).slice(0, 80)}`); }
    }
    const err = new Error('API_FALLBACK_FAILED'); err.details = errors; throw err;
}

// Dost ke bot (AHMED/SHADOW-MD) wale sources + Cobalt (apna server ho to: COBALT_API_URL=https://...)
function friendTries(url, audio) {
    const enc = encodeURIComponent(url);
    const tries = [];
    const cobalt = String(process.env.COBALT_API_URL || '').trim().replace(/\/+$/, '');
    if (cobalt) tries.push({ name: 'cobalt', get: async () => {
        const body = audio ? { url, downloadMode: 'audio', audioFormat: 'mp3', filenameStyle: 'basic' } : { url, downloadMode: 'auto', videoQuality: '720', filenameStyle: 'basic' };
        const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
        if (process.env.COBALT_API_KEY) headers.Authorization = `Api-Key ${process.env.COBALT_API_KEY}`;
        const d = (await axios.post(cobalt + '/', body, { timeout: 30000, headers })).data;
        return d && d.status !== 'error' && d.url;
    } });
    tries.push({ name: 'freeapi.pro', get: async () => {
        const d = (await axios.get(`https://freeapi.pro/api/alldl?url=${enc}`, { timeout: 25000 })).data;
        const mi = d && d.success && d.mediaInfo;
        return mi && (audio ? (mi.audioUrl || mi.videoUrl) : (mi.videoUrl || findUrlDeep(mi)));
    } });
    tries.push({ name: 'nntech', get: async () => {
        const d = (await axios.get(`https://nntech-free-yt-api.vercel.app/api/download/mp4?url=${enc}`, { timeout: 25000 })).data;
        return d && d.status && d.data && d.data.download;
    } });
    tries.push({ name: 'prexzyapis', get: async () => {
        const d = (await axios.get(`https://prexzyapis.com/download/${audio ? 'ytmp3' : 'ytmp4'}?url=${enc}`, { timeout: 25000 })).data;
        return d && d.download_url;
    } });
    return tries;
}

async function fetchToFile(link, dest, maxBytes) {
    const res = await axios.get(link, { responseType: 'stream', timeout: 45000, maxRedirects: 8, headers: { 'User-Agent': 'Mozilla/5.0' } });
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
async function apiFallbackVideo(url, maxBytes = MAX_BYTES, budgetMs = 0) {
    const t0 = Date.now();
    const id = ytId(url);
    const enc = encodeURIComponent(url);
    const tries = [];
    if (id) {
        for (const host of ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://api.piped.private.coffee']) {
            tries.push({ name: 'piped ' + host.replace('https://', ''), get: async () => {
                const r = await axios.get(`${host}/streams/${id}`, { timeout: 15000 });
                const vs = (r.data.videoStreams || []).filter(v => !v.videoOnly && /mp4/i.test(v.mimeType || v.format || ''));
                vs.sort((a, b) => (b.height || 0) - (a.height || 0));
                const pick = vs.find(v => (v.height || 0) <= 720) || vs[0];
                return pick && pick.url;
            } });
        }
    }
    // Ye APIs ek dusre bot (AhmadShahzad-MDbot, jo user ne khud diya) ki asli, kaam karti hui code se
    // li gayi hain — isliye inpar bharosa zyada hai nisbatan khud-se-socha hue naamon ke.
    // backend1.tioo.eu.org sab se pehle, kyunke wo us dusre bot ki MAIN/primary API hai.
    for (const t of [
        { name: 'backend1.tioo.eu.org', get: async () => { const d = (await axios.get(`https://backend1.tioo.eu.org/YouTube?url=${enc}`, { timeout: 25000 })).data; return d && d.status && d.mp4; } },
        { name: 'eliteprotech-apis.zone.id', get: async () => { const d = (await axios.get(`https://eliteprotech-apis.zone.id/ytdown?url=${enc}&format=mp4`, { timeout: 25000 })).data; return d && d.success && d.downloadURL; } },
        { name: 'api.yupra.my.id', get: async () => { const d = (await axios.get(`https://api.yupra.my.id/api/downloader/ytmp4?url=${enc}`, { timeout: 25000 })).data; return d && d.success && d.data && d.data.download_url; } },
        { name: 'okatsu-rolezapiiz.vercel.app', get: async () => { const d = (await axios.get(`https://okatsu-rolezapiiz.vercel.app/downloader/ytmp4?url=${enc}`, { timeout: 25000 })).data; return d && d.result && d.result.mp4; } }
    ]) tries.push(t);
    for (const base of [
        `https://api.ryzendesu.vip/api/downloader/ytmp4?url=${enc}`,
        `https://api.siputzx.my.id/api/d/ytmp4?url=${enc}`,
        `https://api.vreden.my.id/api/ytmp4?url=${enc}`,
        `https://api.princetechn.com/api/download/ytmp4?apikey=prince&url=${enc}`,   // v7: doosre zip ki ytdl.js se
        `https://api.giftedtech.co.ke/api/download/ytmp4?apikey=gifted&url=${enc}`,
        ...String(process.env.YT_API_URLS || '').split(',').map(x => x.trim()).filter(Boolean).map(x => x.replace('{url}', enc))   // apni API: YT_API_URLS="https://x/api?url={url},..."
    ]) tries.push({ name: base.split('/')[2], get: async () => findUrlDeep((await axios.get(base, { timeout: 25000 })).data) });
    try {   // ruhend-scraper (package me pehle se hai)
        const rs = require('ruhend-scraper');
        if (rs && rs.ytmp4) tries.push({ name: 'ruhend-scraper', get: async () => findUrlDeep(await rs.ytmp4(url)) });
    } catch (_) {}

    void t0;
    if (isYoutubeUrl(url)) tries.unshift(...friendTries(url, false));
    return raceLinks(tries, (link, t) => withTmpDir(async dir => {
        const raw = path.join(dir, 'api.mp4');
        await fetchToFile(link, raw, maxBytes);
        const file = await makeWhatsAppMp4(raw);
        return { buffer: fs.readFileSync(file), ext: 'mp4', source: t.name };
    }), Math.max(budgetMs || 0, 120000));
}

// ─────────────── public API ───────────────
async function soundcloudAudio(query) {
    const bin = await ensureYtDlp();
    return withTmpDir(async dir => {
        await runDl(bin, [
            ...baseArgs(),
            '-f', 'bestaudio/best',
            '-x', '--audio-format', 'mp3', '--audio-quality', '0',
            '-o', path.join(dir, 'audio.%(ext)s'),
            `scsearch1:${query}`
        ], 90000);
        const file = pickOutput(dir, ['.mp3', '.m4a', '.opus', '.ogg', '.webm']);
        if (!file) throw new Error('NO_OUTPUT_FILE');
        return { buffer: fs.readFileSync(file), ext: path.extname(file).slice(1), source: 'soundcloud' };
    });
}

async function apiFallbackAudio(url, maxBytes = MAX_BYTES, budgetMs = 60000) {
    const t0 = Date.now();
    const id = ytId(url);
    const enc = encodeURIComponent(url);
    const tries = [];
    if (id) {
        for (const host of ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de']) {
            tries.push({ name: 'piped ' + host.replace('https://', ''), get: async () => {
                const r = await axios.get(`${host}/streams/${id}`, { timeout: 15000 });
                const as = (r.data.audioStreams || []).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
                return as[0] && as[0].url;
            } });
        }
    }
    // Ye bhi dusre (asli, chalte hue) bot se li hui APIs hain
    tries.push({ name: 'backend1.tioo.eu.org', get: async () => { const d = (await axios.get(`https://backend1.tioo.eu.org/YouTube?url=${enc}`, { timeout: 25000 })).data; return d && d.status && (d.mp3 || d.audio || d.mp4); } });
    tries.push({ name: 'eliteprotech-apis.zone.id', get: async () => { const d = (await axios.get(`https://eliteprotech-apis.zone.id/ytdown?url=${enc}&format=mp3`, { timeout: 25000 })).data; return d && d.success && d.downloadURL; } });
    tries.push({ name: 'api.yupra.my.id', get: async () => { const d = (await axios.get(`https://api.yupra.my.id/api/downloader/ytmp3?url=${enc}`, { timeout: 25000 })).data; return d && d.success && d.data && d.data.download_url; } });
    tries.push({ name: 'okatsu-rolezapiiz.vercel.app', get: async () => { const d = (await axios.get(`https://okatsu-rolezapiiz.vercel.app/downloader/ytmp3?url=${enc}`, { timeout: 25000 })).data; return d && d.result && (d.result.mp3 || d.result.url); } });
    for (const base of [   // v7: doosre zip ki ytdl.js se extra providers
        `https://api.princetechn.com/api/download/ytmp3?apikey=prince&url=${enc}`,
        `https://api.giftedtech.co.ke/api/download/ytmp3?apikey=gifted&url=${enc}`,
        `https://api.siputzx.my.id/api/d/ytmp3?url=${enc}`,
        `https://api.vreden.my.id/api/ytmp3?url=${enc}`,
    ]) tries.push({ name: base.split('/')[2], get: async () => findUrlDeep((await axios.get(base, { timeout: 25000 })).data) });
    tries.push({ name: 'izumiiiii.vercel.app', get: async () => { const d = (await axios.get(`https://izumiiiii.vercel.app/download/ytmp3?url=${enc}`, { timeout: 25000 })).data; return d && d.result && (d.result.downloadUrl || d.result.url); } });

    void t0;
    if (isYoutubeUrl(url)) tries.unshift(...friendTries(url, true));
    return raceLinks(tries, (link, t) => withTmpDir(async dir => {
        const raw = path.join(dir, 'api.audio');
        await fetchToFile(link, raw, maxBytes);
        const buffer = fs.readFileSync(raw);
        const head = buffer.subarray(0, 12);
        const isMp4 = head.toString('ascii', 4, 8) === 'ftyp';
        if (head[0] === 0x3c || head[0] === 0x7b) throw new Error('HTML/JSON mila, media nahi');
        return { buffer, ext: isMp4 ? 'm4a' : 'mp3', source: t.name };
    }), Math.max(budgetMs || 0, 90000));
}

// ─────────────── yt-dlp search (yt-search fail ho to) ───────────────
// yt-search (scraping) YouTube block hone par aksar fail ho jata hai — tab
// .song/.video seedha "search timeout" de kar ruk jate the. yt-dlp ka apna
// search (ytsearch1:) alag raasta hai aur aksar tab bhi chalta hai jab
// scraping band ho. Fail ho to null — caller phir purana error dikhaye.
async function searchViaYtDlp(query) {
    // FIX: pehle ye search BINA cookies / BINA JS-runtime chalti thi — IP block
    // hone par yt-search ki tarah ye bhi fail ho jati thi, jabke cookies variable
    // mein lagi hui thin. Ab baseArgs (cookies + JS runtime) ke saath chalti hai,
    // aur fail ho to android_vr client se ek aur koshish hoti hai.
    const bin = await ensureYtDlp();
    const q = 'ytsearch1:' + String(query || '').trim();
    const attempts = [
        [...baseArgs(), '--flat-playlist', '--dump-single-json', '--no-playlist', '--no-warnings', q],
        [...baseArgs(), '--extractor-args', 'youtube:player_client=android_vr', '--flat-playlist', '--dump-single-json', '--no-playlist', '--no-warnings', q]
    ];
    for (const args of attempts) {
        try {
            const r = await run(bin, args, 30000);
            const j = JSON.parse(String(r.out || '').trim());
            const e = (j && j.entries && j.entries[0]) || null;
            if (!e || !e.id) return null;
            const dur = Number(e.duration || 0) || 0;
            const mm = Math.floor(dur / 60), ss = String(Math.floor(dur % 60)).padStart(2, '0');
            return {
                videoId: e.id,
                url: e.webpage_url || ('https://www.youtube.com/watch?v=' + e.id),
                title: e.title || String(query),
                thumbnail: e.thumbnail || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null),
                timestamp: dur ? `${mm}:${ss}` : 'Unknown',
                seconds: dur,
                author: { name: e.uploader || e.channel || 'Unknown' }
            };
        } catch (_) { /* agla attempt */ }
    }
    return null;
}

// Ek hi jagah se YouTube search. _deps sirf tests ke liye hai (fake yt-search /
// fake yt-dlp search de kar order check kar saken) — callers ko farq nahi parta.
// Cookies lagi hon to yt-dlp search PEHLE (cookies ke saath) — yt-search
// scraping IP block par 15s zaya karke fail hota hai. Cookies na hon to
// purana order (yt-search pehle, phir yt-dlp).
async function searchYouTube(query, _deps) {
    const deps = _deps || {};
    const ytSearch = deps.ytSearch || require('yt-search');
    const viaYtDlp = deps.viaYtDlp || searchViaYtDlp;
    if (cookiesFile()) {
        const one = await viaYtDlp(query);
        if (one) return [one];
        try {
            const r = await withTimeout(ytSearch(String(query)), 15000, 'SEARCH_TIMEOUT');
            if (r && r.videos && r.videos.length) return r.videos;
        } catch (_) { /* kuch nahi mila */ }
        return [];
    }
    try {
        const r = await withTimeout(ytSearch(String(query)), 15000, 'SEARCH_TIMEOUT');
        if (r && r.videos && r.videos.length) return r.videos;
    } catch (_) { /* yt-dlp fallback */ }
    const one = await viaYtDlp(query);
    return one ? [one] : [];
}

// YouTube bot-block (403 / sign-in / cookies / rate-limit) — is par ytdl-core
// bhi wahi ghalti karega (uske paas cookies nahi hotin), is liye use skip karo.
// downloadAudio / downloadVideo / downloadFullVideoFile — teeno yahi check use karte hain.
const BOT_BLOCK_RE = /sign in to confirm|not a bot|login required|cookies|HTTP Error 4(03|29)|Status code: 4(03|29)|rate-limit|too many requests/i;
function isBotBlockError(e) {
    return BOT_BLOCK_RE.test(String((e && e.message) || '') + ' ' + JSON.stringify((e && e.details) || []));
}

async function downloadAudio(url, opts = {}) {
    const errors = [];
    let ytErr = null;
    // v22: cookies NA hon (Railway jaisa server) to YouTube aksar yt-dlp block karta hai — APIs ko saath saath
    // (parallel) chala do, jo pehle kamyab ho wahi gaana. Pehle yt-dlp ke poore fail hone ka intezar hota tha.
    if (isYoutubeUrl(url) && !cookiesFile()) {
        const apiP = apiFallbackAudio(url, MAX_BYTES, 90000).then(r => { if (r.buffer.length > MAX_BYTES) throw new Error('TOO_BIG'); console.log('[MEDIA-DL] audio via API:', r.source); return r; });
        const dlP = withUpdateRetry(() => ytdlpAudio(url));
        try { return await Promise.any([dlP, apiP]); }
        catch (agg) {
            for (const e of (agg.errors || [])) errors.push(...(e.details || [String(e.message)]));
            ytErr = (agg.errors || [])[0];
        }
        if (opts.fallbackQuery) {
            try { return await soundcloudAudio(opts.fallbackQuery); }
            catch (e) { errors.push('soundcloud: ' + e.message); }
        }
        const err = new Error('LOCAL_DOWNLOAD_FAILED'); err.details = errors; throw err;
    }
    try { return await withUpdateRetry(() => ytdlpAudio(url)); }
    catch (e) { ytErr = e; errors.push(...(e.details || ['yt-dlp: ' + e.message])); console.warn('[MEDIA-DL] yt-dlp audio failed:', e.message); }

    // FIX (.song late): yt-dlp agar YouTube bot-block (403 / sign-in / cookies)
    // par fail ho to ytdl-core bhi wahi ghalti karega — uske paas cookies nahi
    // hotin aur wo ffmpeg se dobara encode bhi karta hai, is liye 90s zaya ho
    // jate the. Sirf tab try karo jab ghalti block wali NA ho.
    const blocked = isBotBlockError(ytErr);
    if (!blocked) {
        try { return await ytdlCoreAudio(url); }
        catch (e) { errors.push('ytdl-core: ' + e.message); console.warn('[MEDIA-DL] ytdl-core audio failed:', e.message); }
    } else { errors.push('ytdl-core: skipped (YouTube bot-block, cookies wali yt-dlp hi chalegi)'); }

    try {
        const r = await apiFallbackAudio(url, MAX_BYTES, 60000);
        if (r.buffer.length <= MAX_BYTES) { console.log('[MEDIA-DL] audio via fallback:', r.source); return r; }
    } catch (e) { errors.push(...(e.details || ['api: ' + e.message])); console.warn('[MEDIA-DL] api fallback (audio) failed'); }

    if (opts.fallbackQuery) {
        try { return await soundcloudAudio(opts.fallbackQuery); }
        catch (e) { errors.push('soundcloud: ' + e.message); console.warn('[MEDIA-DL] soundcloud failed:', e.message); }
    }

    const err = new Error('LOCAL_DOWNLOAD_FAILED');
    err.details = errors;
    throw err;
}

async function downloadVideo(url, maxHeight) {
    // Cookies lagi hon to yt-dlp PEHLE (cookies ke saath wo aksar foran chal
    // jata hai) — pehle API-first 60s tak dead APIs par zaya ho jata tha aur
    // .video "aati hi nahi" thi. Cookies NA hon to purana order (API pehle).
    const hasCookies = !!cookiesFile();
    let apiDetails = [];
    const tryApiFirst = async () => {
        if (!isYoutubeUrl(url)) return false;
        try {
            const r = await apiFallbackVideo(url, MAX_BYTES, 120000);
            if (r.buffer.length <= MAX_BYTES) { console.log('[MEDIA-DL] video via API:', r.source); return r; }
            apiDetails.push('api: TOO_BIG');
        } catch (e) { apiDetails = (e.details || ['api: ' + e.message]).slice(); console.warn('[MEDIA-DL] API fallback failed'); }
        return false;
    };
    const tryYtDlp = async () => {
        // badi file ho to quality kam karke dobara (720 -> 480 -> 360 -> 240)
        const ladder = [maxHeight || 720, 480, 360, 240].filter((h, i, a) => h <= (maxHeight || 720) && a.indexOf(h) === i);
        let last;
        for (const h of ladder) {
            try { return await withUpdateRetry(() => ytdlpVideo(url, h)); }
            catch (e) {
                last = e;
                console.warn(`[MEDIA-DL] yt-dlp video ${h}p failed:`, e.message);
                if (!/TOO_BIG/.test(e.message + JSON.stringify(e.details || []))) break;
            }
        }
        return { __last: last };
    };
    if (hasCookies) {
        const y = await tryYtDlp();
        if (y && !y.__last) return y;
        const last = y && y.__last;
        const details = [...apiDetails, ...((last && last.details) || [last ? last.message : 'unknown'])];
        if (isYoutubeUrl(url)) {
            // Bot-block par ytdl-core skip — uske paas cookies nahi, wahi ghalti karega.
            if (isBotBlockError(last)) { details.push('ytdl-core: skipped (YouTube bot-block, cookies wali yt-dlp hi chalegi)'); }
            else {
                try {
                    const r = await ytdlCoreVideo(url);
                    if (r.buffer.length <= MAX_BYTES) return r;
                    details.push('ytdl-core: TOO_BIG');
                } catch (e) { details.push('ytdl-core: ' + e.message); console.warn('[MEDIA-DL] ytdl-core video failed:', e.message); }
            }
        }
        const api = await tryApiFirst();
        if (api) return api;
        details.push(...apiDetails);
        const err = new Error('LOCAL_DOWNLOAD_FAILED');
        err.details = details;
        throw err;
    }
    const api = await tryApiFirst();
    if (api) return api;
    const y = await tryYtDlp();
    if (y && !y.__last) return y;
    const last = y && y.__last;
    // yt-dlp sab fail: pure-node ytdl-core se ek aakhri koshish (sirf YouTube)
    // AREA-4 FIX: API fallback yahan dobara nahi chalate — wo upar pehle hi
    // try ho chuka hai; dobara chalana wahi providers dobara (45s+) khata tha.
    const details = [...apiDetails, ...((last && last.details) || [last ? last.message : 'unknown'])];
    if (isYoutubeUrl(url)) {
        // Bot-block par ytdl-core skip — uske paas cookies nahi, wahi ghalti karega.
        if (isBotBlockError(last)) { details.push('ytdl-core: skipped (YouTube bot-block, cookies wali yt-dlp hi chalegi)'); }
        else {
            try {
                const r = await ytdlCoreVideo(url);
                if (r.buffer.length <= MAX_BYTES) return r;
                details.push('ytdl-core: TOO_BIG');
            } catch (e) { details.push('ytdl-core: ' + e.message); console.warn('[MEDIA-DL] ytdl-core video failed:', e.message); }
        }
    }
    const err = new Error('LOCAL_DOWNLOAD_FAILED');
    err.details = details;
    throw err;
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
    ip_block: {
        ur: 'YouTube ne server ka IP block kiya hai. Browser se cookies.txt export karke YTDLP_COOKIES_B64 env mein daalo.',
        en: 'YouTube has blocked the server IP. Export cookies.txt from your browser and put it in the YTDLP_COOKIES_B64 env.',
        ar: 'حجب يوتيوب عنوان IP الخاص بالخادم. صدّر cookies.txt من المتصفح وضعه في متغير YTDLP_COOKIES_B64.'
    },
    js_runtime: {
        ur: 'yt-dlp purana hai ya JS runtime nahi mila. Bot redeploy karo (yt-dlp update ho jayega).',
        en: 'yt-dlp is old or no JS runtime was found. Redeploy the bot (yt-dlp will update).',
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
        ur: 'YouTube se video nahi mili (YouTube ne block kiya ya library purani hai). Cookies lagao ya redeploy karo.',
        en: 'Video not found on YouTube (YouTube blocked it or the library is old). Add cookies or redeploy.',
        ar: 'لم يتم العثور على الفيديو على يوتيوب (حجبه يوتيوب أو المكتبة قديمة). أضف ملفات تعريف الارتباط أو أعد النشر.'
    },
    network: {
        ur: 'Server se internet/site nahi khul rahi (network ya timeout). .dltest chalao.',
        en: 'The server cannot reach the internet/site (network or timeout). Run .dltest.',
        ar: 'لا يستطيع الخادم الوصول إلى الإنترنت/الموقع (شبكة أو مهلة). شغّل .dltest.'
    },
    reason: { ur: 'Wajah:', en: 'Reason:', ar: 'السبب:' },
    dltest: { ur: '\n.dltest chalao.', en: '\nRun .dltest.', ar: '\nشغّل .dltest.' }
};
function explainError(e, lang) {
    const L = (lang === 'en' || lang === 'ar') ? lang : 'ur';
    const ex = (k) => (EXPLAIN_STR[k] && EXPLAIN_STR[k][L]) || EXPLAIN_STR[k].ur;
    const why = String((e && e.message) || '') + ' ' + JSON.stringify((e && e.details) || []);
    // asli error ki aakhri line (screenshot bhej kar wajah pata chal sake)
    const lastRaw = String(((e && e.details && e.details[e.details.length - 1]) || (e && e.message) || ''))
        .replace(/\s+/g, ' ').replace(/https?:\/\/\S+/g, '<link>').trim().slice(0, 170);
    const tail = lastRaw ? '\n📋 ' + lastRaw : '';

    if (/TOO_BIG|larger than max-filesize/i.test(why)) return ex('too_big');
    if (/YTDLP_UNAVAILABLE/i.test(why)) return ex('ytdlp_missing') + tail;
    if (/sign in to confirm|not a bot|login required|cookies|HTTP Error 4(03|29)|rate-limit|too many requests|requested content is not available/i.test(why)) return ex('ip_block') + tail;
    if (/n challenge|nsig|js runtime|javascript runtime|ejs|Signature solving/i.test(why)) return ex('js_runtime') + tail;
    if (/Private video|members-only|Video unavailable|has been removed|not available in your country/i.test(why)) return ex('private_video') + tail;
    if (/ffmpeg|ffprobe/i.test(why)) return ex('ffmpeg') + tail;
    if (/NO_OUTPUT_FILE/i.test(why)) return ex('no_output') + tail;
    if (/YTDL_CORE_MISSING|Status code: 4(10|29)|Could not extract functions/i.test(why)) return ex('yt_block') + tail;
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|getaddrinfo|Temporary failure in name resolution|Name or service not known|timed out|TIMEOUT/i.test(why)) return ex('network') + tail;
    return (tail ? ex('reason') + tail : '') + ex('dltest');
}

// .dltest: yt-dlp / ffmpeg / JS runtime / cookies ki haalat + ek asli test (download kiye bina)
async function diagnose(url) {
    const out = [];
    let bin = null;
    try { bin = await ensureYtDlp(); out.push('✅ yt-dlp: ' + bin); }
    catch (e) { out.push('❌ yt-dlp nahi mila/install nahi hua: ' + String(e.message).slice(0, 120)); }
    if (bin) {
        try {
            const v = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000 });
            out.push('   version: ' + String(v.stdout || v.stderr || '?').trim().slice(0, 40));
        } catch (_) {}
        out.push(JS_RUNTIME_ARGS.length ? '✅ JS runtime: node' : '⚠️ JS runtime: yt-dlp ko --js-runtimes nahi mila (purana yt-dlp?)');
    }
    try {
        const f = ffmpegLocation();
        const r = spawnSync(f, ['-version'], { encoding: 'utf8', timeout: 10000 });
        out.push(r.status === 0 ? '✅ ffmpeg theek' : '❌ ffmpeg nahi chala');
    } catch (_) { out.push('❌ ffmpeg nahi mila'); }
    const cs = cookiesStatus();
    out.push(cs.found
        ? `✅ cookies: lagi hui hain (${cs.source}, ${cs.count} cookies)`
        : cs.reason === 'MISSING'
            ? 'ℹ️ cookies: nahi (YouTube block kare to zaroori — YTDLP_COOKIES_B64 mein cookies.txt ka base64 daalo)'
            : cs.reason === 'INVALID_FORMAT'
                ? `⚠️ cookies: ${cs.source || '?'} — format theek nahi (Netscape cookies.txt chahiye: header + youtube/google domain)`
                : cs.reason === 'NO_AUTH_COOKIE'
                    ? `⚠️ cookies: ${cs.source || '?'} — login cookie (SID/HSID) nahi mili (${cs.count} cookies) — browser se dobara export karo`
                    : `⚠️ cookies: ${cs.source || '?'} — file nahi mili (${cs.reason})`);
    if (bin && url) {
        try {
            const r = await run(bin, [...baseArgs(), '--simulate', '-f', 'bestaudio/best', '--no-playlist', url], 60000);
            out.push('✅ YouTube test: video info mil gayi (download chal sakta hai)');
        } catch (e) {
            const tail = String(e.message || e).replace(/\s+/g, ' ').replace(/https?:\/\/\S+/g, '<link>').slice(-300);
            out.push('❌ YouTube test fail:\n' + tail);
        }
    }
    // Report aam string ki tarah use hoti hai (dltest reply karta hai), lekin
    // .cookies par status object bhi hota hai taake .dltest use render kar sake.
    // (cookiesStatus() se bhi seedha mil jata hai.)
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

async function downloadFullVideoFile(url, opts = {}) {
    const maxBytes = opts.maxBytes || 250 * 1024 * 1024;
    const ladder = opts.heights || [480, 360, 240, 144];
    const bin = await ensureYtDlp();
    const dir = path.join(os.tmpdir(), 'ahmad-full-' + crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} };
    const errors = [];
    for (const h of ladder) {
        try {
            for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true });
            await tryClients(url, extra => runDl(bin, [
                ...baseArgsFile(maxBytes), ...extra,
                '-f', `bv*[vcodec^=avc1][height<=${h}]+ba[ext=m4a]/b[vcodec^=avc1][height<=${h}][ext=mp4]/bv*[height<=${h}][ext=mp4]+ba[ext=m4a]/b[height<=${h}][ext=mp4]/b[height<=${h}]/b`,
                '--merge-output-format', 'mp4',
                '-o', path.join(dir, 'video.%(ext)s'),
                url
            ], opts.timeoutMs || 20 * 60 * 1000));
            let file = pickOutput(dir, ['.mp4', '.mkv', '.webm', '.mov']);
            if (!file) throw new Error('NO_OUTPUT_FILE');
            file = await makeWhatsAppMp4(file);
            const size = fs.statSync(file).size;
            if (size > maxBytes) throw new Error('TOO_BIG');
            return { path: file, size, height: h, duration: probeDuration(file), cleanup };
        } catch (e) {
            errors.push(`${h}p: ${e.message} ${JSON.stringify(e.details || [])}`);
            console.warn(`[MEDIA-DL] full video ${h}p failed:`, e.message);
        }
    }
    if (isYoutubeUrl(url)) {
        // Bot-block par ytdl-core skip — uske paas cookies nahi, wahi ghalti karega.
        if (isBotBlockError({ message: errors.join(' ') })) {
            errors.push('ytdl-core: skipped (YouTube bot-block, cookies wali yt-dlp hi chalegi)');
        } else {
            try {
                const r = await ytdlCoreVideo(url);
                // FIX: buffer wala fallback 100 MB par cap — is se zyada RAM mein na lo
                if (r.buffer.length > 100 * 1024 * 1024) { errors.push('ytdl-core: TOO_BIG'); }
                else {
                    const file = path.join(dir, 'core.mp4');
                    fs.writeFileSync(file, r.buffer);
                    return { path: file, size: r.buffer.length, height: 360, duration: probeDuration(file), cleanup };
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
                return { path: file, size: r.buffer.length, height: 360, duration: probeDuration(file), cleanup };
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
    return downloadVideo(url, 720);
}

module.exports = { withTimeout, makeWhatsAppMp4, diagnose, explainError, ensureYtDlp, ffmpegLocation, isYoutubeUrl, downloadAudio, downloadVideo, downloadAnyVideo, downloadFullVideoFile, probeDuration, apiFallbackVideo, apiFallbackAudio, searchViaYtDlp, searchYouTube, cookiesFile, cookiesSourceName, cookiesStatus, isBotBlockError, COOKIE_ENV_ALL, MAX_BYTES };
