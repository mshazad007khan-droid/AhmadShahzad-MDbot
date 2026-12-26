'use strict';
// tests/media-dl.test.js — YouTube IP-block / slow-song fixes (Part 2).
// node:test + node:assert only. Is working copy mein node_modules nahi hai,
// is liye lib/media-dl.js ka top-level `axios` require yahan stub hai
// (tests/antivv.test.js wala Module._load pattern). Koi network / yt-dlp /
// YouTube call nahi hoti — searchYouTube ko _deps se fake search milti hai.
// Cookie CONTENT kabhi log/test output mein nahi — sirf source + count.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('module');

// DATA_DIR temp (asli data dir / repo cookies.txt scan na ho) — require se pehle.
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'media-dl-test-'));
process.env.DATA_DIR = path.join(tmpBase, 'data');
delete process.env.SESSION_DIR;
delete process.env.RAILWAY_VOLUME_MOUNT_PATH;

const origLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === '../config') return { BOT_NAME: 'TestBot' };   // vidhelper ke liye (dotenv wala asli config test mein nahi)
    if (req === 'axios') {
        return {
            get: async () => { throw new Error('axios stub: network disabled in tests'); },
            post: async () => { throw new Error('axios stub: network disabled in tests'); }
        };
    }
    return origLoad.call(this, req, ...rest);
};
const mediaDl = require('../lib/media-dl');
Module._load = origLoad;

// Asli browser export jaisa Netscape cookies.txt (kaafi lamba taake base64
// 512 chars se zyada ho — chhota export bhi waise hi hota hai).
function makeCookiesText(withAuth = true) {
    const lines = ['# Netscape HTTP Cookie File', '# https://curl.se/docs/http-cookies.html'];
    for (let i = 0; i < 8; i++) {
        lines.push(`.youtube.com\tTRUE\t/\tTRUE\t1893456000\tCONSENT${i}\tYES+cb.${'x'.repeat(20)}-${i}`);
    }
    const names = withAuth
        ? ['SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID']
        : ['PREF', 'VISITOR_INFO1_LIVE', 'YSC'];
    for (const n of names) lines.push(`.youtube.com\tTRUE\t/\tTRUE\t1893456000\t${n}\t${'v'.repeat(32)}`);
    return lines.join('\n') + '\n';
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function clearCookieEnv() {
    for (const name of mediaDl.COOKIE_ENV_ALL) delete process.env[name];
}

test.beforeEach(() => { clearCookieEnv(); });
test.afterEach(() => { clearCookieEnv(); });

test('Media v2 ladder: POT ho to mweb, na ho to sirf POT-free clients', () => {
    assert.deepEqual(mediaDl.clientLadder({ cookies: true, pot: true }),
        [null, 'mweb', 'tv_samsung', 'visionos', 'android_vr', 'web_embedded', 'web_safari', 'tv']);
    assert.deepEqual(mediaDl.clientLadder({ cookies: false, pot: true }),
        [null, 'mweb', 'android_vr', 'web_embedded', 'tv_samsung', 'visionos', 'web_safari', 'tv']);
    // POT ke baghair mweb/web nahi (GVS token na ho to formats skip hote hain)
    for (const cookies of [true, false]) {
        const l = mediaDl.clientLadder({ cookies, pot: false });
        assert.ok(!l.includes('mweb') && !l.includes('web'), 'POT-free ladder mein mweb/web nahi hona chahiye');
        assert.ok(l.includes('android_vr') && l.includes('web_embedded') && l.includes('tv_samsung') && l.includes('visionos'));
    }
});

// ── v32: hedged search ──
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

test('firstNonEmpty: primary jaldi de to secondary kabhi nahi chalta', async () => {
    let secondCalled = false;
    const r = await mediaDl.firstNonEmpty(async () => [{ id: 1 }], async () => { secondCalled = true; return [{ id: 2 }]; }, 50);
    await sleep(80);
    assert.deepEqual(r, [{ id: 1 }]);
    assert.equal(secondCalled, false);
});

test('firstNonEmpty: primary slow ho to secondary delay ke baad saath chalta hai aur jeet jata hai', async () => {
    const t0 = Date.now();
    const r = await mediaDl.firstNonEmpty(async () => { await sleep(600); return [{ id: 1 }]; }, async () => [{ id: 2 }], 50);
    assert.deepEqual(r, [{ id: 2 }]);
    assert.ok(Date.now() - t0 < 400, 'secondary ke liye primary ka poora intezar nahi hona chahiye');
});

test('firstNonEmpty: primary khaali / error ho to foran secondary', async () => {
    const r1 = await mediaDl.firstNonEmpty(async () => null, async () => [{ id: 2 }], 5000);
    assert.deepEqual(r1, [{ id: 2 }]);
    const r2 = await mediaDl.firstNonEmpty(async () => { throw new Error('x'); }, async () => [{ id: 3 }], 5000);
    assert.deepEqual(r2, [{ id: 3 }]);
});

test('firstNonEmpty: dono khaali hon to [] (hang nahi)', async () => {
    const r = await mediaDl.firstNonEmpty(async () => null, async () => { throw new Error('y'); }, 5000);
    assert.deepEqual(r, []);
});

test('searchYouTube: cookies hon aur yt-dlp slow ho to yt-search bhi saath chalta hai', async () => {
    process.env.YTDLP_COOKIES = b64(makeCookiesText(true));
    process.env.SEARCH_HEDGE_MS = '30';
    try {
        const res = await mediaDl.searchYouTube('test song', {
            ytSearch: async () => ({ videos: [{ videoId: 'yts1', title: 'YTS' }] }),
            viaYtDlp: async () => { await sleep(800); return [{ videoId: 'dlp1', title: 'DLP' }]; }
        });
        assert.equal(res[0].videoId, 'yts1');
    } finally { delete process.env.SEARCH_HEDGE_MS; }
});

test('YTDLP_COOKIES mein base64 cookies text resolve hota hai', () => {
    process.env.YTDLP_COOKIES = b64(makeCookiesText(true));
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
    assert.equal(cs.source, 'YTDLP_COOKIES (base64)');
    assert.equal(cs.count, 13);
    assert.ok(mediaDl.cookiesFile(), 'cookiesFile() ko tmp file ka path dena chahiye');
});

test('YTDLP_COOKIES mein plain cookies.txt text resolve hota hai', () => {
    process.env.YTDLP_COOKIES = makeCookiesText(true);
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
    assert.equal(cs.source, 'YTDLP_COOKIES (text)');
    assert.equal(cs.count, 13);
});

test('YTDLP_COOKIES mein maujood-na-hone wala path ab bhi PATH_NOT_FOUND hai', () => {
    process.env.YTDLP_COOKIES = '/tmp/does-not-exist-xyz-12345/cookies.txt';
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, false);
    assert.equal(cs.reason, 'PATH_NOT_FOUND');
    assert.equal(cs.source, 'YTDLP_COOKIES (path)');
});

