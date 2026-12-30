// lib/ram-janitor.js — Media Stable v1 (user shart: download na ruke,
// RAM ki safai peeche ho, bot ko farq na pare)
// Background safai: jo cache dobara ban sakta hai wo saaf, phir GC.
// Download kabhi mana/rokna nahi — safai job se pehle aur baad mein hoti hai.
//
// Fast v3 throttle: live par 135s mein 33 safaiyan huin (506MB -> 499MB)
// — har media job se pehle+baad GC chal raha tha, faida ~7MB, magar GC
// pause har job ko slow karta tha. Ab: aakhri safai ko 15s se kam hue
// hon aur RSS 430MB se neeche ho to safai skip (caches pehle hi saaf
// hain). RAM zyada ho ya force ho to hamesha safai. Per-user 10-min
// cleanup (download-cleanup) is se alag, waisa hi chalta hai.
const cleaners = [];
let last = { at: 0, reason: null, beforeMB: 0, afterMB: 0, runs: 0, skipped: 0 };
function rssMB() { return Math.round(process.memoryUsage().rss / 1048576); }
function registerCleaner(name, fn) { cleaners.push({ name, fn }); }
function clean(reason, opts) {
    const o = opts || {};
    const before = rssMB();
    if (!o.force && last.at && Date.now() - last.at < 15000 && before < 430) {
        last = { ...last, skipped: last.skipped + 1 };
        return { ...last, skippedRun: true };
    }
    for (const c of cleaners) { try { c.fn(); } catch (_) {} }
    try { if (typeof global.gc === 'function') global.gc(); } catch (_) {}
    last = { at: Date.now(), reason: reason || 'manual', beforeMB: before, afterMB: rssMB(), runs: last.runs + 1, skipped: last.skipped || 0 };
    console.log(`[JANITOR] ${last.reason}: RAM ${before}MB -> ${last.afterMB}MB`);
    return { ...last };
}
function janitorStatus() { return { ...last, cleaners: cleaners.map(c => c.name), gc: typeof global.gc === 'function' }; }
module.exports = { registerCleaner, clean, janitorStatus, rssMB };
