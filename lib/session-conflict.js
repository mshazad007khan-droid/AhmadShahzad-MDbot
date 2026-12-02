// lib/session-conflict.js — 401 "Stream Errored (conflict)" guard (PAIR4, 2026-12-02).
//
// Root cause (live 2026-12-02 16:38:40, owner 923264931117):
//   WhatsApp ne LIVE (registered) session par <stream:error code="401">
//   <conflict/> bheja. Baileys (lib/Socket/socket.js CB:stream:error ->
//   getErrorCodeFromStreamError) node.attrs.code ko CODE_MAP par tarjeeh deta
//   hai, is liye `conflict` (jo aam tor par 440 connectionReplaced banta hai)
//   is baar statusCode 401 + message "Stream Errored (conflict)" bana.
//   main.js setupAutoRestart branch 1 har 401 ko "user ne logout kiya"
//   samajhta hai — LIVE session ka folder + Mongo record + settings wipe
//   ho gaye (sessionSizeMB 2.4 -> 1.2, savedSessions 5 -> 4, owner 0 MB).
//   1c5c6e23 ka guard sirf pairing-phase (!wasPaired) sockets par lagu tha;
//   LIVE session par koi hifazat nahi thi.
//
// Usul (is file ka):
//   1) 401 + conflict = LOGOUT NAHI — takrao hai (doosri instance / doosra
//      socket). Kuch delete/quarantine nahi — 440 branch jaisa backoff +
//      wahi (valid) creds se reconnect.
//   2) Asli 401 logout (registered session, conflict nahi) par bhi DELETE
//      nahi — QUARANTINE: dir rename `session_<n>.loggedout-<ts>`, creds +
//      .bak mehfooz, Mongo Session row rehne do (sirf ActiveNumber hatao
//      taake keeper revoked creds se auto-reconnect na kare), settings
//      (UB.resetAll) bhi nahi — naya pairing khud reset karta hai.
//   3) Quarantined (revoked) creds se dobara LOGIN na ho (R0): ahmadPair
//      `.loggedout-` quarantine dekh kar Mongo wali purani creds ko
//      nazar-andaz karta hai aur fresh pairing karta hai. Dobara live hote
//      hi mark saaf ho jata hai (clearLoggedOutQuarantine, 'open' par).
//
// Is file mein koi network / WhatsApp / bot boot nahi — sirf pure + fs
// helpers, taake `node` se seedha test ho sake.
'use strict';

const fs = require('fs');
const path = require('path');

// Purane quarantine dirs: sirf taaza 3 rakho (bar-bar fail hone par disk na bhare).
const KEEP_QUARANTINED = 3;

function _log(log, level, msg) {
    try { if (typeof log === 'function') log(msg, level); } catch (_) {}
}

// ── 1) Conflict pehchano ──────────────────────────────────────────────
// Baileys ka close error: message "Stream Errored (conflict)" hota hai aur
// Boom `.data` mein reason node (`{ tag: 'conflict' }`) ya poora
// <stream:error> node hota hai. Teeno mein se koi bhi signal kaafi hai.
// Sirf 401 par lagu — 440 (connectionReplaced) pehle se alag branch mein
// sahi handle hota hai, is liye yahan sirf 401-conflict pakro.
function isConflictClose(statusCode, errorMessage, errorData) {
    if (Number(statusCode) !== 401) return false;
    if (/conflict/i.test(String(errorMessage || ''))) return true;
    try {
        const d = errorData;
        if (!d || typeof d !== 'object') return false;
        if (d.tag && /conflict/i.test(String(d.tag))) return true;
        if (Array.isArray(d.children) && d.children.some((k) => k && /conflict/i.test(String(k.tag || '')))) return true;
        // Kabhi data.attrs mein bhi reason hota hai.
        if (d.attrs && d.attrs.reason && /conflict/i.test(String(d.attrs.reason))) return true;
    } catch (_) { /* data parhne mein ghalti ho to conflict nahi maan lo */ }
    return false;
}

// ── 2) Close ko faisla do ─────────────────────────────────────────────
// wasPaired = registered===true ya kabhi 'open' hua (1c5c6e23 / pair3 wali
// tareef — isPairingPhase ka ulta).
//   'pairing-401'       -> pairing-phase 401 (purana 1c5c6e23 guard, unchanged)
//   'conflict-reconnect'-> LIVE session par 401-conflict: kuch delete nahi,
//                          backoff + wahi creds se reconnect
//   'logout-quarantine' -> LIVE session par asli 401 logout: quarantine,
//                          delete nahi
//   'other'             -> 401 nahi — is file ka kaam nahi
function classifyClose({ statusCode, errorMessage, errorData, registered, everOpened }) {
    if (Number(statusCode) !== 401) return 'other';
    const wasPaired = registered === true || everOpened === true;
    if (!wasPaired) return 'pairing-401';
    if (isConflictClose(statusCode, errorMessage, errorData)) return 'conflict-reconnect';
    return 'logout-quarantine';
}

// ── 3) Conflict/logout backoff ─────────────────────────────────────────
// 440 (connectionReplaced) branch wala pattern: pehle 90s, lagatar 3rd
// takrao par 10 min (duplicate instance dhoondhne ka waqt).
function conflictBackoffMs(consecutiveCount) {
    return (Number(consecutiveCount) || 0) >= 3 ? 600000 : 90000;
}

