const { cmd } = require('../ahmadcore');
const config = require('../config');

// Premium removed — gate always passes
const {
    requirePremium,
    isOwner,
    isPremiumUser,
    cleanNumber
} = require('../lib/premium-check');

// ===========================================================
// 1. CHANNELSTATUS — Channel pe text/image status
// ===========================================================
cmd({
    pattern: 'channelstatus',
    alias: ['chstatus', 'chstat', 'statusupdate'],
    desc: 'Channel pe status post karo (text / photo / video)',
    category: 'tools',
    react: '📢',
    use: '.channelstatus <channel_jid> <text>  (ya photo/video par reply karke)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const parts = (ctx.q || '').split(' ');
    const channelJid = parts.shift();
    const text = parts.join(' ');

    // DIRECT message ke sath bheja gaya media (caption mein hi command) AUR reply kiya hua
    // (quoted) media — dono check karo. Pehle sirf direct wala check hota tha, isliye
    // "photo par reply karke .channelstatus <jid>" kaam nahi karta tha.
    const quotedMsg = mek.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imgMsg = mek.message?.imageMessage || quotedMsg?.imageMessage;
    const vidMsg = mek.message?.videoMessage || quotedMsg?.videoMessage;

    if (!channelJid || (!text && !imgMsg && !vidMsg)) {
        return ctx.reply(
            '📢 *Channel Status Post*\n\n' +
            'Use: `.channelstatus <channel_jid> <text>`\n' +
            'Ya: Photo/Video par reply karke `.channelstatus <channel_jid> [caption]`\n\n' +
            'Example:\n' +
            '`.channelstatus 0029Vb...@newsletter New update!`\n\n' +
            '💡 Channel ka JID chahiye? `.jid` command use karo.'
        );
    }

    try {
        const jid = channelJid.endsWith('@newsletter') ? channelJid : `${channelJid}@newsletter`;

        if (imgMsg) {
            const filePath = await conn.downloadAndSaveMediaMessage({ msg: imgMsg, mtype: 'imageMessage' }, `./tmp/chstat_${Date.now()}`);
            try { await conn.sendMessage(jid, { image: { url: filePath }, caption: text || '📢 Channel Update' }); }
            finally { try { require('fs').unlinkSync(filePath); } catch (_) {} } // R-4: tmp file finally mein saaf (send throw kare to bhi)
        } else if (vidMsg) {
            const filePath = await conn.downloadAndSaveMediaMessage({ msg: vidMsg, mtype: 'videoMessage' }, `./tmp/chstat_${Date.now()}`);
            try { await conn.sendMessage(jid, { video: { url: filePath }, caption: text || '📢 Channel Update' }); }
            finally { try { require('fs').unlinkSync(filePath); } catch (_) {} } // R-4: tmp file finally mein saaf (send throw kare to bhi)
        } else {
            await conn.sendMessage(jid, { text });
        }

        return ctx.reply(`✅ Channel pe status post ho gaya!\n\n📌 ${jid}\n💬 ${text || '(media)'}`);
    } catch (e) {
        return ctx.reply('❌ Channel status post fail: ' + e.message + '\n\n💡 Check karo ke bot us channel ka ADMIN/OWNER hai.');
    }
});

// ===========================================================
// 2. CHSTATIMG — Image status
// ===========================================================
cmd({
    pattern: 'chstatimg',
    alias: ['chstatusimg', 'chstatpic'],
    desc: 'Premium/Owner: Channel pe image status post karo',
    category: 'tools',
    react: '🖼️',
    use: '.chstatimg <channel_jid> (image reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const quoted = mek.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imgMsg = mek.message?.imageMessage || quoted?.imageMessage;
    if (!imgMsg) return ctx.reply('❌ Image pe reply karo.\n💡 Channel ka JID chahiye? `.jid` use karo.');

    const channelJid = (ctx.args[0] || '').trim();
    if (!channelJid) return ctx.reply('❌ Channel JID do.\nExample: `.chstatimg 0029Vb...@newsletter`');

    try {
        const jid = channelJid.endsWith('@newsletter') ? channelJid : `${channelJid}@newsletter`;
        const caption = (ctx.args.slice(1).join(' ') || '📢 Channel Update').trim();

        const filePath = await conn.downloadAndSaveMediaMessage(
            { msg: imgMsg, mtype: 'imageMessage' },
            `./tmp/chstatimg_${Date.now()}`
        );
        try { await conn.sendMessage(jid, { image: { url: filePath }, caption }); }
        finally { try { require('fs').unlinkSync(filePath); } catch (_) {} } // R-4: tmp file finally mein saaf (send throw kare to bhi)
        return ctx.reply(`✅ Image status post ho gaya!\n📌 ${jid}`);
    } catch (e) {
        return ctx.reply('❌ ' + e.message);
    }
});

