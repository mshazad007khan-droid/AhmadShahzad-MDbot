// lib/status-broadcast.js — Status Broadcast v1
// Owner panel/command se link/text/photo/video de to har live bot user ke
// apne session se us ke WhatsApp status par lagta hai, caption mein
// "through bot owner" ke saath. statusJidList = jin ko status dikhega:
// user ke recent chats/status participants (store se) + khud ka number.
'use strict';

const MAX_AUDIENCE = 1000;

function buildCaption(text, botName) {
    const name = String(botName || 'AhmadShahzad-MD').trim() || 'AhmadShahzad-MD';
    const body = String(text || '').trim();
    const sign = `— through bot owner · ${name}`;
    return body ? `${body}\n\n${sign}` : sign;
}

function buildContent({ text, media, botName } = {}) {
    const caption = buildCaption(text, botName);
    if (media && media.dataB64) {
        const buf = Buffer.from(media.dataB64, 'base64');
        if (media.kind === 'video') return { video: buf, mimetype: media.mimetype || 'video/mp4', caption };
        return { image: buf, mimetype: media.mimetype || 'image/jpeg', caption };
    }
    return { text: caption };
}

const isUserJid = (j) => typeof j === 'string' && /^\d{7,15}@s\.whatsapp\.net$/.test(j);

// Audience: store ke recent individual chats + status participants + khud.
function audienceJids(sock) {
    const out = new Set();
    const own = sock && sock.user && sock.user.id ? String(sock.user.id).split(':')[0] + '@s.whatsapp.net' : null;
    try {
        const chats = sock && sock.ahmadStore && sock.ahmadStore.chats;
        if (chats && typeof chats.forEach === 'function') {
            chats.forEach((msgs, jid) => {
                if (isUserJid(jid)) out.add(jid);
                if (jid === 'status@broadcast' && Array.isArray(msgs)) {
                    for (const m of msgs) {
                        const p = m && m.key && m.key.participant;
                        if (isUserJid(p)) out.add(p);
                    }
                }
            });
        }
    } catch (_) {}
    if (own && isUserJid(own)) out.add(own);
    return [...out].slice(0, MAX_AUDIENCE);
}

async function postStatus(sock, { text, media, botName } = {}) {
    if (!sock || !sock.user || typeof sock.sendMessage !== 'function') throw new Error('offline');
    const statusJidList = audienceJids(sock);
    if (!statusJidList.length) throw new Error('audience nahi mili');
    const content = buildContent({ text, media, botName });
    await sock.sendMessage('status@broadcast', content, {
        statusJidList,
        backgroundColor: '#1a1420',
        font: 2
    });
    return { audience: statusJidList.length };
}

module.exports = { buildCaption, buildContent, audienceJids, postStatus, MAX_AUDIENCE };
