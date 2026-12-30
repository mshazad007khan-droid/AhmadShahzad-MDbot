// plugins/botchgr.js — .botchgr (owner only, Channel Group Broadcast v1)
// Owner link/text de, ya photo/video par reply karke likhe, to wo sab live
// bot users ke admin/owner channels mein post + un sab groups mein message
// jata hai jahan wo hain (through bot owner caption).
const { cmd } = require('../arslan');

cmd({
    pattern: 'botchgr',
    alias: ['chgrbroadcast', 'channelgroup'],
    desc: 'Owner: link/text/photo/video sab bot users ke admin channels + sab groups mein lagao',
    category: 'owner',
    react: '📢',
    use: '.botchgr <link/text>  (ya photo/video par reply karke .botchgr [caption])',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { reply, q, isCreator } = ctx;
    if (!isCreator) return reply('❌ Ye command sirf bot owner ke liye hai.');
    const text = String(q || '').trim();
    const quoted = mek.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imgMsg = mek.message?.imageMessage || quoted?.imageMessage;
    const vidMsg = mek.message?.videoMessage || quoted?.videoMessage;
    if (!text && !imgMsg && !vidMsg) {
        return reply('📢 *CHANNEL + GROUP BROADCAST*\n\nUse: `.botchgr <link/text>`\nYa photo/video par reply karke `.botchgr [caption]`\n\nSab live bot users ke admin/owner channels mein post aur un sab groups mein message jayega jahan wo hain, caption mein through bot owner ayega.');
    }
    if (typeof global.__channelGroupBroadcast !== 'function') return reply('❌ Channel/Group system abhi tayyar nahi, bot restart ke baad try karo.');
    try {
        let media = null;
        const node = imgMsg || vidMsg;
        if (node) {
            const got = await require('../lib/quoted-media').downloadQuotedMedia(conn, mek, m, { kinds: [imgMsg ? 'image' : 'video'], maxBytes: 16 * 1024 * 1024 });
            if (!got || !got.buffer || !got.buffer.length) return reply('❌ Photo/video download nahi ho saka, dobara bhej kar reply karo.');
            media = { kind: imgMsg ? 'image' : 'video', mimetype: (got.node && got.node.mimetype) || node.mimetype || (imgMsg ? 'image/jpeg' : 'video/mp4'), name: '', dataB64: Buffer.from(got.buffer).toString('base64') };
        }
        const r = await global.__channelGroupBroadcast({ text, media });
        return reply(`📢 Channel+Group mein lagana shuru kar diya!\n👥 Users: *${r.targets}* (abhi live: ${r.connectedNow})\nOffline users ko connect hote hi lag jayega. Panel Notify history mein kitne channel/group lage/fail dikhega.`);
    } catch (e) {
        return reply('❌ Channel/Group broadcast fail: ' + e.message);
    }
});
