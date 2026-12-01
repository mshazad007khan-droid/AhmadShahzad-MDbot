# Volume full (Free plan 0.5 GB)
Free plan mein volume max 0.5 GB ka hota hai. Pehle view-once cache (DATA_DIR/vo-cache) sirf
count se kata tha (60 files, koi size limit nahi) — ek bara video hi 10-20 MB ka hota hai, to
volume bhar jata tha. Ab cache max 30 files / 80 MB hai, 6 ghante se purani file delete hoti
hai (`.vv` waise bhi sirf 6 ghante peeche dhoondta hai), aur har start par purani cache saaf
hoti hai (bootstrap-storage.js + lib/extras-hooks.js). Session ko haath nahi lagta.
Free mein naya volume banane se session khatam ho jata hai, is liye pehle wale volume ko hi
rehne do — deploy ke baad logs mein "🧹 vo-cache saaf: ... MB khali" aayega. 0.5 GB se bara
volume chahiye to Hobby plan ($5/month, 5 GB) lena hoga.

# Railway fix (sessions redeploy par na udein)
1. Railway > service > Volumes: ek volume lagao (mount path koi bhi, e.g. /data). Variable set karne ki zaroorat nahi.
2. Deploy ke baad Logs mein "💾 Volume mila: ..." line aani chahiye. "Volume nahi laga" aaye to volume attach nahi hai.
3. Is update ke baad har user ko EK baar dobara pair karna hoga; uske baad redeploy par connected rehte hain.

# Pair code "could not link device" (WhatsApp change, 28 Jul 2026)
Baileys rc14 mein companion_reg_refresh handler nahi tha. scripts/patch-baileys.js (Dockerfile mein chalti hai) wo fix laga deti hai.
Build logs mein "[patch-baileys] ... patched" dikhna chahiye.

# v18.1 — 3-4 ghante mein disconnect / dobara pair (Railway stability)
Root causes aur fixes (sirf ye files: main.js, bootstrap-storage.js, lib/selfheal.js, railway.json):
1. Browser identity flip (main.js): naya pairing `Browsers.macOS('Chrome')` se hota tha, reconnect `Browsers.ubuntu('Chrome')` se —
   linked-device identity har baar badalti thi, WhatsApp session gira deta tha. Ab HAMESHA `Browsers.ubuntu('Chrome')`.
   Note: macOS se pair hue purane sessions ki identity is deploy par EK baar badlegi (macOS -> Ubuntu); uske baad hamesha stable.
2. Volume nahi milta tha (bootstrap-storage.js): `RAILWAY_VOLUME_MOUNT_PATH` set na ho to sessions ephemeral
   `./session` mein jate the aur redeploy par ud jate the. Ab fallback: `/data` directory maujood ho to
   `SESSION_DIR=/data/session`, `DATA_DIR=/data/db` (pehle se set SESSION_DIR/DATA_DIR ko haath nahi lagata).
   Logs mein "Volume mila (fallback /data ...)" aayega. Volume kisi aur path par ho to wahi env var chahiye.
3. 403 backoff 1 ghanta tha (main.js): temporary 403 (rate-limit) par bot 1 ghanta rukta tha, dobara 403 par phir 1 ghanta —
   is tarah 3-4 ghante ka stall. Ab 5 minute mein retry; session delete nahi hoti (delete sirf 401/loggedOut par).
   440 (connection replaced) 90s hi hai — purani deployment se takrao mein wahi sahi hai.
4. Zombie socket jaldi pakdo (main.js + lib/selfheal.js): watchdog 90s -> 60s, atka hua (handshake) socket 3 min -> 2 min
   mein giraya jata hai; selfheal ping 60s -> 45s, timeout 20s -> 15s, grace 45s -> 30s; band socket milte hi
   (pehle se open session ka) foran reconnect — watchdog ka intezar nahi. Session delete kiye baghair reconnect hota hai.
5. Restart policy (railway.json): `ON_FAILURE` (max 10 retries) -> `ALWAYS`. Process clean exit (0) par Railway pehle
   wapas nahi uthata tha; ab har haal mein restart hota hai. Healthcheck `/api/health` wahi hai — ye endpoint
   sync hai (na DB, na socket ka intezar), is liye reconnect ke dauran bhi foran jawab deta hai.
6. `/code` par session wipe 3 min -> 10 min idle ke baad hi hota hai, taake be-sabra dobara click par recoverable
   session delete na ho. (Admin `/disconnect` aur asli logout 401/loggedOut par delete waisa hi hai.)

## Railway par ab kya karna hai
1. Service > Volumes: ek volume mount karo, mount path `/data` (agar pehle se koi volume hai to usi ko rehne do).
2. Koi variable set karne ki zaroorat nahi. Deploy ke baad Logs mein "💾 Volume mila:" line check karo.
3. Dobara pair SIRF un users ko karna hai jinki session pehle hi logout ho chuki thi (phone se unlink / 401) ya
   jinki session volume lagne se pehle hi redeploy mein ud chuki thi. Baqi users khud reconnect ho jayenge —
   unhein naya code dene ki zaroorat nahi (aur `/code` dobara click karne se session delete ho sakta hai).
