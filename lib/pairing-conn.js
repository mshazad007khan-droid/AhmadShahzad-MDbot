// lib/pairing-conn.js — PAIR6: "connected" ka matlab + dropSocket conn-identity guard.
// Pure functions hain (koi network / Baileys / Railway nahi) taake mock test ho sake.
//
// ASAL BUG: Baileys requestPairingCode creds.me set kar deta hai (socket.js:606-610)
// jis se pairing socket ka `user` bhi bhar jata hai — lekin wo socket abhi LINKED
// nahi hoti. Sirf `s.user` check karne se code milte hi pairing socket "connected"
// mani jati thi. Nateeja: cached-code reuse branch kabhi nahi chalti thi, 55s ke
// andar retry par user ko cached code ki bajaye {status:'already_connected'} milta
// tha, lock-waiter code kabhi wapas nahi de sakta tha, aur connectedCount /
// shardActive / keeper / ipActive pairing sockets ko connected ginte the.
// Asal "connected" = user + (paired creds ya kabhi 'open' hua ho).
'use strict';

// sock: Baileys socket jaisa object ({ user, authState: { creds } })
// isPairedCreds: main.js wala (c) => registered===true || account
// hasOpenAt: lastOpenAt.has(number) — socket kabhi 'open' hua ho
function isSocketConnected(sock, isPairedCreds, hasOpenAt) {
    if (!sock || !sock.user) return false;
    const creds = sock.authState && sock.authState.creds;
    if (typeof isPairedCreds === 'function' && isPairedCreds(creds)) return true;
    if (hasOpenAt) return true;
    return false;
}

// dropSocket sirf wahi socket giraye jiske liye bulaya gaya ho. Agar activeSockets
// mein koi NAYI socket hai (maslan purani socket ka close handler 8s credsChain
// wait ke baad jaaga ho) to purani wali ka drop nayi socket ko na maare.
//   current  = activeSockets.get(n) is waqt (ya undefined)
//   expected = caller jis socket ko girana chahta hai (ya undefined = koi bhi)
//   true  = girana mehfooz hai (koi naya socket nahi, ya wahi socket hai)
//   false = nayi socket hai — HAATH NA LAGAO
function shouldDropSocket(current, expected) {
    if (!expected) return true;   // caller ne koi khaas socket nahi kahi
    if (!current) return true;    // girane ko kuch hai hi nahi
    return current === expected;
}

// PAIR7-R2: per-IP pairing quota — entry sirf CHAL RAHI koshish ke liye hai.
// (main.js ipActive ka wahi logic, testable shakal mein — behavior bilkul waisa
// hi hai jaisa b17dc73f ne rakha tha: connected number slot nahi khata, 10 min
// se purani entry ginay baghair saaf ho jati hai.)
//   ipMap: Map(ip -> Map(number -> lastRequestTs)) — main.js wala ipNumbers
//   isConnected: (number) => boolean — main.js wala isNumberAlreadyConnected
// Returns is IP par abhi in-flight numbers ki list (connected/stale nikaal kar).
function ipActiveNumbers(ipMap, ip, now, isConnected) {
    const m = ipMap && ipMap.get(ip);
    if (!m) return [];
    const t = now || Date.now();
    const out = [];
    for (const [num, ts] of m) {
        // IP-LIMIT FIX (R1): connected number pairing slot nahi khata — limit sirf
        // ek waqt mein chal rahi pairing KOSHISHON par hai, jaisa comment kehta
        // hai ("ek waqt mein"). Pehle connected numbers hamesha ginay jate the:
        // website ke saare users Vercel ke shared egress IP se aate hain (proxy
        // x-forwarded-for forward nahi karta), to 3 numbers link hote hi har naye
        // website user ko hamesha ke liye 429 'limit' milta tha. CGNAT peeche
        // wale mobile users ke saath bhi yahi hota tha.
        if (isConnected && isConnected(num)) { m.delete(num); continue; }
        if (t - ts < 10 * 60000) out.push(num);
        else m.delete(num);
    }
    if (!m.size) ipMap.delete(ip);
    return out;
}

// PAIR7-R2: pairing attempt khatam (code deliver ho, socket mar jaye, ya attempt
// fail ho) to us number ki per-IP entry foran hata do — 10-min hold NA rakho.
// PAIR6 ke baad pairing socket "connected" nahi gini jati, is liye entry 10 min
// tak rehti thi aur Vercel shared egress IP se 3 website users ke code mangne
// par 4th user ko 10 min tak 429 'limit' milta tha (code hi nahi milta tha).
// MAX_PER_IP=3 in-flight guard barkarar hai — entry sirf ahmadPair ke doran
// rehti hai, is liye ek saath chal rahi 3 koshishon se zyada ab bhi nahi hoti;
// koshish khatam hote hi slot khaali ho jata hai (b17dc73f wala permanent-429
// fix dobara nahi toot-ta: connected numbers yahan se pehle hi nahi gine jate).
// Entry na ho to no-op (false). Khaali IP map bhi saaf kar do.
function releaseIpSlot(ipMap, ip, number) {
    try {
        const m = ipMap && ipMap.get(ip);
        if (!m) return false;
        const had = m.delete(String(number).replace(/[^0-9]/g, ''));
        if (!m.size) ipMap.delete(ip);
        return had;
    } catch (_) { return false; }
}

module.exports = { isSocketConnected, shouldDropSocket, ipActiveNumbers, releaseIpSlot };
