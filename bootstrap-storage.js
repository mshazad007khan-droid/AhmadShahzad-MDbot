// bootstrap-storage.js — index.js ki PEHLI line se chalta hai (main.js se pehle).
// Maqsad: sessions / settings Railway Volume par save hon taake redeploy par users disconnect na hon.
//
// Railway volume lagao to khud RAILWAY_VOLUME_MOUNT_PATH set kar deta hai (koi bhi mount path ho — /data, /app/data, kuch bhi).
// Hum usi se SESSION_DIR (WhatsApp login + keys) aur DATA_DIR (db, settings, channels...) set kar dete hain.
// FALLBACK (v18.1): volume /data par mount ho to RAILWAY_VOLUME_MOUNT_PATH kabhi kabhi set nahi hota —
// /data ka hona hi volume ka saboot hai (image mein /data hota hi nahi), is liye us surat mein /data use kar lo.
// Agar aap ne Variables mein khud SESSION_DIR / DATA_DIR diya hai to wahi chalega.
const fs = require('fs');
const path = require('path');

// FIX 38: ./tmp kabhi create nahi hota tha — boot me bana do (pehle se ho to harmless)
try { fs.mkdirSync(path.join(__dirname, 'tmp'), { recursive: true }); } catch (e) { console.log('⚠️ ./tmp create failed:', e.message); }

const envVol = String(process.env.RAILWAY_VOLUME_MOUNT_PATH || '').trim();
let vol = envVol;
let volFallback = false;
if (!vol) {
    try { if (fs.existsSync('/data') && fs.statSync('/data').isDirectory()) { vol = '/data'; volFallback = true; } } catch (_) {}
}
if (vol) {
    if (!process.env.DATA_DIR) process.env.DATA_DIR = path.join(vol, 'db');
    if (!process.env.SESSION_DIR) process.env.SESSION_DIR = path.join(vol, 'session');
    try { fs.mkdirSync(process.env.DATA_DIR, { recursive: true }); } catch (e) { console.log('⚠️ DATA_DIR mkdir failed:', e.message); }
    try { fs.mkdirSync(process.env.SESSION_DIR, { recursive: true }); } catch (e) { console.log('⚠️ SESSION_DIR mkdir failed:', e.message); }

    // FIX 13: volume verify — marker file likh kar dobara parho; fail ho to zor se log karo.
    // DATA_DIR/SESSION_DIR fail hone par bhi nahi badalte, sirf warn karte hain.
    try {
        const marker = path.join(vol, '.ahmad-volume-check');
        fs.writeFileSync(marker, String(Date.now()));
        const back = fs.readFileSync(marker, 'utf8');
        if (!back) throw new Error('marker read back empty');
        console.log(`💾 Volume verify OK: ${vol}`);
    } catch (e) {
        console.log(`⚠️ VOLUME VERIFY FAILED: ${vol} par marker file likh/parh nahi sakay (${e.message}) — volume read-only ya mount kharab ho sakta hai! Sessions save nahi hongi.`);
    }

    // Agar volume /app/data par laga hai to wo image ki data/ (banner, connect.mp4, menu-voice, bgmusic...) chhupa deta hai.
    // Dockerfile ne uski copy /app/data_default mein rakhi hai — jo file volume mein nahi hai wo wapas copy kar do (overwrite nahi).
    const appData = path.join(__dirname, 'data');
    const backup = path.join(__dirname, 'data_default');
    if (path.resolve(vol) === path.resolve(appData) && fs.existsSync(backup)) {
        const copyMissing = (src, dst) => {
            for (const name of fs.readdirSync(src)) {
                const s = path.join(src, name), d = path.join(dst, name);
                try {
                    const st = fs.statSync(s);
                    if (st.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copyMissing(s, d); }
                    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
                } catch (_) {}
            }
        };
        try { copyMissing(backup, appData); } catch (e) { console.log('data default copy failed:', e.message); }
    }
    console.log(`💾 Volume mila${volFallback ? ' (fallback /data — RAILWAY_VOLUME_MOUNT_PATH set nahi tha)' : ''}: ${vol}  → DATA_DIR=${process.env.DATA_DIR}  SESSION_DIR=${process.env.SESSION_DIR}`);
    // SESSION FIX: volume full ho to session save fail hoti hai aur raat ko
    // session ur jata hai — start par hi khali jagah bata do, taake logs mein saaf dikhe.
    try {
        if (typeof fs.statfsSync === 'function') {
            const st = fs.statfsSync(vol);
            const freeMB = Math.round(st.bfree * st.bsize / 1048576);
            const totalMB = Math.round(st.blocks * st.bsize / 1048576);
            if (freeMB < 50) console.log(`⚠️ VOLUME ALMOST FULL: sirf ${freeMB} MB khali (${totalMB} MB total) — session save fail ho sakti hai!`);
            else console.log(`💾 Volume free: ${freeMB} MB / ${totalMB} MB`);
        }
    } catch (_) {}
} else {
    console.log('⚠️ RAILWAY_VOLUME_MOUNT_PATH nahi mila — Volume nahi laga! Redeploy par sab sessions ud jayenge. Service > Volumes se volume lagao.');
}

