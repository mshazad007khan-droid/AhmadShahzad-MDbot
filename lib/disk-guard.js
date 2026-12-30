// lib/disk-guard.js — Railway Volume FULL (ENOSPC) ka ilaaj. Koi network / WhatsApp / Baileys nahi — sirf fs.
//
// MASLA (live logs 2026-12-03 11:51-11:52):
//   "ENOSPC: no space left on device" — volume (/data) bhar gaya:
//     * naye user ki pairing fail ("Pair error: ENOSPC"),
//     * creds.json / key files save nahi hoti (aadhi file reh jati hai),
//     * 401 par session quarantine ka rename / backup copy bhi fail -> session "mar" jata hai.
//   Pehle sirf vo-cache prune hota tha — session dirs / purani quarantine dirs / orphan dirs / purani
//   key files kabhi saaf nahi hoti thin, is liye volume dobara dobara bharta tha.
//
// USOOL:
//   * Live session ki creds.json, creds.json.bak, pre-key-*, app-state-sync-* KABHI delete nahi hoti.
//   * Sirf wo cheezein jo WhatsApp se dobara ban jati hain (sender-key-memory, purani sender-key /
//     session-* jin mein mahino se koi message nahi aaya) — aur wo bhi sirf disk kam hone par.
//   * Quarantine / orphan / corrupt / tmp dirs = kachra: purana ho to delete.
//   * Logout quarantine (`.loggedout-`) mein sirf creds.json + .bak rehti hai (mark + backup), baqi keys hat jati hain.
//
// Levels: 1 = halki safai (safe, hamesha), 2 = disk kam (<60 MB), 3 = emergency (<25 MB).
//
// v22.6 (2026-12-05) — "data saaf hota rahe, magar kisi user ka bot KHUD unpair na ho":
//   * Har 1 ghante halki safai (pehle 2 ghante) + yt-dlp / download ke phansay hue temp folders bhi saaf.
//   * session-* (1:1 chat ki encryption) files ab sirf EMERGENCY (L3) mein — aur 7 din se purani hi.
//     Cap ki wajah se L1/L2 par ab sirf sender-key-memory / purane sender-key hatte hain.
//   * Har paired session ki creds.json ka .bak safai se PEHLE bana/taza kiya jata hai.
//   * Jis number ki pairing / reconnect chal rahi ho (abhi pair hua, 515 restart pending, lock) uska folder
//     kabhi touch nahi hota — na orphan delete, na key prune.
//   * Quarantine (conflict/stale/corrupt/reset) folder jis mein PAIRED creds hon wo delete nahi hota —
//     sirf slim (creds + .bak rehti hai, kuch KB) — 30 din tak wapas restore ho sakta hai.
//   * Orphan (adhoori pairing) folder ab 24 ghante baad (L1) — pehle 6 ghante.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const MB = 1048576;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const QUARANTINE_RE = /^session_(\d+)\.(loggedout|conflict|corrupt|stale|reset)-(\d+)$/;
const LIVE_RE = /^session_(\d+)$/;

// Level -> thresholds. Infinity = is level par ye cheez touch nahi hoti.
// ssAge: session-* (1:1 encryption) — L1/L2 par KABHI nahi (Infinity), sirf L3 emergency.
// pairedQAge: quarantine dir jis mein paired creds hon — itne din baad hi delete (warna sirf slim).
// dlAge: os tmp ke ahmad-dl-* / ahmad-full-* (yt-dlp downloads jo crash / timeout par reh gaye).
// capKinds: per-session cap kin files par lagta hai.
const LEVELS = {
    1: { skmAge: 3 * DAY, skAge: Infinity, ssAge: Infinity, quarantineAge: 1 * DAY, pairedQAge: 30 * DAY, orphanAge: 24 * HOUR, junkAge: 1 * DAY, tmpAge: 10 * MIN, dlAge: 3 * HOUR, vo: null, bigLogMB: 1, capKinds: ['skm', 'sk'] },
    2: { skmAge: 6 * HOUR, skAge: 14 * DAY, ssAge: Infinity, quarantineAge: 1 * HOUR, pairedQAge: 14 * DAY, orphanAge: 2 * HOUR, junkAge: 1 * HOUR, tmpAge: 5 * MIN, dlAge: 1 * HOUR, vo: { items: 10, bytes: 20 * MB }, bigLogMB: 1, capKinds: ['skm', 'sk'] },
    3: { skmAge: 0, skAge: 3 * DAY, ssAge: 21 * DAY, quarantineAge: 0, pairedQAge: 3 * DAY, orphanAge: 30 * MIN, junkAge: 0, tmpAge: 60 * 1000, dlAge: 20 * MIN, vo: { items: 3, bytes: 5 * MB }, bigLogMB: 0, capKinds: ['skm', 'sk', 'ss'] },
};

