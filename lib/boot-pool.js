// lib/boot-pool.js — boot par sessions parallel restore karne ka pool.
// Pehle keeper ek-ek karke session kholta tha + har ek ke baad 3s stagger:
// 30 session = 90s se zyada sirf stagger. Ab concurrency (default 15) ke
// saath sab ek saath connect hote hain, launch ke darmiyan sirf chhota
// faasla (default 100ms) taake WhatsApp par ek hi pal mein flood na ho.
// Ek session fail ho to baqi nahi rukte.
'use strict';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// items: array, fn(item) -> Promise. Return { started, failed, ms }
async function runPool(items, opts, fn) {
    const list = Array.isArray(items) ? items : [];
    const concurrency = Math.max(1, Math.min(30, Number((opts && opts.concurrency) || 15)));
    const launchGapMs = Math.max(0, Number((opts && opts.launchGapMs) ?? 100));
    const startedAt = Date.now();
    let idx = 0, started = 0, failed = 0, lastLaunch = 0;
    const worker = async () => {
        while (idx < list.length) {
            const item = list[idx++];
            if (launchGapMs > 0) {
                const waitMs = Math.max(0, lastLaunch + launchGapMs - Date.now());
                lastLaunch = Date.now() + waitMs;
                if (waitMs) await sleep(waitMs);
            }
            try { await fn(item); started++; }
            catch (_) { failed++; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
    return { started, failed, ms: Date.now() - startedAt };
}

module.exports = { runPool };
