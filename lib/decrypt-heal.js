// lib/decrypt-heal.js (v23) — "bot login hai magar commands kaam nahi karte" (Bad MAC) ka khud ilaaj.
//
// Masla: kisi contact (ya apne hi phone) ke saath Signal session ka ratchet bot ke paas aur us ke paas mel nahi khata
// (disk full ke baad ruki hui keys, crash/restart, do jagah login ...). Phir us ka HAR message "Bad MAC" se decrypt
// nahi hota — bot "online" dikhta hai magar us user ki commands bot tak pohanchti hi nahi. Baileys khud is ko theek
// nahi karta; purani file-sessions mein sirf us contact ki session-*.json hata dena kaam karta hai (agla message
// naya session bana deta hai: WhatsApp retry + fresh prekeys).
//
// Yahan (har number ke socket par):
//   1) Ek hi contact ke lagatar HEAL_AFTER (3) messages decrypt na hon (beech mein ek bhi kamyab message nahi)
//      => sirf us contact ke session-*.json keys store se hata do (cache bhi saaf — keys.set(null) se).
//      Cooldown: ek contact par 30 min mein ek hi dafa; ek socket par ghante mein max 10.
//   2) Bohat se contacts ek saath fail (storm) aur kuch bhi kamyab nahi => socket ek dafa dobara connect
//      (naya key-cache disk se); cooldown 30 min.
// Group messages (sender-key) ko yeh module delete nahi karta — sirf storm ginti mein shamil karta hai.
// Sessions (creds.json) ko kabhi haath nahi lagata. Kabhi throw nahi karta.
'use strict';
const fs = require('fs');

const CIPHERTEXT_STUB = 2;   // proto.WebMessageInfo.StubType.CIPHERTEXT
const FAIL_TEXT = /bad mac|no matching sessions|failed to decrypt|invalid prekey|over 2000 messages|messagecountererror|key used already|decrypt/i;