// ===========================================================
// 3. CHSTATVID — Video status
// ===========================================================
cmd({
    pattern: 'chstatvid',
    alias: ['chstatusvideo', 'chstatvideo'],
    desc: 'Premium/Owner: Channel pe video status post karo',
    category: 'tools',
    react: '🎥',
    use: '.chstatvid <channel_jid> (video reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const quoted = mek.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const vidMsg = mek.message?.videoMessage || quoted?.videoMessage;
    if (!vidMsg) return ctx.reply('❌ Video pe reply karo.\n💡 Channel ka JID chahiye? `.jid` use karo.');

    const channelJid = (ctx.args[0] || '').trim();
    if (!channelJid) return ctx.reply('❌ Channel JID do.');

    try {
        const jid = channelJid.endsWith('@newsletter') ? channelJid : `${channelJid}@newsletter`;
        const caption = (ctx.args.slice(1).join(' ') || '📢 Channel Update').trim();

        const filePath = await conn.downloadAndSaveMediaMessage(
            { msg: vidMsg, mtype: 'videoMessage' },
            `./tmp/chstatvid_${Date.now()}`
        );
        try { await conn.sendMessage(jid, { video: { url: filePath }, caption }); }
        finally { try { require('fs').unlinkSync(filePath); } catch (_) {} } // R-4: tmp file finally mein saaf (send throw kare to bhi)
        return ctx.reply(`✅ Video status post ho gaya!\n📌 ${jid}`);
    } catch (e) {
        return ctx.reply('❌ ' + e.message);
    }
});

// ===========================================================
// 4. CHSTATSTICKER — Sticker post
// ===========================================================
cmd({
    pattern: 'chstatsticker',
    alias: ['stickerstatus', 'chstatstk'],
    desc: 'Premium/Owner: Sticker channel pe post karo',
    category: 'tools',
    react: '🎨',
    use: '.chstatsticker <channel_jid> (image reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const quoted = mek.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imgMsg = mek.message?.imageMessage || quoted?.imageMessage;
    if (!imgMsg) return ctx.reply('❌ Image pe reply karo.\n💡 Channel ka JID chahiye? `.jid` use karo.');

    const channelJid = (ctx.args[0] || '').trim();
    if (!channelJid) return ctx.reply('❌ Channel JID do.');

    try {
        const jid = channelJid.endsWith('@newsletter') ? channelJid : `${channelJid}@newsletter`;
        const filePath = await conn.downloadAndSaveMediaMessage(
            { msg: imgMsg, mtype: 'imageMessage' },
            `./tmp/stk_${Date.now()}`
        );
        try {
            const { Sticker, StickerTypes } = require('wa-sticker-formatter');
            const sticker = new Sticker(filePath, {
                pack: config.BOT_NAME,
                author: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃',
                type: StickerTypes.FULL,
                quality: 80
            });
            const buffer = await sticker.toBuffer();
            await conn.sendMessage(jid, { sticker: buffer });
        } finally { try { require('fs').unlinkSync(filePath); } catch (_) {} } // R-4: tmp file finally mein saaf (send throw kare to bhi)
        return ctx.reply(`✅ Sticker post!\n📌 ${jid}`);
    } catch (e) {
        return ctx.reply('❌ ' + e.message);
    }
});

// ===========================================================
// 5. CHSTATREMIND — Expiry reminder
// ===========================================================
cmd({
    pattern: 'chstatremind',
    alias: ['statusremind'],
    desc: 'Premium/Owner: Status expiry reminder set karo',
    category: 'tools',
    react: '⏰',
    use: '.chstatremind <channel_jid> <hours>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const args = ctx.args || [];
    const channelJid = args[0];
    const hours = parseFloat(args[1]) || 24;

    if (!channelJid) return ctx.reply('Use: `.chstatremind <channel_jid> <hours>`');
    if (hours > 48) return ctx.reply('❌ Max 48 hours.');

    const ms = hours * 3600 * 1000;
    const sender = cleanNumber(ctx.senderNumber);

    await ctx.reply(`⏰ Reminder set!\n📌 ${channelJid}\n⏱️ ${hours} hours baad yaad dilaunga.`);

    setTimeout(async () => {
        try {
            await conn.sendMessage(sender + '@s.whatsapp.net', {
                text: `⏰ *Status Expiry Reminder*\n\n📌 ${channelJid}\nStatus ${hours}hr me expire ho gaya hai.\nNaya status post karo!`
            });
        } catch (e) {
            console.error('remind failed:', e.message);
        }
    }, ms);
});