test('YTDLP_COOKIES mein bekaar text INVALID_FORMAT hai (path nahi)', () => {
    process.env.YTDLP_COOKIES = 'hello world';
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, false);
    assert.equal(cs.reason, 'INVALID_FORMAT');
});

test('auth cookie ke baghair cookies NO_AUTH_COOKIE batati hain', () => {
    process.env.YTDLP_COOKIES = makeCookiesText(false);
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, false);
    assert.equal(cs.reason, 'NO_AUTH_COOKIE');
});

test('searchYouTube: cookies hon to viaYtDlp primary, fast ho to secondary nahi chalta (hedged)', async () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const order = [];
    const deps = {
        ytSearch: async () => { order.push('ytSearch'); return { videos: [{ videoId: 'yts1', title: 'YTS' }] }; },
        viaYtDlp: async () => { order.push('viaYtDlp'); return { videoId: 'dlp1', title: 'DLP' }; }
    };
    const res = await mediaDl.searchYouTube('test song', deps);
    assert.deepEqual(order, ['viaYtDlp']);
    assert.equal(res.length, 1);
    assert.equal(res[0].videoId, 'dlp1');
});

test('searchYouTube: viaYtDlp khaali ho to ytSearch results jeet-te hain', async () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const order = [];
    const deps = {
        ytSearch: async () => { order.push('ytSearch'); return { videos: [{ videoId: 'yts1', title: 'YTS' }] }; },
        viaYtDlp: async () => { order.push('viaYtDlp'); return null; }
    };
    const res = await mediaDl.searchYouTube('test song', deps);
    assert.deepEqual(order.sort(), ['viaYtDlp', 'ytSearch']);
    assert.equal(res[0].videoId, 'yts1');
});

test('searchYouTube: cookies na hon to ytSearch primary, slow ho to viaYtDlp hedge jeet-ta hai', async () => {
    const order = [];
    process.env.SEARCH_HEDGE_MS = '30';
    const deps = {
        ytSearch: async () => { order.push('ytSearch'); await new Promise(r => setTimeout(r, 200)); return { videos: [{ videoId: 'yts1', title: 'YTS' }] }; },
        viaYtDlp: async () => { order.push('viaYtDlp'); return [{ videoId: 'dlp1', title: 'DLP' }, { videoId: 'dlp2', title: 'DLP2' }]; }
    };
    const res = await mediaDl.searchYouTube('test song', deps);
    delete process.env.SEARCH_HEDGE_MS;
    assert.deepEqual(order.sort(), ['viaYtDlp', 'ytSearch']);
    assert.equal(res.length, 2);
    assert.equal(res[0].videoId, 'dlp1');
});

test('searchYouTube: ytSearch khaali ho to viaYtDlp results jeet-te hain', async () => {
    const order = [];
    const deps = {
        ytSearch: async () => { order.push('ytSearch'); return { videos: [] }; },
        viaYtDlp: async () => { order.push('viaYtDlp'); return { videoId: 'dlp1', title: 'DLP' }; }
    };
    const res = await mediaDl.searchYouTube('test song', deps);
    assert.deepEqual(order.sort(), ['viaYtDlp', 'ytSearch']);
    assert.equal(res[0].videoId, 'dlp1');
});

test('searchYouTube: dono khaali hon to khaali array', async () => {
    const deps = {
        ytSearch: async () => ({ videos: [] }),
        viaYtDlp: async () => null
    };
    const res = await mediaDl.searchYouTube('test song', deps);
    assert.deepEqual(res, []);
});

test('explainError ip_block: cookies bilkul nahi to short IP block + owner ko batao, env instruction nahi', () => {
    const msg = mediaDl.explainError(new Error("Sign in to confirm you're not a bot"), 'en');
    assert.match(msg, /YouTube has blocked the server IP/);
    assert.match(msg, /Tell the owner/);
    assert.doesNotMatch(msg, /MISSING|YTDLP_COOKIES_B64|export/i);
});

test('explainError ip_block: cookies env mein hon lekin auth na ho to "missing" nahi, purani cookies shak', () => {
    process.env.YTDLP_COOKIES = makeCookiesText(false);
    const msg = mediaDl.explainError(new Error('Sign in to confirm you are not a bot'), 'ur');
    assert.match(msg, /Cookies purani lag rahi hain, owner ko batao/);
    assert.doesNotMatch(msg, /missing|NO_AUTH_COOKIE|YTDLP_COOKIES_B64/i);
});

