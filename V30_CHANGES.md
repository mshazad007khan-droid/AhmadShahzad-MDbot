# v30 — .chelp ek card + redeploy par data bachane ka fix

## 1) .chelp — ab HAMESHA ek hi message / ek hi card
* Upar bot ki photo ka banner (card look), neeche: header → BOT INFO → QUICK GUIDE → INDEX → har category ka box (command ➜ tafseel) → footer.
* Lambi list ho to tafseel khud chhoti hoti hai (48→38→30→24→18→0 akshar). Message kabhi tukdon mein nahi jata.
* Banner na chale (ya send fail) to wahi card bina banner ke; phir bhi fail ho to chhota version — tukde kabhi nahi.
* `.chelp tools` (ek category), `.chelp play` (ek command), `.chelp kuchbhi` (search) — wahi purana, sab ek message.
* Limit badalni ho: Railway var `CHELP_MAX_LEN` (default 40000).

## 2) Redeploy par users / channels udne ka fix
Code mein koi cheez volume delete nahi karti — masla tab hota hai jab `/data` asli Railway Volume nahi hota (container ka apna folder), ya DATA_DIR badalne se purani files nazar nahi aati.
* bootstrap-storage.js
  - Boot par check: volume ASLI mount hai ya nahi → logs mein `✅ Volume asli mount hai` ya `🚨 VOLUME MOUNT NAHI HUA`.
  - DATA_DIR badalne par (jaise `/data/db` → `/data`) purani settings / channels / numbers / botpics ek baar khud copy ho jati hain (kuch overwrite nahi hota, sirf jab naya folder khali ho).
  - Variable ka naam galti se `DATA-DIR` / `SESSION-DIR` (hyphen) likha ho to bhi chalta hai.
* main.js: boot summary mein saaf wajah likhti hai (volume nahi / volume hai magar session nahi mili).
* NAYI command `.storage` (sirf owner): WhatsApp par hi dikhati hai volume asli hai?, pichle redeploy se bacha?, kitne sessions / channels, jagah, MongoDB.

## Files
plugins3/carousel-menu.js, plugins3/storage-check.js (NAYI), bootstrap-storage.js, main.js, V30_CHANGES.md

## Test
Sab changed .js par `node --check` pass. .chelp 959 commands par render: 1 message (~38k akshar), banner fail par plain 1 message.
bootstrap: hyphen var + legacy migrate + mount detect sandbox mein check kiye. LIVE WhatsApp / Railway par test nahi hua.