// v28: volume sach mein redeploy se bachta hai ya nahi — volume mein ek marker file rakhte hain.
// Agli boot par wo mil jaye = volume persistent hai (saboot). Pehli boot par "pehli baar" likha aata hai.
try {
    let seenBefore = false, boots = 1;
    if (vol) {
        const mf = path.join(vol, '.ahmad-boot-marker');
        try { const j = JSON.parse(fs.readFileSync(mf, 'utf8')); seenBefore = true; boots = (j.boots || 1) + 1; } catch (_) {}
        try { fs.writeFileSync(mf, JSON.stringify({ boots, at: Date.now() })); } catch (_) {}
    }
    global.__storageInfo = { vol: vol || null, persistent: !!vol && seenBefore, firstBoot: !!vol && !seenBefore, boots, sessionDir: process.env.SESSION_DIR || null };
} catch (_) {}

// 2026-12-03 DISK GUARD (boot): main.js load hone se PEHLE volume mein jagah banao — volume full ho to pairing,
// creds save aur 401-quarantine sab fail hote the ("ENOSPC"). Yahan sirf kachra (purani quarantine / orphan / tmp /
// vo-cache, aur zarurat par regenerable sender-key files) hatta hai; paired creds / pre-keys kabhi nahi.
try {
    const DG = require('./lib/disk-guard');
    const so = { sessionRoot: process.env.SESSION_DIR, dataDir: process.env.DATA_DIR, volRoot: vol || null, log: (m) => console.log(m) };
    if (so.sessionRoot && fs.existsSync(so.sessionRoot)) {
        DG.cleanup(so, 1);
        const r = DG.ensureSpace(so, 60);
        console.log(DG.reportLine(DG.report(so)));
        if (!r.ok) console.log(`⚠️ DISK: safai ke baad bhi sirf ${r.free} MB khali — Railway > Volume ka size barhao!`);
    }
} catch (e) { console.log('disk-guard boot skipped:', e.message); }

