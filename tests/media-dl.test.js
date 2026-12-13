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
        lines.push(`.youtube.com\tTRUE\t/\tTRUE\t1770000000\tCONSENT${i}\tYES+cb.${'x'.repeat(20)}-${i}`);
    }
    const names = withAuth
        ? ['SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID']
        : ['PREF', 'VISITOR_INFO1_LIVE', 'YSC'];
    for (const n of names) lines.push(`.youtube.com\tTRUE\t/\tTRUE\t1770000000\t${n}\t${'v'.repeat(32)}`);
    return lines.join('\n') + '\n';
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function clearCookieEnv() {
    for (const name of mediaDl.COOKIE_ENV_ALL) delete process.env[name];
}

test.beforeEach(() => { clearCookieEnv(); });
test.afterEach(() => { clearCookieEnv(); });

test('YT_CLIENTS ladder: v31 list + cookies ke saath web-family', () => {
    assert.deepEqual(mediaDl.YT_CLIENTS, [null, 'android_vr', 'tv', 'web_safari', 'mweb', 'tv_simply']);
    assert.deepEqual(mediaDl.YT_CLIENTS_COOKIES, [null, 'mweb', 'web_safari', 'android_vr', 'tv']);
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

test('explainError ip_block: cookies nahi to asli wajah MISSING dikhata hai', () => {
    const msg = mediaDl.explainError(new Error("Sign in to confirm you're not a bot"), 'en');
    assert.match(msg, /YouTube has blocked the server IP/);
    assert.match(msg, /MISSING/);
});

test('explainError ip_block: ghalat path ho to PATH_NOT_FOUND dikhata hai', () => {
    process.env.YTDLP_COOKIES = '/tmp/does-not-exist-xyz-12345/cookies.txt';
    const msg = mediaDl.explainError(new Error('HTTP Error 403: Forbidden'), 'ur');
    assert.match(msg, /PATH_NOT_FOUND/);
});

test('explainError ip_block: auth cookie na ho to NO_AUTH_COOKIE dikhata hai', () => {
    process.env.YTDLP_COOKIES = makeCookiesText(false);
    const msg = mediaDl.explainError(new Error('Sign in to confirm you are not a bot'), 'en');
    assert.match(msg, /NO_AUTH_COOKIE/);
});

test('explainError ip_block: cookies lagi hon to koi cookie-wajah nahi dikhata', () => {
    process.env.YTDLP_COOKIES_B64 = b64(makeCookiesText(true));
    const msg = mediaDl.explainError(new Error("Sign in to confirm you're not a bot"), 'en');
    assert.match(msg, /YouTube has blocked the server IP/);
    assert.doesNotMatch(msg, /MISSING|PATH_NOT_FOUND|NO_AUTH_COOKIE|INVALID_FORMAT|Cookie problem/);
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
