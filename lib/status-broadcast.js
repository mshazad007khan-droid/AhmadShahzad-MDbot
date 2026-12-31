// lib/status-broadcast.js — Status Broadcast v1
// Owner panel/command se link/text/photo/video de to har live bot user ke
// apne session se us ke WhatsApp status par lagta hai, caption mein
// "through bot owner" ke saath. statusJidList = jin ko status dikhega:
// user ke recent chats/status participants (store se) + khud ka number.
'use strict';

// 1000 ki audience par Baileys har device ke liye encrypt karta hai —
// status aksar timeout/drop ho jata tha. Contacts/store pehle, phir
// group participants, kul cap 500.
const MAX_AUDIENCE = 500;
const GROUP_FETCH_TIMEOUT_MS = 12000;
const SEND_TIMEOUT_MS = 45000;
const withTimeout = (promise, ms, label) => Promise.race([
    Promise.resolve(promise),
    new Promise((_, rej) => { const t = setTimeout(() => rej(new Error(label || 'timeout')), ms); if (t.unref) t.unref(); })
]);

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
const pnJid = (v) => {
    const d = String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    return d.length >= 7 && d.length <= 15 ? d + '@s.whatsapp.net' : null;
};

// Audience: store ke recent individual chats + status participants + khud.
function audienceJids(sock) {
    const out = new Set();
    // Panel Tool v2: apna sahi PN (creds.me / phoneNumber), LID se bana
    // ghalat JID nahi.
    const credsMe = sock && sock.authState && sock.authState.creds && sock.authState.creds.me;
    // LID ko PN bana kar fake JID audience mein na dalo (status drop hota tha)
    const ownSrc = (sock && sock.user && sock.user.phoneNumber) ||
        (credsMe && String(credsMe.id || '').endsWith('@s.whatsapp.net') ? credsMe.id : null) ||
        (sock && sock.user && String(sock.user.id || '').endsWith('@s.whatsapp.net') ? sock.user.id : null);
    const own = pnJid(ownSrc);
    try {
        const chats = sock && sock.ahmadStore && sock.ahmadStore.chats;
        if (chats && typeof chats.forEach === 'function') {
            chats.forEach((msgs, jid) => {
                if (isUserJid(jid)) out.add(jid);
                if (String(jid).endsWith('@lid') && Array.isArray(msgs)) {
                    for (const m of msgs) {
                        const alt = m && m.key && (m.key.remoteJidAlt || m.key.participantAlt);
                        if (isUserJid(alt)) { out.add(alt); break; }
                    }
                }
                if (jid === 'status@broadcast' && Array.isArray(msgs)) {
                    for (const m of msgs) {
                        const p = m && m.key && (m.key.participantAlt || m.key.participant);
                        if (isUserJid(p)) out.add(p);
                    }
                }
            });
        }
    } catch (_) {}
    if (own && isUserJid(own)) out.add(own);
    return [...out].slice(0, MAX_AUDIENCE);
}

// Panel Tool v2: redeploy ke baad store khaali hota hai, audience sirf
// apna number reh jata tha — status lagta tha magar contacts ko dikhta
// nahi tha ("status nahi laga"). Ab group participants ke phone numbers
// bhi audience mein hain.
async function audienceJidsFull(sock) {
    const out = new Set(audienceJids(sock));
    try {
        if (sock && typeof sock.groupFetchAllParticipating === 'function') {
            // Bina timeout ke ye hang ho to user status ke saath group/
            // channel status bhi ruk jata tha (sequential tool job).
            const chats = await withTimeout(sock.groupFetchAllParticipating(), GROUP_FETCH_TIMEOUT_MS, 'group list timeout');
            for (const g of Object.values(chats || {})) {
                for (const pt of ((g && g.participants) || [])) {
                    const j = pnJid(pt && (pt.phoneNumber || pt.phone_number)) ||
                        (isUserJid(pt && pt.jid) ? pt.jid : null) ||
                        (isUserJid(pt && pt.id) ? pt.id : null);
                    if (j) out.add(j);
                    if (out.size >= MAX_AUDIENCE) break;
                }
                if (out.size >= MAX_AUDIENCE) break;
            }
        }
    } catch (_) {}
    return [...out].slice(0, MAX_AUDIENCE);
}

async function postStatus(sock, { text, media, botName } = {}) {
    if (!sock || !sock.user || typeof sock.sendMessage !== 'function') throw new Error('offline');
    const statusJidList = await audienceJidsFull(sock);
    if (!statusJidList.length) throw new Error('audience nahi mili');
    const content = buildContent({ text, media, botName });
    const isText = typeof content.text === 'string';
    const sent = await withTimeout(sock.sendMessage('status@broadcast', content, {
        statusJidList,
        broadcast: true,
        // background/font sirf text status ke liye (media par nahi)
        ...(isText ? { backgroundColor: '#1a1420', font: 2 } : {})
    }), SEND_TIMEOUT_MS, 'status send timeout');
    if (!sent || !sent.key) throw new Error('WhatsApp ne status accept nahi kiya');
    return { audience: statusJidList.length, id: sent.key.id || null };
}

module.exports = { buildCaption, buildContent, audienceJids, audienceJidsFull, postStatus, MAX_AUDIENCE };
