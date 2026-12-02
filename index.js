// FIX 34: crash handlers EARLY register karo — require('./main') se pehle bhi,
// taake boot ke dauran ka uncaught error bhi stack ke saath log ho.
process.on('uncaughtException', (err) => { console.error('[early] Uncaught exception:', err && err.stack ? String(err.stack).split('\n').slice(0, 10).join('\n') : err); });
process.on('unhandledRejection', (reason) => { console.error('[early] Unhandled rejection:', reason && reason.stack ? String(reason.stack).split('\n').slice(0, 10).join('\n') : reason); });
require('./bootstrap-storage');
// ── Boot cookies check (sirf yahan, sirf EK line) ──
// YouTube IP block ka sab se aam sabab cookies ka na milna hota hai, aur
// pehle boot logs se pata hi nahi chalta tha ke cookies mili bhi ya nahi.
// Log mein sirf source naam / count / reason — cookie content kabhi nahi.
(function logCookiesAtBoot() {
    let mediaDl = null;
    try { mediaDl = require('./lib/media-dl'); } catch (_) { return; }
    const fs = require('fs');
    const B64_VARS = ['YTDLP_COOKIES_B64', 'COOKIES_B64', 'YT_COOKIES_B64', 'YOUTUBE_COOKIES_B64'];
    const TEXT_VARS = ['YTDLP_COOKIES_TEXT', 'COOKIES_TXT', 'YT_COOKIES_TEXT'];
    function cookieSourceLabel() {
        try {
            const s = typeof mediaDl.cookiesSourceName === 'function' ? mediaDl.cookiesSourceName() : null;
            if (s === 'env (B64)') return B64_VARS.find(v => process.env[v]) || 'env (B64)';
            if (s === 'env (TEXT)') return TEXT_VARS.find(v => process.env[v]) || 'env (TEXT)';
            if (s) return s;
        } catch (_) {}
        return 'env';
    }
    // lib/media-dl.js ka naya cookiesStatus() jab available ho to wohi use
    // hota hai; parallel rewrite se pehle purane cookiesFile() /
    // cookiesSourceName() exports se andaza lagaya jata hai.
    function getCookiesStatus() {
        try {
            if (typeof mediaDl.cookiesStatus === 'function') {
                const s = mediaDl.cookiesStatus();
                if (s && typeof s === 'object') return {
                    found: !!s.found,
                    source: s.source || null,
                    count: Number(s.count) || 0,
                    reason: s.reason || (s.found ? 'OK' : 'MISSING')
                };
            }
        } catch (_) { /* neeche fallback */ }
        try {
            const file = typeof mediaDl.cookiesFile === 'function' ? mediaDl.cookiesFile() : null;
            if (file) {
                let count = 0;
                try {
                    count = fs.readFileSync(file, 'utf8').split('\n')
                        .filter(l => { const t = l.trim(); return t && !t.startsWith('#'); }).length;
                } catch (_) {}
                return { found: true, source: cookieSourceLabel(), count, reason: 'OK' };
            }
        } catch (_) {}
        if (process.env.YTDLP_COOKIES) return { found: false, source: null, count: 0, reason: 'PATH_NOT_FOUND' };
        if ([...B64_VARS, ...TEXT_VARS].some(v => process.env[v])) return { found: false, source: null, count: 0, reason: 'INVALID_FORMAT' };
        return { found: false, source: null, count: 0, reason: 'MISSING' };
    }
    let cs = null;
    try { cs = getCookiesStatus(); } catch (_) { return; }
    if (!cs) return;
    if (cs.found) console.log(`🍪 Cookies: ${cs.source} (${cs.count} cookies)`);
    else console.log(`🍪 Cookies nahi mili: ${cs.reason} — .dltest se check karo`);
})();
// v18: Baileys ke pairing fixes har start par check/laga do (panel/Heroku/VPS par Dockerfile nahi chalta). Fail ho to bot phir bhi start hota hai.
try { require('./scripts/patch-baileys').run(); } catch (e) { console.log('[patch-baileys] skipped:', e.message); }
const express = require('express');
const app = express();
const port = process.env.PORT || 8000;
const bodyParser = require('body-parser');
const cors = require('cors');

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// FIX 6: require('./main') try/catch me — fail ho to saaf error log + exit(1)
let pairRouter;
try { pairRouter = require('./main'); } catch (e) {
    console.error('❌ main.js load failed:', e && e.stack ? e.stack : e);
    process.exit(1);
}
app.use('/', pairRouter);

const server = app.listen(port, () => {
    console.log(`🚀 Server running on port ${port}`);
});
// FIX 6: listen par error handler (e.g. EADDRINUSE chup-chaap na mare)
server.on('error', (err) => {
    console.error(`❌ Server listen failed (port ${port}):`, err && err.message ? err.message : err);
    process.exit(1);
});

module.exports = app;
