// lib/settings-store.js — saari chhoti JSON settings ke liye EK shared helper
//   (botlanguage.json, autodl.json, autoreact.json, botsettings.json, chauto.json,
//    gcauto.json, vip.json, antibot.json, welcome.json, channels/groups.json,
//    global-settings.json, user-configs.json, ...).
//
//   MASLA (live bot par "Setting save nahi hui" / "error" — har settings wali
//   command mein): har file mein copy-paste saveAll tha:
//     1. Non-atomic writeFileSync — crash/restart beech mein ho to file aadhi/
//        corrupt reh jati hai; agla load chup-chaap {} deta hai aur saari
//        settings gum (koi log bhi nahi).
//     2. Write fail ho (volume FULL = ENOSPC — user ke screenshot mein volume
//        100% tha — ya EACCES/EROFS) to handler ko sirf `false` milta tha aur
//        user ko generic "Setting save nahi hui", asal wajah sirf console mein.
//   YE HELPER: atomic write (tmp + fsync + rename), corrupt file ko
//   `.corrupt-<ts>` mein side par karke recovery, aur ENOSPC par disposable
//   vo-cache prune karke ek retry. SESSION_DIR ko kabhi haath nahi lagata.
const fs = require('fs');
const path = require('path');

let lastErr = null; // { code, message, at, file }
function lastError() { return lastErr; }

function log(msg) { try { console.error(`[SETTINGS] ${msg}`); } catch (_) {} }

function freeMB(dir) {
    try {
        if (typeof fs.statfsSync === 'function') {
            const s = fs.statfsSync(dir);
            return Math.floor(Number(s.bfree) * Number(s.bsize) / 1048576);
        }
    } catch (_) {}
    return null;
}

// Disposable cache (view-once disk cache) — dobara ban jata hai, is liye
// emergency mein saaf karna safe hai. SESSION_DIR ko haath nahi lagate.
function pruneDisposableCache(dataDir) {
    let freed = 0, removed = 0;
    try {
        const voDir = path.join(dataDir, 'vo-cache');
        if (!fs.existsSync(voDir)) return { freed, removed };
        // .json/.bin jodon (base) ke hisaab se — sab se purane pehle.
        const byBase = new Map();
        for (const f of fs.readdirSync(voDir)) {
            const m = f.match(/^(.+)\.(json|bin)$/);
            if (!m) continue;
            const e = byBase.get(m[1]) || { base: m[1], t: 0, size: 0, files: [] };
            e.files.push(f);
            try { e.t = Math.max(e.t, fs.statSync(path.join(voDir, f)).mtimeMs); } catch (_) {}
            try { e.size += fs.statSync(path.join(voDir, f)).size; } catch (_) {}
            byBase.set(m[1], e);
        }
        const bases = [...byBase.values()].sort((a, b) => a.t - b.t);
        let total = bases.reduce((s, x) => s + x.size, 0);
        // Emergency budget: newest 5 entries / 10 MB rakh lo, baqi saaf.
        while ((bases.length > 5 || total > 10 * 1024 * 1024) && bases.length) {
            const x = bases.shift();
            total -= x.size;
            for (const f of x.files) {
                try { fs.rmSync(path.join(voDir, f), { force: true }); freed += Math.floor(x.size / x.files.length); removed++; } catch (_) {}
            }
        }
    } catch (_) {}
    return { freed, removed };
}

// Mongo State v1: har state file MongoDB (bot_state) mein bhi save hoti
// hai — local file sirf fallback cache hai. Hook lazy hai taake circular
// require na ho; mongo-state khud settings-store ko require nahi karta.
let _mongoState = null;
function mongoState() {
    if (_mongoState === null) {
        try { _mongoState = require('./mongo-state'); } catch (_) { _mongoState = false; }
    }
    return _mongoState || null;
}

// Fast v1: loadJson har message par disk se parh + parse karta tha
// (getLang, autoreact, antidelete... har message). Ab memory cache:
// file ka mtime+size wahi ho to cached copy ki CLONE milti hai (clone
// is liye ke caller mutate karke save karta hai — cache ganda na ho).
// saveJson cache foran update karta hai; bahar se file badle (Mongo
// boot sync) to mtime badal jata hai aur naya parha jata hai.
const _cache = new Map();   // file -> { mtimeMs, size, value }
const _clone = (v) => JSON.parse(JSON.stringify(v));