function noop() {}
function logOf(opts) { return (opts && typeof opts.log === 'function') ? opts.log : noop; }

function freeMB(dir) {
    try {
        const s = fs.statfsSync(dir);
        const blocks = (s.bavail !== undefined && s.bavail !== null) ? s.bavail : s.bfree;
        return Math.floor(Number(blocks) * Number(s.bsize) / MB);
    } catch (_) { return null; }
}
function totalMB(dir) {
    try { const s = fs.statfsSync(dir); return Math.floor(Number(s.blocks) * Number(s.bsize) / MB); } catch (_) { return null; }
}

// Asli disk istemal (du jaisa): ext4 par chhoti file bhi poora 4 KB block leti hai. 1000+ groups wale account ke
// hazaron sender-key files ka logical size chhota (MBs) dikhta hai magar volume mein GBs ka hota hai — isi liye
// sirf st.size nahi, blocks*512 (jo bara ho) gino.
const diskBytes = (st) => Math.max(Number(st.size) || 0, (Number(st.blocks) || 0) * 512);
function dirSizeBytes(dir) {
    let t = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
    for (const e of entries) {
        const p = path.join(dir, e.name);
        try { if (e.isDirectory()) t += dirSizeBytes(p); else t += diskBytes(fs.lstatSync(p)); } catch (_) {}
    }
    return t;
}
function sizeOf(p) {
    try { const st = fs.lstatSync(p); return st.isDirectory() ? dirSizeBytes(p) : diskBytes(st); } catch (_) { return 0; }
}

function rm(p) {
    const sz = sizeOf(p);
    try { fs.rmSync(p, { recursive: true, force: true }); return sz; } catch (_) { return 0; }
}

const isPairedCreds = (c) => !!(c && (c.registered === true || c.account));
// pairing ke beech wali creds (me mil gaya, account abhi nahi) — ye bhi "zinda" hai, orphan nahi
const isPairingCreds = (c) => !!(c && (c.me && c.me.id));
// 24 ghante se kam purani (abhi istemal ho rahi) key file kabhi nahi hat-ti — chahe L3 ho
const KEY_MIN_AGE = 1 * DAY;
const SS_MIN_AGE = 7 * DAY;

// Ye number abhi pair / reconnect ho raha hai? To uska folder bilkul touch nahi karna.
function isBusy(n, isActive) {
    try {
        if (global['ahmad_lock_' + n]) return true;
        const jp = global.__justPaired && global.__justPaired.get && global.__justPaired.get(n);
        if (jp && Date.now() - jp < 30 * MIN) return true;
        const pr = global.__pairRestartPending && global.__pairRestartPending[n];
        if (pr && Date.now() - pr < 30 * MIN) return true;
        if (global.__pairingNow && global.__pairingNow.has && global.__pairingNow.has(n)) return true;
    } catch (_) {}
    return false;
}

// creds.json ka backup (.bak) — sirf tab likho jab .bak gayab / kharab / unpaired ho, ya 6 ghante purana ho.
// atomic (tmp + rename) taake aadhi file kabhi na bane.
function ensureCredsBackup(dir) {
    try {
        const cp = path.join(dir, 'creds.json');
        const bp = path.join(dir, 'creds.json.bak');
        const raw = fs.readFileSync(cp, 'utf8');
        let c; try { c = JSON.parse(raw); } catch (_) { return false; }
        if (!isPairedCreds(c)) return false;
        let need = true;
        try {
            const b = readJson(bp);
            const bst = fs.statSync(bp);
            if (isPairedCreds(b) && Date.now() - bst.mtimeMs < 6 * HOUR) need = false;
        } catch (_) {}
        if (!need) return false;
        const tmp = bp + '.dg-' + process.pid + '.tmp';
        fs.writeFileSync(tmp, raw);
        fs.renameSync(tmp, bp);
        return true;
    } catch (_) { return false; }
}