// ── 4) Backup naam (PAIR4 secondary bug) ──────────────────────────────
// main.js mein `lastOpenAt.delete(n)` backup-dest ke faisle (line ~947) se
// PEHLE chalta tha, is liye `lastOpenAt.has(n)` hamesha false tha aur
// LIVE session ka backup bhi hamesha `.suspect.json` mein jata tha — jise
// restore path kabhi nahi parhta. Sahi dest ke liye `wasEverOpen` delete
// se PEHLE capture karo aur yahan se lo.
function backupDestFor(sessionRoot, number, wasEverOpen) {
    const n = String(number).replace(/[^0-9]/g, '');
    return path.join(sessionRoot, wasEverOpen
        ? `creds-backup-${n}.json`
        : `creds-backup-${n}.suspect.json`);
}

// ── 5) Registered session quarantine (delete NAHI) ─────────────────────
// quarantineStaleSession (lib/session-pairing.js) ka safety rule hai:
// "paired creds ko KABHI side par mat rakho" — is liye wo yahan kaam nahi
// aata. Ye function us ka JAAN-BOOJH kar exception hai, sirf 401-logout
// ke liye: poora dir rename hota hai (creds.json + .bak + key files sab
// saath), kuch delete nahi hota. Wapas lana ho to dir ka naam badal kar
// wapas `session_<n>` kar do.
function _pruneQuarantines(sessionRoot, number, log) {
    try {
        const prefixes = [
            `session_${number}.loggedout-`,
            `session_${number}.conflict-`,
            `session_${number}.stale-`,
            `session_${number}.corrupt-`,
        ];
        const dirs = fs.readdirSync(sessionRoot)
            .filter((d) => prefixes.some((p) => d.startsWith(p)))
            .sort(); // naam mein Date.now() hai — sort karne se purana pehle
        while (dirs.length > KEEP_QUARANTINED) {
            const oldest = dirs.shift();
            try { fs.rmSync(path.join(sessionRoot, oldest), { recursive: true, force: true }); } catch (_) {}
        }
    } catch (_) { /* prune fail ho to bhi quarantine nahi rukni chahiye */ }
}

function quarantineRegisteredSession(sessionPath, number, log, kind) {
    const n = String(number).replace(/[^0-9]/g, '');
    const k = (kind === 'conflict' ? 'conflict' : 'loggedout');
    const credsPath = path.join(sessionPath, 'creds.json');
    try {
        if (!fs.existsSync(sessionPath) || !fs.existsSync(credsPath)) {
            return { quarantined: false, kind: k, dest: null, partial: false, reason: 'missing' };
        }
        const dest = path.join(path.dirname(sessionPath), `session_${n}.${k}-${Date.now()}`);
        fs.renameSync(sessionPath, dest);
        _pruneQuarantines(path.dirname(sessionPath), n, log);
        return { quarantined: true, kind: k, dest, partial: false, reason: null };
    } catch (e) {
        // Rename na ho sake (dir lock waghera) to kam se kam creds.json +
        // .bak side par rakho — isi file ki wajah se Baileys LOGIN bhejta hai.
        try {
            const ts = Date.now();
            const fileDest = `${credsPath}.${k}-${ts}`;
            fs.renameSync(credsPath, fileDest);
            try {
                const bak = `${credsPath}.bak`;
                if (fs.existsSync(bak)) fs.renameSync(bak, `${bak}.${k}-${ts}`);
            } catch (_) {}
            _log(log, 'warning', `Session ${n}: poora dir rename nahi ho saka (${e.message}) — sirf creds.json + .bak side par rakhi`);
            return { quarantined: true, kind: k, dest: fileDest, partial: true, reason: null };
        } catch (e2) {
            _log(log, 'error', `Session ${n}: logout quarantine nahi ho saki (${e2.message}) — kuch delete nahi hua`);
            return { quarantined: false, kind: k, dest: null, partial: false, reason: 'error', error: e2.message };
        }
    }
}

// ── 6) Logout mark (R0 guard) ─────────────────────────────────────────
// `.loggedout-` quarantine dir hi mark hai: Mongo Session row rehti hai
// (delete nahi hoti), lekin ahmadPair is mark ko dekh kar purani (revoked)
// creds se LOGIN nahi karta — fresh pairing karta hai. Mark sirf tab
// check hota hai jab live session dir maujood NA ho.
function hasLoggedOutQuarantine(sessionRoot, number) {
    const n = String(number).replace(/[^0-9]/g, '');
    try {
        return fs.readdirSync(sessionRoot).some((d) => d.startsWith(`session_${n}.loggedout-`));
    } catch (_) { return false; }
}

// Number dobara live ho jaye (fresh pairing + 'open') to purana mark
// bekaar hai — warna agli boot par nayi valid Mongo creds bhi nazar-andaz
// ho jatin. Sirf `.loggedout-` dirs hatate hain, live dir ko haath nahi.
function clearLoggedOutQuarantine(sessionRoot, number, log) {
    const n = String(number).replace(/[^0-9]/g, '');
    let cleared = 0;
    try {
        for (const d of fs.readdirSync(sessionRoot)) {
            if (!d.startsWith(`session_${n}.loggedout-`)) continue;
            try { fs.rmSync(path.join(sessionRoot, d), { recursive: true, force: true }); cleared++; } catch (_) {}
        }
    } catch (_) { /* mark saaf na ho to bhi connection nahi rukni chahiye */ }
    if (cleared > 0) _log(log, 'info', `Session ${n}: purana logout mark saaf (${cleared} quarantine dir) — dobara live hai`);
    return cleared;
}

module.exports = {
    isConflictClose,
    classifyClose,
    conflictBackoffMs,
    backupDestFor,
    quarantineRegisteredSession,
    hasLoggedOutQuarantine,
    clearLoggedOutQuarantine,
};
