# v23 — "Completed" / 502 + Bad MAC (bot login hai magar commands nahi chalte) fix (2026-12-07)

## Logs / screenshot se kya mila
1. Railway par deployment **Completed** + browser mein **502 Bad Gateway** = bot ka process EXIT ho gaya tha (crash nahi, "kamyab khatam"),
   aur Railway ne use dobara nahi uthaya. Process ke marne ke 3 raaste the, teeno `exit(0)` karte the:
   - **uncaught-storm**: 60 second mein sirf 5 errors (network timeout, Bad MAC, koi plugin ki galti) aate to POORA bot (sab users) band.
   - **RAM guard** (`MAX_RSS_MB` 450): 2 baar zyada RAM => `SIGTERM` => exit(0).
   - boot ke waqt koi uncaught error => process chup-chaap khatam, exit 0.
2. **Bad MAC / "Failed to decrypt message with any known session"**: libsignal har fail message par us contact ke saare purane sessions
   ek ek karke try karti hai aur har fail par poora stack chhapti hai (ek message = 30+ error blocks). Asal masla: kisi contact (ya apne hi phone) ka
   Signal session bot ke paas aur us ke paas mel nahi khata, to us ka har message decrypt nahi hota — bot "online" dikhta hai magar us user ki
   commands bot tak pohanchti hi nahi. Purana code isay kabhi theek nahi karta tha.

## Ab kya hai
| File | Kya karta hai |
|---|---|
| `index.js` + `lib/supervisor.js` | `node index.js` ab pehle SUPERVISOR banta hai aur bot ko child process mein chalata hai. Child kisi bhi wajah se (exit 0/1, crash, OOM, RAM guard) mare => 1 second mein khud dobara start. Hang ho (127.0.0.1:PORT/ping 3 min jawab na de) => restart. Sirf Railway ka asli SIGTERM (redeploy) supervisor ko band karta hai. Ab "Completed" nahi aa sakta. Railway ki restart-policy / railway.json purani ho tab bhi chalta hai. |
| `main.js` | Uncaught-storm: network/WhatsApp/libsignal ke aam errors (timeout, Connection Closed, Bad MAC, rate-limit...) ginti mein nahi; 5 ki jagah 25 asli errors/60s (env `CRASH_STORM_MAX`). Apni marzi ke restart par exit code 1 (0 nahi). Band hone se pehle RAM mein ruki Signal keys disk par likh di jati hain. |
| `lib/selfheal.js` | RAM guard restart ab exit code 1. |
| `lib/signal-noise.js` | libsignal ka "Session error / Bad MAC / Closing session..." shor logs se hat gaya; har 60s mein ek summary line `🔐 [signal] ... message decrypt nahi hue`. Asli errors ab dikhte hain. |
| `lib/decrypt-heal.js` | Ek contact ke lagatar 3 messages decrypt na hon => sirf USI contact ke `session-*.json` reset (creds.json, pre-keys, baqi contacts bilkul salamat) — agla message naya session bana deta hai. Cooldown 30 min / contact, max 10 reset/ghanta. Bohat saare contacts ek saath fail + koi kamyab nahi => socket ek dafa dobara connect (30 min cooldown). Groups ki sender-keys delete nahi hoti. Log: `[HEAL] ...`. |

Session / creds / 401 / volume ka purana code (v18-v22) bilkul nahi chheda.

## Railway par (code se bahar) — 3 cheezein
1. **Variables mein** `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` = `20` (ya Service > Settings > Draining time). Redeploy par purani deployment ko SIGTERM milta hai aur
   itni der ke baad SIGKILL; 20s milenge to bot keys/creds disk par likh kar saaf band hoga (warna kabhi kabhi redeploy ke baad Bad MAC aa sakta hai).
2. **Volume** attach rehna chahiye aur deploy logs mein `💾 Volume mila:` line aani chahiye (screenshot mein volume laga hua hai — theek).
3. **Trial credit**: dashboard par "26 days or $3.89 left" likha tha — Trial plan ke credit khatam hote hi Railway sab services band kar deta hai.
   Poora mahina / permanent chalana ho to Hobby plan ($5/month) lena hoga. Code is ka ilaaj nahi kar sakta.

## Deploy ke baad logs mein dekho
- `[supervisor] bot start hua (pid ..., restart #0)` — supervisor chal raha hai.
- `[supervisor] ⚠️ bot band ho gaya (code ..)` — child mara tha, khud dobara uth gaya (is ki wajah us se pehle ki log lines mein hogi).
- `🔐 [signal] ... decrypt nahi hue` / `[HEAL] ...` — Bad MAC aur us ka ilaaj.

Tests: `node scripts/v23-heal.test.js` (16 pass). Purana `scripts/disk-guard.test.js` v22.6 se pehle ki policy (L2 par purani session-* delete) maangta hai, is liye
us ka ek assertion pehle se fail hai — bot par asar nahi.
