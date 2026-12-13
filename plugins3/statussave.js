const { cmd } = require('../ahmadcore');
const { downloadContentFromMessage, downloadMediaMessage } = require('@whiskeysockets/baileys');
const settings = require('../lib/botsettings');
const config = require('../config');
const { unwrap, findCtx } = require('./vv');
const saver = require('../lib/statussaver');

// ═══════════════════════════════════════════════════════════════════════
//  v7  STATUS SAVE
//  1) Kisi bhi status par REPLY karke likho:  save   ya   send   ya   sendme   (bina dot ke bhi chalta hai)
//     ya  .save / .sv / .sendme  -> status (photo / video / audio / text) aap ke apne inbox mein aa jata hai.
//     Ye tareeqa bot ke online hone se pehle ke status par bhi chalta hai — reply ke saath media ki
//     chabi khud WhatsApp bhejta hai.
//  2) .statussave on/off  -> status par react/like karne par auto-save (extras-hooks) — purana tareeqa.
// ═══════════════════════════════════════════════════════════════════════

const WORDS = new Set(['save', 'send', 'sendme', 'sv', 'snd']);
const MEDIA_RE = /^(image|video|audio|sticker|document)Message$/;
const ownerJid = (conn) => settings.ownerJid(conn);

async function streamToBuffer(src, kind) {
    const stream = await downloadContentFromMessage(src, kind);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

async function getBuffer(conn, type, media, fullMsg) {
    const kind = type.replace('Message', '');
    const errs = [];
    try { const b = await streamToBuffer(media, kind); if (b.length) return b; } catch (e) { errs.push(e.message); }
    if (fullMsg) {
        try {
            const b = await downloadMediaMessage(fullMsg, 'buffer', {}, { reuploadRequest: conn.updateMediaMessage, logger: console });
            if (b && b.length) return b;
        } catch (e) { errs.push(e.message); }
    }
    throw new Error('Media download nahi hui (' + errs.filter(Boolean).join(' | ') + ')');
}

async function saveQuoted(conn, mek, m, { isCreator, reply }, quiet) {
    if (!isCreator) { if (!quiet) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*'); return; }
    const ctxInfo = findCtx(mek.message);
    if (!ctxInfo.quotedMessage && !ctxInfo.stanzaId) {
        if (quiet) return;
        return reply('*💾 KISI STATUS (YA MEDIA) PAR REPLY KARO*\n\nPhir likho: `save` ya `send` ya `.save`\nStatus aap ke apne inbox mein aa jayega.');
    }
    const owner = ownerJid(conn);
    const me = settings.keyOf(conn);

    // quoted content: reply ke saath aaya, warna bot ke status-cache se
    let qmsg = ctxInfo.quotedMessage ? unwrap(ctxInfo.quotedMessage).msg : null;
    let fullMsg = null;
    const cachedStatus = ctxInfo.stanzaId && global.__allStatuses && global.__allStatuses.get(me + '|' + ctxInfo.stanzaId);
    if (cachedStatus && cachedStatus.message) {
        fullMsg = { key: cachedStatus.key, message: cachedStatus.message, messageTimestamp: cachedStatus.messageTimestamp, pushName: cachedStatus.pushName };
        if (!qmsg || !Object.keys(qmsg).some(k => MEDIA_RE.test(k) || k === 'extendedTextMessage' || k === 'conversation')) qmsg = unwrap(cachedStatus.message).msg;
    }
    if (!qmsg) { if (quiet) return; return reply('❌ Is message ka content nahi mila.'); }

    const type = Object.keys(qmsg).find(k => MEDIA_RE.test(k));
    const who = String(ctxInfo.participant || (cachedStatus && cachedStatus.key && cachedStatus.key.participant) || '').split('@')[0].split(':')[0];
    // v31: chhoti smart card (kis ka status, kya hai, size/duration, kab laga, caption)
    const statusObj = fullMsg || { key: { remoteJid: 'status@broadcast', id: ctxInfo.stanzaId, participant: ctxInfo.participant }, message: ctxInfo.quotedMessage || (cachedStatus && cachedStatus.message), messageTimestamp: 0 };
    const head = saver.card({ status: statusObj, who, name: cachedStatus && cachedStatus.pushName, via: 'cmd' });
    const foot = '';

    conn.sendMessage(mek.key.remoteJid, { react: { text: '💾', key: mek.key } }).catch(() => {});
    try {
        if (type) {
            const media = qmsg[type];
            const fallbackMsg = fullMsg || (ctxInfo.stanzaId ? { key: { remoteJid: ctxInfo.remoteJid || mek.key.remoteJid, id: ctxInfo.stanzaId, participant: ctxInfo.participant, fromMe: false }, message: { [type]: media } } : null);
            const buffer = await getBuffer(conn, type, media, fallbackMsg);
            const cap = head;   // asli caption card ke andar hai
            if (type === 'imageMessage') await conn.sendMessage(owner, { image: buffer, caption: cap });
            else if (type === 'videoMessage') await conn.sendMessage(owner, { video: buffer, caption: cap, mimetype: media.mimetype || 'video/mp4' });
            else if (type === 'audioMessage') { await conn.sendMessage(owner, { text: head }); await conn.sendMessage(owner, { audio: buffer, mimetype: media.mimetype || 'audio/mp4', ptt: Boolean(media.ptt) }); }
            else if (type === 'stickerMessage') await conn.sendMessage(owner, { sticker: buffer });
            else await conn.sendMessage(owner, { document: buffer, mimetype: media.mimetype || 'application/octet-stream', fileName: media.fileName || 'file', caption: head });
        } else {
            const t = qmsg.conversation || (qmsg.extendedTextMessage && qmsg.extendedTextMessage.text) || '';
            if (!t) { if (quiet) return; return reply('❌ Ye message save nahi ho sakta (na media na text).'); }
            await conn.sendMessage(owner, { text: `${head}\n\n📝 ${t}` });
        }
        conn.sendMessage(mek.key.remoteJid, { react: { text: '✅', key: mek.key } }).catch(() => {});
    } catch (e) {
        console.log('[STATUSSAVE] failed:', e.message);
        conn.sendMessage(mek.key.remoteJid, { react: { text: '❌', key: mek.key } }).catch(() => {});
        try { await conn.sendMessage(owner, { text: '*❌ STATUS SAVE NAHI HUA*\n_' + e.message + '_\n\nStatus 24 ghante se purana to nahi?' }); } catch (_) {}
    }
}

// .save .sv .sendme ... (dot ke saath)
cmd({
    pattern: 'save',
    alias: ['sv', 'sendme', 'send', 'snd', 'savestatus', 'ssave'],
    desc: 'Status/media par reply karo -> aap ke inbox mein save (Owner)',
    category: 'owner',
    use: 'status par reply: save | send | .save',
    filename: __filename
}, (conn, mek, m, ctx) => saveQuoted(conn, mek, m, ctx, false));

// bina dot ke: sirf owner ka reply, sirf yehi lafz -> chup chap (koi aur message nahi chheda jata)
cmd({
    on: 'body',
    allowUnprefixedInGroups: true,
    dontAddCommandList: true,
    filename: __filename
}, async (conn, mek, m, ctx) => {
    try {
        if (ctx.isCmd || !ctx.isCreator) return;
        const w = String(ctx.body || '').trim().toLowerCase();
        if (!WORDS.has(w)) return;
        await saveQuoted(conn, mek, m, ctx, true);
    } catch (e) { console.log('[STATUSSAVE-hook]', e.message); }
});

// .statussave on/off  (react / like / emoji-reply karne par auto save)
cmd({
    pattern: 'statussave',
    alias: ['autostatussave', 'ss-save', 'statusreactsave'],
    desc: 'Status like/react/emoji-reply par status apne inbox mein auto-save (on/off)',
    category: 'owner',
    react: '💾',
    use: '.statussave on | off',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply } = ctx;
    if (!(ctx.isCreator || ctx.isOwner)) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*');
    const a = String(args[0] || '').toLowerCase();
    const how = '❤️ Status *like / react* karo\n💬 ya *emoji se reply* karo\n✍️ ya status par reply karke `save` likho\n➜ wo status aap ke *apne inbox* mein aa jayega';
    if (['on', 'enable', 'true'].includes(a)) return settings.set(conn, 'statussave', true)
        ? reply(`╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄 • 🟢 𝐎𝐍 〕─╮\n┃ ${how.split('\n').join('\n┃ ')}\n┃\n┃ 👥 Koi aap ke status par react kare to bhi\n┃    wo aap ke inbox mein save hoga\n╰────────────────────╯`)
        : reply('❌ Save nahi hua.');
    if (['off', 'disable', 'false'].includes(a)) return settings.set(conn, 'statussave', false)
        ? reply('╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄 • 🔴 𝐎𝐅𝐅 〕─╮\n┃ Auto-save band ho gaya\n┃ (manual `save` reply ab bhi chalega)\n╰────────────────────╯')
        : reply('❌ Save nahi hua.');
    const on = settings.get(conn, 'statussave', true) !== false;
    return reply(`╭─〔 💾 𝐒𝐓𝐀𝐓𝐔𝐒 𝐒𝐀𝐕𝐄 • ${on ? '🟢 𝐎𝐍' : '🔴 𝐎𝐅𝐅'} 〕─╮\n┃ ${how.split('\n').join('\n┃ ')}\n┃\n┃ \`.statussave on\`  /  \`.statussave off\`\n╰────────────────────╯`);
});
