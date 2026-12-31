// lib/group-status.js — Group Status v2
// WhatsApp Group Status: group ke andar 24h status, sirf group members
// ko dikhta hai. Baileys rc14 mein groupStatus:true option nahi hai, is
// liye wahi wire mechanism manually:
//   groupStatusMessageV2 { message: inner } + messageContextInfo
//   messageSecret (outer aur inner DONO mein wahi 32 bytes — bina is ke
//   phone status ko kholta hi nahi tha, v1/v2 ki asal wajah) +
//   relayMessage meta is_group_status="true" origin="group_status".
// Inner content generateWAMessageContent se banta hai (text background/
// font, media upload, caption — official shape), na mile to manual
// prepareWAMessageMedia fallback. Koi fork nahi.
'use strict';
const crypto = require('crypto');

async function innerMessage(sock, content, deps) {
    deps = deps || {};
    const B = deps.baileys || (() => { try { return require('@whiskeysockets/baileys'); } catch (_) { return null; } })();
    // Waveform Line: group status par voice/music bhi ek lambi flat line.
    let sendContent = content;
    if (content && content.audio) {
        let flat = null;
        try { flat = require('./chforward').flatWaveform(); } catch (_) {}
        if (flat) sendContent = { ...content, waveform: flat };
    }
    let inner = null;
    if (B && typeof B.generateWAMessageContent === 'function') {
        inner = await B.generateWAMessageContent(sendContent, {
            upload: sock && sock.waUploadToServer,
            backgroundColor: '#1a1420',
            font: 2
        });
    } else if (content && typeof content.text === 'string') {
        inner = {
            extendedTextMessage: {
                text: content.text,
                backgroundArgb: 0xff1a1420,
                font: 2,
                contextInfo: { isGroupStatus: true }
            }
        };
    } else {
        if (!B || typeof B.prepareWAMessageMedia !== 'function') throw new Error('media prepare nahi mila');
        const prepared = await B.prepareWAMessageMedia(sendContent, { upload: sock.waUploadToServer });
        inner = {};
        for (const k of ['imageMessage', 'videoMessage', 'audioMessage']) {
            if (prepared && prepared[k]) inner[k] = prepared[k];
        }
    }
    if (!inner || !Object.keys(inner).length) throw new Error('media tayyar nahi hui');
    // Inner node par isGroupStatus context (phone isi se status pehchanta hai)
    for (const k of ['extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage']) {
        if (inner[k] && typeof inner[k] === 'object') {
            inner[k] = { ...inner[k], contextInfo: { ...(inner[k].contextInfo || {}), isGroupStatus: true } };
            if (k === 'audioMessage' && sendContent.waveform) inner[k].waveform = sendContent.waveform;
        }
    }
    return inner;
}

async function sendGroupStatus(sock, jid, content, deps) {
    deps = deps || {};
    if (!sock || typeof sock.relayMessage !== 'function') throw new Error('offline');
    if (!String(jid || '').endsWith('@g.us')) throw new Error('group nahi hai');
    let B = deps.baileys;
    if (!B) { try { B = require('@whiskeysockets/baileys'); } catch (_) { B = null; } }
    const inner = await innerMessage(sock, content, { ...deps, baileys: B });
    const messageSecret = crypto.randomBytes(32);
    const wrapped = {
        messageContextInfo: { messageSecret },
        groupStatusMessageV2: {
            message: { ...inner, messageContextInfo: { messageSecret } }
        }
    };
    let message = wrapped;
    let messageId;
    if (B && typeof B.generateWAMessageFromContent === 'function') {
        const credsMe = sock.authState && sock.authState.creds && sock.authState.creds.me;
        const full = B.generateWAMessageFromContent(jid, wrapped, { userJid: (credsMe && credsMe.id) || (sock.user && sock.user.id) });
        message = full.message;
        // generateWAMessageFromContent apna messageSecret laga de to outer/
        // inner ka secret ek hi rakho (alag hon to status khulta nahi).
        try {
            const outerSecret = (message.messageContextInfo && message.messageContextInfo.messageSecret) || messageSecret;
            message = {
                ...message,
                messageContextInfo: { ...(message.messageContextInfo || {}), messageSecret: outerSecret },
                groupStatusMessageV2: {
                    ...(message.groupStatusMessageV2 || {}),
                    message: {
                        ...((message.groupStatusMessageV2 && message.groupStatusMessageV2.message) || inner),
                        messageContextInfo: { messageSecret: outerSecret }
                    }
                }
            };
        } catch (_) {}
        messageId = full.key && full.key.id;
    }
    const isMedia = !!(inner.imageMessage || inner.videoMessage || inner.audioMessage);
    await sock.relayMessage(jid, message, {
        messageId,
        additionalAttributes: { type: isMedia ? 'media' : 'text' },
        additionalNodes: [{ tag: 'meta', attrs: { is_group_status: 'true', origin: 'group_status' } }]
    });
    return { groupStatus: true, messageId: messageId || null };
}

module.exports = { sendGroupStatus, innerMessage };
