# v32 — YouTube downloads fast + fix

## Asli wajah (Dockerfile)
- Dockerfile mein `pip install yt-dlp` tha — isme **yt-dlp-ejs** (YouTube ka JS challenge solver) nahi aata. Iske baghair cookies lagi hon tab bhi formats nahi milte / download fail hota hai.
- Ab: `pip install "yt-dlp[default]"` + yt-dlp ko `--remote-components ejs:github` (agar kuch kam ho to GitHub se le leta hai; band karna ho to env `YTDLP_NO_REMOTE_EJS=1`).
- **Railway par is ki wajah se naya build (rebuild) hoga — 3-6 minute lagte hain. Normal hai.**

## Speed
1. Search: cookies hon to yt-dlp search pehle, agar 3.5s mein jawab na aaye to yt-search bhi SAATH chal padta hai (pehle ek ka poora timeout 15-60s ka intezar hota tha). yt-dlp search ab 8 natije deta hai (pehle sirf 1) — duration filter wale commands ko ab video mil jati hai.
2. Gaana (.play/.song): cache (10 min, 12 gaane/80MB) + same gaana ek saath kai log mangein to ek hi download. Repeat gaana foran.
3. Card/thumbnail download ke SAATH bhejta hai (pehle uska intezar hota tha): .song .video .romantic .couple .sad .naat
4. .video default 480p (file chhoti = tez). Zyada quality chahiye to Railway variable `VIDEO_HEIGHT=720`.
5. yt-dlp: 8 fragments parallel, `--throttled-rate 100K` (YouTube throttle kare to link dobara nikalta hai).
6. Har yt-dlp process ko cookies ki apni copy milti hai (ek saath kai commands par cookie file corrupt nahi hoti).
7. Random video commands: 3 candidate mil jayen to agli queries nahi chalti (pehle 8 tak).
8. .drama: 360p pehle (movie ki tarah) — lambi episode tez aati hai.

## Naya
- `.sadvideo` (alias: .sadvid .sadstatus .sadvideos) — random sad video ya `.sadvideo <naam>`.

## Tests
- tests/media-dl.test.js: purana client-ladder test v31 ke hisaab se theek, aur hedged search ke naye tests.
