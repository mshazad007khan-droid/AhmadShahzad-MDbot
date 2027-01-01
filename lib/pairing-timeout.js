// lib/pairing-timeout.js — pairing code request: deadline + fail-fast (no WhatsApp, no network).
//
// Masla (2026-12-02 15:21, number 923011410490 — quarantine ke BAAD bhi code nahi aaya):
// Quarantine log + WA version log ke baad logs mein kuch nahi aata tha. Wajah ye block tha
// (main.js ahmadPair): wsOpen ka khamosh poll (10s) + 5 attempts, har attempt mein
// `await conn.requestPairingCode(...)` BINA kisi timeout ke. Baileys ka sendRawMessage
// connectTimeoutMs (60s, main.js makeWASocket) tak atak sakta hai — aadha khula (half-open)
// socket par ws.send ka callback kabhi nahi aata aur promiseTimeout 60s baad reject karta
// hai. 5 attempts = ~5 minute ki poori khamoshi, jabke har client pehle hi haar chuka hota
// hai: pairing website 45s (pair-site assets/js/app.js), Vercel proxy 40s + 1 retry
// (pair-site api/code.js), .pair axios 45s (plugins2/get-pairrrrrrrrrrr.js). User ko koi
// code nahi milta, koi error nahi milta — aur lock usi atki hui koshish ke paas rehta hai.
//
// Is liye: poori pairing koshish ki aik deadline (default 40s — client ke 45s budget ke
// andar), har attempt ka apna timeout (default 15s), websocket-open ka intezar Baileys ke
// waitForSocketOpen() se (band socket par foran reject — khamosh poll nahi), aur mara hua
// socket dekh kar foran haar (dobara koshish mara hua socket par kabhi kamyab nahi hoti —
// setupAutoRestart use dropSocket kar chuka hota hai, neeche R3 dekho).
//
// Default language Urdu hai (strings yahan Roman Urdu mein hain); /code ka 500 reply inhi
// ko user tak pahunchata hai. Koi naam/number/command/branding change nahi; koi linked
// session delete nahi hoti — fail par sirf pairing socket giraya jata hai (pehle jaisa).
'use strict';

const _num = (v, dflt, min) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, n) : dflt;
};
// PAIR8: /api/diag ke liye — sirf boolean, code ki value kabhi nahi.
// PAIR_CODE_FIXED=1 ho to har user ko ek hi fixed code milta hai (main.js
// buildCustomPairCode) — multi-user pairing 401 deti hai. Diag se pata chalega
// ke Railway var set hai ya nahi, bina code dikhaye.
function isPairCodeFixed() { return String(process.env.PAIR_CODE_FIXED || '') === '1'; }
// Env se badla ja sakta hai; default client timeouts (45s) ke andar rehte hain.
const PAIR_DEADLINE_MS = _num(process.env.PAIR_DEADLINE_MS, 40000, 15000);
const PAIR_ATTEMPT_MS = _num(process.env.PAIR_ATTEMPT_MS, 15000, 5000);
const PAIR_WS_OPEN_MS = _num(process.env.PAIR_WS_OPEN_MS, 10000, 3000);
const PAIR_READY_MS = _num(process.env.PAIR_READY_MS, 15000, 3000);   // PAIR9: handshake mukammal (qr event) ka intezar
const PAIR_GAP_MS = _num(process.env.PAIR_GAP_MS, 1000, 0);
// PAIR5-SETTLE: code milne ke baad socket ke zinda rehne ka intezar (ms) —
// Baileys requestPairingCode sirf hello IQ bhej kar code wapas karta hai, server
// ki manzoori ka intezar nahi karta. Server hello ke foran baad TCP gira de
// (428, WS 1006 — 923452897557, 18:09:39) to user ko mara hua code milta hai.
// Code dene se pehle itni der socket ko zinda dekh lo; mar jaye to code mat do.
const PAIR_SETTLE_MS = _num(process.env.PAIR_SETTLE_MS, 4000, 0);
// PAIR5-403: lagatar 403s par backoff — 8 lagatar ke baad session ko needsRepair
// (diag) lagao, retry 1 ghante par. Session delete kabhi nahi hoti.
const PAIR403_REPAIR_AFTER = 8;

