# v27 — channel fix + naya link + group tick + smart .chelp (2026-12-13)

## 1) Channel wala masla (logs: "newsletter metadata: server returned non-JSON result")
WhatsApp channel ka jawab JSON ki jagah non-JSON bhejta hai, lekin uske andar channel ki asli JID (`120363...@newsletter`)
maujood hoti hai. Bot usay error samajh kar follow/react skip kar deta tha.
* NAYI `lib/nlresolve.js`: pehle normal lookup, fail ho to jawab ke andar se JID nikaal leta hai, cache karta hai (memory + `DATA_DIR/newsletter-jids.json`).
* `main.js` (auto-follow, panel channels, panel add), `lib/reactor.js` (.chreact/.chpoll etc), `lib/system.js` ab yahi resolver use karte hain.
* Follow ka jawab bhi non-JSON aaye to warning nahi — session "followed" mana jata hai aur 10-minute check dobara try karta hai.
* Koi command add/remove nahi hui.

## 2) Channel badla
`0029VbECaFY3GJOpTccc5c0c`  ->  `0029VbERUbuDzgTD9suSvE3h`
config.js (FORCE_CHANNEL_1, CHANNEL_LINK), pair.html, plugins3/carousel-menu.js, aur chhupa hua auto-follow
(`_source_unobfuscated/system.src.js` -> `lib/system.js` dobara pack kiya). Menu cards ab Cx2Sb / RUbuD baari baari dikhate hain.

## 3) Admin panel — groups mein TICK system
* Group add karte waqt tick box: **tick = users join + har naye message par react**, **bina tick = sirf join**.
* Group list mein har group par ✅/⬜ button: react ON/OFF kabhi bhi badal sakte ho (join wahi rehta hai).
* Panel mein "joined x/y" ab asli count dikhata hai. Purane (pehle se add) groups pehle ki tarah react karte rahenge; chahein to ⬜ kar do.
* Channels: add karte hi sab users follow, har 10 min mein unfollow wale dobara follow, har nayi post par sab react (pehle jaisa, ab JID fix ke saath kaam karega).
* Files: main.js, lib/groups-store.js, panel.html

## 4) `.chelp` smart + stylish
* `.chelp` — naya header, category index, har category ka box (command ➜ tafseel).
* `.chelp music` — sirf ek category. `.chelp play` — ek command ka detail card (alias, category, use).
* `.chelp gaan` — nahi mila to milti-julti commands/categories suggest.
* Message 6000 characters par khud tukde hota hai (Railway var `CHELP_MAX_LEN` se badal sakte ho).
* Files: plugins3/carousel-menu.js, plugins3/allmenu.js

## Test
`node --check` sab badli files par; resolver ko logs wale asli payload se test kiya; `.chelp` ka render test kiya.
LIVE WhatsApp par test nahi hua (mere paas account nahi) — deploy ke baad logs mein dekho:
`Connected` ke baad `Auto-followed: 120363...@newsletter` aana chahiye, "Metadata fetch failed" nahi.

## v28 (isi zip mein shamil)
* bootstrap-storage.js + main.js: volume ke andar marker file; boot par panel Logs mein `STORAGE OK` / `pehli baar` / error line aati hai.
