# v24 — "bot online hai magar commands nahi chalte (6-7 ghante baad)"

Naya: `lib/inbound-watchdog.js` (main.js mein attach hota hai, har socket par).

1. **Stall detector** — WhatsApp se message nodes aa rahe hon (>=3) magar 60s se koi `messages.upsert` na ho
   => sirf wahi number dobara connect (wahi creds, dobara pair nahi). Cooldown 10 min.
2. **Process storm** — 15 min mein 3 alag sessions stall => poora process saaf restart (supervisor uthata hai, sessions wapas aati hain).
3. **Rolling refresh** — har socket ~5h (+-20%) baad, idle hone par, taaza connect; sessions 20s gap se ek-ek karke.
4. `/api/diag` mein `inbound` (har number ka last message / refresh kab).

Env (optional): SOCKET_MAX_AGE_HOURS=5, INBOUND_STALL_MS=60000.
Test: `node scripts/v24-inbound.test.js`
Upload sirf: main.js, lib/inbound-watchdog.js, scripts/v24-inbound.test.js, V24_CHANGES.md
