# v18 — pairing fix
- Pairing-code flow ka asli bug (upstream Baileys #2872): `requestPairingCode` nonce mein '0' (0x30) bhejta tha, WhatsApp ko null byte (0x00) chahiye -> code dikhta tha, phone "could not link device" deta tha. scripts/patch-baileys.js ab ye fix lagati hai.
- Pehle wala patch sirf QR flow ke liye tha (#2765); bot pairing-code use karta hai, isi liye fayda nahi hua.
- Patch ab Dockerfile ke ilawa `npm install` (postinstall) aur har bot start (index.js) par bhi chalta hai — panel/Heroku/VPS par bhi lagega.
- Ek anchor na mile to build crash nahi hota, log mein warning aati hai. `PATCH_STRICT=1` = crash. `BAILEYS_NONCE_PATCH=0` = nonce fix band.
- Deploy ke baad logs mein `[patch-baileys] pair-nonce: patched` (ya `pehle se laga hua`) dikhna chahiye. Purane half-paired sessions delete karke dobara pair karo.
