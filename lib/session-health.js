// lib/session-health.js — admin panel ke liye har number ki ASAL halat.
//   online     = WhatsApp khula hai aur ping ka jawab aa raha hai
//   connecting = jud raha hai / dobara connect ho raha hai
//   stuck      = juda hua hai magar messages process nahi ho rahe (watchdog khud reconnect karega)
//   offline    = koi connection nahi
'use strict';

function stateOf({ sock, live, inbound, reconnecting }) {
    if (!sock) return reconnecting ? 'connecting' : 'offline';
    if (!sock.__openedAt) return 'connecting';
    if (inbound && inbound.inactive) return 'stuck';
    return live ? 'online' : 'connecting';
}

const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) : null);

function detailsOf(sock, now = Date.now()) {
    const s = (sock && sock.__stats) || {};
    return {
        lastMessageAgo: ago(s.lastMsgAt, now),
        lastCommandAgo: ago(s.lastCmdAt, now),
        lastCommand: s.lastCmd || null,
        commands: s.commands || 0,
        errors: s.errors || 0,
        lastError: s.lastError || null,
    };
}

function statsOf(sock) {
    if (!sock.__stats) sock.__stats = { lastMsgAt: 0, lastCmdAt: 0, lastCmd: null, commands: 0, errors: 0, lastError: null };
    return sock.__stats;
}

module.exports = { stateOf, detailsOf, statsOf };
