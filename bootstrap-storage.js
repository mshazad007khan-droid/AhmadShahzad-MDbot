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

// v30: Railway Variables mein naam galti se DATA-DIR / SESSION-DIR (hyphen) likha ho to bhi chale.
for (const k of ['DATA_DIR', 'SESSION_DIR']) {
    const alt = process.env[k.replace('_', '-')];
    if (!String(process.env[k] || '').trim() && alt && String(alt).trim()) process.env[k] = String(alt).trim();
}

// v30: kya ye folder SACH MEIN alag disk (Railway Volume) hai, ya container ka apna normal folder?
// Container ka apna folder redeploy par ud jata hai — isi se "update dene par sab users / channels ud jate hain" hota hai.
// true = asli mount · false = mount nahi (ephemeral) · null = pata nahi chala (is surat mein koi darawa nahi dikhate)
function isRealMount(dir) {
    let viaInfo = null, viaDev = null;
    try {
        const target = path.resolve(dir);
        const lines = fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n').filter(Boolean);
        if (lines.length) viaInfo = lines.some((l) => String(l.split(' ')[4] || '').replace(/\\040/g, ' ') === target);
    } catch (_) {}
    try { viaDev = fs.statSync(dir).dev !== fs.statSync('/').dev; } catch (_) {}
    if (viaInfo === true || viaDev === true) return true;
    if (viaInfo === false && viaDev === false) return false;
    return null;
}

// v30: DATA_DIR badalne (jaise Variable DATA_DIR=/data lagane) se purani settings / channels / numbers wali folder nazar nahi aati thi
// (<vol>/db mein thin, ab <vol> mein dhoond raha hai) — naya folder khali ho to purani jagah se ZARURI files ek baar copy kar do (overwrite kabhi nahi).
function migrateLegacyData(target, candidates) {
    const KEY_FILES = ['numbers.json', 'channels.json', 'user-configs.json', 'global-settings.json', 'groups.json'];
    const COPY_DIRS = ['sessions', 'botpics', 'stickers', 'bgmusic'];
    const copied = [];
    try {
        if (KEY_FILES.some((f) => fs.existsSync(path.join(target, f)))) return copied;   // naya folder pehle se istemal ho raha hai
        const copyTree = (src, dst) => {
            fs.mkdirSync(dst, { recursive: true });
            for (const name of fs.readdirSync(src)) {
                const s = path.join(src, name), d = path.join(dst, name);
                try {
                    const st = fs.statSync(s);
                    if (st.isDirectory()) copyTree(s, d);
                    else if (!fs.existsSync(d)) { fs.copyFileSync(s, d); copied.push(path.relative(target, d)); }
                } catch (_) {}
            }
        };
        for (const cand of candidates) {
            if (!cand || path.resolve(cand) === path.resolve(target) || !fs.existsSync(cand)) continue;
            if (!KEY_FILES.some((f) => fs.existsSync(path.join(cand, f)))) continue;   // is jagah koi asli data nahi
            for (const name of fs.readdirSync(cand)) {
                const s = path.join(cand, name), d = path.join(target, name);
                try {
                    const st = fs.statSync(s);
                    if (st.isFile() && /\.json$/.test(name) && !fs.existsSync(d)) { fs.mkdirSync(target, { recursive: true }); fs.copyFileSync(s, d); copied.push(name); }
                    else if (st.isDirectory() && COPY_DIRS.includes(name)) copyTree(s, d);
                } catch (_) {}
            }
            if (copied.length) break;   // pehli jagah jahan data mila wahi se
        }
    } catch (e) { console.log('legacy data migrate skipped:', e.message); }
    return copied;
}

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

    // v30: purani DATA_DIR (<vol>/db ya <vol> ya <vol>/data) se settings wapas jodo (sirf jab naya folder khali ho)
    try {
        const mig = migrateLegacyData(process.env.DATA_DIR, [path.join(vol, 'db'), vol, path.join(vol, 'data')]);
        if (mig.length) console.log(`♻️ Purani jagah se ${mig.length} file(s) DATA_DIR mein wapas aayi (${mig.slice(0, 6).join(', ')}${mig.length > 6 ? ', …' : ''}) — settings / channels / numbers wapas`);
    } catch (_) {}
    // v30: volume asli mount hai ya nahi — saaf log
    try {
        const rm = isRealMount(vol);
        global.__volMount = rm;
        if (rm === false) console.log(`⚠️ Mount detect nahi hua: "${vol}" abhi container ke folder jaisa dikh raha hai (detection galat bhi ho sakti hai). Asli faisla redeploy ke baad: logs mein "STORAGE OK" aaye to volume theek hai; na aaye to Railway > Volumes check karo (mount path "${vol}").`);
        else if (rm === true) console.log(`✅ Volume asli mount hai: ${vol}`);
    } catch (_) {}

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
    let seenBefore = false, boots = 1, prevDep = null;
    const curDep = String(process.env.RAILWAY_DEPLOYMENT_ID || '').trim() || null;
    if (vol) {
        const mf = path.join(vol, '.ahmad-boot-marker');
        try { const j = JSON.parse(fs.readFileSync(mf, 'utf8')); seenBefore = true; boots = (j.boots || 1) + 1; prevDep = j.dep || null; } catch (_) {}
        try { fs.writeFileSync(mf, JSON.stringify({ boots, at: Date.now(), dep: curDep })); } catch (_) {}
    }
    // v30.1: asli saboot = marker PICHLI DEPLOYMENT se bacha (deployment id badli, marker wahi). Sirf process restart (supervisor)
    // se marker bachna volume ka saboot nahi (container ka apna folder bhi process restart par rehta hai).
    const survivedRedeploy = !!vol && seenBefore && !!curDep && !!prevDep && prevDep !== curDep;
    const persistent = !!vol && seenBefore && (curDep ? (survivedRedeploy || !prevDep) : true);
    // mount-detection galat (false negative) ho sakti hai — redeploy se bacha hua marker uska sab se pakka jawab hai
    if (survivedRedeploy) global.__volMount = true;
    global.__storageInfo = { vol: vol || null, persistent, survivedRedeploy, firstBoot: !!vol && !seenBefore, boots, sessionDir: process.env.SESSION_DIR || null, dataDir: process.env.DATA_DIR || null, realMount: (global.__volMount === undefined ? null : global.__volMount) };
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