const _delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Promise ko timeout do — timeout par reject; asal promise peeche chalta rehta hai
// (us ka code kabhi dikhaya nahi jata, is liye us ka baad mein kamyab hona be-zarar hai).
function pairRace(promise, ms, label) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout (${Math.round(ms / 1000)}s)`)), ms);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

// Pairing ke doran band hua socket (401 ke ilawa bhi — 515/440/403/network): wajah yaad
// rakho taake agle /code ke saath user ko bataya ja sake. Sirf record hai — kuch delete
// nahi hota. 10 minute se purana record bekaar hai.
function recordPairClose(number, code, msg) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        if (!n) return;
        if (!global.__pairCloses) global.__pairCloses = {};
        global.__pairCloses[n] = { at: Date.now(), code: code === undefined ? null : code, msg: String(msg || '').slice(0, 80) };
        const keys = Object.keys(global.__pairCloses);
        if (keys.length > 500) {
            const cutoff = Date.now() - 10 * 60 * 1000;
            for (const k of keys) if (global.__pairCloses[k].at < cutoff) delete global.__pairCloses[k];
        }
    } catch (_) { /* record fail ho to bhi pairing nahi rukni chahiye */ }
}

// Ek baar padho (agle /code ke warning ke liye) — 2 minute se purana record bekaar hai.
function takePairClose(number) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        const f = global.__pairCloses && global.__pairCloses[n];
        if (!f) return null;
        delete global.__pairCloses[n];
        if (Date.now() - f.at > 10 * 60 * 1000) return null;
        return f;
    } catch (_) { return null; }
}

// PAIR3-C: lagatar pairing-phase failures (401/428/405 = code mar gaya).
// Pehli retry foran allowed hai (401 ke baad user ko naya code chahiye);
// 2 lagatar failures ke baad agle fresh attempt se pehle gap — tez dobara-pairing
// WhatsApp antispam ko bhadkati hai, aur bot mein is se pehle per-number attempt
// counting thi hi nahi (sirf 20s cooldown, jo 401 handler delete bhi kar deta tha).
// Sirf counting hai — koi session delete nahi hoti, koi number block nahi hota.
// PAIR6: gap ab streak ke saath BADHTA hai (pehle flat 60s tha — user har minute
// retry karta aur har baar dead code milta, streak 5 tak gaya: 233538335009 par
// 7 min mein 9 kills. Flat gap retry storm nahi rokta tha). count 2 -> 60s,
// 3 -> 120s, 4 -> 180s, 5 -> 240s, 6+ -> 300s (cap). Server-side kill ka ilaaj
// nahi hai — sirf retry storm + dead-code baantna rokta hai.
const PAIR_FAIL_WINDOW_MS = 10 * 60 * 1000;
const PAIR_FAIL_BACKOFF_MS = 60 * 1000;
const PAIR_FAIL_BACKOFF_MAX_MS = 300 * 1000;
const PAIR_FAIL_THRESHOLD = 2;
function recordPairFailure(number) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        if (!n) return;
        if (!global.__pairFailStreak) global.__pairFailStreak = {};
        const prev = global.__pairFailStreak[n];
        const fresh = !prev || (Date.now() - prev.lastAt > PAIR_FAIL_WINDOW_MS);
        global.__pairFailStreak[n] = { count: fresh ? 1 : prev.count + 1, lastAt: Date.now() };
        const keys = Object.keys(global.__pairFailStreak);
        if (keys.length > 500) {
            const cutoff = Date.now() - PAIR_FAIL_WINDOW_MS;
            for (const k of keys) if (global.__pairFailStreak[k].lastAt < cutoff) delete global.__pairFailStreak[k];
        }
    } catch (_) { /* counting fail ho to bhi pairing nahi rukni chahiye */ }
}
// Agle fresh attempt se pehle kitne ms rukna hai (0 = foran allowed).
// PAIR6: streak ke saath badhta hai — 60s, 120s, 180s, 240s, phir 300s cap.
function pairFailureBackoffMs(number) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        const f = global.__pairFailStreak && global.__pairFailStreak[n];
        if (!f) return 0;
        if (Date.now() - f.lastAt > PAIR_FAIL_WINDOW_MS) return 0;
        if (f.count < PAIR_FAIL_THRESHOLD) return 0;
        const totalMs = Math.min(PAIR_FAIL_BACKOFF_MS * (f.count - PAIR_FAIL_THRESHOLD + 1), PAIR_FAIL_BACKOFF_MAX_MS);
        return Math.max(0, totalMs - (Date.now() - f.lastAt));
    } catch (_) { return 0; }
}
// Code mil gaya = streak reset (kamyab pairing ke baad purani failures bekaar).
function clearPairFailures(number) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        if (global.__pairFailStreak) delete global.__pairFailStreak[n];
    } catch (_) {}
}

function pairCloseText(number) {
    const f = global.__pairCloses && global.__pairCloses[String(number || '').replace(/[^0-9]/g, '')];
    if (!f || Date.now() - f.at > 10 * 60 * 1000) return null;
    const code = f.code === undefined || f.code === null ? '?' : String(f.code);
    return `WhatsApp ne pairing ke doran connection band kar diya (code ${code}${f.msg ? ` — ${f.msg}` : ''})`;
}

// PAIR6: user ko dikhaya gaya pairing code abhi zinda hai ya mar gaya?
// Settle check sirf code dene se PEHLE socket dekhta hai — server socket ko us
// ke BAAD bhi maar sakta hai (233538335009: settle pass, phir 401, phir 428).
// Socket ko server-side kill se zinda rakhna code se mumkin nahi — lekin user ko
// mara hua code dikhana band karna mumkin hai: site /code-status poll karti hai
// aur code marte hi "naya code lo" dikhati hai, taake user dead code phone mein
// na daale ("number ya code galat" ka asal sabab).
// Pure function hai (testable) — deps caller deta hai, koi global nahi parhta:
//   connected: number abhi linked hai (main.js isNumberAlreadyConnected)
//   codeAt: global.__pairCodes[n].at (0 = koi code jaari nahi hua)
//   socketAlive: code wali socket abhi bhi activeSockets mein hai
//   close: global.__pairCloses[n] (ya null)
//   now: Date.now()
// Returns { status: 'live'|'dead'|'none'|'connected', expiresInSec, reason }.
// Code kabhi wapas nahi bhejte — sirf status + bacha hua waqt.
function getPairCodeStatus(number, deps = {}) {
    const n = String(number || '').replace(/[^0-9]/g, '');
    const now = deps.now || Date.now();
    if (!n) return { status: 'none', expiresInSec: 0, reason: null };
    if (deps.connected) return { status: 'connected', expiresInSec: 0, reason: null };
    const codeAt = Number(deps.codeAt) || 0;
    const ageSec = codeAt ? Math.floor((now - codeAt) / 1000) : 999;
    if (codeAt && deps.socketAlive && ageSec < 60) {
        return { status: 'live', expiresInSec: Math.max(1, 60 - ageSec), reason: null };
    }
    const close = deps.close;
    if (close && now - (close.at || 0) <= 10 * 60 * 1000) {
        const code = close.code === undefined || close.code === null ? '?' : String(close.code);
        return { status: 'dead', expiresInSec: 0, reason: `WhatsApp ne pairing ke doran connection band kar diya (code ${code}${close.msg ? ` — ${close.msg}` : ''})` };
    }
    if (codeAt) return { status: 'dead', expiresInSec: 0, reason: 'Pairing code expire ho gaya ya socket band ho gayi — naya code lo.' };
    return { status: 'none', expiresInSec: 0, reason: null };
}

// PAIR4: 401 + "conflict" = logout nahi (lib/session-conflict.js mein sakht
// version hai — statusCode 401 + message/data check). Ye wrapper sirf
// message-only callers (tests / purani B wali shakal) ke liye hai: 401 maan
// kar wahi faisla deta hai. Asal faisla hamesha session-conflict.js karta hai.
function isConflictClose(msg) {
    try {
        const SC = require('./session-conflict');
        return SC.isConflictClose(401, msg, null);
    } catch (_) { return /conflict/i.test(String(msg || '')); }
}

// Pairing-phase mein hai ya paired? Sirf mukammal pairing (registered + account)
// ya kabhi 'open' hua socket hi "paired" hai.
// PAIR-STAGE FIX (2026-12-11, 923401571917): pairing-CODE flow mein tartib QR se
// ULTI hai — Baileys `creds.registered = true` companion_finish bhejte hi kar
// deta hai (messages-recv.js link_code_companion_reg handler), jabke `account`
// + device wala me.id pair-success par aata hai (configureSuccessfulPairing).
// Sirf registered (account nahi, me.id mein device nahi) = pairing abhi adhoori
// hai: aisi creds se LOGIN bhejna primary identity ka login banta hai aur
// WhatsApp foran 401 deta hai. Account-only bhi adhoora hai (pair-success mila,
// registered abhi false). isPairedCreds (registered || account) dono adhoori
// suraton ko chhupa deta hai, is liye setupAutoRestart ki branch 2 (pairing
// close -> sirf drop, na delete na reconnect) in par chhoot jati thi aur
// scheduleReconnect LOGIN bhej kar 401 khata tha. everOpened = lastOpenAt mein
// number maujood ho.
function isPairingPhase(creds, everOpened) {
    if (everOpened) return false;
    return !(creds && creds.registered === true && creds.account);
}

// PAIR7-R3: ahmadPair restore path mein "paired" ki EK tareef.
// isPairedCreds (registered || account) yahan GHALAT tha: adhoori pairing ki
// dono suratein (account-only ya registered-only — upar dekho) restore kar ke
// LOGIN bhejna har baar 401 deta hai (server ne pairing poori hi nahi ki), aur
// ahmadPair 'reconnecting' keh kar naya code mangta hi nahi tha. Genuinely
// paired = registered===true AUR account maujood (pairing-code flow mukammal),
// ya kabhi 'open' hua ho — in ka reconnect path bilkul na toote, is liye ye
// dono suratein hamesha resumable hain.
// Ek istisna: pair-success ke foran baad ka 515 restart. Us waqt creds
// account-only bhi ho sakti hain (registered=true wali save abhi raste mein ho)
// aur 515 ka scheduleReconnect inhi creds se resume karta hai — agar restore
// path inhen quarantine kar de to har kamyab pairing ka restart toot jaye.
// Is liye close handler 515 par marker lagata hai (global.__pairRestartPending)
// aur sirf us ki 5-min TTL ke andar account-only creds resume hoti hain.
// 515 ke baghair mara hua adhoora state (428/440/403, ya purana stale
// state) ko marker nahi milta — agla /code use fresh pairing samjhega.
// Pure functions hain (testable) — restartAt = marker ka timestamp (0 = koi nahi).
const PAIR_RESTART_RESUME_MS = 5 * 60 * 1000;
function isGenuinelyPaired(creds, everOpened) {
    if (everOpened) return true;
    return !!(creds && creds.registered === true && creds.account);
}
function isPairRestartPending(restartAt, now) {
    const at = Number(restartAt) || 0;
    if (!at) return false;
    return (now || Date.now()) - at <= PAIR_RESTART_RESUME_MS;
}
function isResumableCreds(creds, everOpened, restartAt, now) {
    if (isGenuinelyPaired(creds, everOpened)) return true;
    if (!creds || !creds.account) return false;
    return isPairRestartPending(restartAt, now);
}

// Socket mara hua hai? setupAutoRestart ne use dropSocket kar diya ho (activeSockets se
// nikal diya) ya ws band ho — is par requestPairingCode kabhi kamyab nahi hota.
// PAIR7-R1: `w.socket.readyState` akela kaafi nahi — close event ke baad ws lib ka
// `readyState` 3 (CLOSED) hota hai jabke `w.socket` pehle hi null ho sakta hai;
// is liye `w.readyState === 3` bhi check karo (main.js:1290 yehi check karta hai).
// `w.socket.destroyed` bhi maut ki nishani hai. Zinda socket ka readyState 1
// (OPEN) hota hai, is liye ye checks false-positive nahi dete.
function isPairSocketDead(conn, activeSockets, number) {
    try {
        if (!conn) return true;
        if (activeSockets && activeSockets.get(String(number).replace(/[^0-9]/g, '')) !== conn) return true;
        const w = conn.ws;
        if (w && (w.isClosed === true || w.readyState === 3 || (w.socket && (w.socket.readyState === 3 || w.socket.destroyed === true)))) return true;
        return false;
    } catch (_) { return false; }
}

// PAIR7-R1: cached pairing code abhi wapas dene ke laiq hai ya nahi?
// Sirf identity (pc.conn === sk) kaafi nahi — close handler credsChain ka 8s
// intezar karta hai, phir __pairCodes delete karta hai; is 8s window mein retry
// aaye to identity check pass ho jata hai jabke socket mar chuki hoti hai aur
// code bhi mar chuka hota hai. Teenon shartein: wahi socket, socket zinda,
// code 55s se kam purana (WhatsApp code ~60s mein expire hota hai).
// Pure function hai (testable) — deps caller deta hai.
function isCachedPairCodeLive(pc, activeSockets, number, now) {
    try {
        if (!pc || !pc.conn) return false;
        const sk = activeSockets && activeSockets.get(String(number).replace(/[^0-9]/g, ''));
        if (!sk || pc.conn !== sk) return false;
        if (isPairSocketDead(pc.conn, activeSockets, number)) return false;
        const ageMs = (now || Date.now()) - (Number(pc.at) || 0);
        return ageMs < 55000;
    } catch (_) { return false; }
}

// Websocket khulne ka intezar — Baileys ka waitForSocketOpen use karo (band socket par
// foran reject karta hai); na ho to poll, lekin band socket dekh kar foran ruko aur har
// surat mein timeout ke saath. Kabhi throw nahi karta — { opened, ms, error } deta hai.
async function waitPairSocketOpen(conn, timeoutMs) {
    const start = Date.now();
    const ms = () => Date.now() - start;
    try {
        if (conn && typeof conn.waitForSocketOpen === 'function') {
            await pairRace(conn.waitForSocketOpen(), timeoutMs, 'websocket open');
            return { opened: true, ms: ms(), error: null };
        }
        // Fallback (purana Baileys): poll, lekin band socket par foran ruko.
        const t0 = Date.now();
        while (Date.now() - t0 < timeoutMs) {
            const w = conn && conn.ws;
            if (w && w.isOpen === true) return { opened: true, ms: ms(), error: null };
            if (!w || w.isClosed === true) return { opened: false, ms: ms(), error: 'websocket band ho gaya' };
            await _delay(200);
        }
        return { opened: false, ms: ms(), error: `websocket ${Math.round(timeoutMs / 1000)}s mein open nahi hua` };
    } catch (e) {
        return { opened: false, ms: ms(), error: String((e && e.message) || e || 'websocket open fail') };
    }
}

// Pairing code mango — deadline ke andar, har attempt timeout ke saath, mara hua socket
// dekh kar foran haar. Returns { code, attempts, ms }. Fail par Urdu Error throw karta
// hai (user ko /code ke 500 mein dikhane ke liye) — kabhi khamosh hang nahi karta.
async function requestPairingCodeWithDeadline(conn, number, opts = {}) {
    const n = String(number).replace(/[^0-9]/g, '');
    const log = typeof opts.log === 'function' ? opts.log : () => {};
    const activeSockets = opts.activeSockets || null;
    const deadlineMs = _num(opts.deadlineMs, PAIR_DEADLINE_MS, 1000);
    const attemptMs = _num(opts.attemptMs, PAIR_ATTEMPT_MS, 500);
    const wsOpenMs = _num(opts.wsOpenMs, PAIR_WS_OPEN_MS, 500);
    const gapMs = _num(opts.gapMs, PAIR_GAP_MS, 0);
    const deadlineAt = Date.now() + deadlineMs;
    const started = Date.now();

    const ws = await waitPairSocketOpen(conn, Math.min(wsOpenMs, deadlineMs));
    if (ws.opened) {
        log(`Pairing socket open (${ws.ms}ms) — code mang raha hu`, 'info');
    } else {
        log(`Pairing socket open nahi hua (${ws.ms}ms): ${ws.error} — phir bhi code mang kar dekh raha hu`, 'warning');
    }

    // PAIR9: handshake mukammal hone (qr event) tak ruko — warna Baileys LOGIN node bhejta hai aur WhatsApp
    // connection foran gira deta hai (428 / WS 1006). conn.__pairReady main.js mein banta hai.
    if (conn && conn.__pairReady && typeof conn.__pairReady.then === 'function') {
        const t0 = Date.now();
        try {
            const r = await pairRace(conn.__pairReady, Math.min(PAIR_READY_MS, Math.max(1000, deadlineAt - Date.now() - 5000)), 'handshake (qr)');
            if (r && r.ready === false) throw new Error(`${r.why || 'socket band ho gaya'} — dobara fresh code lo`);
            log(`Pairing handshake tayyar (${Date.now() - t0}ms) — ab code mang raha hu`, 'info');
        } catch (e) {
            if (/band ho gaya|dobara fresh/.test(String(e && e.message))) throw e;
            log(`Pairing handshake ka intezar: ${e.message} — phir bhi code mang kar dekh raha hu`, 'warning');
        }
    }

    let code = null;
    let lastErr = null;
    let attempts = 0;
    while (!code && Date.now() < deadlineAt) {
        attempts++;
        // R3: mara hua socket — is par mazeed attempts sirf waqt zaya karte hain.
        if (isPairSocketDead(conn, activeSockets, n)) {
            const why = pairCloseText(n) || 'Pairing socket band ho gaya';
            lastErr = new Error(`${why} — dobara fresh code lo`);
            log(`Pairing code attempt ${attempts}: socket pehle hi band hai (${why}) — dobara koshish nahi`, 'warning');
            break;
        }
        const remainMs = deadlineAt - Date.now();
        if (remainMs <= 1000) break;
        try {
            // Attempts ke beech hamesha kam se kam 250ms rukho — warna foran fail
            // hone wali koshish busy-spin ban jati hai (timers kabhi nahi chalte aur
            // socket-band jaisi khabar bhi nahi milti).
            if (attempts > 1) await _delay(Math.min(Math.max(gapMs, 250), remainMs));
            if (Date.now() >= deadlineAt) break;
            code = await pairRace(
                conn.requestPairingCode(n, typeof opts.customCode === 'function' ? opts.customCode() : opts.customCode),
                Math.min(attemptMs, deadlineAt - Date.now()),
                'pairing code'
            );
        } catch (e) {
            lastErr = e;
            const leftSec = Math.max(0, Math.round((deadlineAt - Date.now()) / 1000));
            log(`Pairing code attempt ${attempts} failed (${leftSec}s baki): ${e.message}`, 'warning');
        }
    }
    if (!code) {
        const close = pairCloseText(n);
        throw lastErr || new Error(
            (close ? `${close} — ` : '') + 'Pairing code nahi mila (waqt khatam) — dobara try karo'
        );
    }
    // NOTE: throw hone wale error ka message caller (ahmadPair) ke 500 reply mein jata
    // hai; yahan code milne par sirf code wapas — caller use cache + res.send karta hai.
    return { code, attempts, ms: Date.now() - started };
}

// PAIR5-SETTLE: code milne ke baad socket zinda hai ya foran mar gaya?
// Poll (250ms) — setupAutoRestart ka close handler band socket ko activeSockets
// se nikal deta hai, is liye poll hi kaafi hai (listener race nahi).
// Returns { alive, afterMs, why }. Kabhi throw nahi karta.
async function waitPairSocketSettled(conn, activeSockets, number, settleMs) {
    const n = String(number).replace(/[^0-9]/g, '');
    const ms = Math.max(0, Number(settleMs ?? PAIR_SETTLE_MS) || 0);
    const started = Date.now();
    const deadline = started + ms;
    while (true) {
        if (isPairSocketDead(conn, activeSockets, n)) {
            return { alive: false, afterMs: Date.now() - started, why: pairCloseText(n) || 'pairing socket band ho gaya' };
        }
        if (Date.now() >= deadline) return { alive: true, afterMs: Date.now() - started, why: null };
        await _delay(Math.min(250, Math.max(0, deadline - Date.now())));
    }
}

// PAIR5-403: lagatar 403 closes par reconnect wait (ms) — pehle 2 par 5 min,
// phir 15 min, 30 min, uske baad 1 ghanta (cap). Pure function hai (testable).
function pair403BackoffMs(count) {
    const c = Math.max(1, Number(count) || 1);
    if (c <= 1) return 60000;
    if (c <= 2) return 120000;
    if (c <= 4) return 300000;
    return 600000; // Inactive Fix v3: saved session ghanton offline na rahe
}

module.exports = {
    PAIR_DEADLINE_MS,
    PAIR_ATTEMPT_MS,
    PAIR_WS_OPEN_MS,
    PAIR_READY_MS,
    PAIR_GAP_MS,
    PAIR_SETTLE_MS,
    PAIR403_REPAIR_AFTER,
    pair403BackoffMs,
    waitPairSocketSettled,
    PAIR_FAIL_WINDOW_MS,
    PAIR_FAIL_BACKOFF_MS,
    PAIR_FAIL_BACKOFF_MAX_MS,
    PAIR_FAIL_THRESHOLD,
    recordPairFailure,
    pairFailureBackoffMs,
    clearPairFailures,
    getPairCodeStatus,
    pairRace,
    isPairingPhase,
    PAIR_RESTART_RESUME_MS,
    isGenuinelyPaired,
    isPairRestartPending,
    isResumableCreds,
    recordPairClose,
    takePairClose,
    pairCloseText,
    isConflictClose,
    isPairSocketDead,
    isCachedPairCodeLive,
    isPairCodeFixed,
    waitPairSocketOpen,
    requestPairingCodeWithDeadline,
};