// FREE VOLUME FIX (fix 8): vo-cache prune `if (vol)` se bahar nikala — DATA_DIR jo bhi ho, prune chale.
// Session (SESSION_DIR) ko haath nahi lagate — wo delete hui to dobara pair karna padega.
// Free < 50 MB ho to aggressive prune (1h / 10 files / 20 MB).
try {
    const pruneDataDir = process.env.DATA_DIR || path.join(__dirname, 'data', 'db');
    const voDir = path.join(pruneDataDir, 'vo-cache');
    let maxAge = 6 * 60 * 60 * 1000, maxItems = 30, maxBytes = 80 * 1024 * 1024;
    try {
        if (typeof fs.statfsSync === 'function') {
            const st = fs.statfsSync(pruneDataDir);
            const freeMB = Math.round(st.bfree * st.bsize / 1048576);
            if (freeMB < 50) { maxAge = 60 * 60 * 1000; maxItems = 10; maxBytes = 20 * 1024 * 1024; console.log(`⚠️ Volume free sirf ${freeMB} MB — vo-cache aggressive prune (1h / 10 files / 20 MB)`); }
        }
    } catch (_) {}
    if (fs.existsSync(voDir)) {
        const now = Date.now();
        const files = fs.readdirSync(voDir).filter(f => f.endsWith('.json')).map(f => {
            const base = f.replace('.json', ''); let t = 0, size = 0;
            try { t = fs.statSync(path.join(voDir, f)).mtimeMs; } catch (_) {}
            try { size = fs.statSync(path.join(voDir, base + '.bin')).size; } catch (_) {}
            return { base, t, size };
        }).sort((a, b) => a.t - b.t);
        let total = files.reduce((s, x) => s + x.size, 0), freed = 0;
        while (files.length) {
            const x = files[0];
            if (files.length <= maxItems && total <= maxBytes && now - x.t <= maxAge) break;
            files.shift(); total -= x.size; freed += x.size;
            for (const e of ['.json', '.bin']) { try { fs.rmSync(path.join(voDir, x.base + e)); } catch (_) {} }
        }
        if (freed > 0) console.log(`🧹 vo-cache saaf: ${Math.round(freed / 1024 / 1024 * 10) / 10} MB khali (Free volume 0.5 GB)`);
    }
} catch (_) {}

// DISK AUDIT 2026-12-02 (R-4 + crash leftovers): crash ke baad bache tmp dirs (ahmad-dl-*,
// ahmad-full-*, ahmad-vc-* ...) ka koi sweeper nahi tha — /tmp (container overlay) mein rehte
// the, aur ./tmp (chstat_/gcstat_/stk_) ki files kabhi delete nahi hoti thin. Boot par purane
// saaf karo, phir har ghante. Cookies file (aman-yt-cookies.txt) is sweep mein nahi aati.
(function sweepOldTemp() {
    const sweep = () => {
        try {
            const os = require('os');
            const now = Date.now();
            for (const [dir, prefixes, maxAge] of [
                // FIX 37: os.tmpdir() sweep sirf 'ahmad-' tak mehdood tha — ye prefixes bhi sweep karo
                [os.tmpdir(), ['ahmad-', 'chf-', 'sv-', 'rs-', 'ame_', 'asx_', 'vc_', 'ufpp-', 'gif_', 'v10_', 'rd-', 'hls_', 'site_', 'MDBOT_Vision_', 'group_contacts_', 'AHMAD SHAHZAD-tts-', 'ahmadshahzad-md-temp'], 2 * 60 * 60 * 1000],
                // os.tmpdir()/ahmadshahzad-md-temp dir ke andar 2h+ purani files bhi saaf karo ('' = sab match)
                [path.join(os.tmpdir(), 'ahmadshahzad-md-temp'), [''], 2 * 60 * 60 * 1000],
                [path.join(__dirname, 'tmp'), ['chstat_', 'chstatimg_', 'chstatvid_', 'stk_', 'gcstat_', 'allpp_', 'stkp_', 'blur_', 'blurout_', 'sepia_', 'sepiaout_', 'flip_', 'flipout_'], 60 * 60 * 1000],
            ]) {
                if (!fs.existsSync(dir)) continue;
                for (const name of fs.readdirSync(dir)) {
                    if (!prefixes.some(p => name.startsWith(p))) continue;
                    const p = path.join(dir, name);
                    try { if (now - fs.statSync(p).mtimeMs > maxAge) fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
                }
            }
        } catch (_) {}
    };
    sweep();
    const t = setInterval(sweep, 60 * 60 * 1000);
    if (t.unref) t.unref();
})();
