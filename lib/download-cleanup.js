// lib/download-cleanup.js — Download Fast v1
// User shart: har user ke download ke 10 minute baad uski RAM safai khud ho,
// har user ka timer saath saath chale, download kabhi na ruke, bot ko farq
// na pare. Har download khatam hote hi us user/job ka alag timer lagta hai;
// waqt par sirf us job ki RAM cache/temp saaf hoti hai (disk cache rehta hai
// taake wahi song/video dobara foran aaye). Timer unref hai — bot band hone
// par ye process ko zinda nahi rakhta. Restart par timer kho jaye to boot
// sweep purani temp files saaf kar deta hai.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DELAY_MS = 10 * 60 * 1000; // 10 minute
function delayMs() {
    const v = Number(process.env.DOWNLOAD_CLEANUP_MS);
    return v > 0 ? v : DEFAULT_DELAY_MS;
}

const pending = new Map(); // id -> { userKey, at, timer }
let seq = 0;
let last = { at: 0, userKey: null, runs: 0 };

// Ek download ke liye 10-min safai timer. cleanupFn sirf us job ki RAM
// cache/temp saaf kare; ghalti aaye to chup chaap nigal lo — safai kabhi
// download ya bot ko nahi rok sakti.
function scheduleDownloadCleanup(userKey, cleanupFn, opts = {}) {
    const id = ++seq;
    const wait = opts.delayMs > 0 ? opts.delayMs : delayMs();
    const timer = setTimeout(() => {
        pending.delete(id);
        try { if (typeof cleanupFn === 'function') cleanupFn(); } catch (_) {}
        try { if (typeof global.gc === 'function') global.gc(); } catch (_) {}
        last = { at: Date.now(), userKey: userKey || null, runs: last.runs + 1 };
        console.log(`[DL-CLEANUP] user=${userKey || '?'} RAM safai ho gayi (pending=${pending.size})`);
    }, wait);
    if (timer.unref) timer.unref();
    pending.set(id, { userKey: userKey || null, at: Date.now(), timer });
    return id;
}

function cleanupStatus() {
    return {
        pending: pending.size,
        delayMin: Math.round(delayMs() / 60000),
        lastAt: last.at || null,
        lastUser: last.userKey,
        runs: last.runs
    };
}

// Boot sweep: restart par khoye hue timer ki jagah purani download temp
// files (ahmad-dl-* dirs, aman-yt-cookies-*.txt) saaf. Sirf apne prefix,
// sirf tmpdir — disk media cache ko haath nahi lagta.
function bootTempSweep(tmpDir) {
    const dir = tmpDir || os.tmpdir();
    let removed = 0;
    try {
        for (const name of fs.readdirSync(dir)) {
            if (!/^ahmad-dl-/.test(name) && !/^aman-yt-cookies-.*\.txt$/.test(name)) continue;
            try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); removed++; } catch (_) {}
        }
    } catch (_) {}
    if (removed) console.log(`[DL-CLEANUP] boot sweep: ${removed} purani temp saaf`);
    return removed;
}

module.exports = { scheduleDownloadCleanup, cleanupStatus, bootTempSweep, DEFAULT_DELAY_MS };