function loadJson(file, fallback) {
    try { const ms = mongoState(); if (ms) ms.noteLoad(file); } catch (_) {}
    let st = null;
    try { st = fs.statSync(file); } catch (_) {}
    if (st) {
        const hit = _cache.get(file);
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return _clone(hit.value);
    }
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
        _cache.delete(file);
        if (e && e.code !== 'ENOENT') log(`load failed ${file}: ${e.message}`);
        return fallback;
    }
    try {
        const v = JSON.parse(raw);
        if (v === null || typeof v !== 'object') return fallback;
        if (st) _cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value: _clone(v) });
        return v;
    } catch (e) {
        _cache.delete(file);
        // Corrupt file: side par karo (saboot bache), taake agla save saaf file par ho.
        try {
            const bad = `${file}.corrupt-${Date.now()}`;
            fs.renameSync(file, bad);
            log(`corrupt file ${file} parse nahi hui (${e.message}) — ${bad} mein side par kar di, fresh start`);
        } catch (_) {
            log(`corrupt file ${file} parse nahi hui aur rename bhi fail — fresh start`);
        }
        return fallback;
    }
}

function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    let fd = null;
    try {
        fd = fs.openSync(tmp, 'w');
        fs.writeFileSync(fd, text);
        try { fs.fsyncSync(fd); } catch (_) {}
        fs.closeSync(fd); fd = null;
        fs.renameSync(tmp, file);
        try { // directory entry bhi disk par pakki karo (best effort)
            const dfd = fs.openSync(path.dirname(file), 'r');
            try { fs.fsyncSync(dfd); } catch (_) {}
            fs.closeSync(dfd);
        } catch (_) {}
    } finally {
        try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
        try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    }
}

// data: JSON-serializable object/array. Return: { ok:true } ya { ok:false, code, message }.
function saveJson(file, data) {
    const text = JSON.stringify(data, null, 2);
    // Mongo mirror pehle schedule karo — local write fail (volume full)
    // ho jaye tab bhi state MongoDB mein mehfooz ho jaye.
    try { const ms = mongoState(); if (ms) ms.noteSave(file, data); } catch (_) {}
    try {
        writeAtomic(file, text);
        // Fast v1: cache foran taaza — agli loadJson disk par nahi jayegi
        // aur purani value bhi nahi milegi.
        try { const st = fs.statSync(file); _cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value: _clone(data) }); } catch (_) { _cache.delete(file); }
        return { ok: true };
    }
    catch (e) {
        const code = (e && e.code) || '';
        lastErr = { code, message: String((e && e.message) || e), at: Date.now(), file };
        if (code === 'ENOSPC') {
            // Volume full: disposable cache saaf karke ek dafa dobara koshish karo.
            const dataDir = path.dirname(file);
            const before = freeMB(dataDir);
            const pr = pruneDisposableCache(dataDir);
            log(`ENOSPC ${file}: volume full — vo-cache se ${pr.removed} files / ${(pr.freed / 1048576).toFixed(1)} MB saaf karke retry (pehle free: ${before} MB)`);
            try {
                writeAtomic(file, text);
                log(`ENOSPC retry ${file}: save ho gaya (free ab: ${freeMB(dataDir)} MB)`);
                return { ok: true, retried: true, freedMB: pr.freed / 1048576 };
            } catch (e2) {
                const code2 = (e2 && e2.code) || '';
                lastErr = { code: code2, message: String((e2 && e2.message) || e2), at: Date.now(), file };
                log(`save failed ${file}: ${e2.message} (volume free: ${freeMB(dataDir)} MB) — session ko haath nahi lagaya`);
                return { ok: false, code: code2, message: lastErr.message };
            }
        }
        log(`save failed ${file}: ${e.message}`);
        return { ok: false, code, message: lastErr.message };
    }
}

module.exports = { loadJson, saveJson, lastError, freeMB, pruneDisposableCache };
