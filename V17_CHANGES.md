# v17 — kya badla

1. **.vv / view-once "MEDIA NAHI MILI" fix:** pehle cache sirf ek message-ID se dhoondta tha. Ab ID na mile to usi chat ki sabse nayi saved view-once (sender ke hisaab se, phone-number / LID dono pehchane jate hain) utha leta hai. Reply na bhi karo to `.vv` is chat ki pichhli 30 min ki view-once nikal deta hai. Panel → Logs mein ab saaf likha aata hai: kis ID se dhoondi, cache mein kitni items thin, aur kis tareeqe se mili.
2. **.chforward channel par "success" magar post nahi:** Baileys channel par bhejte waqt server ka jawab nahi dekhta, isliye pehle hamesha jhoota success aata tha. Ab (a) bhejne se pehle bot ka role check hota hai (Admin/Owner nahi to wajah saaf likhi aati hai), (b) bhejne ke baad channel ki last post dobara padh kar pakka kiya jata hai ke post pahunchi ya nahi. Pahunchi nahi to error milta hai, confirm na ho sake to note aata hai.
3. Build tag: v17 (panel ke neeche `build: v17` dikhna chahiye, warna purana code chal raha hai).