test('explainError ip_block: auth expiry guzri cookies par bhi "cookies missing" nahi', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true).replace(/1893456000/g, '1000000000'));
    const msg = mediaDl.explainError(new Error('HTTP Error 403: Forbidden'), 'ur');
    assert.match(msg, /Cookies purani lag rahi hain, owner ko batao/);
    assert.doesNotMatch(msg, /missing|EXPIRED|YTDLP_COOKIES_B64/i);
});

test('explainError ip_block: cookies lagi hon to "cookies lagao" nahi, purani/rotate wajah', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const msg = mediaDl.explainError(new Error("Sign in to confirm you're not a bot"), 'en');
    assert.match(msg, /YouTube has blocked this for now/);
    assert.doesNotMatch(msg, /MISSING|PATH_NOT_FOUND|NO_AUTH_COOKIE|INVALID_FORMAT|Cookie problem|put it in the YTDLP_COOKIES_B64/);
});


test('cookies: header ke baghair tab-format export bhi valid hai', () => {
    const noHeader = makeCookiesText(true).split('\n').filter(l => !l.startsWith('#')).join('\n');
    process.env.YTDLP_COOKIES_B64 = b64(noHeader);
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
});

test('cookies: base64url + whitespace wala base64 bhi decode hota hai', () => {
    const urlSafe = Buffer.from(makeCookiesText(true), 'utf8').toString('base64url');
    process.env.YTDLP_COOKIES_B64 = urlSafe.slice(0, 100) + '\n ' + urlSafe.slice(100);
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
});

// ── .dltest diagnose(): hamesha report, bandha waqt, wajah + natija ──
function diagDeps(over = {}) {
    return {
        ensureYtDlp: async () => '/fake/yt-dlp',
        run: async (bin, args) => {
            if (args.includes('--version')) return { out: '2026.01.01\n', err: '' };
            if (args.includes('-version')) return { out: 'ffmpeg version 6.0', err: '' };
            return { out: '', err: '' };
        },
        searchMany: async () => [{ id: 'a' }, { id: 'b' }],
        cookiesStatus: () => ({ found: true, source: 'YTDLP_COOKIES_B64', count: 13, reason: 'OK', authNames: ['SID', 'HSID'], expiredAuth: 0 }),
        potStatus: () => ({ status: 'ready', url: 'http://127.0.0.1:4416', version: '2.0.2' }),
        tryClients: async (url, fn) => fn(['--extractor-args', 'youtube:player_client=mweb'], 25000),
        ...over
    };
}

test('diagnose: sab theek ho to natija "sab theek" + client + search count', async () => {
    const r = await mediaDl.diagnose('https://www.youtube.com/watch?v=x', diagDeps());
    const s = String(r);
    assert.match(s, /Search test: 2 results/);
    assert.match(s, /YouTube test: video info mil gayi \(client: mweb/);
    assert.match(s, /Natija: sab theek hai/);
    assert.match(s, /Kul waqt:/);
    assert.equal(r.cookies.found, true);
});

test('diagnose: cookies lagi hon phir bhi bot-block = cookies_or_ip natija', async () => {
    const deps = diagDeps({
        tryClients: async () => {
            const e = new Error('yt-dlp exit 1: Sign in to confirm you are not a bot');
            e.details = ['default: Sign in to confirm you are not a bot', 'mweb: HTTP Error 403'];
            throw e;
        }
    });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /YouTube test fail.*wajah: cookies_or_ip/);
    assert.match(s, /cookies purani\/rotate ho gayi hain ya server IP sakht block/);
});

test('diagnose: cookies na hon + bot-block = IP block natija', async () => {
    const deps = diagDeps({
        cookiesStatus: () => ({ found: false, source: null, count: 0, reason: 'MISSING' }),
        tryClients: async () => { throw new Error('Sign in to confirm you are not a bot'); }
    });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /Natija: IP block lagta hai aur cookies bhi nahi lagi/);
});

test('diagnose: yt-dlp na mile to bhi report + natija (throw nahi)', async () => {
    const deps = diagDeps({ ensureYtDlp: async () => { throw new Error('YTDLP_UNAVAILABLE'); } });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /yt-dlp nahi mila/);
    assert.match(s, /Natija: yt-dlp ka masla hai/);
});

test('classifyDiagError: classes sahi pehchanta hai', () => {
    assert.equal(mediaDl.classifyDiagError('HTTP Error 429: Too Many Requests', false), 'ip_block_no_cookies');
    assert.equal(mediaDl.classifyDiagError('The provided YouTube account cookies are no longer valid', true), 'cookies_or_ip');
    assert.equal(mediaDl.classifyDiagError('getaddrinfo ENOTFOUND www.youtube.com', true), 'network');
    assert.equal(mediaDl.classifyDiagError('TIMEOUT', true), 'timeout');
    assert.equal(mediaDl.classifyDiagError('Private video. Sign in if you have been granted access', true), 'private_video');
    assert.equal(mediaDl.classifyDiagError('Requested format is not available', true), 'no_formats');
    assert.equal(mediaDl.classifyDiagError('NO_OUTPUT_FILE', true), 'format');
});

// ── Format selectors: ultimate fallbacks, storyboard bahar ──
test('AUDIO_FORMAT: caps pehle, ba/b/worst fallbacks aakhir mein', () => {
    const f = mediaDl.AUDIO_FORMAT;
    assert.match(f, /^ba\[ext=m4a\]\[abr<=\?128\]/);
    assert.match(f, /\/ba\/b\[ext=mp4\]\/b\/bv\*\+ba\/worst\[acodec!=none\]\/worst\[vcodec!=none\]$/);
});

