// plugins/zzzz-hidden-react.js — Hidden React v1 (owner-only, menu mein NAHI)
//  .fakechreact <channel-post-link> <count> [emoji...]
//        -> SIRF admin-panel channel ki post par count jitne bot users se
//           react. Emoji na do to React v2 queue se agle emoji.
//  .gcreact [count] [emoji...]   (group message par reply karke)
//        -> us message par bot users react (count na do to sab).
//  .gcstatreact on/off/status    (group mein)
//        -> us group ke har naye message par sab bot users queue emoji se
//           auto react. Panel group par pehle se on ho to double nahi.
//
//  HONEST LIMIT: WhatsApp ek account ko ek post/message par SIRF EK react
//  deta hai. Count live users se zyada likho to sab users react karein ge
//  aur reply mein asal count saaf likha hoga — server count fake/spoof
//  nahi hota, jhoota claim nahi.
//  HIDDEN: dontAddCommandList — menu/cmdlist/help/search mein naam nahi
//  aata, desc bhi khaali hai. Sirf paired owner chala sakta hai.
const { cmd } = require('../ahmadcore');
const reactor = require('../lib/reactor');
const chauto = require('../lib/chauto');
const gcauto = require('../lib/gcauto');
// Owner = paired account (main.js ctx flags; premium-check isOwner wala hi rule)
const isOwner = (ctx) => Boolean(ctx && (ctx.isOwner || ctx.isCreator || ctx.isMe));

const VERSION = 'Hidden React v1';
const HIDDEN = { dontAddCommandList: true, desc: '', category: 'owner', filename: __filename };

// args se pehla number = count, baqi emoji. Count na ho to null (sab users).
function parseCountEmojis(args) {
    let count = null;
    const rest = [];
    for (const a of args || []) {
        if (count === null && /^\d+$/.test(String(a))) count = Math.max(1, parseInt(a, 10) || 0);
        else rest.push(a);
    }
    return { count, emojis: chauto.parseEmojis(rest.join(' ')) };
}

// Asal count wali saaf line — count zyada manga ho to sach batao.
function countLine(requested, r) {
    if (requested && requested > r.liveTotal) {
        return `💫 *${r.ok}/${requested}* react ho gaye — live bot users sirf *${r.liveTotal}* hain, ek user ek post par 1 hi react kar sakta hai, is se zyada mumkin nahi.`;
    }
    return `💫 *${r.ok}* react ho gaye${r.fail ? `, ${r.fail} fail` : ''} (live users ${r.liveTotal}).`;
}

cmd({
    pattern: 'fakechreact',
    ...HIDDEN,
}, async (conn, mek, m, ctx) => {
    const { args, reply } = ctx;
    if (!isOwner(ctx)) return reply('⛔ Owner only.');
    const link = args[0] || '';
    if (!/whatsapp\.com\/channel\//.test(link)) {
        return reply(`🙈 *${VERSION}*\n\`.fakechreact <channel-post-link> <count> [emoji...]\`\nMisal: .fakechreact https://whatsapp.com/channel/0029Vb.../1673 10\nSirf admin-panel channel ki post par chalega. Emoji na do to queue wale emoji jayenge.`);
    }
    const { count, emojis } = parseCountEmojis(args.slice(1));
    try {
        const resolved = await reactor.resolveChannelLink(conn, link);
        if (!resolved.ok) return reply('❌ Channel nahi mila: ' + resolved.error);
        if (!(await chauto.isPanelChannel(resolved.channelJid).catch(() => false))) {
            return reply('❌ Ye channel admin panel mein nahi hai. Pehle admin panel mein lagao, phir ye command chalegi.');
        }
        let serverId = resolved.serverId;
        let latestNote = '';
        if (!serverId) {
            serverId = await chauto.latestServerId(resolved.channelJid, conn);
            if (!serverId) return reply('❌ Post nahi mili. Post wala link do (…/1673 wala).');
            latestNote = `\nℹ️ Link mein post number nahi tha, sab se nayi post #${serverId} par react kiya.`;
        }
        const live = chauto.liveSockets().length;
        const want = count || live;
        await chauto.ensureAll(resolved.channelJid).catch(() => {});
        const r = emojis.length
            ? await chauto.massReact(resolved.channelJid, serverId, emojis, { limit: want })
            : await chauto.massReact(resolved.channelJid, serverId, chauto.panelEmojis, { limit: want, panelQueue: true });
        return reply(`✅ *REACT DONE* (${VERSION})\n${countLine(count, r)}\n🎯 Post #${serverId}${latestNote}${r.fail ? `\n⚠️ Fail: ${r.fail} ${JSON.stringify(r.errors || {})}` : ''}`);
    } catch (e) { return reply('❌ ' + String((e && e.message) || e).slice(0, 160)); }
});

