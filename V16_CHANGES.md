# v16 — kya badla (review + fixes)

1. **Admin panel → Connected sessions:** ab har connected user ka *poora number* (+92...) aur *WhatsApp profile naam* dikhta hai (pehle number masked tha, naam tha hi nahi). Uptime ab "connect hone" ke waqt se gina jata hai.
2. **.chforward:** pehle koi bhi ajnabi (jo bot ko message kare) chala sakta tha. Ab sirf owner / paired user (bilkul `.gcforward` jaisa).
3. **.chreact / .chstatreact:** mass react ab 4 accounts ek saath (pehle ek ek karke). Naye post ka server-id alag Baileys versions ke naam se bhi pakda jata hai.
4. **.chpoll:** mass vote 4 accounts ek saath (pehle ek ek karke 2.5s gap). `.pollstats` ab sirf *connected* users gintay hain. Galat option par reply ab await hota hai.
Koi command hataya ya rename nahi hua.
5. **Admin panel → "Notify" tab (naya):** owner message likhe → sab paired users ke apne inbox (Message yourself) mein chala jata hai. Optional: sirf chune hue numbers ko. Offline user ko wapas connect hote hi (7 din tak). History, delivered/pending count, Retry aur Delete. Storage: `DATA_DIR/notifications.json` (Railway Volume lagao to restart par bhi bacha rahe).

## v16.2
6. **View-once:** cache ab 2 baar retry + re-upload request karta hai, saare messages ki copy pehle hi le li jati hai (batch race), aur nateeja panel *Logs* mein likhta hai ("👁️ View-once … cache ho gayi" / "save NAHI hui: <wajah>").
7. **.chforward:** download ke 3 tareeqe (store → quoted → re-upload), round-video (ptv) support, poll/contact/location group par `forward` se, aur har fail ki wajah panel Logs mein ([CHFORWARD]).
8. **Panel:** `/panel` ab cache nahi hota; neeche "build: v16.2 · notify ✓" dikhta hai. `/api/build` bhi hai — agar ye nahi dikhta to server par purana code chal raha hai.
