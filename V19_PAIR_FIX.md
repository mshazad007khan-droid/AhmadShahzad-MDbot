# v19 — pairing code 428 / WS 1006 fix
Asal wajah: bot ws open hote hi requestPairingCode maang leta tha. Baileys code maangte waqt creds.me set kar deta hai,
aur handshake abhi server-hello ka intezar kar raha hota hai -> registration ki jagah LOGIN node chala jata tha ->
WhatsApp connection foran gira deta tha (428, WS 1006, "Connection Terminated").
Fix: ab bot pehle `qr` event (registration handshake mukammal) ka intezar karta hai, phir code maangta hai.
Files: main.js (conn.__pairReady listener), lib/pairing-timeout.js (code se pehle wait). Env: PAIR_READY_MS (default 15000).
