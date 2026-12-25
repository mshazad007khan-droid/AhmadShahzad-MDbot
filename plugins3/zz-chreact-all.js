// plugins/zz-chreact-all.js — React v2 (panel emoji queue + multi-emoji distribution)
//  .chreact <post link> <emoji emoji emoji ...>
//        -> jitne bot users connected hain, SAB se us post par react;
//           diye gaye SAARE emoji users mein baant diye jate hain (koi cap nahi)
//  .chstatreact <channel link> <emojis...>
//        -> abhi sab se nayi post par react + us channel ki HAR NAYI post par
//           apne aap sab bot users react karte rahenge, saare emoji cycle mein
//  .chstatreact off <channel link>   .chstatreact list
//
//  PROTOCOL: WhatsApp ek account ko ek post par SIRF EK reaction deta hai —
//  doosra emoji pehle ko replace kar deta hai. Is liye har user ek emoji
//  react karta hai, lekin diye gaye saare emoji saare users mein baant kar
//  aate hain: 19 emoji + 20 user = 20 reactions, 19 types (pehla 2 dafa).
//  Emoji users se zyada hon to baqi agle posts par rotation se aate hain.
const { cmd } = require('../ahmadcore');
const reactor = require('../lib/reactor');
const chauto = require('../lib/chauto');

// SAARE emoji, order + duplicates ke saath (pehle sirf 4 emoji save hote
// the chahe jitne do — yehi ek bari wajah thi ke baqi emoji aate hi nahi the)
const getEmojis = (text) => chauto.parseEmojis(text || '');
const { isSessionUser } = require('../lib/premium-check');
// v11: owner ya koi bhi paired bot user (LID/alt number bhi) — pehle kuch users ko "sirf bot owner" aata tha
const isOwner = (ctx) => Boolean(ctx.isCreator || ctx.isOwner || ctx.isMe || isSessionUser(ctx));

// Honest summary: asal counts, per-emoji kitne aaye, jo type nahi aaya wo bhi
function summary(r, emojis) {
    const per = Object.entries(r.perEmoji || {}).filter(([, n]) => n > 0)
        .map(([e, n]) => `${e}×${n}`).join(' ');
    let s = `👥 Bot users: ${r.total}\n💫 React hue: *${r.ok}* (${r.shownTypes}/${r.totalTypes} emoji types)\n${per ? '🎨 ' + per + '\n' : ''}`;
    if (r.notShown && r.notShown.length) {
        s += `⏭️ Is post par nahi aa sake: ${r.notShown.join(' ')} — WhatsApp ek user ko ek post par 1 hi reaction deta hai, ye agle posts par rotation se aayenge.\n`;
    }
    if (r.fail) {
        s += `⚠️ Fail: ${r.fail} ${JSON.stringify(r.errors || {})}`;
        if (r.errors && r.errors['403']) s += ' — kuch sessions channel follow nahi karte, unka react WhatsApp rokta hai (bot zabardasti follow nahi karwata, un numbers se channel follow karwao)';
        if (r.errors && (r.errors['406'] || r.errors['400'])) s += ' — kuch emoji is channel mein allowed nahi (admin ne reactions limited rakhe hain)';
        s += '\n';
    }
    return s.trimEnd();
}