// os tmp mein yt-dlp / download ke purane folders (bot crash / timeout par reh jate hain)
function pruneDownloadTmp(L, now, tmpRoot) {
    let freed = 0, removed = 0;
    const root = tmpRoot || os.tmpdir();
    let names = [];
    try { names = fs.readdirSync(root); } catch (_) { return { freed, removed }; }
    for (const name of names) {
        if (!/^(ahmad-dl-|ahmad-full-|yt-dlp-|ytdl-)/.test(name) && !/\.(part|ytdl)$/.test(name)) continue;
        const p = path.join(root, name);
        let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
        // folder ki sab se nayi file ka time dekho — chalti download (movie) ko mat chhero
        let newest = st.mtimeMs;
        if (st.isDirectory()) { try { for (const f of fs.readdirSync(p)) { try { newest = Math.max(newest, fs.statSync(path.join(p, f)).mtimeMs); } catch (_) {} } } catch (_) {} }
        if (now - newest > L.dlAge) { const b = rm(p); if (b || !fs.existsSync(p)) { freed += b; removed++; } }
    }
    return { freed, removed };
}
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }

// Quarantine dir ko slim karo: sirf creds.json + creds.json.bak rakho (mark + backup), baqi keys delete.
function slimDir(dir) {
    let freed = 0;
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return 0; }
    for (const f of entries) {
        if (f === 'creds.json' || f === 'creds.json.bak') continue;
        freed += rm(path.join(dir, f));
    }
    return freed;
}

// Session dir ke andar regenerable key files prune karo (level ke hisaab se). creds*/pre-key/app-state kabhi nahi.
// capBytes: is dir ka zyada se zyada disk istemal — 1000+ groups wale account mein sender-key-<group>--<participant>
// files lakhon ho jati hain; cap se upar ho to sab se PURANI (kam istemal) sender-key / session files pehle jati hain.
function pruneKeyFiles(dir, L, now, capBytes) {
    let freed = 0, removed = 0;
    let files;
    try { files = fs.readdirSync(dir); } catch (_) { return { freed, removed }; }
    const keep = [];   // cap ke liye candidates (jo age rule se bach gaye)
    let total = 0;
    for (const f of files) {
        const p = path.join(dir, f);
        let st;
        try { st = fs.lstatSync(p); } catch (_) { continue; }
        if (!st.isFile()) continue;
        const sz = diskBytes(st);
        if (f === 'creds.json' || f === 'creds.json.bak') { total += sz; continue; }
        const age = now - st.mtimeMs;
        let kind = null, kill = false;
        if (/\.tmp(-|$)/.test(f) || /\.bak\.tmp$/.test(f)) kill = age > L.tmpAge;          // adhoori atomic-write ka bacha hua tmp
        else if (/^sender-key-memory-/.test(f)) { kind = 'skm'; kill = age > L.skmAge; }     // dobara ban jati hai (SKDM phir se jata hai)
        else if (/^sender-key-/.test(f)) { kind = 'sk'; kill = L.skAge !== Infinity && age > Math.max(L.skAge, KEY_MIN_AGE); }   // purane groups ke sender keys (retry se wapas aate hain)
        else if (/^session-/.test(f)) { kind = 'ss'; kill = L.ssAge !== Infinity && age > Math.max(L.ssAge, SS_MIN_AGE); }     // sirf L3: mahino se baat na hui wale contacts
        if (kill) { try { fs.unlinkSync(p); freed += sz; removed++; continue; } catch (_) {} }
        total += sz;
        // cap: sirf is level ki capKinds, aur sirf 24 ghante (session-* 7 din) se purani files
        const minAge = kind === 'ss' ? SS_MIN_AGE : kind === 'skm' ? 0 : KEY_MIN_AGE;
        if (kind && (L.capKinds || []).includes(kind) && age > minAge) keep.push({ p, sz, kind, t: st.mtimeMs });
    }
    if (capBytes && total > capBytes) {
        // pehle sender-key-memory, phir sender-key, phir session — har group mein sab se purani pehle
        const order = { skm: 0, sk: 1, ss: 2 };
        keep.sort((a, b) => (order[a.kind] - order[b.kind]) || (a.t - b.t));
        const target = capBytes * 0.9;
        for (const k of keep) {
            if (total <= target) break;
            try { fs.unlinkSync(k.p); total -= k.sz; freed += k.sz; removed++; } catch (_) {}
        }
    }
    return { freed, removed };
}

