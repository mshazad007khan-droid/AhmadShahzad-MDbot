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

module.exports = { isSocketConnected, shouldDropSocket };
