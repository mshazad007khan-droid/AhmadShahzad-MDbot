# v15 — kya badla

1. **View once (.vv)** — naya plugin (plugins/vv.js), purana hata diya.
   - `.vv` (view-once par reply) → photo/video/voice usi chat mein neeche
   - `.vv2` / `.vvdm` → sirf aap ke DM mein
   - reply mein keyword (nice, wow, ⚡, 💜 …) → `.vv` jaisa, bina dot; `.vvkeywords`, `.addkeyword`, `.removekeyword`
   - view-once par apne phone se koi bhi emoji react → DM mein save (`.vvreact on/off`)
   - `.antivv on` → har view-once khud DM mein
   - voice ab voice hi rehti hai (ptt + seconds + waveform)
2. **Status save** — bug fix: bot ka auto-like 3 minute tak aap ke apne react ko "bot ka" samajh kar ignore karta tha; phone ka react "dusra banda" ban jata tha. Ab react id se pehchana jata hai. Media expire ho to reupload request.
3. **Forward** — `.gcforward` naya (group mein). `.chforward` / `.gcforward`: gaana sahi mimetype + lambai ke saath player ban kar jata hai; document-gaana audio banta hai; channel par gaana voice-format mein (`audio` likho to file-style).
4. **Voice notes** — bot ki har voice (`.me`, voicechanger, bgmusic, ...) ke saath seconds + waveform lagta hai (forward/replay ke liye).
5. **Menu** — naya header, profile card, category blocks (count ke saath), category list.
6. **Structure** — plugins/ ki 42 purani duplicate files hata di (dead thi; antilink jaisi `on:` wali do baar chal sakti thi). Purani alias file hata di; asli naam ahmadcore.js hai.
7. **.ufpp** — poori photo square canvas mein (bina crop) — test kiya, 800x800.
8. **.rs** — border-react abhi pehle jaisa; asli WhatsApp format ke liye `.srcapture` chahiye (README V14 dekho).
9. **.as (audio sticker)** — ab FULL SIZE (canvas poora bharta hai). Pehle jaisa chhota/letterbox chahiye to `.as fit`.
10. Purane naam ki file hata di; ab code mein purana naam nahi, sab AhmadShahzad ke naam se hai.
11. **Admin panel:** panel ke groups ab har 10 minute mein re-check hote hain (chhoda ho to dobara join, channels ki tarah). Panel ke groups mein har user ki taraf se auto-react. Panel se hataya hua channel/group react list se bhi hat jata hai.
