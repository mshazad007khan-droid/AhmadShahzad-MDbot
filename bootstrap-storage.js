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

const envVol = String(process.env.RAILWAY_VOLUME_MOUNT_PATH || '').trim();
let vol = envVol;
let volFallback = false;
if (!vol) {
    try { if (fs.existsSync('/data') && fs.statSync('/data').isDirectory()) { vol = '/data'; volFallback = true; } } catch (_) {}
}
if (vol) {
    if (!process.env.DATA_DIR) process.env.DATA_DIR = path.join(vol, 'db');
    if (!process.env.SESSION_DIR) process.env.SESSION_DIR = path.join(vol, 'session');
    try { fs.mkdirSync(process.env.DATA_DIR, { recursive: true }); } catch (_) {}
    try { fs.mkdirSync(process.env.SESSION_DIR, { recursive: true }); } catch (_) {}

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
} else {
    console.log('⚠️ RAILWAY_VOLUME_MOUNT_PATH nahi mila — Volume nahi laga! Redeploy par sab sessions ud jayenge. Service > Volumes se volume lagao.');
}
