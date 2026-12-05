# V22 — Dost ke bot (AHMED-MD) se commands

## .rs / .was — NATIVE sticker reaction (dost wala tareeqa)
- Sticker ab WhatsApp ke asli "sticker reaction" se lagta hai (messageAssociation type 11) — message ke kone par chipakta hai, reply/quote-box nahi banta.
- Har sticker fresh upload hota hai (purana sticker dobara bhejne par WhatsApp chup-chaap drop kar deta tha).
- LID fix: bot ke apne message par bhi sahi lagta hai.
- Native na chale to khud purane border -> quoted tareeqe par chala jata hai.
- Naye naam: `.ss` (= .sts), `.streact` / `.freact` (= .was)
- Env: RS_MODE=native (default) | border | quoted · RS_DELAY_MS (native default 300)

## plugins2/friend-pack.js — nayi commands (sab offline, koi API key nahi)
- Text: tobase64 frombase64 tobinary frombinary tohex fromhex tomorse frommorse rot13 hash urlencode urldecode camelcase snakecase capitalize reversewords reversecase wordcount countchar vowelcount palindrome owoify leet mock smallcaps emojify clap textstats jsonformat timestamp charcode acronym shuffle repeat
- Games: guess · scramble · ttt @user (tic-tac-toe) · rps · slot
- Fun: lovecalc iqrate luckrate trustrate stupidcheck rizz excuse dadjoke catfact dogfact randomnumber randomword bmi
- Group: membercount randommember promoteall totag amiadmin gcjid
- Jo naam pehle se bot mein ho, wo override nahi hota.

## .vv (view-once)
- Koi badlav nahi — aap ka .vv / .vv2 / keyword / emoji-react / .antivv system dost wale se zyada mazboot hai.

## v22.3 — PAIRING FIX (pehli baar pair nahi hota tha, doosri baar hota tha)
- Code dalne par WhatsApp "pair-success" bhejta hai, phir restart (515) — bot ko foran dobara login karna hota hai.
  Kabhi 515 aata hi nahi tha: socket ~2 minute latka rehta, phir jab watchdog login karta tab tak WhatsApp pairing cancel
  kar chuka hota = 401 Connection Failure, user ko dobara pair karna parta.
- Ab: pair-success ke 6 second mein connect na ho to bot khud dobara login karta hai (log: "🔁 ... khud dobara login kar raha hu").
- Pairing ke foran baad wala 515 ab 1.5s mein reconnect hota hai (pehle 5-30s).
- Watchdog abhi-abhi pair hue number ko 60s tak nahi chhedta (do connection takra kar 401 na aaye).

## v22.2
- **Pairing wapas Ubuntu Chrome** (pehle jaisi) — Android identity par pairing code aata tha lekin link nahi hota tha. Purani sessions par koi asar nahi.
- **.rs ki limit khatam** — `.rs 5000`, `.rs dog 20000` jitne marzi. Rokne ke liye `.rs stop`. WhatsApp rate-limit kare to bot ruk kar khud dobara chalta hai. (Chahein to env RS_MAX se apni limit laga sakte ho.)
- **.play / .song / .video / .movie download fix**:
  - Pehle 12+ APIs ek ek karke try hoti thin (har ek 25s) aur 60s budget pehli 2-3 dead APIs par khatam — achi APIs tak baari nahi aati thi. Ab SAB APIs ek saath chalti hain, jo pehle sahi link de wahi use hota hai.
  - Dost ke bot wali APIs add: freeapi.pro, nntech, prexzyapis + Cobalt (env `COBALT_API_URL` agar apna Cobalt server ho).
  - Server par YouTube cookies na hon to gaana yt-dlp aur APIs dono se ek saath try hota hai — jaldi milta hai.
  - API ne HTML/error page bheja to usay gaana samajh kar nahi bhejta.
