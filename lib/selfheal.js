// lib/selfheal.js (v13.5) — "bot kabhi kabhi 10-15 minute kaam nahi karta, phir khud chalne lagta hai" ka ilaaj
//
// Wajah (aksar): WhatsApp ka socket "connected" dikhta hai (s.user set hai, ws band nahi hua) magar asal mein half-dead / zombie
// hota hai — na messages aate hain na jate. Purana code usay "connected" samajhta tha, isliye watchdog kuch nahi karta tha aur
// bot tab theek hota jab WhatsApp / network khud socket tod deta (10-15 minute baad).
// Ab: har SELF_PING_MS (default 45s) par WhatsApp server ko ek halka ping (xmlns w:p) bhejte hain. 2 baar lagataar jawab na aaye
// to socket giraya jata hai aur 1.5 second mein naya connect hota hai. Session / login par koi asar nahi (logout kabhi nahi hota).
//
// Saath mein: event-loop lag monitor (agar bot kisi bhari kaam mein 3s+ atak jaye to log mein "[LAG]" aata hai) aur
// MAX_RSS_MB (optional env) — RAM is se upar jaye to process saaf tareeqe se restart hota hai (Railway wapas utha leta hai).
const SELF_PING_MS = Math.max(20000, Number(process.env.SELF_PING_MS || 45000));
const PING_TIMEOUT_MS = Math.max(8000, Number(process.env.SELF_PING_TIMEOUT_MS || 15000));
const FAILS_TO_RESTART = Math.max(2, Number(process.env.SELF_PING_FAILS || 2));

const state = new Map();   // number -> { timer, fails }

function detach(number) {
    // ZOMBIE FIX (dropSocket): dropSocket sirf listeners/WS band karta tha — selfheal ka 45s probe
    // timer zinda rehta tha aur dead conn ko probe karta rehta tha. Timer bhi band karo.
    const n = String(number).replace(/[^0-9]/g, '');
    const st = state.get(n);
    if (st && st.timer) clearInterval(st.timer);
    state.delete(n);
}

function getStatus(number) {
    // /api/health aur /api/diag ke liye: aakhri ping kab kamyab hua (zombie pehchanne ke liye).
    const st = state.get(String(number).replace(/[^0-9]/g, ''));
    return st ? { lastPingAt: st.lastPingAt || 0, lastPingOk: !!st.lastPingOk, fails: st.fails || 0, openAt: st.openAt || 0 } : null;
}

function attach(conn, number, { log, reconnect }) {
    const n = String(number).replace(/[^0-9]/g, '');
    const prev = state.get(n);
    if (prev && prev.timer) clearInterval(prev.timer);
    const st = { timer: null, fails: 0, openAt: 0, busy: false, busySince: 0, lastPingAt: 0, lastPingOk: false };
    state.set(n, st);

    const stop = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };
    conn.ev.on('connection.update', (u) => {
        if (u.connection === 'open') { st.openAt = Date.now(); st.fails = 0; }
        if (u.connection === 'close') stop();
    });

    const probe = async () => {
        if (st.busy) {
            // BUSY-LATCH FIX: agar ping query kabhi settle na ho (half-open socket par sendNode
            // atak jaye) to busy hamesha true rehta aur probe kabhi dobara nahi chalta — selfheal
            // chup-chaap band. 60s se zyada busy ho to use fail mano aur dobara koshish karo.
            if (Date.now() - (st.busySince || 0) > 60000) {
                st.busy = false; st.fails++;
                log && log(`[SELFHEAL] ${n}: ping 60s+ se atka hua (busy latch) — fail ${st.fails}/${FAILS_TO_RESTART}`, 'warning');
                if (st.fails >= FAILS_TO_RESTART) {
                    st.fails = 0; stop();
                    log && log(`[SELFHEAL] ${n}: ping atak gaya — dobara connect kar raha hu`, 'warning');
                    try { reconnect(n, 'selfheal: stuck ping'); } catch (_) {}
                } else {
                    // FIX 21: latch trigger par usi waqt dobara probe karo (fails foran
                    // barhega) — detection ~2.5-4 min ki bajaye ~90s ho jati hai
                    setTimeout(() => { probe().catch(() => {}); }, 1000);
                }
            }
            return;
        }
        // v18.1: socket pehle hi band hai — agar ye kabhi open hua tha (asli session, zombie nahi pairing)
        // to watchdog ka 60s intezar kiye baghair foran reconnect; adhoori pairing par close-handler hi faisla kare.
        try { if (conn.ws && (conn.ws.isClosed === true || conn.ws.readyState === 3)) { stop(); if (st.openAt) { try { reconnect(n, 'selfheal: socket closed'); } catch (_) {} } return; } } catch (_) {}
        if (!conn.user || !st.openAt) return;                 // abhi connect ho raha hai
        if (Date.now() - st.openAt < 30000) return;           // naye connect ko 30s do (initial sync)
        st.busy = true; st.busySince = Date.now();
        try {
            const res = await conn.query({ tag: 'iq', attrs: { to: 's.whatsapp.net', type: 'get', xmlns: 'w:p' }, content: [{ tag: 'ping', attrs: {} }] }, PING_TIMEOUT_MS);
            // ZOMBIE FIX (asli root cause): Baileys ka query() timeout par throw NAHI karta — uska
            // waitForMessage 408 timeout ko nigal kar undefined return karta hai. Pehle probe is
            // undefined ko "ping kamyab" samajhta tha (fails=0), is liye half-dead socket kabhi
            // pakda hi nahi jata tha — bot chup-chaap inactive rehta tha. Jawab na aaye to fail mano.
            if (!res) throw new Error('ping timeout (koi jawab nahi)');
            st.lastPingAt = Date.now(); st.lastPingOk = true;
            if (st.fails) log && log(`[SELFHEAL] ${n}: ping wapas theek`, 'success');
            st.fails = 0;
        } catch (e) {
            st.lastPingAt = Date.now(); st.lastPingOk = false;
            st.fails++;
            log && log(`[SELFHEAL] ${n}: ping fail ${st.fails}/${FAILS_TO_RESTART} (${(e && e.message) || e})`, 'warning');
            if (st.fails >= FAILS_TO_RESTART) {
                st.fails = 0; stop();
                log && log(`[SELFHEAL] ${n}: connection zombie lag raha hai — dobara connect kar raha hu`, 'warning');
                try { reconnect(n, 'selfheal: dead socket'); } catch (_) {}
            }
        } finally { st.busy = false; }
    };
    st.timer = setInterval(() => probe().catch(() => {}), SELF_PING_MS);
    if (st.timer.unref) st.timer.unref();
}