test('videoFormat: 480 progressive pehle, 720 merged pehle, dono worst fallback par khatam', () => {
    assert.match(mediaDl.videoFormat(480), /^b\[vcodec\^=avc1\]\[height<=\?480\]\[ext=mp4\]/);
    assert.match(mediaDl.videoFormat(720), /^bv\*\[vcodec\^=avc1\]\[height<=\?720\]\+ba\[ext=m4a\]/);
    for (const h of [240, 360, 480, 720]) {
        assert.match(mediaDl.videoFormat(h), /\/bv\*\+ba\/b\/worst\[vcodec!=none\]$/);
        assert.match(mediaDl.videoFormat(h), new RegExp(`height<=\\?${h}`));
    }
});

test('diagnose: YouTube test asli AUDIO_FORMAT use karta hai', async () => {
    let seenArgs = null;
    const deps = diagDeps({
        run: async (bin, args) => {
            if (args.includes('--version')) return { out: '2026.01.01\n', err: '' };
            if (args.includes('-version')) return { out: 'ffmpeg version 6.0', err: '' };
            seenArgs = args;
            return { out: '', err: '' };
        }
    });
    await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps);
    const fi = seenArgs.indexOf('-f');
    assert.ok(fi !== -1);
    assert.equal(seenArgs[fi + 1], mediaDl.AUDIO_FORMAT);
});

test('diagnose: sab clients format-unavailable = no_formats natija + har client dikhta hai', async () => {
    const deps = diagDeps({
        tryClients: async () => {
            const e = new Error('yt-dlp exit 1: ERROR: [youtube] x: Requested format is not available');
            e.details = [
                'default: yt-dlp exit 1: Requested format is not available',
                'mweb: yt-dlp exit 1: Requested format is not available',
                'web_safari: yt-dlp exit 1: Requested format is not available',
                'android_vr: yt-dlp exit 1: Requested format is not available',
                'tv: yt-dlp exit 1: Requested format is not available'
            ];
            throw e;
        }
    });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /wajah: no_formats, 5 client errors/);
    for (const c of ['default', 'mweb', 'web_safari', 'android_vr', 'tv']) assert.match(s, new RegExp('• ' + c + ':'));
    assert.match(s, /playable formats hi nahi de raha/);
});

test('explainError: format fail + cookies lagi hon to "cookies lagao" nahi, asli wajah + yt-dlp line', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const e = new Error('LOCAL_DOWNLOAD_FAILED');
    e.details = [
        'android_vr: yt-dlp exit 1: ERROR: [youtube] x: Requested format is not available',
        'backend1.tioo.eu.org: no link'
    ];
    const msg = mediaDl.explainError(e, 'ur');
    assert.match(msg, /YouTube abhi video nahi de raha/);
    assert.doesNotMatch(msg, /YTDLP_COOKIES_B64 env mein daalo/);
    // User ko raw yt-dlp/provider tail NAHI jana chahiye — short error.
    assert.doesNotMatch(msg, /Requested format is not available|no link|yt-dlp exit/);
    assert.ok(msg.length <= 220 && msg.split('\n').length <= 2, 'error short hona chahiye: ' + msg);
});


// ── Hedged download race: .song late wala masla ──
test('raceHedged: primary fast ho to fallback kabhi nahi chalta', async () => {
    let fb = false;
    const r = await mediaDl.raceHedged(async () => ({ buffer: Buffer.from('a') }),
        [['api', async () => { fb = true; return { buffer: Buffer.from('b') }; }]], 50);
    await sleep(80);
    assert.equal(r.buffer.toString(), 'a');
    assert.equal(fb, false);
});

test('raceHedged: primary slow/blocked ho to fallback hedge ke baad jeet jata hai', async () => {
    const t0 = Date.now();
    const r = await mediaDl.raceHedged(async () => { await sleep(2000); throw new Error('Requested format is not available'); },
        [['api', async () => ({ buffer: Buffer.from('fast') })]], 50);
    assert.equal(r.buffer.toString(), 'fast');
    assert.ok(Date.now() - t0 < 1000, 'blocked YouTube ka poora intezar nahi hona chahiye');
});

test('raceHedged: primary fail ho to fallback foran (hedge ka intezar nahi)', async () => {
    const t0 = Date.now();
    const r = await mediaDl.raceHedged(async () => { throw new Error('no formats'); },
        [['soundcloud', async () => ({ buffer: Buffer.from('sc') })]], 60000);
    assert.equal(r.buffer.toString(), 'sc');
    assert.ok(Date.now() - t0 < 1000);
});

test('raceHedged: sab fail hon to details ke saath error', async () => {
    await assert.rejects(
        mediaDl.raceHedged(async () => { throw new Error('Requested format is not available'); },
            [['api', async () => { throw new Error('no link'); }]], 10),
        (e) => { assert.match(JSON.stringify(e.details), /Requested format/); assert.match(JSON.stringify(e.details), /no link/); return true; }
    );
});

test('isNoFormatsError + nodeMajor', () => {
    assert.equal(mediaDl.isNoFormatsError(new Error('Requested format is not available')), true);
    assert.equal(mediaDl.isNoFormatsError(new Error('HTTP Error 403')), false);
    assert.ok(mediaDl.nodeMajor() >= 18);
});

test('diagnose: Node version + EJS + PO token lines aati hain', async () => {
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', diagDeps()));
    assert.match(s, /JS runtime: node v/);
    assert.match(s, /EJS solver:/);
    assert.match(s, /PO token:/);
});


