// lib/session-pairing.js — pairing-time session hygiene (no WhatsApp, no network).
//
// Do kaam:
//  1) quarantineStaleSession — nayi pairing se pehle purani (corrupt ya adhoori)
//     auth state ko side par rakhna, taake pairing socket FRESH state se start ho.
//  2) ensureCredsBackup — paired creds.json ka .bak backfill karna (MongoDB se
//     restore hui session ka .bak kabhi nahi banta tha).
//
// Root cause (2026-12-02 14:26, number 923264931117):
//  Adhoori pairing koshish ke baad disk par aisi creds.json reh jati hai jo parse
//  to hoti hai lekin registered:false hai — requestPairingCode() ne us mein
//  creds.me + pairingCode save kar diye the (Baileys socket.js requestPairingCode:
//  creds.me set karta hai aur 'creds.update' emit karta hai, jo saveCreds se
//  disk par likhi jati hai). Agli /code request par ahmadPair wahi purani creds
//  useMultiFileAuthState() se load karta tha. Baileys validateConnection() mein
//  `creds.me` maujood ho to generateLoginNode() bhejta hai (registration node ki
//  bajaye) — WhatsApp aisi kabhi-register-na-hui identity ka login foran
//  <failure reason="401"> se gira deta hai. Is liye code banne ke 2 second baad
//  socket mar gaya aur user ke sahi phone par sahi code dalne par bhi WhatsApp
//  ne "code galat" kaha — code to sahi tha, socket hi mar chuka tha.
//  Unparseable (aachi tarah corrupt) creds.json par Baileys khud fresh creds
//  banata hai (readData parse error -> null -> initAuthCreds), lekin us surat
//  mein bhi purani key files (pre-key-*, session-*, app-state-sync-key-*)
//  wahi rehti thin. Is liye poora session dir side par rakha jata hai —
//  sirf creds.json nahi.
//
// Safety: paired (registered) creds ko KABHI quarantine/delete nahi kiya jata.
// Quarantine sirf rename hai — kuch delete nahi hota, purani files wapas laayi
// ja sakti hain (dir ka naam badal kar wapas session_<n> kar do).
'use strict';

const fs = require('fs');
const path = require('path');

const isPairedCreds = (c) => !!(c && (c.registered === true || c.account));

// Purane quarantine dirs: sirf taaza 3 rakho (bar-bar fail hone par disk na bhare).
const KEEP_QUARANTINED = 3;

function _log(log, level, msg) {
    try { if (typeof log === 'function') log(msg, level); } catch (_) {}
}

function _sleepSync(ms) {
    // Sync retry ke liye chhoti neend — Atomics.wait main thread par Node mein
    // allowed hai; na chale to busy-wait fallback (sirf ~250ms).
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
    catch (_) { const end = Date.now() + ms; while (Date.now() < end) { /* wait */ } }
}

// PAIR10: creds.json ek dafa parho; parse fail ho to chhoti der (default
// 250ms) baad dobara parho — volume full / aadhi write par pehli read
// partial ho sakti hai; ek corrupt read par foran 'corrupt' quarantine
// mat karo. File ghayab ho to dobara parhne ki zaroorat nahi (retried false).
// Returns { exists, parsed, paired, registered, creds, retried }.
function readCredsWithRetry(credsPath, opts) {
    const retryMs = (opts && Number(opts.retryMs) > 0) ? Number(opts.retryMs) : 250;
    const attempt = () => {
        try {
            const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
            return { exists: true, parsed: true, paired: isPairedCreds(creds), registered: creds.registered === true, account: !!creds.account, creds };
        } catch (e) {
            if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { exists: false, parsed: false, paired: false, registered: false, account: false, creds: null };
            return { exists: true, parsed: false, paired: false, registered: false, account: false, creds: null };
        }
    };
    const first = attempt();
    if (first.parsed || !first.exists) return { ...first, retried: false };
    _sleepSync(retryMs);
    const second = attempt();
    return { ...second, retried: true };
}

function _readCreds(credsPath) {
    // { exists, parsed, paired } — parsed=false matlab file hai lekin JSON corrupt hai.
    // PAIR10: _readCreds ab readCredsWithRetry use karta hai — ek partial read
    // par dobara parho, taake quarantineStaleSession / ensureCredsBackup
    // transient corrupt read par ghalat faisla na karein.
    const r = readCredsWithRetry(credsPath);
    return { exists: r.exists, parsed: r.parsed, paired: r.paired, registered: r.registered, account: r.account };
}

function _pruneOldQuarantines(sessionRoot, number, log) {
    try {
        const prefixCorrupt = `session_${number}.corrupt-`;
        const prefixStale = `session_${number}.stale-`;
        const dirs = fs.readdirSync(sessionRoot)
            .filter((d) => d.startsWith(prefixCorrupt) || d.startsWith(prefixStale))
            .sort(); // naam mein Date.now() hai — sort karne se purana pehle aata hai
        while (dirs.length > KEEP_QUARANTINED) {
            const oldest = dirs.shift();
            try { fs.rmSync(path.join(sessionRoot, oldest), { recursive: true, force: true }); } catch (_) {}
        }
    } catch (_) { /* prune fail ho to bhi pairing nahi rukni chahiye */ }
}

