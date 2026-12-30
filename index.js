// v23 SUPERVISOR: bot ko "Completed" / 502 se bachao. `node index.js` pehle supervisor ban kar bot ko CHILD process
// (AHMAD_CHILD=1) mein chalata hai; child kisi bhi wajah se (exit 0/1, crash, RAM guard, OOM) mare to khud dobara
// start hota hai, aur hang (ping jawab na de) hone par bhi restart. Platform ka asli SIGTERM (redeploy) saaf band karta hai.
// Band karna ho to env AHMAD_NO_SUPERVISOR=1.
if (process.env.AHMAD_CHILD !== '1' && process.env.AHMAD_NO_SUPERVISOR !== '1' && require.main === module) {
    const { startSupervisor } = require('./lib/supervisor');
    const sup = startSupervisor({
        script: __filename,
        args: process.argv.slice(2),
        health: { port: Number(process.env.PORT || 8000), path: '/ping', graceMs: 180000, everyMs: 30000, timeoutMs: 10000, maxFails: 6 },
    });
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => sup.stop(sig));
    sup.finished.then(() => process.exit(0));
    return;   // supervisor yahin ruk jata hai — neeche ka code sirf child mein chalta hai
}
// v23: libsignal ka "Session error: Bad MAC" shor logs se hatao (ginti + 60s summary rehti hai) — sab se pehle, baileys load hone se pehle.
try { require('./lib/signal-noise').install(); } catch (_) {}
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
app.use(bodyParser.json({ limit: '25mb' })); // notify photo/video attach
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
