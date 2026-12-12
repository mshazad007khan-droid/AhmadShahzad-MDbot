# v26 — "pair sab ka ho + .vv bhi" (2026-12-12 23:15 logs ke baad)

## Logs se kya samjha
923401571917: `NEW user registered` -> `pair-success` -> `516 Stream Errored` -> `401 verify 1/3, 2/3` -> quarantine.
Matlab Android-class **registration** par WhatsApp is account ko link hi nahi hone deta. v25 ka fallback (Ubuntu/WEB) tab chalta jab
user dusra code mangta, aur WEB-UA ab khud bhi server par reject ho sakta hai (stablebail changelog, Baileys #3010).

## Naya tareeqa (stablebail ka "Dynamic identity", ab DEFAULT)
1. **Registration** = Safari/Mac identity, UA `MACOS / Mac / 14.4.1 / 23E224` (ye sab accounts par link hoti hai).
2. Pair-success ke baad **login** = Android identity (view-once yahin se milti hai).
3. Agar Android login `401/516` de (kabhi open nahi hua) -> **usi session ko Mac (Safari) login par** le jata hai. **Dobara pair NAHI.**
   Log: `🔀 <number>: Android login 401 se refuse hua — session DOBARA PAIR kiye baghair Mac (Safari) login par ...`
4. Agar registration hi na ho (pair-success nahi aaya / adhoori pairing): ladder **dyn -> android(B3 purana) -> web(Ubuntu)**, har nakami ke baad
   agla code agle mode mein banta hai (user ko notice milta hai).
5. Purani paired sessions (creds mein `ahmadIdentity` nahi) bilkul pehle jaisi Android — koi change nahi.
6. Mode har number ke `creds.json` mein (`ahmadIdentity`: dyn/mac/android/web) + `pair-identity.json` mein; restart / Mongo restore par wahi.

## Honest limit
* Mac mode mein session pakka link hoti hai lekin WhatsApp view-once nahi deta (.vv/.antivv kaam nahi). Jin accounts par Android login
  chal jaye unka .vv chalega. Ye server-side faisla hai, bot force nahi kar sakta.
* Mere paas asli WhatsApp account nahi — ye live test nahi hua; payload bytes stablebail ke Safari/Android presentation se match kiye gaye hain.

## Deploy
Patch `scripts/patch-baileys.js` postinstall mein chalta hai => **redeploy (npm install dobara)** zaroori hai, sirf file replace kaafi nahi agar node_modules purane hon.
Kill-switch: Railway var `WA_DYNAMIC_PAIR=0` (ya `PAIR_DYNAMIC=0`) = v25 wala purana android -> web ladder. `PAIR_FALLBACK=0` = sab band.

## Logs mein dekho
* `Socket identity: DYN — REGISTRATION Safari/Mac identity se ...`
* `Socket identity: DYN — registration ho chuki, LOGIN Android identity se`
* `🔀 ... Mac (Safari) login par` (Android login refuse hua)
* `Socket identity: MAC — ...`
* `/api/diag` -> `pairIdentity` (ladder, macSwitched, ...)
* Zaroori: **Baileys user-agent patch lagne ke baad** logs mein `[patch-baileys] pair-dynamic-macos-ua: patched` build log mein aana chahiye.

## Files
main.js, lib/pair-identity.js, lib/socket-identity.js, lib/language.js, scripts/patch-baileys.js, package.json,
tests/socket-identity.test.js, scripts/v25-fallback.test.js, scripts/v26-dyn.test.js (NAYI), V26_CHANGES.md
Test: `node scripts/v26-dyn.test.js` (14 pass)