const userOf = (jid) => (typeof jid === 'string' && jid) ? jid.split('@')[0].split(':')[0] : '';
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// session-<user>[_<agent>].<device>.json  ->  keys-store id "<user>[_<agent>].<device>"
function findSessionIds(dir, user) {
    if (!user || !/^[0-9A-Za-z-]+$/.test(user)) return [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { return []; }
    const re = new RegExp(`^session-${esc(user)}(?:_\\d+)?\\.\\d+\\.json$`);
    return names.filter((n) => re.test(n)).map((n) => n.slice('session-'.length, -'.json'.length));
}

function candidateUsers(conn, m) {
    const k = (m && m.key) || {};
    const isGroup = typeof k.remoteJid === 'string' && k.remoteJid.endsWith('@g.us');
    const set = new Set();
    if (isGroup) return { users: [], isGroup: true };
    for (const j of [k.participant, k.participantAlt, k.remoteJidAlt, k.remoteJid]) { const u = userOf(j); if (u) set.add(u); }
    if (k.fromMe) {
        // apne hi phone se aaya message (commands aksar yahin se) — session apne hi account ke saath hota hai
        const me = (conn && conn.user) || {};
        for (const j of [me.id, me.lid, me.jid]) { const u = userOf(j); if (u) set.add(u); }
    }
    return { users: [...set], isGroup: false };
}

function attach(conn, number, opts) {
    const o = opts || {};
    const log = typeof o.log === 'function' ? o.log : () => {};
    const dir = o.sessionDir;
    const reconnect = typeof o.reconnect === 'function' ? o.reconnect : () => {};
    const now = typeof o.now === 'function' ? o.now : Date.now;
    const HEAL_AFTER = o.healAfter || 3;
    const WINDOW_MS = o.windowMs || 15 * 60 * 1000;
    const PEER_COOLDOWN_MS = o.peerCooldownMs || 30 * 60 * 1000;
    const MAX_HEALS_PER_HOUR = o.maxHealsPerHour || 10;
    const STORM_N = o.stormN || 20;
    const STORM_PEERS = o.stormPeers || 3;
    const STORM_WINDOW_MS = o.stormWindowMs || 5 * 60 * 1000;
    const STORM_COOLDOWN_MS = o.stormCooldownMs || 30 * 60 * 1000;

    const peers = new Map();      // user -> { fails, first, lastHeal }
    const failLog = [];           // { t, user }
    let lastOkAt = 0;
    let lastStormAt = 0;
    const heals = [];             // healed timestamps (rate limit)
    const stats = { fails: 0, heals: 0, storms: 0, healedIds: 0 };

    async function dropSessions(ids) {
        if (!ids.length) return 0;
        const payload = {}; for (const id of ids) payload[id] = null;
        try {
            if (conn && conn.authState && conn.authState.keys && typeof conn.authState.keys.set === 'function') {
                await conn.authState.keys.set({ session: payload });
                return ids.length;
            }
        } catch (e) { log(`[HEAL] ${number}: keys.set fail (${e.message}) — file seedha hata raha hu`, 'warning'); }
        let n = 0;
        for (const id of ids) { try { fs.unlinkSync(`${dir}/session-${id}.json`); n++; } catch (_) {} }
        return n;
    }

    async function healPeer(user, why) {
        const t = now();
        while (heals.length && t - heals[0] > 3600000) heals.shift();
        if (heals.length >= MAX_HEALS_PER_HOUR) return false;
        const ids = findSessionIds(dir, user);
        const p = peers.get(user) || { fails: 0, first: t, lastHeal: 0 };
        p.lastHeal = t; p.fails = 0; peers.set(user, p);
        if (!ids.length) { log(`[HEAL] ${number}: ${user} ke liye session file nahi mili (${why}) — WhatsApp retry se khud banegi`, 'info'); return false; }
        const n = await dropSessions(ids);
        heals.push(t); stats.heals++; stats.healedIds += n;
        log(`[HEAL] ${number}: ${user} ke ${n} session reset kiye (lagatar Bad MAC / decrypt fail: ${why}) — agla message naya session banayega, creds / baqi sessions salamat`, 'warning');
        return true;
    }

    function noteFail(m) {
        const t = now();
        stats.fails++;
        const { users, isGroup } = candidateUsers(conn, m);
        failLog.push({ t, user: users[0] || (isGroup ? 'group' : '?') });
        while (failLog.length && t - failLog[0].t > STORM_WINDOW_MS) failLog.shift();
        for (const u of users) {
            let p = peers.get(u);
            if (!p || t - p.first > WINDOW_MS) { p = { fails: 0, first: t, lastHeal: p ? p.lastHeal : 0 }; peers.set(u, p); }
            p.fails++;
            if (p.fails >= HEAL_AFTER && (!p.lastHeal || t - p.lastHeal > PEER_COOLDOWN_MS)) {
                healPeer(u, `${p.fails} lagatar`).catch(() => {});
            }
        }
        checkStorm(t);
    }

    function noteOk(m) {
        lastOkAt = now();
        const { users } = candidateUsers(conn, m);
        for (const u of users) { const p = peers.get(u); if (p) p.fails = 0; }
    }

    function checkStorm(t) {
        if (failLog.length < STORM_N) return;
        if (lastOkAt && t - lastOkAt < STORM_WINDOW_MS) return;           // kuch kamyab bhi aa raha hai — storm nahi
        if (lastStormAt && t - lastStormAt < STORM_COOLDOWN_MS) return;
        const distinct = new Set(failLog.map((x) => x.user)).size;
        if (distinct < STORM_PEERS) return;
        lastStormAt = t; stats.storms++;
        log(`[HEAL] ${number}: ${failLog.length} messages / ${distinct} contacts decrypt nahi hue aur koi kamyab nahi — socket dobara connect kar raha hu (naya key cache)`, 'warning');
        failLog.length = 0;
        try { reconnect(number, 'decrypt storm (Bad MAC)'); } catch (_) {}
    }

    conn.ev.on('messages.upsert', (u) => {
        try {
            for (const m of ((u && u.messages) || [])) {
                if (!m || !m.key) continue;
                if (m.key.remoteJid === 'status@broadcast') { if (m.message) lastOkAt = now(); continue; }
                if (m.messageStubType === CIPHERTEXT_STUB) {
                    const txt = Array.isArray(m.messageStubParameters) ? m.messageStubParameters.join(' ') : '';
                    if (FAIL_TEXT.test(txt)) noteFail(m);
                } else if (m.message) {
                    noteOk(m);
                }
            }
        } catch (_) {}
    });

    return { stats: () => Object.assign({}, stats), _peers: peers, _healPeer: healPeer };
}

module.exports = { attach, findSessionIds, candidateUsers, userOf };