function pruneVoCache(dataDir, vo) {
    let freed = 0, removed = 0;
    if (!vo) return { freed, removed };
    try {
        const voDir = path.join(dataDir, 'vo-cache');
        if (!fs.existsSync(voDir)) return { freed, removed };
        const byBase = new Map();
        for (const f of fs.readdirSync(voDir)) {
            const m = f.match(/^(.+)\.(json|bin)$/);
            const base = m ? m[1] : f;
            const e = byBase.get(base) || { base, t: 0, size: 0, files: [] };
            e.files.push(f);
            try { const st = fs.statSync(path.join(voDir, f)); e.t = Math.max(e.t, st.mtimeMs); e.size += st.size; } catch (_) {}
            byBase.set(base, e);
        }
        const list = [...byBase.values()].sort((a, b) => a.t - b.t);
        let total = list.reduce((s, x) => s + x.size, 0);
        while (list.length && (list.length > vo.items || total > vo.bytes)) {
            const x = list.shift();
            total -= x.size;
            for (const f of x.files) { try { fs.rmSync(path.join(voDir, f), { force: true }); removed++; } catch (_) {} }
            freed += x.size;
        }
    } catch (_) {}
    return { freed, removed };
}

// level 1..3 ki safai. opts: { sessionRoot, dataDir, isActive(n), log }
function cleanup(opts, level) {
    const lv = Math.min(3, Math.max(1, Number(level) || 1));
    const L = LEVELS[lv];
    const log = logOf(opts);
    const sessionRoot = opts.sessionRoot;
    const dataDir = opts.dataDir;
    const isActive = typeof opts.isActive === 'function' ? opts.isActive : () => false;
    const now = Date.now();
    const before = freeMB(sessionRoot || dataDir);
    // per-session cap: env SESSION_MAX_MB, warna volume ke hisaab se (60% volume / live sessions), 8..100 MB
    let capBytes = 0;
    try {
        const envCap = Number(process.env.SESSION_MAX_MB);
        const liveCount = Math.max(1, fs.readdirSync(sessionRoot).filter((d) => LIVE_RE.test(d)).length);
        const vTotal = totalMB(sessionRoot) || 500;
        const baseMB = envCap > 0 ? envCap : Math.min(100, Math.max(8, Math.floor(vTotal * 0.6 / liveCount)));
        capBytes = Math.floor(baseMB * MB * (lv === 1 ? 1 : lv === 2 ? 0.7 : 0.4));
    } catch (_) {}
    const acts = {};
    const add = (k, bytes, n) => { if (bytes > 0 || n > 0) { const a = acts[k] || (acts[k] = { bytes: 0, n: 0 }); a.bytes += bytes; a.n += (n === undefined ? 1 : n); } };

    if (sessionRoot && fs.existsSync(sessionRoot)) {
        let names = [];
        try { names = fs.readdirSync(sessionRoot); } catch (_) {}
        for (const name of names) {
            const p = path.join(sessionRoot, name);
            let st;
            try { st = fs.lstatSync(p); } catch (_) { continue; }

            // 1) quarantine dirs
            const q = QUARANTINE_RE.exec(name);
            if (q && st.isDirectory()) {
                const kind = q[2];
                const ts = Number(q[3]) || st.mtimeMs;
                const age = now - Math.min(ts, st.mtimeMs || ts);
                const qPaired = isPairedCreds(readJson(path.join(p, 'creds.json'))) || isPairedCreds(readJson(path.join(p, 'creds.json.bak')));
                if (kind === 'loggedout') {
                    // mark + creds backup rehne do, baqi keys (asal wazan) hata do
                    add('loggedout-slim', slimDir(p), 0);
                } else if (qPaired && age < L.pairedQAge) {
                    // paired creds wala quarantine = restore ho sakta hai -> delete nahi, sirf slim (kuch KB)
                    add('quarantine-slim', slimDir(p), 0);
                } else if (age >= L.quarantineAge) {
                    add('quarantine-dirs', rm(p));
                } else {
                    add('quarantine-slim', slimDir(p), 0);
                }
                continue;
            }

            // 2) live session dirs
            const lm = LIVE_RE.exec(name);
            if (lm && st.isDirectory()) {
                const n = lm[1];
                const creds = readJson(path.join(p, 'creds.json'));
                const bak = readJson(path.join(p, 'creds.json.bak'));
                const restorable = isPairedCreds(creds) || isPairedCreds(bak);
                if (isBusy(n, isActive)) { add('skipped-busy', 0, 1); continue; }   // pairing / reconnect chal raha — haath mat lagao
                // PART E (persistence): corrupt creds wali LIVE session bhi
                // recoverable hoti hai — main.js aisi folder delete MAT karta
                // (.bak / bahar wala backup / haath se recovery ke liye rehne
                // do). Sirf tab orphan-delete karo jab dir mein creds ki KOI
                // file hi na ho (creds.json, .bak, ya rename-shuda
                // creds.json.<kind>-<ts>) — warna corrupt session 24h offline
                // rehte hi disk-guard use mita deta aur number dobara pair
                // karna parta. Aisi dir hamesha ke liye chhoti si rehti hai
                // (creds + keys), user haath se hata sakta hai.
                let hasAnyCredsFile = false;
                try { for (const f of fs.readdirSync(p)) { if (/^creds\.json(\.|$)/.test(f)) { hasAnyCredsFile = true; break; } } } catch (_) {}
                if (!restorable && !hasAnyCredsFile) {
                    // orphan: adhoori / corrupt pairing, koi paired creds ya backup nahi
                    let newest = st.mtimeMs;
                    try { newest = Math.max(newest, fs.statSync(path.join(p, 'creds.json')).mtimeMs); } catch (_) {}
                    if (!isActive(n) && !isPairingCreds(creds) && now - newest > L.orphanAge) add('orphan-session-dirs', rm(p));
                } else if (!restorable) {
                    // corrupt / rename-shuda creds maujood — delete nahi, sirf
                    // .bak banane ki koshish (paired na ho to no-op hai)
                    if (ensureCredsBackup(p)) add('creds-backup', 0, 1);
                } else {
                    if (ensureCredsBackup(p)) add('creds-backup', 0, 1);   // safai se pehle .bak taza
                    const r = pruneKeyFiles(p, L, now, capBytes);
                    add('key-files', r.freed, r.removed);
                }
                continue;
            }

            // 3) session root ke faltu files
            if (st.isFile()) {
                if (/^creds-backup-\d+\.suspect\.json$/.test(name) && now - st.mtimeMs > L.junkAge) add('suspect-backups', rm(p));
                else if (/\.(tmp|tmp-[\w-]+)$/.test(name) && now - st.mtimeMs > L.tmpAge) add('tmp-files', rm(p));
            }
        }
    }

    if (dataDir && fs.existsSync(dataDir)) {
        for (const sub of [dataDir, path.join(dataDir, 'sessions')]) {
            let names = [];
            try { names = fs.readdirSync(sub); } catch (_) { continue; }
            for (const name of names) {
                if (!/\.(corrupt-\d+|tmp-[\w-]+)$/.test(name) && !/\.bak\.tmp$/.test(name)) continue;
                const p = path.join(sub, name);
                let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
                if (st.isFile() && now - st.mtimeMs > L.junkAge) add('junk-json', rm(p));
            }
        }
        try {   // bada diagnostic log (sticker capture) — kabhi rotate nahi hota tha
            const cap = path.join(dataDir, 'sr-capture.log');
            const st = fs.statSync(cap);
            if (st.size > L.bigLogMB * MB) add('big-logs', rm(cap));
        } catch (_) {}
        const vr = pruneVoCache(dataDir, L.vo);
        add('vo-cache', vr.freed, vr.removed);
    }
    try { const dr = pruneDownloadTmp(L, now, opts.tmpRoot); add('download-tmp', dr.freed, dr.removed); } catch (_) {}
    // Fast v3 volume safai: media disk-cache ki cap 300MB thi aur
    // disk-guard use kabhi saaf nahi karta tha — 500MB volume par
    // cache + sessions mil kar volume full kar dete thay. Level ke
    // hisab se cap: L1 200MB, L2 100MB, L3 40MB, purani file pehle
    // bahar (LRU mtime). index.json rehta hai; gayab file par cache
    // lookup khud miss ho jata hai, dobara download ho jayega.
    try { const mr = pruneMediaCache(opts, lv); add('media-cache', mr.freed, mr.removed); } catch (_) {}

    const after = freeMB(sessionRoot || dataDir);
    const parts = Object.entries(acts).filter(([k, v]) => v.bytes > 0 || k === 'creds-backup').map(([k, v]) => `${k}: ${(v.bytes / MB).toFixed(1)} MB${v.n ? ` (${v.n})` : ''}`);
    const freedBytes = Object.values(acts).reduce((s, v) => s + v.bytes, 0);
    if (parts.length) log(`🧹 disk-guard L${lv} (cap ${Math.round(capBytes / MB)} MB/session): ${(freedBytes / MB).toFixed(1)} MB saaf — ${parts.join(', ')} | free ${before}→${after} MB`, 'info');
    return { level: lv, freedBytes, actions: acts, freeBefore: before, freeAfter: after };
}


