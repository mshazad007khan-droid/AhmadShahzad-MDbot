// lib/ws-close-wait.js — PAIR4-D (Worker D)
//
// Masla: dropSocket() (main.js) sirf ws.close() bhejta hai aur foran wapas
// aa jata hai — band hone mein (close handshake) kuch ms lagte hain. Agar
// usi waqt nayi socket bana kar LOGIN bhej di jaye to WhatsApp ek hi
// identity ke do concurrent login dekhta hai aur ek ko 401 "Stream Errored
// (conflict)" se maar deta hai (owner ka 16:38:40 wala case — keeper boot
// tick ~16:35 ke 3.5 min baad).
//
// Is liye reconnect se pehle purani ws ke band hone ka intezar karo — close
// event ya readyState, timeout cap ke saath (kabhi hang nahi hota).
//
// Baileys ki ws `ws` package ki WebSocket hai: readyState 3 = CLOSED,
// `isClosed` bhi set hota hai (main.js pehle se dono check karta hai).
// Note: Baileys apne end() mein ws.removeAllListeners('close') karta hai —
// is liye sirf 'close' event par bharosa nahi; readyState ka poll bhi hai
// (Node EventEmitter emit ke waqt listener list ki copy par chalta hai, is
// liye aam tor par event bhi mil jata hai — poll phir bhi safety net hai).
//
// Sirf ye file testable primitive hai; main.js mein is ka istemal:
//   - dropSocketAndWait(n): drop + wait (keeper 120s branch, ahmadPair B1)
//   - scheduleReconnect ka timer: lastDroppedWs wali ws par wait, phir ahmadPair
//     (selfheal 1.5s path, keeper dead-sweep/no-ping, A/B ka 401-conflict reconnect)

const DEFAULT_TIMEOUT_MS = 3000;

function isWsClosed(ws) {
    try {
        if (!ws) return true;
        if (ws.isClosed === true) return true;
        if (ws.readyState === 3) return true;   // CLOSED
        return false;
    } catch (_) { return true; }
}

// Purani ws ke band hone ka intezar karo.
//   true  = ws band ho gayi (close event ya readyState 3 / isClosed)
//   false = timeoutMs guzar gaya, ws abhi bhi khuli hai (aage barho, atko nahi)
// Kabhi throw nahi karta; ws null/undefined ya pehle se band ho to foran true.
function waitForWsClosed(ws, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (isWsClosed(ws)) return Promise.resolve(true);
    const cap = Math.max(0, Number(timeoutMs) || 0);
    return new Promise((resolve) => {
        let done = false;
        let timer = null;
        let poller = null;
        const finish = (v) => {
            if (done) return; done = true;
            if (timer) clearTimeout(timer);
            if (poller) clearInterval(poller);
            try { if (ws && typeof ws.removeListener === 'function') ws.removeListener('close', onClose); } catch (_) {}
            resolve(v);
        };
        const onClose = () => finish(true);
        try {
            if (ws && typeof ws.once === 'function') ws.once('close', onClose);
            else if (ws && typeof ws.on === 'function') ws.on('close', onClose);
        } catch (_) {}
        poller = setInterval(() => { if (isWsClosed(ws)) finish(true); }, 50);
        // NOTE: timer/poller ko unref NAHI karte — ye wait zyada se zyada
        // 3s ka hai aur finish() dono ko hamesha clear karta hai. unref
        // karne par event loop khaali hote hi process wait poora hone se
        // pehle exit kar jata (promise kabhi resolve nahi hota).
        timer = setTimeout(() => finish(false), cap);
    });
}

module.exports = { waitForWsClosed, isWsClosed, DEFAULT_TIMEOUT_MS };
