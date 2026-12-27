// lib/media-queue.js — Media Stable v1
// Ek waqt mein sirf EK heavy media job (yt-dlp/ffmpeg download ya search).
// Pehle kai users ek saath video mangte to kai yt-dlp+ffmpeg process RAM
// hadd (512MB) paar kar dete aur poora bot restart ho jata — sab sessions
// ur jate thay. Ab baqi jobs FIFO line mein lagte hain, bot zinda rehta hai.
const MAX_QUEUE = Math.max(1, Number(process.env.MEDIA_QUEUE_MAX) || 6);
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
    if (running >= 1 && waiters.length >= MAX_QUEUE) {
        const e = new Error('MEDIA_QUEUE_FULL');
        e.userMessage = '⏳ Abhi bohat si videos chal rahi hain, thodi dair baad try karo.';
        throw e;
    }
    if (running >= 1) await new Promise(res => waiters.push(res));
    running++;
    try {
        for (let i = 0; i < 10 && RSS_GATE_MB && rssMB() > RSS_GATE_MB; i++) {
            console.log(`[MEDIA-QUEUE] ${label}: RAM ${rssMB()}MB > ${RSS_GATE_MB}MB — job rok kar intezar`);
            await new Promise(r => setTimeout(r, 2000));
        }
        if (RSS_GATE_MB && rssMB() > RSS_GATE_MB + 25) {
            const e = new Error('MEDIA_RAM_HIGH');
            e.userMessage = '⏳ Server par abhi bojh zyada hai, thodi dair baad try karo.';
            throw e;
        }
        return await fn();
    } finally {
        running--;
        const next = waiters.shift();
        if (next) next();
    }
}

module.exports = { runMediaJob, mediaBusy, queueState, MAX_QUEUE, RSS_GATE_MB };