test('explainError: n challenge par Node purana wala short message, raw warning nahi', () => {
    const e = new Error('LOCAL_DOWNLOAD_FAILED');
    e.details = ['default: yt-dlp exit 1: WARNING: [youtube] x: n challenge solving failed: Some formats may be missing. Ensure you have a supported JavaScript runtime'];
    const msg = mediaDl.explainError(e, 'ur');
    assert.match(msg, /Node purana hai/);
    assert.match(msg, /Node 22/);
    assert.doesNotMatch(msg, /n challenge|WARNING|yt-dlp exit/);
    assert.ok(msg.length <= 220);
});

test('diagnose verdict: js_runtime par Node 22 wala natija, yt-dlp purana nahi', async () => {
    const deps = diagDeps({
        tryClients: async () => {
            const e = new Error('yt-dlp exit 1: WARNING: n challenge solving failed');
            e.details = ['default: n challenge solving failed'];
            throw e;
        }
    });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /Node purana hai — Node 22 par redeploy/);
    assert.doesNotMatch(s, /yt-dlp purana hai/);
});


// ── Speed: warm pool caps/TTL/no-repeat + faststart skip ──
test('warm pool: prunePoolItems TTL + kul cap par purani pehle bahar', () => {
    process.env.WARM_POOL = '0';
    Module._load = function (req, ...rest) { if (req === '../config') return { BOT_NAME: 'TestBot' }; return origLoad.call(this, req, ...rest); };
    const vh = require('../lib/vidhelper');
    Module._load = origLoad;
    const now = Date.now();
    const items = [
        { cat: 'sad', id: 'old', file: 'a.mp4', size: 10, at: now - 7 * 3600 * 1000 },
        { cat: 'sad', id: 'big', file: 'b.mp4', size: 30 * 1024 * 1024, at: now },
        { cat: 'sad', id: 'x1', file: 'c.mp4', size: 100, at: now - 3000 },
        { cat: 'sad', id: 'x2', file: 'd.mp4', size: 100, at: now - 2000 },
        { cat: 'sad', id: 'x3', file: 'e.mp4', size: 100, at: now - 1000 }
    ];
    // TTL wala aur per-file cap se bada bahar; kul cap 250 par sab se purani bahar
    const kept = vh.prunePoolItems(items, now, 250, 6 * 3600 * 1000);
    assert.deepEqual(kept.map(i => i.id), ['x2', 'x3']);
    assert.ok(vh.POOL_MAX_BYTES <= 300 * 1024 * 1024);
    assert.ok(vh.POOL_FILE_MAX <= 25 * 1024 * 1024);
});

test('warm pool: pickPoolItem lagatar wahi video nahi deta', () => {
    Module._load = function (req, ...rest) { if (req === '../config') return { BOT_NAME: 'TestBot' }; return origLoad.call(this, req, ...rest); };
    const vh = require('../lib/vidhelper');
    Module._load = origLoad;
    const items = [
        { cat: 'couple', id: 'same', file: 'a.mp4', size: 10, at: 1 },
        { cat: 'couple', id: 'other', file: 'b.mp4', size: 10, at: 2 },
        { cat: 'sad', id: 'zzz', file: 'c.mp4', size: 10, at: 3 }
    ];
    for (let i = 0; i < 20; i++) assert.equal(vh.pickPoolItem(items, 'couple', 'same').id, 'other');
    assert.equal(vh.pickPoolItem(items, 'cartoon', null), null);
    for (const c of ['cartoon', 'romance', 'couple', 'sad', 'islamicvid', 'naat', 'videosong'])
        assert.ok(vh.POOL_CATS[c], c + ' pool category maujood hai');
});

test('isFaststartMp4: moov pehle ho to true, mdat pehle ho to false', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faststart-'));
    const a = path.join(dir, 'a.mp4'); fs.writeFileSync(a, Buffer.concat([Buffer.from('xxxxftypisom'), Buffer.from('moov'), Buffer.alloc(100), Buffer.from('mdat')]));
    const b = path.join(dir, 'b.mp4'); fs.writeFileSync(b, Buffer.concat([Buffer.from('xxxxftypisom'), Buffer.from('mdat'), Buffer.alloc(100), Buffer.from('moov')]));
    assert.equal(mediaDl.isFaststartMp4(a), true);
    assert.equal(mediaDl.isFaststartMp4(b), false);
    assert.equal(mediaDl.isFaststartMp4(path.join(dir, 'nahi.mp4')), false);
});

// ── Fix4 speed P0 ──
test('Family3 hedge defaults: audio 3s, video 3.5s, search 2s; env override', () => {
    assert.deepEqual(mediaDl.HEDGE_DEFAULTS, { audio: 3000, video: 3500, search: 2000 });
    delete process.env.AUDIO_HEDGE_MS; delete process.env.VIDEO_HEDGE_MS; delete process.env.SEARCH_HEDGE_MS;
    assert.equal(mediaDl.hedgeMs('audio'), 3000);
    assert.equal(mediaDl.hedgeMs('video'), 3500);
    assert.equal(mediaDl.hedgeMs('search'), 2000);
    process.env.AUDIO_HEDGE_MS = '1234';
    try { assert.equal(mediaDl.hedgeMs('audio'), 1234); } finally { delete process.env.AUDIO_HEDGE_MS; }
});

test('Fix4 fullVideoHeights: [360,240,144], >35min seedha 240p, 480 kabhi nahi', () => {
    assert.deepEqual(mediaDl.fullVideoHeights(600), [360, 240, 144]);
    assert.deepEqual(mediaDl.fullVideoHeights(35 * 60), [360, 240, 144]);
    assert.deepEqual(mediaDl.fullVideoHeights(35 * 60 + 1), [240, 144]);
    assert.deepEqual(mediaDl.fullVideoHeights(undefined), [360, 240, 144]);
    assert.ok(!mediaDl.fullVideoHeights(7200).includes(480));
});