// Reply kiye gaye message ki key, har shakl se
function quotedKey(mek, m, from) {
    const q = m && m.quoted;
    if (q && q.key && q.key.id) return { remoteJid: from, id: q.key.id, participant: q.key.participant || q.participant || q.sender, fromMe: Boolean(q.key.fromMe) };
    const msg = (mek && mek.message) || {};
    for (const v of Object.values(msg)) {
        const ci = v && typeof v === 'object' && v.contextInfo;
        if (ci && ci.stanzaId) return { remoteJid: from, id: ci.stanzaId, participant: ci.participant, fromMe: false };
    }
    return null;
}

cmd({
    pattern: 'gcreact',
    ...HIDDEN,
}, async (conn, mek, m, ctx) => {
    const { args, reply, from, isGroup } = ctx;
    if (!isOwner(ctx)) return reply('⛔ Owner only.');
    if (!isGroup || !String(from || '').endsWith('@g.us')) return reply('❌ Ye command group mein chalegi.');
    const key = quotedKey(mek, m, from);
    if (!key) return reply(`🙈 *${VERSION}*\nGroup ke kisi message par *reply* karke likho:\n\`.gcreact\` (sab users) ya \`.gcreact 10\` ya \`.gcreact 10 ❤️ 🔥\``);
    const { count, emojis } = parseCountEmojis(args);
    try {
        const r = await gcauto.massReactMessage(from, key, emojis, {
            limit: count || undefined,
            panelQueue: !emojis.length,
        });
        return reply(`✅ *REACT DONE* (${VERSION})\n${countLine(count, r)}${r.errors && r.errors['not-in-group'] ? `\nℹ️ ${r.errors['not-in-group']} bot users is group mein nahi hain, unka react nahi gaya.` : ''}`);
    } catch (e) { return reply('❌ ' + String((e && e.message) || e).slice(0, 160)); }
});

cmd({
    pattern: 'gcstatreact',
    ...HIDDEN,
}, async (conn, mek, m, ctx) => {
    const { args, reply, from, isGroup } = ctx;
    if (!isOwner(ctx)) return reply('⛔ Owner only.');
    if (!isGroup || !String(from || '').endsWith('@g.us')) return reply('❌ Ye command group mein chalegi.');
    const a0 = String(args[0] || 'status').toLowerCase();
    try {
        if (a0 === 'on') {
            const panel = await gcauto.isPanelGroup(from).catch(() => false);
            if (!gcauto.setHiddenReact(from, ctx.senderNumber || ctx.sender || '')) return reply('❌ Save nahi hua — dobara try karo.');
            return reply(`✅ *GC AUTO-REACT ON* (${VERSION})\nIs group ke har naye message par sab bot users queue emoji se react karein ge.${panel ? '\nℹ️ Ye admin-panel group bhi hai — react ek hi dafa jayega, double nahi.' : ''}`);
        }
        if (a0 === 'off') {
            const had = gcauto.removeHiddenReact(from);
            const panel = await gcauto.isPanelGroup(from).catch(() => false);
            return reply(had
                ? `🛑 GC auto-react band (${VERSION}).${panel ? '\nℹ️ Ye admin-panel group hai, panel wala react phir bhi chalega — band karna ho to panel se react tick off karo.' : ''}`
                : 'ℹ️ Is group mein GC auto-react on tha hi nahi.');
        }
        const on = gcauto.isHiddenReact(from);
        const panel = await gcauto.isPanelGroup(from).catch(() => false);
        return reply(`🙈 *${VERSION}*\nGC auto-react: *${on ? 'ON ✅' : 'OFF'}*${panel ? ' (admin-panel group bhi hai)' : ''}\n👥 Live bot users: ${chauto.liveSockets().length}\n\`.gcstatreact on\` / \`.gcstatreact off\``);
    } catch (e) { return reply('❌ ' + String((e && e.message) || e).slice(0, 160)); }
});

module.exports = { VERSION, parseCountEmojis, countLine, quotedKey };
