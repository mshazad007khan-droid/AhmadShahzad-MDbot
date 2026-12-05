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

## v22.1 — VIEW-ONCE FIX (WhatsApp naya update)
- Asal wajah: WhatsApp ab view-once media sirf **Android** linked device ko bhejta hai. Bot "Ubuntu Chrome" (web) ban kar link hota tha, is liye sirf khaali lifafa aata tha (Baileys issue #2930).
- Ab NAYI pairing **Android identity** se hoti hai (`Browsers.android`). Identity creds mein save hoti hai aur reconnect par wahi use hoti hai (identity badalne se session girta tha).
- **Purani paired session view-once nahi payegi** — WhatsApp > Linked devices se bot Log out karo aur dobara pair karo.
- Env: `BOT_BROWSER=android` (default) | `ubuntu`. **WhatsApp Business** number Android linking qabool nahi karta — wahan `BOT_BROWSER=ubuntu` rakho (view-once phir bhi nahi milegi).
- Logs mein har session ke liye likha aata hai: "linked-device identity = ANDROID / UBUNTU".
- `.vv` ab saaf batata hai agar dobara pair karna zaroori hai.
