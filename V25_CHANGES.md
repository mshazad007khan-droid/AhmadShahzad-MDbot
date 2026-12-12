# v25 — "70% numbers par pair nahi hota" (Android identity) ka ilaaj: auto-fallback (2026-12-12)

## Logs se kya mila
Do tarah ki nakami (dono Android-Safari-class identity par, jo .vv ke liye rakhi hai):
1. `Pairing Code mila -> NEW user registered -> 90s baad "pair-success nahi aaya"` — user code dalta hai, phone "Logging in..." par
   atakta hai, phir "couldn't link device". WhatsApp server pair-success bhejta hi nahi.
2. `pair-success mil gaya -> 516 Stream Errored -> har login 401 (verify 1/3, 2/3, 3/3)` — server pairing qabool kar ke
   foran device hata deta hai.

Dono server-side gate hain: WhatsApp Android-class (companion-on-Android) registration sirf kuch accounts ko deta hai
(~30%). Baileys ke upstream issue #3010 mein bilkul yehi dikha (Android identity: pair ok -> 516 -> login 401; Web identity: sab ok
lekin view-once khaali). Client code se ye gate "theek" nahi hota.

## Ab kya hota hai
* Pehle HAMESHA Android (jaisa ab hai — .vv wale 30% ko kuch nahi badla).
* Kisi number par Android nakam ho (upar ki dono suratein, ya server ne adhoori pairing 401/428/516 se band ki) to us number ka
  AGLA code WEB (Ubuntu/Chrome, "compatible") identity se banta hai — ye sab accounts par link hota hai.
  Website / `.pair` par user ko saaf message milta hai ("compatible mode ka naya code").
* Identity har number ke `creds.json` mein (`ahmadIdentity`) likhi jati hai => restart, reconnect, Mongo restore, 5h refresh par
  wahi identity (identity badalne se WhatsApp logout karata hai).
* Purani sessions (field nahi) bilkul pehle jaisi: Android, koi switch nahi.
* Pair ke baad 516/401 wali session ko ~2 min (3 verify) ka intezar nahi — dusre 401 par hi faisla; aur agar user us beech naya code
  maange to dead session foran side par (rename, delete nahi) aur web code.
* pair-success ka intezar 90s -> 60s (phone khud ~60s mein "couldn't link" kehta hai); `PAIR_SUCCESS_WAIT_MS` se badal sakte ho.
* Nakami identity ki thi, spam nahi => us ke baad 60s+ "pairing_cooldown" nahi lagta.

## Sacchai (limit)
Web-class device ko WhatsApp view-once media nahi deta (khaali lifafa). Compatible mode wale numbers par `.vv` / `.antivv` kaam
nahi karenge — ye WhatsApp ka server-side faisla hai, bot isay force nahi kar sakta. Baqi saari commands chalti hain.

## Files
main.js, lib/pair-identity.js (NAYI), lib/socket-identity.js, lib/language.js, pair.html, scripts/v25-fallback.test.js (NAYI),
package.json (version), V25_CHANGES.md

## Env (sab optional)
| Var | Default | Matlab |
|---|---|---|
| `PAIR_FALLBACK` | 1 | `0` = fallback band (sab Android, jaisa pehle) |
| `PAIR_ANDROID_TRIES` | 1 | itni Android nakamiyon ke baad web |
| `PAIR_FALLBACK_TTL_H` | 720 | web flag kitne ghante yaad rakhna hai |
| `PAIR_SUCCESS_WAIT_MS` | 60000 | pair-success ka intezar |

## Logs mein dekho
* `🔁 <number>: Android pairing nakam (...) — nakami #1; agla code COMPATIBLE (web) mode mein banega`
* `Socket identity: WEB/compatible (...)` — us number ka agla code web mein ban raha hai
* `/api/diag` mein `pairIdentity` (kitne numbers web par gaye)

Test: `node scripts/v25-fallback.test.js` (13 pass). Purane pair5/6/7/8/10, v21, v23, v24 tests bhi pass.

## v25.1 fix (2026-12-12 12:07 logs)
Bug: pehle 401 ke baad reconnect timer (30s) ahmadPair chalata tha, aur meri "dead Android session hatao" step usi timer-call par bhi chal
jati thi -> user ne kuch manga nahi, phir bhi log mein naya (web) code ban gaya.
Fix: wo step ab SIRF asli user request (website /code ya .pair) par chalti hai, timer/keeper par nahi.
Naya: pair.html code dikhane ke baad /code-status har 3s poll karti hai — Android mode fail ho to site khud likhti hai
"dobara Get Pair Code dabayein (compatible mode)", connect ho jaye to "Connected" dikhati hai.