// ===========================================================
// 6. CHSTATFORWARD — Post ko group me forward
// ===========================================================
cmd({
    pattern: 'chstatforward',
    alias: ['chforward'],
    desc: 'Premium/Owner: Channel post ko group me forward',
    category: 'tools',
    react: '↗️',
    use: '.chforward <group jid / link / here> (post ya gaane par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;
    // chforward: owner / paired user ya GROUP ADMIN chala sakta hai.
    // Pehle sirf session user ki ijazat thi, is liye group admin ko "owner only"
    // aata tha jabke purani (channel-power wali) version mein admin chala sakta tha.
    if (!require('../lib/premium-check').isSessionUser(ctx) && !ctx.isAdmins) return ctx.reply('⛔ Ye command sirf bot se paired user / owner ya group admin chala sakta hai.');
    return require('../lib/chforward').run(conn, mek, ctx, (ctx.args || []).join(' '));
});

// ===========================================================
// 7. CHSTATREACT — Custom emoji reaction
// ===========================================================
cmd({
    pattern: 'chstatreact',
    alias: ['chreactstatus'],
    desc: 'Channel post pe react karo — sirf POST KA LINK do, server-id khud nikal leta hai',
    category: 'tools',
    react: '💫',
    use: '.chstatreact <channel post link> <emoji>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const reactor = require('../lib/reactor');
    const args = ctx.args || [];
    const link = args[0];
    const emoji = reactor.extractEmojis(args.slice(1).join(' '))[0] || '🔥';
    if (!link || !link.includes('whatsapp.com/channel/')) {
        return ctx.reply('💫 Use: `.chstatreact <channel post link> <emoji>`\n\nMisal:\n`.chstatreact https://whatsapp.com/channel/0029Vb.../1673 ❤️`\n\n(Yehi .chreact bhi karta hai — alag se server-id dena ki zaroorat nahi.)');
    }
    try {
        const resolved = await reactor.resolveChannelLink(conn, link);
        if (!resolved.ok || !resolved.serverId) return ctx.reply(`❌ Link se post ID nahi mil saka: ${resolved.error || 'serverId missing'}`);
        const result = await reactor.reactViaBaileys(conn, resolved.channelJid, resolved.serverId, emoji, link);
        if (result.ok) return ctx.reply(`✅ Reaction *${emoji}* bheji gayi!\n📌 ${resolved.channelJid}/${resolved.serverId}`);
        return ctx.reply('❌ ' + result.error);
    } catch (e) { return ctx.reply('❌ ' + e.message); }
});

// ===========================================================
// 8. CHSTATBULK — Bulk status post multiple channels
// ===========================================================
cmd({
    pattern: 'chstatbulk',
    alias: ['bulkstatus'],
    desc: 'Premium/Owner: Ek hi text multiple channels pe',
    category: 'tools',
    react: '📣',
    use: '.chstatbulk <jid1,jid2,jid3> <text>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!(await requirePremium(ctx))) return;

    const parts = (ctx.q || '').split(' ');
    const jids = (parts.shift() || '').split(',').map(j => j.trim()).filter(Boolean);
    const text = parts.join(' ');

    if (!jids.length || !text) return ctx.reply('Use: `.chstatbulk <jid1,jid2> <text>`');

    let success = 0, failed = 0;
    for (const cj of jids) {
        try {
            const jid = cj.endsWith('@newsletter') ? cj : `${cj}@newsletter`;
            await conn.sendMessage(jid, { text });
            success++;
            await new Promise(r => setTimeout(r, 1000));
        } catch { failed++; }
    }

    return ctx.reply(`✅ *Bulk Status*\n\n📤 Success: *${success}*\n❌ Failed: *${failed}*`);
});

// ===========================================================
// 9. CHANNELINFO — Channel info (free — sab users)
// ===========================================================
cmd({
    pattern: 'channelinfo',
    alias: ['chinfo', 'chstatcheck'],
    desc: 'Channel ki info aur status feature check',
    category: 'general',
    react: '📊',
    use: '.channelinfo <channel_jid>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const channelJid = (ctx.args[0] || '').trim();
    if (!channelJid) return ctx.reply('❌ Channel JID do.\nExample: `.channelinfo 0029Vb...@newsletter`');

    try {
        const jid = channelJid.endsWith('@newsletter') ? channelJid : `${channelJid}@newsletter`;

        let metadata = null;
        if (typeof conn.newsletterMetadata === 'function') {
            metadata = await conn.newsletterMetadata('jid', jid).catch(() => null);
        }

        return ctx.reply([
            '📊 *CHANNEL INFO*',
            '',
            `🆔 JID: \`${jid}\``,
            `📛 Name: *${metadata?.name || 'N/A'}*`,
            `👥 Subscribers: *${metadata?.subscribers || 'N/A'}*`,
            `📝 Desc: *${(metadata?.description || 'N/A').slice(0, 100)}*`,
            '',
            '💡 *Channel Status* WhatsApp feature hai jo 24hr temporary updates allow karta hai.',
            `✅ Ye bot usse use karta hai \`${config.PREFIX}channelstatus\` command se.`
        ].join('\n'));
    } catch (e) {
        return ctx.reply('❌ Channel info fail: ' + e.message);
    }
});