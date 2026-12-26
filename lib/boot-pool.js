// lib/boot-pool.js — boot par sessions parallel restore karne ka pool.
//
// History:
//  - Pehle keeper ek-ek karke session kholta tha + har ek ke baad 3s
//    stagger: 30 session = 90s se zyada sirf stagger.
//  - Phir fixed 15 parallel: tez tha lekin 38 sessions par RAM spike se
//    process OOM restart loop mein chala gaya (Stable v1).
//  - Stable v1: fixed 5 parallel + 500ms gap — stable, lekin slow.
//  - Fast v1 (ab): ADAPTIVE. RSS kam ho to zyada parallel (default max
//    10), RSS soft hadd (380MB) se upar jaye to concurrency aadhi,
//    hard hadd (440MB) par sirf minConcurrency (3) — RAM guard (470MB)
//    se pehle hi pool khud slow ho jata hai, OOM loop wapas nahi aata.
//    Launch gap chhota (30ms main.js se) — gap har launch par serial
//    lagta hai, 500ms wala purana gap 38 sessions mein aakhri ko 18s par
//    shuru karta tha, yahi boot slow ki sab se bari chhupi wajah thi.
// Ek session fail ho to baqi nahi rukte.
'use strict';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function rssMB() {
    try { return Math.round(process.memoryUsage().rss / 1048576); } catch (_) { return 0; }
}

// opts:
//   concurrency      fixed concurrency (purana behavior; adaptive na ho to yahi)
//   maxConcurrency   adaptive ki upar wali hadd (default: concurrency ya 5)
//   minConcurrency   RAM hard hadd par bhi itne chalte rahen (default 3)
//   launchGapMs      do launches ke darmiyan kam se kam faasla
//   rssSoftMB        is se upar concurrency aadhi (default 380)
//   rssHardMB        is se upar sirf minConcurrency (default 440)
//   rssFn            test ke liye RSS source badalne ko
// Return { started, failed, ms, peakConcurrency }
async function runPool(items, opts, fn) {
    const list = Array.isArray(items) ? items : [];
    const o = opts || {};
    const maxConcurrency = Math.max(1, Math.min(30, Number(o.maxConcurrency || o.concurrency || 5)));
    const minConcurrency = Math.max(1, Math.min(maxConcurrency, Number(o.minConcurrency || 3)));
    const launchGapMs = Math.max(0, Number(o.launchGapMs ?? 50));
    const rssSoftMB = Number(o.rssSoftMB || 380);
    const rssHardMB = Number(o.rssHardMB || 440);
    const getRss = typeof o.rssFn === 'function' ? o.rssFn : rssMB;
    const adaptive = o.maxConcurrency !== undefined || o.adaptive === true;

    const startedAt = Date.now();
    let idx = 0, active = 0, started = 0, failed = 0, peak = 0, lastLaunch = 0;

    const currentLimit = () => {
        if (!adaptive) return maxConcurrency;
        const rss = getRss();
        if (rss >= rssHardMB) return minConcurrency;
        if (rss >= rssSoftMB) return Math.max(minConcurrency, Math.ceil(maxConcurrency / 2));
        return maxConcurrency;
    };

    await new Promise((resolve) => {
        const pump = () => {
            while (idx < list.length && active < currentLimit()) {
                const item = list[idx++];
                active++;
                peak = Math.max(peak, active);
                (async () => {
                    if (launchGapMs > 0) {
                        const waitMs = Math.max(0, lastLaunch + launchGapMs - Date.now());
                        lastLaunch = Date.now() + waitMs;
                        if (waitMs) await sleep(waitMs);
                    }
                    try { await fn(item); started++; }
                    catch (_) { failed++; }
                    active--;
                    pump();
                })();
            }
            if (idx >= list.length && active === 0) resolve();
            // RAM ki wajah se limit kam hai aur active us se zyada hai:
            // khatam honay par pump dobara chalega; agar active 0 hai aur
            // kaam baqi hai to upar wala while lazmi chalega (limit >= 1).
        };
        pump();
        if (!list.length) resolve();
    });

    return { started, failed, ms: Date.now() - startedAt, peakConcurrency: peak };
}

module.exports = { runPool, rssMB };
