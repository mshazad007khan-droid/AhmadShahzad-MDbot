// .owner — bot owner ka card: owner ki photo + contact card. Number: config.OWNER_DISPLAY_NUMBER (923401571917),
// naam: config.OWNER_NAME. Is user ne .ownernumber / .ownername se badla ho to wahi dikhega.
const { cmd } = require('../ahmadcore');
const config = require('../config');
const { getOwnerPic } = require('../lib/botpic');

cmd({
    pattern: 'owner',
    alias: ['creator', 'developer', 'dev', 'ownercontact'],
    desc: 'Bot owner ka contact',
    category: 'main',
    react: '👑',
    use: '.owner',
    filename: __filename
}, async (conn, mek, m, { from, reply }) => {
    let num = String(config.OWNER_DISPLAY_NUMBER || '923401571917').replace(/\D/g, '');
    let name = String(config.OWNER_NAME || 'Ahmad Shahzad');
    try {
        const UB = require('../lib/userbrand');
        const b = UB.peek(conn) || {};
        if (b.ownerNumber) num = String(b.ownerNumber).replace(/\D/g, '');
        if (b.owner) name = String(b.owner);
    } catch (_) {}
    name = name.replace(/[\r\n]/g, ' ');
    const botName = config.BOT_NAME || 'AhmadShahzad-MD';
    const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nORG:${botName};\nTEL;type=CELL;type=VOICE;waid=${num}:+${num}\nEND:VCARD`;
    // 1) owner ki photo + naam/number
    try {
        const pic = getOwnerPic(conn);
        if (pic) await conn.sendMessage(from, { image: pic, caption: `👑 *OWNER*\n\n✨ *${name}*\n📞 +${num}\n💬 wa.me/${num}\n\n*${botName}*` }, { quoted: mek });
    } catch (e) { console.error('owner image failed:', e && e.message); }
    // 2) contact card (tap karke seedha chat)
    try {
        await conn.sendMessage(from, { contacts: { displayName: name, contacts: [{ vcard }] } }, { quoted: mek });
    } catch (e) {
        await reply(`👑 *Owner:* ${name}\n📱 wa.me/${num}`);
    }
});
