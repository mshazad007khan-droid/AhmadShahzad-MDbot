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

## v22.5
- User ki marzi se download system (lib/media-dl.js, plugins/song.js, plugins/zz-social-videos.js) wapas ORIGINAL yt-dlp wala — v22.2/v22.4 ki API tabdeeliyan hata di.
- Pairing fix (main.js, v22.3) barqarar.

## v22.4 (wapas liya gaya) — VIDEO / SONG / DRAMA / MOVIE fix
- Naya source **Invidious**: YouTube video/audio Invidious server apne IP se proxy karke deta hai — server ka IP YouTube ne block kiya ho tab bhi chalta hai. 6+ instances ek saath try hote hain (env INVIDIOUS_HOSTS se apne bhi daal sakte ho).
- .video: cookies na hon to API aur yt-dlp EK SAATH chalte hain (pehle API ke 60-120s ke baad yt-dlp, aur 180s budget beech mein khatam).
- .drama / .movie (lambi video): YouTube block par 4 quality par yt-dlp dobara-dobara try nahi karta — seedha fallbacks par jata hai (minute bachte hain).
- Agar koi source video ki jagah HTML/JSON error page de to usay video samajh kar nahi bhejta.
- Ghalat message "Server se internet/site nahi khul rahi" theek: ab sirf asli DNS/network masle par aata hai. Baqi par sahi wajah: "YouTube ne server block kiya + free sources jawab nahi de rahe".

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

## v22.6 — Volume auto-safai (bina unpair ke) — lib/disk-guard.js
- Har 1 ghante halki safai (pehle 2 ghante): tmp files, purane quarantine, vo-cache, bade logs,
  sender-key-memory, aur yt-dlp ke phansay hue download folders (ahmad-dl-* / ahmad-full-*, 3 ghante purane).
- creds.json, creds.json.bak, pre-key-*, app-state-sync-* KABHI delete nahi hote.
- session-* files (1:1 chat encryption) ab sirf emergency (volume < 25 MB) mein, aur sirf 7 din se purani.
- Koi bhi key file jo 24 ghante ke andar istemal hui ho, kabhi nahi hat-ti.
- Har safai se pehle har paired session ka creds.json.bak bana / taza kiya jata hai.
- Jo number abhi pair / reconnect ho raha ho (abhi pair hua, 515 restart pending, lock), uska folder touch nahi hota.
- Pairing ke beech wali creds (me mil gaya, account abhi nahi) ko orphan samajh kar delete nahi kiya jata.
- Orphan folder ab 24 ghante baad delete (pehle 6 ghante).
- Conflict/stale/corrupt/reset quarantine jis mein paired creds hon: sirf slim (kuch KB), 30 din tak restore ho sakta hai.
