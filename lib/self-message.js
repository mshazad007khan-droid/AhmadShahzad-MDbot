// Inactive Fix v4: apna message LID form mein aaye to Baileys kabhi
// fromMe=false de deta hai (participant = apni LID, alt = apna number, ya
// conn.user.lid ghayab aur pehchan sirf creds.me.lid mein hoti hai). Aisa
// message handler mein dusre ka message ban kar private-mode/append guard
// mein chup chaap gir jata tha — panel online, .ping ka jawab nahi.
// Ye helper har pehchan (PN + LID, conn.user + creds.me + session number,
// seekha hua alias map) mila kar batata hai ke message apna hai ya nahi.
function normJid(v) {
    if (!v) return '';
    return String(v).trim().toLowerCase().replace(/:\d+(?=@)/, '');
}

function ownIdentities(conn, sessionNumber) {
    const me = (conn && conn.authState && conn.authState.creds && conn.authState.creds.me) || {};
    const user = (conn && conn.user) || {};
    const ids = [user.id, user.lid, me.id, me.lid, me.jid];
    if (sessionNumber) ids.push(String(sessionNumber).replace(/\D/g, '') + '@s.whatsapp.net');
    return [...new Set(ids.map(normJid).filter(Boolean))];
}

function senderCandidates(key) {
    if (!key) return [];
    return [key.participant, key.participantAlt, key.participantPn, key.participantLid,
        key.remoteJidAlt, key.senderPn, key.senderLid]
        .map(normJid).filter(Boolean);
}

function isOwnMessage(mek, conn, sessionNumber, altJidFor) {
    const key = mek && mek.key;
    if (!key) return false;
    if (key.fromMe) return true;
    const own = new Set(ownIdentities(conn, sessionNumber));
    if (!own.size) return false;
    const candidates = senderCandidates(key);
    // Self-chat: chat hi apni pehchan hai (apne number/LID ko bheja message).
    const remote = normJid(key.remoteJid);
    if (remote && own.has(remote)) return true;
    for (const c of candidates) {
        if (own.has(c)) return true;
        if (typeof altJidFor === 'function') {
            try { const alt = normJid(altJidFor(c)); if (alt && own.has(alt)) return true; } catch (_) {}
        }
    }
    if (typeof altJidFor === 'function') {
        for (const id of own) {
            try { const alt = normJid(altJidFor(id)); if (alt && candidates.includes(alt)) return true; } catch (_) {}
        }
    }
    return false;
}

// Redeploy/reconnect ke dauran bheji command backlog ('append') mein aati hai
// aur purani stale hadd (120s) mein gir jati thi. Prefix command ko 10 minute
// tak jawab milega; aam message ki purani hadd waisi hi rahegi taake purana
// backlog dobara na chale.
function maxAgeSec(isPrefixCommand, envValue) {
    const base = Math.max(30, Number(envValue || 120) || 120);
    return isPrefixCommand ? Math.max(600, base) : base;
}

module.exports = { normJid, ownIdentities, senderCandidates, isOwnMessage, maxAgeSec };