test('Fix4 raceHedged: last resort sequential — primary+API fail ke baad hi, ek-ek karke', async () => {
    const order = [];
    const r = await mediaDl.raceHedged(
        async () => { order.push('primary'); throw new Error('p fail'); },
        [['api', async () => { order.push('api'); throw new Error('api fail'); }]],
        10,
        [['soundcloud', async () => { order.push('soundcloud'); throw new Error('sc fail'); }],
         ['ytdl-core', async () => { order.push('ytdl-core'); return { buffer: Buffer.from('x') }; }]]
    );
    assert.equal(r._winner, 'ytdl-core');
    assert.deepEqual(order, ['primary', 'api', 'soundcloud', 'ytdl-core']);
});

test('Fix4 raceHedged: primary jeete to last resort kabhi nahi chalta', async () => {
    let lastCalled = false;
    const r = await mediaDl.raceHedged(
        async () => ({ buffer: Buffer.from('x') }),
        [['api', async () => ({ buffer: Buffer.from('y') })]],
        10,
        [['soundcloud', async () => { lastCalled = true; return { buffer: Buffer.from('z') }; }]]
    );
    await sleep(50);
    assert.equal(r._winner, 'yt-dlp');
    assert.equal(lastCalled, false);
});

test('Fix4 raceHedged: winner aane par loser ko AbortSignal milta hai', async () => {
    let loserSignal = null;
    const r = await mediaDl.raceHedged(
        async () => { await sleep(120); return { buffer: Buffer.from('slow') }; },
        [['api', async (signal) => { loserSignal = signal; return { buffer: Buffer.from('fast') }; }]],
        10,
        []
    );
    // api jeeta; primary ka signal abort hona chahiye — api ka apna bhi abort hota hai (win par sab)
    assert.equal(r._winner, 'api');
    assert.ok(loserSignal && loserSignal.aborted);
});

test('Fix4 chooseMovieFile: sabse chhoti adequate <=600MB, sabse bari nahi', () => {
    Module._load = function (req, ...rest) {
        if (req === 'axios') return { get: async () => { throw new Error('stub'); } };
        return origLoad.call(this, req, ...rest);
    };
    let movieDl;
    try { movieDl = require('../lib/movie-dl'); } finally { Module._load = origLoad; }
    const MB = 1048576;
    const cands = [
        { name: 'big.mp4', ext: '.mp4', size: 1400 * MB, length: 5400, compat: 1 },
        { name: 'mid.mp4', ext: '.mp4', size: 550 * MB, length: 5400, compat: 1 },
        { name: 'small.mp4', ext: '.mp4', size: 300 * MB, length: 5400, compat: 1 },
        { name: 'tiny.mp4', ext: '.mp4', size: 20 * MB, length: 120, compat: 1 }
    ];
    assert.equal(movieDl.chooseMovieFile(cands).name, 'small.mp4');
    assert.equal(movieDl.TARGET_BYTES, 600 * 1024 * 1024);
    // target ke andar koi na ho to sabse chhoti available
    assert.equal(movieDl.chooseMovieFile(cands.slice(0, 1).concat([{ name: 'huge.mp4', ext: '.mp4', size: 900 * MB, length: 5400, compat: 1 }])).name, 'huge.mp4');
    // mp4 tarjeeh chhoti mkv par
    assert.equal(movieDl.chooseMovieFile([
        { name: 'a.mkv', ext: '.mkv', size: 200 * MB, length: 5400, compat: 1 },
        { name: 'b.mp4', ext: '.mp4', size: 400 * MB, length: 5400, compat: 1 }
    ]).name, 'b.mp4');
});

// ── Family3 song/video speed ──
test('Family3 Piped caps: audio <=128k, video height cap ke andar', () => {
    const a = mediaDl.pickPipedAudio([
        { url: 'u160', bitrate: 160000 }, { url: 'u128', bitrate: 128000 },
        { url: 'u64', bitrate: 64000 }, { url: 'u256', bitrate: 256 }
    ]);
    assert.equal(a.url, 'u128');
    assert.equal(mediaDl.pickPipedAudio([{ url: 'x', bitrate: 320000 }, { url: 'y', bitrate: 160000 }]).url, 'y');
    assert.equal(mediaDl.pickPipedAudio([]), null);
    const v = mediaDl.pickPipedVideo([
        { url: 'v720', height: 720, mimeType: 'video/mp4' },
        { url: 'v360', height: 360, mimeType: 'video/mp4' },
        { url: 'v480only', height: 480, videoOnly: true, mimeType: 'video/mp4' },
        { url: 'v240', height: 240, mimeType: 'video/mp4' }
    ], 480);
    assert.equal(v.url, 'v360');
    assert.equal(mediaDl.pickPipedVideo([{ url: 'v720', height: 720, mimeType: 'video/mp4' }], 480), null);
});