// Fast v3: media-cache (download disk cache) ko cap par rakho.
function pruneMediaCache(opts, level) {
    const capMB = level >= 3 ? 40 : level === 2 ? 100 : 200;
    const cap = capMB * MB;
    const dirs = [];
    if (opts.dataDir) dirs.push(path.join(opts.dataDir, 'media-cache'));
    if (opts.volRoot) dirs.push(path.join(opts.volRoot, 'media-cache'));
    let freed = 0, removed = 0;
    for (const dir of [...new Set(dirs)]) {
        let names = [];
        try { names = fs.readdirSync(dir); } catch (_) { continue; }
        const files = [];
        let total = 0;
        for (const name of names) {
            if (name === 'index.json') continue;
            const fp = path.join(dir, name);
            try {
                const st = fs.lstatSync(fp);
                if (!st.isFile()) continue;
                files.push({ fp, size: diskBytes(st), mtime: st.mtimeMs });
                total += diskBytes(st);
            } catch (_) {}
        }
        if (total <= cap) continue;
        files.sort((a, b) => a.mtime - b.mtime); // purani pehle bahar
        for (const f of files) {
            if (total <= cap) break;
            try { fs.unlinkSync(f.fp); total -= f.size; freed += f.size; removed++; } catch (_) {}
        }
    }
    return { freed, removed };
}

