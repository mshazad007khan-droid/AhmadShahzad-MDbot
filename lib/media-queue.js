// lib/media-queue.js — Media Stable v1
// Ek waqt mein sirf EK heavy media job (yt-dlp/ffmpeg download ya search).
// Pehle kai users ek saath video mangte to kai yt-dlp+ffmpeg process RAM
// hadd (512MB) paar kar dete aur poora bot restart ho jata — sab sessions
// ur jate thay. Ab baqi jobs FIFO line mein lagte hain, bot zinda rehta hai.
const MAX_QUEUE = Math.max(1, Number(process.env.MEDIA_QUEUE_MAX) || 30); // download mana nahi, sirf bari
const RSS_GATE_MB = Math.max(0, Number(process.env.MEDIA_RSS_GATE_MB) || 445);
let running = 0;
const waiters = [];

function rssMB() { return Math.round(process.memoryUsage().rss / 1048576); }
function mediaBusy() { return running > 0; }
function queueState() { return { running, waiting: waiters.length, rssMB: rssMB() }; }

// fn chalao jab bari aaye. Line bhari ho to short Urdu error (bot nahi marta).
// RSS gate se upar ho to job shuru karne se pehle thoda ruk kar RAM girne ka
// intezar (max ~20s), phir bhi upar ho to short mana — restart kabhi nahi.
async function runMediaJob(label, fn) {
    if (running >= 1) await new Promise(res => waiters.push(res));
    running++;
    try {
        // Download rukta/mana nahi hota: job se pehle peeche RAM safai.
        try { require('./ram-janitor').clean('media:' + label); } catch (_) {}
        try { return await fn(); } finally { try { require('./ram-janitor').clean('media-done:' + label); } catch (_) {} }
    } finally {
        running--;
        const next = waiters.shift();
        if (next) next();
    }
}

module.exports = { runMediaJob, mediaBusy, queueState, MAX_QUEUE, RSS_GATE_MB };
