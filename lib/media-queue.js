// lib/media-queue.js — Media Stable v1 + Fast v3 RAM gate
// Ek waqt mein sirf EK heavy media job (yt-dlp/ffmpeg download ya search).
// Pehle kai users ek saath video mangte to kai yt-dlp+ffmpeg process RAM
// hadd (512MB) paar kar dete aur poora bot restart ho jata — sab sessions
// ur jate thay. Ab baqi jobs FIFO line mein lagte hain, bot zinda rehta hai.
//
// Fast v3: RSS_GATE_MB pehle sirf comment mein tha, code check hi nahi
// karta tha — RSS 506MB par bhi naya yt-dlp+ffmpeg shuru ho jata tha,
// yahi OOM ki seedhi wajah thi. Ab gate asal hai, magar user shart ke
// mutabiq download MANA nahi hota: gate se upar ho to janitor safai +
// RAM girne ka intezar (max ~15s), phir job phir bhi chalta hai.
// Der hogi, mana nahi — aur bot band hone ka chance bohat kam.
const MAX_QUEUE = Math.max(1, Number(process.env.MEDIA_QUEUE_MAX) || 30); // download mana nahi, sirf bari
const RSS_GATE_MB = Math.max(0, Number(process.env.MEDIA_RSS_GATE_MB) || 445);
const GATE_WAIT_MS = Math.max(0, Number(process.env.MEDIA_RSS_GATE_WAIT_MS) || 15000);
let running = 0;
const waiters = [];
let gateWaits = 0;

function rssMB() { return Math.round(process.memoryUsage().rss / 1048576); }
function mediaBusy() { return running > 0; }
function queueState() { return { running, waiting: waiters.length, rssMB: rssMB(), gateMB: RSS_GATE_MB, gateWaits }; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Gate: RSS zyada ho to safai + thora intezar. opts test ke liye.
async function waitForRamHeadroom(opts) {
    const o = opts || {};
    const getRss = typeof o.rssFn === 'function' ? o.rssFn : rssMB;
    const gate = o.gateMB !== undefined ? o.gateMB : RSS_GATE_MB;
    const maxWait = o.maxWaitMs !== undefined ? o.maxWaitMs : GATE_WAIT_MS;
    if (!gate || getRss() < gate) return { waitedMs: 0, rssMB: getRss() };
    gateWaits++;
    try { require('./ram-janitor').clean('media-gate', { force: true }); } catch (_) {}
    const t0 = Date.now();
    while (Date.now() - t0 < maxWait) {
        await sleep(Math.min(1000, Math.max(10, maxWait - (Date.now() - t0))));
        if (getRss() < gate) break;
    }
    // Intezar ke baad bhi RAM upar ho to bhi job chalega (download mana
    // nahi) — safai ho chuki, queue ek-ek karke hai, ye sab se mehfooz
    // rasta hai jo user ki shart bhi nahi torta.
    return { waitedMs: Date.now() - t0, rssMB: getRss() };
}

// fn chalao jab bari aaye. Line bhari ho to short Urdu error (bot nahi marta).
async function runMediaJob(label, fn) {
    if (running >= 1) await new Promise(res => waiters.push(res));
    running++;
    try {
        await waitForRamHeadroom();
        // Download rukta/mana nahi hota: job se pehle peeche RAM safai.
        try { require('./ram-janitor').clean('media:' + label); } catch (_) {}
        try { return await fn(); } finally { try { require('./ram-janitor').clean('media-done:' + label); } catch (_) {} }
    } finally {
        running--;
        const next = waiters.shift();
        if (next) next();
    }
}

module.exports = { runMediaJob, mediaBusy, queueState, waitForRamHeadroom, MAX_QUEUE, RSS_GATE_MB };
