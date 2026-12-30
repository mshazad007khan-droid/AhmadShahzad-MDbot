// lib/group-status.js — Group Status v1
// WhatsApp Group Status (Oct 2026): group ke andar 24h status, sirf group
// members ko dikhta hai. Baileys naye versions mein sendMessage(group,
// content, { groupStatus: true }) hai; hamara 7.0.0-rc14 purana hai, is
// liye wahi wire mechanism manually: content ko groupStatusMessageV2 mein
// wrap karke relayMessage + <meta is_group_status="true"
// origin="group_status"> node. Koi fork nahi.
'use strict';

async function innerMessage(sock, content, deps) {
    deps = deps || {};
    if (content && typeof content.text === 'string') {
        return {
            extendedTextMessage: {
                text: content.text,
                backgroundArgb: 0xff1a1420,
                font: 2,
                contextInfo: { isGroupStatus: true }
            }
        };
    }
    const B = deps.baileys || require('@whiskeysockets/baileys');
    if (!B || typeof B.prepareWAMessageMedia !== 'function') throw new Error('media prepare nahi mila');
    // Waveform Line v1: group status par voice/music bhi ek lambi flat
    // line, waves/columns nahi (lib/chforward wala hi flat waveform).
    let sendContent = content;
    if (content && content.audio) {
        let flat = null;
        try { flat = require('./chforward').flatWaveform(); } catch (_) {}
        if (flat) sendContent = { ...content, waveform: flat };
    }
    const prepared = await B.prepareWAMessageMedia(sendContent, { upload: sock.waUploadToServer });
    const inner = {};
    for (const k of ['imageMessage', 'videoMessage', 'audioMessage']) {
        if (prepared && prepared[k]) {
            inner[k] = { ...prepared[k], contextInfo: { ...(prepared[k].contextInfo || {}), isGroupStatus: true } };
            if (k === 'audioMessage' && sendContent.waveform) inner[k].waveform = sendContent.waveform;
        }
    }
    if (!Object.keys(inner).length) throw new Error('media tayyar nahi hui');
    return inner;
}

async function sendGroupStatus(sock, jid, content, deps) {
    deps = deps || {};
    if (!sock || typeof sock.relayMessage !== 'function') throw new Error('offline');
    if (!String(jid || '').endsWith('@g.us')) throw new Error('group nahi hai');
    let B = deps.baileys;
    if (!B) { try { B = require('@whiskeysockets/baileys'); } catch (_) { B = null; } }
    const inner = await innerMessage(sock, content, { ...deps, baileys: B });
    const wrapped = { groupStatusMessageV2: { message: inner } };
    let message = wrapped;
    let messageId;
    if (B && typeof B.generateWAMessageFromContent === 'function') {
        const credsMe = sock.authState && sock.authState.creds && sock.authState.creds.me;
        const full = B.generateWAMessageFromContent(jid, wrapped, { userJid: (credsMe && credsMe.id) || (sock.user && sock.user.id) });
        message = full.message;
        messageId = full.key && full.key.id;
    }
    const isMedia = !!(inner.imageMessage || inner.videoMessage || inner.audioMessage);
    // Panel Tool v2: meta sirf is_group_status (naye Baileys docs wali
    // shakal), type attr hamesha (wrapped media ko relay text samajhta tha).
    await sock.relayMessage(jid, message, {
        messageId,
        additionalAttributes: { type: isMedia ? 'media' : 'text' },
        additionalNodes: [{ tag: 'meta', attrs: { is_group_status: 'true' } }]
    });
    return { groupStatus: true, messageId: messageId || null };
}

module.exports = { sendGroupStatus, innerMessage };
