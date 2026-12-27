// lib/ram-janitor.js — Media Stable v1 (user shart: download na ruke,
// RAM ki safai peeche ho, bot ko farq na pare)
// Background safai: jo cache dobara ban sakta hai wo saaf, phir GC.
// Download kabhi mana/rokna nahi — safai job se pehle aur baad mein hoti hai.
const cleaners = [];
let last = { at: 0, reason: null, beforeMB: 0, afterMB: 0, runs: 0 };
function rssMB() { return Math.round(process.memoryUsage().rss / 1048576); }
function registerCleaner(name, fn) { cleaners.push({ name, fn }); }
function clean(reason) {
    const before = rssMB();
    for (const c of cleaners) { try { c.fn(); } catch (_) {} }
    try { if (typeof global.gc === 'function') global.gc(); } catch (_) {}
    last = { at: Date.now(), reason: reason || 'manual', beforeMB: before, afterMB: rssMB(), runs: last.runs + 1 };
    console.log(`[JANITOR] ${last.reason}: RAM ${before}MB -> ${last.afterMB}MB`);
    return { ...last };
}
function janitorStatus() { return { ...last, cleaners: cleaners.map(c => c.name), gc: typeof global.gc === 'function' }; }
module.exports = { registerCleaner, clean, janitorStatus, rssMB };
