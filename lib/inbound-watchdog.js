// lib/inbound-watchdog.js (v24) — "bot sab ke paas online hai magar commands kaam nahi karte (6-7 ghante baad)" ka ilaaj.
//
// Masla: socket "connected" dikhta hai, ping bhi theek jata hai (isliye selfheal.js ko kuch nazar nahi aata), magar Baileys ke andar
// aane wale messages ki processing atak jati hai (internal mutex / event-buffer / decrypt queue ka koi ek step kabhi khatam nahi hota).
// WhatsApp se message aate rehte hain, lekin 'messages.upsert' kabhi fire nahi hota => commands bot tak pohanchti hi nahi.
// Restart / reconnect karte hi sab theek ho jata hai (isi liye "dobara pair" ki zaroorat nahi, creds bilkul salamat rehti hain).
//
// Yeh module do kaam karta hai (har number ke socket par):
//   1) STALL DETECTOR: WebSocket par asli message nodes (CB:message) aa rahe hain, magar STALL_MS (default 60s) se koi bhi
//      'messages.upsert' fire nahi hua  => socket girao aur wahi creds se dobara connect karo (cooldown 10 min).
//      Ek hi waqt mein kai sessions stall hon (process-wide masla) => poora process saaf restart (supervisor wapas uthata hai,
//      sessions disk / Mongo se khud wapas aati hain). Cooldown 60 min.
//   2) ROLLING REFRESH: har socket SOCKET_MAX_AGE_HOURS (default 5h, +-20% jitter) baad, jab idle ho, khud taza connect hota hai —
//      masla chahe jo bhi ho, 6-7 ghante ki deewar tak koi socket pohanchta hi nahi. Sessions ek-ek karke (20s gap) refresh hoti hain.
// Creds / keys / sessions ko kabhi haath nahi lagata. Kabhi throw nahi karta.
'use strict';

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };

const STALL_MS = num(process.env.INBOUND_STALL_MS, 45000);
// Inactive Fix v1 (2026-12-28): pehle 3 raw messages lazmi thay — ek user ki
// ek command atke to watchdog kabhi fire nahi hota tha, bot pair/session ke
// bawajood inactive lagta tha. Ab 1 raw message + 60s bina upsert = stall.
const STALL_MIN_NODES = num(process.env.INBOUND_STALL_MIN_NODES, 1);
const STALL_COOLDOWN_MS = num(process.env.INBOUND_STALL_COOLDOWN_MS, 3 * 60 * 1000);
const OPEN_GRACE_MS = num(process.env.INBOUND_OPEN_GRACE_MS, 90000);        // naye connect par offline sync ko time do
const MAX_AGE_MS = num(process.env.SOCKET_MAX_AGE_HOURS, 5) * 3600 * 1000;  // 0 nahi chalega — band karna ho to bohat bada number do
const IDLE_NEEDED_MS = num(process.env.SOCKET_REFRESH_IDLE_MS, 30000);
const FORCE_AFTER_MS = num(process.env.SOCKET_REFRESH_FORCE_MS, 30 * 60 * 1000);
const RECYCLE_GAP_MS = num(process.env.SOCKET_REFRESH_GAP_MS, 20000);
const STORM_SESSIONS = num(process.env.INBOUND_STORM_SESSIONS, 3);
const STORM_WINDOW_MS = num(process.env.INBOUND_STORM_WINDOW_MS, 15 * 60 * 1000);
const STORM_COOLDOWN_MS = num(process.env.INBOUND_STORM_COOLDOWN_MS, 60 * 60 * 1000);
const CHECK_MS = num(process.env.INBOUND_CHECK_MS, 15000);

const state = new Map();                 // number -> status
const stallEvents = [];                  // { t, n } process-wide
let lastRecycleAt = 0;
let lastStormAt = 0;
const bootAt = Date.now();

const digits = (n) => String(n || '').replace(/[^0-9]/g, '');

function getStatus(number) {
    const st = state.get(digits(number));
    if (!st) return null;
    const now = Date.now();
    return {
        openAgeSec: st.openAt ? Math.round((now - st.openAt) / 1000) : 0,
        lastRawMsgAgoSec: st.lastRawAt ? Math.round((now - st.lastRawAt) / 1000) : null,
        lastUpsertAgoSec: st.lastUpsertAt ? Math.round((now - st.lastUpsertAt) / 1000) : null,
        pendingRaw: st.pending.length,
        stalls: st.stalls, refreshes: st.refreshes,
        inactive: !!(st.openAt && now - st.openAt > OPEN_GRACE_MS && st.pending.length && now - st.pending[0] >= STALL_MS),
        handlerStuckSec: st.handlerSince ? Math.round((now - st.handlerSince) / 1000) : 0,
        refreshInMin: st.openAt ? Math.max(0, Math.round((st.openAt + st.maxAge - now) / 60000)) : null,
    };
}

