// lib/supervisor.js (v23) — bot ko KABHI "Completed" na hone do.
//
// Masla: bot process kuch wajah se (RAM guard, uncaught-error storm, SIGTERM) exit(0) kar deta tha. Railway us ko
// "Completed" dikhata hai aur (restart policy ke hisab se) dobara nahi uthata -> 502 Bad Gateway, bot band, user ko
// manually Redeploy karna parta tha.
//
// Ab: index.js khud apne aap ko CHILD process mein chalata hai (node index.js, env AHMAD_CHILD=1) aur yeh chhota
// supervisor (PID 1) child ke kisi bhi tareeqe se marne par (exit 0, exit 1, crash, OOM-kill) usay dobara chala deta hai.
// Supervisor khud kabhi nahi marta — sirf platform ka asli SIGTERM/SIGINT (redeploy / stop) aane par saaf band hota hai.
// Saath mein "hung" child pakadta hai: 127.0.0.1:PORT/ping lagatar jawab na de (event loop freeze) to child restart.
//
// Sessions ko koi khatra nahi: child ka apna gracefulShutdown sessions mehfooz rakhta hai, yahan sirf process zinda rakha jata hai.
'use strict';
const { spawn } = require('child_process');
const http = require('http');

function startSupervisor(opts) {
    const o = opts || {};
    const script = o.script;
    const args = o.args || [];
    const log = typeof o.log === 'function' ? o.log : (m) => console.log(m);
    const minDelayMs = o.minDelayMs !== undefined ? o.minDelayMs : 1000;
    const maxDelayMs = o.maxDelayMs !== undefined ? o.maxDelayMs : 30000;
    const stableAfterMs = o.stableAfterMs !== undefined ? o.stableAfterMs : 120000;   // itni der chala to "achha run" — backoff reset
    const killGraceMs = o.killGraceMs !== undefined ? o.killGraceMs : 10000;
    const health = o.health || null;   // { port, path, graceMs, everyMs, timeoutMs, maxFails }
    const baseEnv = Object.assign({}, o.env || process.env, { AHMAD_CHILD: '1' });

    let child = null;
    let stopping = false;
    let restarts = 0;
    let backoff = minDelayMs;
    let startedAt = 0;
    let restartTimer = null;
    let healthTimer = null;
    let fails = 0;
    let killTimer = null;
    let onFinished = null;
    const finished = new Promise((r) => { onFinished = r; });

    function clearTimers() {
        if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
        if (killTimer) { clearTimeout(killTimer); killTimer = null; }
    }

    function killChild(why) {
        if (!child) return;
        const c = child;
        log(`[supervisor] child (pid ${c.pid}) band kar raha hu: ${why}`);
        try { c.kill('SIGTERM'); } catch (_) {}
        if (killTimer) clearTimeout(killTimer);
        killTimer = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, killGraceMs);
        if (killTimer.unref) killTimer.unref();
    }

    function probe() {
        if (!health || !child || stopping) return;
        if (Date.now() - startedAt < (health.graceMs !== undefined ? health.graceMs : 180000)) return;
        const req = http.get({ host: '127.0.0.1', port: health.port, path: health.path || '/ping', timeout: health.timeoutMs || 10000 }, (res) => {
            res.resume();
            // Koi bhi HTTP jawab = event loop zinda
            fails = 0;
        });
        req.on('timeout', () => { req.destroy(new Error('timeout')); });
        req.on('error', () => {
            fails++;
            const max = health.maxFails || 6;
            log(`[supervisor] health ping fail ${fails}/${max}`);
            if (fails >= max) { fails = 0; killChild(`bot ${max} baar lagatar jawab nahi de raha (hang)`); }
        });
    }

    function launch() {
        if (stopping) return;
        restartTimer = null;
        startedAt = Date.now();
        fails = 0;
        let c;
        try {
            c = spawn(process.execPath, [script, ...args], { stdio: 'inherit', env: baseEnv });
        } catch (e) {
            log(`[supervisor] spawn fail: ${e.message} — ${backoff}ms baad dobara`);
            restartTimer = setTimeout(launch, backoff);
            backoff = Math.min(backoff * 2, maxDelayMs);
            return;
        }
        child = c;
        log(`[supervisor] bot start hua (pid ${c.pid}, restart #${restarts})`);
        c.on('error', (e) => { log(`[supervisor] child error: ${e && e.message}`); });
        c.on('exit', (code, signal) => {
            if (child === c) child = null;
            clearTimers();
            if (stopping) { log(`[supervisor] child band hua (code ${code}, signal ${signal}) — platform ne stop kiya, supervisor bhi band`); onFinished({ code, signal }); return; }
            const ranMs = Date.now() - startedAt;
            if (ranMs >= stableAfterMs) backoff = minDelayMs;
            restarts++;
            log(`[supervisor] ⚠️ bot band ho gaya (code ${code}, signal ${signal}, ${Math.round(ranMs / 1000)}s chala) — ${Math.round(backoff / 1000 * 10) / 10}s mein dobara start (sessions volume par mehfooz hain)`);
            restartTimer = setTimeout(launch, backoff);
            backoff = Math.min(backoff * 2, maxDelayMs);
        });
        if (health) {
            healthTimer = setInterval(probe, health.everyMs || 30000);
            if (healthTimer.unref) healthTimer.unref();
        }
    }

    function stop(signal) {
        if (stopping) return;
        stopping = true;
        if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
        if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
        if (!child) { onFinished({ code: 0, signal }); return; }
        log(`[supervisor] ${signal} mila — child ko bata raha hu`);
        try { child.kill(signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM'); } catch (_) {}
        killTimer = setTimeout(() => { try { child && child.kill('SIGKILL'); } catch (_) {} }, killGraceMs);
        if (killTimer.unref) killTimer.unref();
    }

    launch();
    return { stop, finished, getChild: () => child, getRestarts: () => restarts };
}

module.exports = { startSupervisor };