cmd({
    pattern: 'chreact',
    alias: ['creact', 'reactch', 'channelreact'],
    desc: 'Channel post par SAB bot users se react (jitne emoji do, sab baant kar)',
    category: 'general',
    react: '💫',
    use: '.chreact <post link> <emoji emoji emoji ...>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply } = ctx;
    if (!isOwner(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const link = args[0];
    if (!link || !/whatsapp\.com\/channel\//.test(link) || args.length < 2) {
        return reply('💫 *CHREACT*\n\n`.chreact <post link> <emoji>`\n`.chreact <post link> ❤️ 🔥 😍 👍 😂 😮 🥰 🎉`  (jitne marzi emoji)\n\nMisal:\n.chreact https://whatsapp.com/channel/0029Vb.../1673 ❤️ 🔥\n\n✅ Jitne bot users connected hain sab react karenge, saare emoji un mein baant kar aayenge.');
    }
    const emojis = getEmojis(args.slice(1).join(' '));
    if (!emojis.length) return reply('❌ Emoji likho!\nMisal: .chreact <link> ❤️ 🔥');
    try {
        const resolved = await reactor.resolveChannelLink(conn, link);
        if (!resolved.ok) return reply('❌ Channel nahi mila: ' + resolved.error);
        if (!resolved.serverId) return reply('❌ Link mein post number nahi hai (…/1673 wala link do).');
        const total = chauto.liveSockets().length;
        await reply(`💫 *${total}* bot users se *${emojis.length}* emoji baant kar react bhej raha hu: ${emojis.join(' ')}\n_(WhatsApp ek user ko ek post par 1 hi reaction deta hai, is liye emoji users mein baante jate hain)_`);
        await chauto.ensureAll(resolved.channelJid);
        const r = await chauto.massReact(resolved.channelJid, resolved.serverId, emojis);
        return reply(`✅ *REACT DONE*\n${summary(r, emojis)}\n🎯 Post #${resolved.serverId}`);
    } catch (e) { return reply('❌ ' + e.message); }
});

cmd({
    pattern: 'chstatreact',
    alias: ['chautoreact', 'channelautoreact', 'chreactstatus'],
    desc: 'Channel ki har nayi post par sab bot users auto react (on/off/list)',
    category: 'general',
    react: '💫',
    use: '.chstatreact <channel link> <emojis...> | off <link> | list',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply } = ctx;
    if (!isOwner(ctx)) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
    const a0 = String(args[0] || '').toLowerCase();

    if (a0 === 'list') {
        const all = chauto.list();
        const keys = Object.keys(all);
        const panelLine = `\n\n🛠️ Admin-panel channels/groups: *${chauto.reactVersion}* — panel queue ke ${chauto.panelEmojis.length} emoji rotating queue se jate hain (har user 1 react, bache hue agli post par).`;
        if (!keys.length) return reply('📭 Koi channel auto-react par nahi.\n`.chstatreact <channel link> ❤️ 🔥` se lagao.' + panelLine);
        const lines = [];
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const panel = await chauto.isPanelChannel(k).catch(() => false);
            lines.push(panel
                ? `${i + 1}. ${all[k].link || k}\n   🛠️ Admin-panel channel — ${chauto.reactVersion} queue (${chauto.panelEmojis.length} emoji, agli post offset ${chauto.panelQueue.offsetFor(k)})`
                : `${i + 1}. ${all[k].link || k}\n   ${(all[k].emojis || []).length} emoji: ${(all[k].emojis || []).join(' ')}`);
        }
        return reply('*💫 AUTO-REACT CHANNELS*\n\n' + lines.join('\n\n') + `\n\n👥 Live bot users: ${chauto.liveSockets().length}` + panelLine);
    }

    const off = ['off', 'stop', 'remove', 'delete'].includes(a0);
    const link = (off ? args[1] : args[0]) || '';
    if (!/whatsapp\.com\/channel\//.test(link)) {
        return reply(`💫 *CHSTATREACT (auto)* — ${chauto.reactVersion}\n🛠️ Admin-panel channels/groups par panel queue ke ${chauto.panelEmojis.length} emoji rotating queue se khud jate hain.\n\n\`.chstatreact <channel link> ❤️ 🔥 😍 😂 ...\`  → abhi sab se nayi post + har nayi post par sab bot users khud react, saare emoji baant kar\n\`.chstatreact off <channel link>\`  → band\n\`.chstatreact list\`  → list\n\nJitne marzi emoji do — sab save hote hain. WhatsApp ek user ko ek post par 1 hi reaction deta hai, is liye emoji users mein cycle hote hain (19 emoji + 20 user = 20 reactions, pehla emoji 2 dafa).`);
    }
    try {
        const resolved = await reactor.resolveChannelLink(conn, link);
        if (!resolved.ok) return reply('❌ Channel nahi mila: ' + resolved.error);
        if (off) return reply(chauto.remove(resolved.channelJid) ? '🛑 Is channel ka auto-react band.' : 'ℹ️ Ye channel list mein tha hi nahi.');

        const emojis = getEmojis(args.slice(1).join(' '));
        if (!emojis.length) return reply('❌ Emoji likho!\nMisal: .chstatreact <link> ❤️ 🔥 😍 😂');
        if (!chauto.set(resolved.channelJid, emojis, conn.user && conn.user.id, link)) return reply('❌ Save nahi hua — dobara try karo.');
        const isPanel = await chauto.isPanelChannel(resolved.channelJid).catch(() => false);
        const effEmojis = isPanel ? chauto.panelEmojis : emojis;
        const [sub, follow] = await Promise.all([
            chauto.ensureAll(resolved.channelJid),
            chauto.verifyFollow(resolved.channelJid),
        ]);
        await reply(`✅ *AUTO-REACT ON* (${chauto.reactVersion})\n📡 ${link}\n${isPanel ? `🛠️ Ye admin-panel channel hai — panel queue ke ${effEmojis.length} emoji rotating queue se jayenge: ${effEmojis.join(' ')}` : `💫 ${emojis.length} emoji save: ${emojis.join(' ')}`}\n👥 Live bot users: *${sub.total}* | Subscribed: *${sub.ok}/${sub.total}*${sub.fail ? ` ⚠️ fail ${sub.fail} ${JSON.stringify(sub.errors || {})}` : ''}\n📌 Channel follow karte hain: *${follow.following}/${follow.total}*${follow.notFollowing ? ` — ${follow.notFollowing} follow nahi karte, unka react WhatsApp rok sakta hai (un numbers se channel follow karwao, bot zabardasti follow nahi karwata)` : ''}${follow.unknown ? ` (${follow.unknown} ka follow status maloom nahi hua)` : ''}\n\nAb sab se nayi post par abhi, aur har nayi post par khud react hoga — saare emoji users mein baant kar.`);
        // Immediate: link wali post, warna channel ki sab se nayi post
        const r = await chauto.reactNow(conn, resolved.channelJid, effEmojis, resolved.serverId);
        if (r.latestMissing) {
            return reply('ℹ️ Auto-react ON hai, lekin channel ki sab se nayi post abhi nahi mili — agli nayi post par sab react karenge. Post link (…/1673) ke saath command dobara do to usi post par abhi ho jayega.');
        }
        return reply(`💫 Post #${r.serverId} par abhi react:\n${summary(r, effEmojis)}`);
    } catch (e) { return reply('❌ ' + e.message); }
});