// Nayi pairing se pehle purani auth state side par rakho.
// Sirf tab jab creds.json maujood hai aur paired NAHI hai (corrupt ya adhoori).
// Paired creds milen to kuch nahi karta (return { quarantined: false, reason: 'paired' }).
// Returns { quarantined, kind: 'corrupt'|'stale'|null, dest, partial, reason, error }.
function quarantineStaleSession(sessionPath, number, log, opts) {
    const n = String(number).replace(/[^0-9]/g, '');
    const credsPath = path.join(sessionPath, 'creds.json');
    let info;
    try {
        if (!fs.existsSync(sessionPath) || !fs.existsSync(credsPath)) {
            return { quarantined: false, kind: null, dest: null, partial: false, reason: 'missing' };
        }
        info = _readCreds(credsPath);
    } catch (e) {
        return { quarantined: false, kind: null, dest: null, partial: false, reason: 'error', error: e.message };
    }
    // SAFETY: mukammal paired creds (registered + account) ko kabhi side par
    // mat rakho — ye linked session hai.
    // PAIR-STAGE FIX (2026-12-11): adhoori pairing creds — account-only
    // (registered:false) ya registered-only (account nahi; pairing-code flow
    // mein registered companion_finish par ho jata hai, account pair-success
    // par aata hai, aur sirf-registered creds se LOGIN primary identity ka
    // login ban kar 401 khata hai) — "paired" nahi hain, inhen side par rakhna
    // hi is function ka kaam hai. Pehle isPairedCreds (registered || account)
    // inhen bhi paired maan kar rok deta tha ({force:true} sirf account-only
    // ko chhodta tha), is liye registered-only state fresh pairing se pehle
    // saaf hi nahi hota tha. registered+account dono hon to kabhi quarantine
    // nahi — force ke saath bhi nahi.
    if (info.parsed && info.registered && info.account) {
        return { quarantined: false, kind: null, dest: null, partial: false, reason: 'paired' };
    }
    const kind = info.parsed ? 'stale' : 'corrupt'; // parse hui lekin unregistered = adhoori pairing; parse na hui = corrupt
    const sessionRoot = path.dirname(sessionPath);
    const dest = path.join(sessionRoot, `session_${n}.${kind}-${Date.now()}`);
    try {
        fs.renameSync(sessionPath, dest);
        _pruneOldQuarantines(sessionRoot, n, log);
        // DISK: corrupt/stale quarantine ki key files kisi kaam ki nahi — sirf creds.json rakho.
        try { require('./disk-guard').slimDir(dest); } catch (_) {}
        return { quarantined: true, kind, dest, partial: false, reason: null };
    } catch (e) {
        // Rename na ho sake (masalan dir lock) to kam se kam creds.json ko side
        // par rakho — isi file ki wajah se Baileys LOGIN node bhejta hai.
        try {
            const fileDest = `${credsPath}.${kind}-${Date.now()}`;
            fs.renameSync(credsPath, fileDest);
            // PAIR2 FIX: sirf creds.json hatana kaafi nahi — purani key files
            // (pre-key-*, session-*, app-state-sync-key-* ...) dir mein reh
            // jati thin aur fresh creds ke saath mil kar login kharab karti
            // thin. Har *.json key file ko bhi side par rakho (.bak rehne do —
            // wo paired backup ho sakta hai, aur tryRestoreBackup use paired
            // check ke saath parhta hai).
            try {
                for (const f of fs.readdirSync(sessionPath)) {
                    if (!f.endsWith('.json') || f === 'creds.json.bak') continue;
                    try { fs.renameSync(path.join(sessionPath, f), path.join(sessionPath, `${f}.${kind}-${Date.now()}`)); } catch (_) {}
                }
            } catch (_) {}
            _log(log, 'warning', `Session ${n}: poora dir rename nahi ho saka (${e.message}) — sirf creds.json side par rakhi (${path.basename(fileDest)})`);
            return { quarantined: true, kind, dest: fileDest, partial: true, reason: null };
        } catch (e2) {
            _log(log, 'error', `Session ${n}: purani auth state side par NAHI rakhi ja saki (${e2.message}) — pairing purani creds se hogi, 401 aa sakta hai`);
            return { quarantined: false, kind, dest: null, partial: false, reason: 'error', error: e2.message };
        }
    }
}

// Paired creds.json ka .bak backfill karo (atomic: .tmp likh kar rename).
// .bak sirf creds.update handler mein banta tha — MongoDB se restore hui ya
// stable reconnect wali session ka .bak kabhi nahi banta tha, is liye agli
// baar creds corrupt hon to "backup nahi" milta tha. Sirf tab likho jab
// creds paired hon aur .bak ghayab ho ya .bak paired na ho.
// Returns { created, reason } — reason: 'ok' | 'no-creds' | 'unpaired' | 'exists' | 'error'.
function ensureCredsBackup(sessionPath, number, log) {
    const n = String(number).replace(/[^0-9]/g, '');
    const credsPath = path.join(sessionPath, 'creds.json');
    const bakPath = credsPath + '.bak';
    try {
        const info = _readCreds(credsPath);
        if (!info.exists) return { created: false, reason: 'no-creds' };
        if (!info.parsed || !info.paired) return { created: false, reason: 'unpaired' };
        const bak = _readCreds(bakPath);
        if (bak.exists && bak.parsed && bak.paired) return { created: false, reason: 'exists' };
        // Atomic: pehle .tmp mein likh kar parse karo, phir rename.
        const tmpPath = bakPath + '.tmp';
        fs.copyFileSync(credsPath, tmpPath);
        JSON.parse(fs.readFileSync(tmpPath, 'utf8'));
        fs.renameSync(tmpPath, bakPath);
        _log(log, 'info', `Session ${n}: creds.json.bak banaya gaya (pehle ghayab tha)`);
        return { created: true, reason: 'ok' };
    } catch (e) {
        try { fs.unlinkSync(bakPath + '.tmp'); } catch (_) {}
        _log(log, 'warning', `Session ${n}: creds.json.bak nahi ban saka (${e.message})`);
        return { created: false, reason: 'error', error: e.message };
    }
}

module.exports = { quarantineStaleSession, ensureCredsBackup, isPairedCreds, readCredsWithRetry };
