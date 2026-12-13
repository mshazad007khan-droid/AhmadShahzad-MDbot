# v29 — .chelp ek message, naya .cmdlist, connect par cmdlist, .pair sab ko, view-once VIP caption

## 1) .chelp — ab EK hi message
Pehle ~10 messages jate the. Ab poori list ek message mein (header, category index, har category ka box).
Lambi ho to commands ki tafseel khud chhoti hoti hai (lafz beech mein nahi katta); tukde sirf aakhri sahara.
Limit Railway var `CHELP_MAX_LEN` se (default 46000 chars ≈ 55 KB; WhatsApp ki hadd ~65536).
`.chelp music` / `.chelp play` bhi ek hi message.

## 2) .cmdlist — naya full-stylish design (ek message)
Double-line header, BOT INFO, ⚡ QUICK START, category index, har category ka box (sirf command names, copy ho sakte hain),
boxes ke beech ✦ ornament, neeche tip + powered by.

## 3) Bot connect hone par
Pehle: CONNECTED image + lambi "commands + tafseel" list + video. Ab: CONNECTED image + stylish `.cmdlist` (connected user ke inbox mein) + video.
(main.js: `fullListText` -> `cmdListText`)

## 4) .pair — jisne .pair likha usay code
Wajah: code sirf interactive "Copy" button message mein jata tha. Aise messages aksar sirf bhejne wale (bot ke phone) par dikhte hain,
.pair likhne wale ko nahi. Ab: pehle chhota stylish PLAIN TEXT card (code ```monospace``` mein, long-press se copy) usi chat mein jahan .pair likha gaya,
phir alag chhota "📋 Copy Code" button message (jin ko dikhe). Button fail ho to bhi code pahunch chuka hota hai.
`.pair2` bhi: banner + wahi card + button. Lambi guide hata di, ek chhoti line (user ki .botlanguage mein).

## 5) View-once caption (.vv / .vv2 / keyword reply / react / .antivv)
Neeche ka text ab sirf: 👁️ ONCE VIEW OPENED · type · size · from (+ sender ka caption) · ✦ powered by Ahmad Shahzad MD ✦.
Purana "©Powerd By ..." auto-footer is caption ke neeche nahi lagta (`__noFooter`).

## Files
plugins3/carousel-menu.js, main.js, plugins2/get-pairrrrrrrrrrr.js, plugins3/vv.js, lib/extras-hooks.js, lib/vvcaption.js (NAYI), V29_CHANGES.md

## Test
Sab .js par `node --check` pass. 145 plugin files / 961 commands load; chelp 1 message (~45.6k chars), cmdlist 1 message (~17.9k chars) render check.
.pair mock test: code pehle plain text, button fail par bhi code mil jata hai.
LIVE WhatsApp par test nahi hua — deploy ke baad `.pair`, `.chelp`, `.cmdlist` aur view-once par reply (nice / .vv) check karo.

---
# v29.1 — status like/react fix + .goodmorning / .goodevening / .goodnight

## 6) Status par like/react karne par view-once chali jati thi (FIX)
Wajah: status par EMOJI se reply (like/react) `vv` ka "keyword" ban jata tha (⚡ 💜 😍 👍 ... sab keywords hain). Keyword ke liye bot
"us chat ki sabse nayi opened view-once" utha kar usi banday ko bhej deta tha — aur status save hota hi nahi tha.
Ab:
* vv keyword status par kabhi nahi chalta; keyword/react mein sirf wahi view-once jis par reply hua (chat ki "sabse nayi" wali fallback sirf `.vv` command ke liye).
* `.statussave on` (default ON) ho to status par emoji reply = wo status aap ke inbox mein save (chup-chaap, us banday ki chat mein koi react nahi lagta).
* Quick like/react (reaction event) wala purana path jaisa tha waisa; `save / send / sendme` wale lafz bhi pehle jaise.
Files: plugins3/vv.js, plugins3/statussave.js, main.js (fromMe emoji-status-reply guzarne diya)

## 7) Nayi commands: .goodmorning · .goodevening · .goodnight
* Photo (data/assets/goodmorning|goodevening|goodnight.jpg) + bada VIP card: wish, shayari, mood meter, lucky number/colour,
  mazedaar choice, 2 mission, dua. Har baar random.
* Aliases: gm / subah / morning · ge / shaam / evening · gn / raat / night.
* Kisi ko wish: `.gm @user` ya uske message par reply karke `.gm`.
* Purani chhoti goodmorning/goodnight (plugins2/extra-pack.js) hata di taake naye ko override na karein.
Files: plugins3/greetings.js (NAYI), data/assets/*.jpg (3 NAYI), plugins2/extra-pack.js
