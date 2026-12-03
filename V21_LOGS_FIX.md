# v21 — logs se mile bugs (2026-12-03)

Logs: `401 aaya (logout jaisa)` ERROR x3, `Auto-follow failed ... Connection Closed` x3, session 923011410490 quarantine.

1. **401 verify 38 second mein khatam** — 30s + 60s backoff ke beech doosra socket (/code, .pair, keeper) 4s mein 401 kha kar teesra "verify" ban gaya aur session quarantine ho gayi.
   Ab pichle gine hue 401 se 20s ke andar aaya 401 gina nahi jata (socket girta hai, backoff chalta rehta hai). Asli logout = 3 alag 401 (30s + 60s gap) ya `device_removed`.
2. **Channel auto-follow band socket par** — close handler ke 8s wait mein murda socket "connected" dikhta tha, har channel par warning. Ab socket ka ws check hota hai; band ho to follow chup-chaap ruk jata hai (info log), agle connect / 10-min re-check par chalta hai.
3. **ERROR label** — "401 aaya (logout jaisa) — verify ho raha hai" ab warning hai (error sirf pairing-401 par).

Zaroori: logs mein baar baar 401 + "Connection Failure" = WhatsApp us number ke creds reject kar raha hai (phone se device hata diya / purani session restore). Us number ko dobara pair karna hoga.