test('Family3 disk cache: query normalize karke hit, search skip wala raasta', () => {
    const buf = Buffer.alloc(6000, 7);
    const video = { title: 'Test Song', url: 'https://www.youtube.com/watch?v=abcdefghijk', videoId: 'abcdefghijk', thumbnail: 'https://i.ytimg.com/x.jpg', timestamp: '3:00', author: { name: 'Singer' } };
    mediaDl.mediaCacheRememberQuery('audio', '  Test   SONG!! ', video, { buffer: buf, ext: 'm4a' });
    const hit = mediaDl.mediaCacheLookupQuery('audio', 'test song');
    assert.ok(hit && hit.cached === 'disk' && hit.ext === 'm4a');
    assert.equal(hit.buffer.length, 6000);
    assert.equal(hit.video.title, 'Test Song');
    assert.equal(mediaDl.mediaCacheLookupQuery('audio', 'koi aur gaana'), null);
    assert.equal(mediaDl.normalizeQuery('  Arijit—Singh  Song! '), 'arijit singh song');
    // video cache height ke hisab se alag
    mediaDl.mediaCacheRememberQuery('video', 'test video', video, { buffer: buf, ext: 'mp4' }, 480);
    assert.ok(mediaDl.mediaCacheLookupQuery('video', 'Test Video', 480));
    assert.equal(mediaDl.mediaCacheLookupQuery('video', 'Test Video', 360), null);
    // id-based key: youtu.be aur watch?v= ek hi cache
    assert.equal(mediaDl.mediaCacheKey('audio', 'https://youtu.be/abcdefghijk'),
        mediaDl.mediaCacheKey('audio', 'https://www.youtube.com/watch?v=abcdefghijk&t=5'));
});

test('Family3 thumbnail non-blocking: capWait slow card par 800ms se zyada nahi rokta', async () => {
    process.env.WARM_POOL = '0';
    Module._load = function (req, ...rest) { if (req === '../config') return { BOT_NAME: 'TestBot' }; return origLoad.call(this, req, ...rest); };
    const vh = require('../lib/vidhelper');
    Module._load = origLoad;
    const t0 = Date.now();
    await vh.capWait(new Promise(r => setTimeout(r, 5000)));
    assert.ok(Date.now() - t0 < 1500, 'card wait capped hona chahiye');
    const t1 = Date.now();
    await vh.capWait(Promise.resolve());
    assert.ok(Date.now() - t1 < 300, 'fast card foran');
});

test('Family3 song/video source: card cap 800ms, download card se pehle, ek SPEED line cache ke saath', () => {
    const song = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'song.js'), 'utf8');
    const video = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'video.js'), 'utf8');
    for (const src of [song, video]) {
        assert.match(src, /800/);
        assert.doesNotMatch(src, /sleep\(3000\)|setTimeout\(r => r\(-1\), 3000\)/);
        assert.equal((src.match(/speedLog\(/g) || []).length, 1);
        assert.match(src, /mediaCacheLookupQuery/);
    }
    assert.ok(song.indexOf('const acquireAudio') < song.indexOf('const cardP'), 'download pehle, card parallel');
    assert.ok(video.indexOf('const downloadP') < video.indexOf('const cardP'), 'download pehle, card parallel');
});

// ── Media v2 ──
test('Media v2: explainError cookies lagi hon to kabhi YTDLP_COOKIES_B64 dalne ko nahi kehta', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    for (const lang of ['ur', 'en', 'ar']) {
        const msg = mediaDl.explainError(new Error("Sign in to confirm you're not a bot"), lang);
        assert.doesNotMatch(msg, /YTDLP_COOKIES_B64|export/i, lang);
        assert.ok(msg.split('\n').length <= 2, 'short error: ' + lang);
    }
    assert.match(mediaDl.explainError(new Error('HTTP Error 403'), 'ur'), /YouTube ne abhi roka hai — cookies purani lag rahi hain/);
});

test('Media v2: cookiesStatus auth naam deta hai, value nahi', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
    assert.ok(cs.authNames.includes('SID') && cs.authNames.includes('__Secure-1PSID'));
    assert.doesNotMatch(JSON.stringify(cs), /vvvv/);
});

test('Media v2: rotated cookies save + resolver wahi uthata hai, nayi env par purani ignore', () => {
    const original = makeCookiesText(true);
    process.env.YTDLP_COOKIES_B64 = b64(original);
    assert.equal(mediaDl.cookiesStatus().rotated, false);
    const rotated = original.replace(/v{32}/g, 'r'.repeat(32));
    assert.equal(mediaDl.saveRotatedCookies(original, rotated), true);
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.rotated, true);
    assert.match(cs.source, /rotated/);
    // Nayi cookies env mein dalte hi purani rotated ignore
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true).replace(/CONSENT/g, 'CONSENX'));
    assert.equal(mediaDl.cookiesStatus().rotated, false);
});

test('Media v2: diagnose marker + PO token + auth naam + poori client error', async () => {
    const longErr = 'default: ' + 'x'.repeat(300) + ' Requested format is not available';
    const deps = diagDeps({
        tryClients: async () => { const e = new Error(longErr); e.details = [longErr]; throw e; }
    });
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', deps));
    assert.match(s, /Media v3/);
    assert.match(s, /PO token: bgutil provider ready \(v2\.0\.2\)/);
    assert.match(s, /auth: SID, HSID/);
    assert.ok(s.includes('x'.repeat(300)), 'client error truncate nahi honi chahiye');
});

test('Media v2: saare audio/video commands media-dl se jate hain (bypass nahi)', () => {
    const root = path.join(__dirname, '..');
    const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
    assert.match(read('plugins3/song.js'), /mediaDl\.downloadAudio/);      // .play/.song/.ytmp3
    assert.match(read('plugins3/video.js'), /mediaDl\.downloadVideo/);     // .video/.ytmp4
    assert.match(read('plugins3/video-pack.js'), /vidhelper/);              // cartoon/couple/romantic/sad/movie
    assert.match(read('lib/vidhelper.js'), /mediaDl\.downloadVideo/);
    assert.match(read('plugins/drama.js'), /mediaDl\./);                   // .drama
    assert.match(read('plugins2/drama.js'), /mediaDl\./);
    assert.match(read('plugins3/islamic-cartoon-dl.js'), /mediaDl\.downloadVideo/); // naat/islamic
    assert.match(read('plugins2/zz-movie.js'), /mediaDl\.downloadFullVideoFile/);   // .movie
    // song.js ka ulta hint bug wapis na aye
    const song = read('plugins3/song.js');
    assert.match(song, /cs\.envPresent/);
    assert.doesNotMatch(song, /cs\.found \? t\('song_hint_ipblock'\)/);
});