function detach(number) {
    const n = digits(number);
    const st = state.get(n);
    if (st && st.timer) clearInterval(st.timer);
    state.delete(n);
}

function attach(conn, number, opts) {
    const o = opts || {};
    const log = typeof o.log === 'function' ? o.log : () => {};
    const reconnect = typeof o.reconnect === 'function' ? o.reconnect : () => {};
    const onStorm = typeof o.onStorm === 'function' ? o.onStorm : null;
    const now = typeof o.now === 'function' ? o.now : Date.now;
    const n = digits(number);

    const prev = state.get(n);
    if (prev && prev.timer) clearInterval(prev.timer);
    const jitter = 0.8 + Math.random() * 0.4;
    const st = {
        timer: null, openAt: 0, lastRawAt: 0, lastUpsertAt: 0, pending: [], handlerSince: 0, handlerCount: 0,
        lastStallAt: 0, stalls: 0, refreshes: 0, maxAge: Math.round((o.maxAgeMs || MAX_AGE_MS) * jitter), dead: false,
    };
    state.set(n, st);

    const stop = () => { st.dead = true; if (st.timer) { clearInterval(st.timer); st.timer = null; } };

    conn.ev.on('connection.update', (u) => {
        try {
            if (u && u.connection === 'open') { st.openAt = now(); st.pending.length = 0; st.dead = false; }
            if (u && u.connection === 'close') stop();
        } catch (_) {}
    });
    // koi bhi upsert (decrypt fail wala CIPHERTEXT stub bhi) = processing chal rahi hai
    conn.ev.on('messages.upsert', (u) => { try {
        // Inactive Fix v2: status/newsletter/append upsert asal command
        // processing ka saboot nahi — pehle ye pending saaf kar dete thay,
        // is liye atki command ke bawajood watchdog kabhi fire nahi hota tha
        // aur panel online dikhata rehta tha. Sirf live chat message clear kare.
        const msgs = (u && u.messages) || [];
        // Inactive Fix v3: har upsert pipeline zinda hone ka saboot hai, magar
        // sirf utne hi pending hatao jitne messages aaye. Pehle append/status
        // bilkul clear nahi karte thay: connect ke baad offline-sync ke
        // darjanon CB:message pending reh jate, healthy session inactive
        // dikhta, panel offline bolta aur reconnect loop banta tha.
        // Fix 2027-01: koi bhi upsert = processing queue chal rahi hai. Pehle sirf utne pending hatte the jitne
        // messages aaye — jo node kabhi upsert banata hi nahi wo hamesha pending reh kar jhooti "stall" banata tha.
        if (msgs.length) {
            st.lastUpsertAt = now();
            const chat = msgs.some((m) => { const j = String((m && m.key && m.key.remoteJid) || ''); return j && j !== 'status@broadcast' && !j.endsWith('@newsletter'); });
            if (chat) st.pending.length = 0; else st.pending.splice(0, msgs.length);
        }
    } catch (_) {} });
    // Handler heartbeat: main.js dispatch se pehle noteHandlerStart,
    // dispatch par noteHandlerDone. Pre-dispatch 90s atke (antibot/group
    // meta/config) to session taaza connect — lambi download command is
    // mein nahi aati kyunke done dispatch par ho jata hai.
    // Fix 2027-01: har message ka apna start time. Pehle sirf ginti thi — busy account par messages overlap
    // karte rehte, ginti 0 na hoti aur 90s baad theek chalta socket "atka hua" samajh kar reconnect ho jata tha.
    const running = new Map();   // token -> start time (insertion order = sabse purana pehle)
    let seq = 0;
    const oldestRunning = () => { const it = running.values().next(); return it.done ? 0 : it.value; };
    conn.__noteHandlerStart = () => { const token = ++seq; running.set(token, now()); st.handlerCount = running.size; st.handlerSince = oldestRunning(); return token; };
    conn.__noteHandlerDone = (token) => { running.delete(token === undefined ? running.keys().next().value : token); st.handlerCount = running.size; st.handlerSince = oldestRunning(); };
    st.running = running;
    try {
        if (conn.ws && typeof conn.ws.on === 'function') {
            conn.ws.on('CB:message', (node) => {
                try {
                    // Baileys in nodes ko sirf ack karta hai, 'messages.upsert' kabhi nahi banata
                    // (Meta AI 'msmsg', ya bina 'enc' wala 'unavailable') — inhe stall mein mat gino.
                    const kids = node && Array.isArray(node.content) ? node.content : [];
                    const enc = kids.find((c) => c && c.tag === 'enc');
                    if (enc && enc.attrs && enc.attrs.type === 'msmsg') return;
                    if (!enc && kids.some((c) => c && c.tag === 'unavailable')) return;
                    const t = now();
                    st.lastRawAt = t;
                    if (!st.openAt || t - st.openAt <= OPEN_GRACE_MS) return; // sync backlog stall nahi
                    st.pending.push(t);
                    if (st.pending.length > 200) st.pending.splice(0, st.pending.length - 200);
                } catch (_) {}
            });
        }
    } catch (_) {}

    function noteStorm(t) {
        stallEvents.push({ t, n });
        while (stallEvents.length && t - stallEvents[0].t > STORM_WINDOW_MS) stallEvents.shift();
        const distinct = new Set(stallEvents.map((e) => e.n)).size;
        if (distinct >= STORM_SESSIONS && (!lastStormAt || t - lastStormAt > STORM_COOLDOWN_MS) && t - bootAt > 10 * 60 * 1000) {
            lastStormAt = t;
            log(`[INBOUND] ${distinct} sessions ek saath message-processing stall — poora process saaf restart (sessions mehfooz, dobara pair nahi karna)`, 'error');
            try { if (onStorm) onStorm(); } catch (_) {}
            return true;
        }
        return false;
    }

    function tick() {
        if (st.dead || state.get(n) !== st) return;
        const t = now();
        try { if (conn.ws && (conn.ws.isClosed === true || conn.ws.readyState === 3)) return; } catch (_) {}
        if (!st.openAt || !conn.user) return;

        // 1) STALL: raw message nodes aa rahe hain magar upsert nahi
        if (t - st.openAt > OPEN_GRACE_MS && st.pending.length >= STALL_MIN_NODES) {
            const oldest = st.pending[0];
            if (t - oldest >= STALL_MS && (!st.lastStallAt || t - st.lastStallAt > STALL_COOLDOWN_MS)) {
                st.lastStallAt = t; st.stalls++;
                const cnt = st.pending.length;
                st.pending.length = 0;
                log(`[INBOUND] ${n}: ${cnt} message WhatsApp se aaye magar ${Math.round((t - oldest) / 1000)}s se bot tak nahi pohanche (processing atki) — wahi session dobara connect kar raha hu`, 'warning');
                stop();
                if (!noteStorm(t)) { try { reconnect(n, 'inbound stall (messages atke)'); } catch (_) {} }
                return;
            }
        }

        if (st.handlerSince && t - st.handlerSince >= 90000 && (!st.lastStallAt || t - st.lastStallAt > STALL_COOLDOWN_MS)) {
            st.lastStallAt = t; st.stalls++; st.handlerSince = 0; if (st.running) st.running.clear();
            log(`[INBOUND] ${n}: command handler 90s se dispatch se pehle atka — wahi session dobara connect kar raha hu`, 'warning');
            stop();
            if (!noteStorm(t)) { try { reconnect(n, 'handler stuck (inactive)'); } catch (_) {} }
            return;
        }

        // 2) ROLLING REFRESH: purana socket idle ho to taaza connect
        const age = t - st.openAt;
        if (age >= st.maxAge) {
            const idleFor = t - Math.max(st.lastRawAt, st.lastUpsertAt, st.openAt);
            const force = age >= st.maxAge + FORCE_AFTER_MS;
            if ((idleFor >= IDLE_NEEDED_MS || force) && t - lastRecycleAt >= RECYCLE_GAP_MS) {
                lastRecycleAt = t; st.refreshes++;
                log(`[REFRESH] ${n}: socket ${Math.round(age / 3600000 * 10) / 10}h purana — behtar chalne ke liye taaza connect (creds wahi, dobara pair nahi)`, 'info');
                stop();
                try { reconnect(n, 'rolling refresh'); } catch (_) {}
            }
        }
    }

    st.timer = setInterval(() => { try { tick(); } catch (_) {} }, CHECK_MS);
    if (st.timer.unref) st.timer.unref();
    return { tick, _st: st };
}

module.exports = { attach, detach, getStatus, _state: state };