// ---- process-wide monitors (ek baar) ----
let monitors = false;
let memOver = 0;
function startMonitors(log) {
    if (monitors) return; monitors = true;
    let last = Date.now();
    const lag = setInterval(() => {
        const now = Date.now(), drift = now - last - 1000; last = now;
        if (drift > 3000) log && log(`[LAG] bot ${Math.round(drift / 1000)}s ke liye atka tha (bhari kaam / CPU). Aise lag se connection toot sakta hai.`, 'warning');
    }, 1000);
    if (lag.unref) lag.unref();
    const mem = setInterval(() => {
        const rss = Math.round(process.memoryUsage().rss / 1048576);
        // OOM-GUARD FIX: MAX_RSS_MB ka default 0 tha — guard kabhi chalta hi nahi tha; aur "rss > 700"
        // wala log 512 MB limit se upar tha, matlab Railway pehle hi OOM-kill kar chuka hota tha.
        // Ab default 450 MB, aur sirf lagatar 2 checks (10 min) zyada hone par restart — aik aarzi
        // spike par restart nahi hoga.
        // Fast v3 RAM Guard: hadd 470 -> 490, checks 3 -> 5, aur har
        // check par pehle janitor safai. Live RSS aam tor par 458MB,
        // peak 506MB tha — 470 wali hadd par bot boot/media ke baad
        // khud restart ho jata tha (user: "bot band na ho"). Ab restart
        // sirf aakhri sahara hai: safai ke baad bhi 5 minute lagatar
        // 490+ rahe tab. Boot ke pehle 5 minute restart bilkul nahi —
        // sessions uth rahe hon to bot girana sab se bura hai.
        const max = Number(process.env.MAX_RSS_MB || 490);
        let __mediaBusy = false;
        try { __mediaBusy = require('./media-queue').mediaBusy(); } catch (_) {}
        const __bootGrace = process.uptime() < 300;
        if (max && rss > max) { try { require('./ram-janitor').clean('mem-guard', { force: true }); } catch (_) {} }
        if (max && rss > max && __mediaBusy) {
            log && log(`[MEM] RAM ${rss}MB > ${max} lekin media job chal raha hai — restart roka, job khatam hone do`, 'warning');
        } else if (max && rss > max && __bootGrace) {
            log && log(`[MEM] RAM ${rss}MB > ${max} lekin boot grace (sessions uth rahe hain) — restart roka, sirf safai`, 'warning');
        } else if (max && rss > max) {
            memOver++;
            if (memOver >= 5) {
                log && log(`[MEM] RAM ${rss}MB > MAX_RSS_MB=${max} lagatar 5 baar safai ke baad bhi — saaf restart (sessions bache rahenge)`, 'warning');
                global.__selfRestart = true;   // v23: apni marzi ka restart — exit code 1 (Railway/supervisor dobara uthaye, "Completed" na ho)
                try { process.emit('SIGTERM'); } catch (_) {}
                setTimeout(() => process.exit(1), 6000).unref();
            } else {
                log && log(`[MEM] RAM ${rss}MB > MAX_RSS_MB=${max} (${memOver}/5 — safai ho gayi, lagatar zyada rahi to restart)`, 'warning');
            }
        } else {
            memOver = 0;
            if (rss > 400) log && log(`[MEM] RAM ${rss}MB`, 'info');
        }
    }, 60 * 1000);
    if (mem.unref) mem.unref();
}

module.exports = { attach, detach, getStatus, startMonitors };