// Kam az kam needMB khali karne ki koshish (L1 -> L3). Return { ok, free, level }.
function ensureSpace(opts, needMB) {
    const need = Number(needMB) || 30;
    const probe = opts.sessionRoot || opts.dataDir;
    let free = freeMB(probe);
    if (free === null) return { ok: true, free: null, level: 0 };
    let level = 0;
    while (free < need && level < 3) {
        level++;
        try { cleanup(opts, level); } catch (e) { logOf(opts)(`disk-guard L${level} error: ${e.message}`, 'warning'); }
        free = freeMB(probe);
        if (free === null) return { ok: true, free: null, level };
    }
    return { ok: free >= need, free, level };
}

// Volume ki tasveer: kis cheez ne kitni jagah li. Panel / diag / ENOSPC log ke liye.
function report(opts) {
    const sessionRoot = opts.sessionRoot, dataDir = opts.dataDir;
    const probe = sessionRoot || dataDir;
    const out = { freeMB: freeMB(probe), totalMB: totalMB(probe), live: [], liveMB: 0, quarantineMB: 0, quarantineCount: 0, otherSessionRootMB: 0, dataDirMB: 0, dataTop: [], volumeTop: [] };
    const r1 = (b) => Math.round(b / MB * 10) / 10;
    try {
        for (const name of fs.readdirSync(sessionRoot)) {
            const p = path.join(sessionRoot, name);
            const sz = sizeOf(p);
            if (LIVE_RE.test(name)) { out.live.push({ number: name.slice(8), mb: r1(sz), files: (() => { try { return fs.readdirSync(p).length; } catch (_) { return 0; } })() }); out.liveMB += sz; }
            else if (QUARANTINE_RE.test(name)) { out.quarantineMB += sz; out.quarantineCount++; }
            else out.otherSessionRootMB += sz;
        }
    } catch (_) {}
    out.live.sort((a, b) => b.mb - a.mb);
    out.live = out.live.slice(0, 15);
    out.liveMB = r1(out.liveMB); out.quarantineMB = r1(out.quarantineMB); out.otherSessionRootMB = r1(out.otherSessionRootMB);
    try {
        const rows = fs.readdirSync(dataDir).map((n) => ({ name: n, mb: r1(sizeOf(path.join(dataDir, n))) }));
        out.dataDirMB = r1(rows.reduce((s, x) => s + x.mb * MB, 0));
        out.dataTop = rows.sort((a, b) => b.mb - a.mb).slice(0, 8);
    } catch (_) {}
    const vol = opts.volRoot;
    if (vol) {
        try { out.volumeTop = fs.readdirSync(vol).map((n) => ({ name: n, mb: r1(sizeOf(path.join(vol, n))) })).sort((a, b) => b.mb - a.mb).slice(0, 10); } catch (_) {}
    }
    return out;
}