// ── Media v3 (cookies missing regression) ──
test('Media v3: env cookies + khaali/corrupt rotated copy = env hi jeet-ti hai', () => {
    const original = makeCookiesText(true);
    process.env.YTDLP_COOKIES_B64 = b64(original);
    // Corrupt rotated file + meta (Mongo blob se restore hui kharab copy jaisi)
    const rotFile = path.join(process.env.DATA_DIR, 'yt-cookies-rotated.txt');
    const rotMeta = path.join(process.env.DATA_DIR, 'yt-cookies-rotated.json');
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    fs.writeFileSync(rotFile, 'garbage not cookies');
    const crypto = require('node:crypto');
    const hash = crypto.createHash('sha256').update(original).digest('hex');
    fs.writeFileSync(rotMeta, JSON.stringify({ sourceHash: hash, at: Date.now() }));
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true, 'env cookies milni chahiyein');
    assert.equal(cs.rotated, false);
    assert.equal(cs.envPresent, true);
    assert.ok(cs.envNames.includes('YTDLP_COOKIES_B64'));
    assert.equal(cs.rotatedStatus, 'ignored');
    fs.rmSync(rotFile, { force: true }); fs.rmSync(rotMeta, { force: true });
});

test('Media v3: expiry guzri auth cookies wali rotated copy env ko nahi harati', () => {
    const original = makeCookiesText(true);
    process.env.YTDLP_COOKIES_B64 = b64(original);
    const dead = original.replace(/1893456000/g, '1000000000');
    assert.equal(mediaDl.saveRotatedCookies(original, dead), false, 'mari hui rotated save nahi honi chahiye');
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, true);
    assert.equal(cs.rotated, false);
});

test('Media v3: saari auth expiry guzri hon to wajah EXPIRED, MISSING nahi', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true).replace(/1893456000/g, '1000000000'));
    const cs = mediaDl.cookiesStatus();
    assert.equal(cs.found, false);
    assert.equal(cs.reason, 'EXPIRED_AUTH_COOKIE');
    assert.equal(cs.envPresent, true);
});

test('Media v3: quotes wali aur chhoti base64 env value bhi resolve hoti hai', () => {
    process.env.YTDLP_COOKIES_B64 = '"' + b64(makeCookiesText(true)) + '"';
    assert.equal(mediaDl.cookiesStatus().found, true);
});

test('Media v3: .play/.song ek hi plugin/resolver, diagnose env+rotated line deta hai', async () => {
    const root = path.join(__dirname, '..');
    const song = fs.readFileSync(path.join(root, 'plugins3/song.js'), 'utf8');
    assert.match(song, /alias: \['play'/);
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const s = String(await mediaDl.diagnose('https://www.youtube.com/watch?v=x', diagDeps({})));
    assert.match(s, /Media v3/);
    assert.match(s, /env cookies variable: hai \(YTDLP_COOKIES_B64\)/);
    assert.match(s, /rotated copy:/);
});


// ── .dltest short + hidden .dltestowner ──
test('dltestowner hidden hai, dltest short hai, non-owner ko mana', async () => {
    const root = path.join(__dirname, '..');
    for (const f of ['plugins/dltest.js', 'plugins2/dltest.js']) {
        const src = fs.readFileSync(path.join(root, f), 'utf8');
        assert.match(src, /pattern: 'dltestowner',\s*\n\s*dontAddCommandList: true,\s*\n\s*desc: '',/, f + ' hidden');
        assert.match(src, /pattern: 'dltest',/, f + ' dltest hai');
    }
    // Asli registry mein load karke visible list check (allmenu/carousel filter)
    const core = require('../ahmadcore');
    const load2 = Module._load;
    Module._load = function (req, ...rest) {
        if (req === 'axios') return { get: async () => { throw new Error('stub'); }, post: async () => { throw new Error('stub'); } };
        return load2.call(this, req, ...rest);
    };
    try { require('../plugins/dltest'); } finally { Module._load = load2; }
    const owner = core.findCommand('dltestowner');
    assert.ok(owner, 'dltestowner registered');
    assert.equal(owner.dontAddCommandList, true);
    assert.equal(owner.desc, '');
    const visible = core.commands.filter(c => c.pattern && !c.dontAddCommandList).map(c => c.pattern);
    assert.ok(!visible.includes('dltestowner'), 'menu/cmdlist mein nahi');
    assert.ok(visible.includes('dltest'), 'dltest visible short command hai');
    // Non-owner: short mana, diagnostic nahi
    const replies = [];
    const ctx = { isOwner: false, isCreator: false, q: '', reply: async (t) => { replies.push(String(t)); } };
    await owner.function({}, {}, {}, ctx);
    assert.match(replies.join('\n'), /Sirf bot owner/);
    assert.doesNotMatch(replies.join('\n'), /Media v3|cookies:/i);
    // .dltest aam user ko sirf short jawab, andar ki detail nahi
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const r2 = [];
    await core.findCommand('dltest').function({}, {}, {}, { isOwner: false, isCreator: false, reply: async (t) => { r2.push(String(t)); } });
    assert.equal(r2.length, 1);
    assert.ok(r2[0].split('\n').length <= 2, 'dltest short');
    assert.doesNotMatch(r2[0], /YTDLP_COOKIES|PO token|auth:|dltestowner/i);
});