function reportLine(rep) {
    const top = (rep.volumeTop && rep.volumeTop.length ? rep.volumeTop : rep.dataTop || []).slice(0, 5).map((x) => `${x.name}=${x.mb}MB`).join(', ');
    return `💾 Volume: free ${rep.freeMB}/${rep.totalMB} MB | live sessions ${rep.liveMB} MB (${rep.live.length}+) | quarantine ${rep.quarantineMB} MB (${rep.quarantineCount} dirs) | data ${rep.dataDirMB} MB | top: ${top}`;
}

// Background guard: har 5 min free check; kam ho to level wise safai. Har 2 ghante halki safai + per-session cap.
function start(opts) {
    const log = logOf(opts);
    const probe = opts.sessionRoot || opts.dataDir;
    let lastHourly = 0, lastDaily = Date.now();
    const tick = () => {
        try {
            const free = freeMB(probe);
            if (free === null) return;
            const now = Date.now();
            if (free < 150) {
                const lvl = free < 25 ? 3 : free < 60 ? 2 : 1;
                const r = cleanup(opts, lvl);
                if (r.freeAfter !== null && r.freeAfter < 25) {
                    log(`⚠️ VOLUME LAGBHAG FULL: sirf ${r.freeAfter} MB khali — Railway > Volume ka size barhao (ya purane numbers hatao). ${reportLine(report(opts))}`, 'error');
                }
            } else if (now - lastDaily > 1 * HOUR) {   // v22.6: har 1 ghante halki safai (sirf safe cheezein) + per-session cap (sender-keys)
                lastDaily = now;
                cleanup(opts, 1);
            }
            if (now - lastHourly > HOUR) { lastHourly = now; log(reportLine(report(opts)), free < 60 ? 'warning' : 'info'); }
        } catch (e) { log(`disk-guard tick error: ${e.message}`, 'warning'); }
    };
    const t = setInterval(tick, 5 * MIN);
    if (t.unref) t.unref();
    const t0 = setTimeout(tick, 15 * 1000);
    if (t0.unref) t0.unref();
    return { stop: () => { clearInterval(t); clearTimeout(t0); }, tick };
}

// ENOSPC hook (debounced): kisi bhi write ke fail hone par bula lo.
function makeEnospcHandler(opts, needMB) {
    let last = 0;
    return function onEnospc() {
        const now = Date.now();
        if (now - last < 15 * 1000) return { debounced: true };
        last = now;
        const log = logOf(opts);
        log('⚠️ ENOSPC: volume full — foran safai chala raha hoon', 'warning');
        const r = ensureSpace(opts, needMB || 40);
        try { log(reportLine(report(opts)), r.ok ? 'info' : 'error'); } catch (_) {}
        return r;
    };
}

module.exports = { isBusy, ensureCredsBackup, pruneDownloadTmp, pruneMediaCache, freeMB, totalMB, dirSizeBytes, slimDir, pruneKeyFiles, cleanup, ensureSpace, report, reportLine, start, makeEnospcHandler, LEVELS, QUARANTINE_RE, LIVE_RE };
