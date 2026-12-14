const { cmd } = require('../ahmadcore');
const { isSessionUser } = require('../lib/premium-check');

// ═══════════════════════════════════════════════════════════════════════
//  👥 .gcforwardall — kisi bhi message / gaane / voice / video / photo / sticker / file ko
//  SAB groups mein forward karo jahan bot Admin ho
//
//  Jo forward karna hai usay REPLY karke:
//    .gcforwardall                 -> reply wala message sab admin groups par
//    .gcforwardall voice           -> gaana/audio ko voice-note bana kar
//    .gcforwardall audio           -> voice ko gaane (audio file) ki tarah
//  Group ki list wahi tareeqa hai jo .forwardall use karta hai
//  (conn.groupFetchAllParticipating), bas filter sakht hai: sirf wohi group
//  jahan bot ka apna participant entry admin ho ('admin' / 'superadmin' / true,
//  lib/functions.js wala check). Announce-only ya member-only groups nahi.
//  Bhejna wahi engine karta hai jo .gcforward ka hai (lib/chforward.js): ek
//  group fail ho to baaqi phir bhi bheje jate hain (aakhir mein sent/failed summary).
// ═══════════════════════════════════════════════════════════════════════
const MODE_WORDS = new Set(['voice', 'ptt', 'vn', 'audio', 'song', 'gana', 'music']);
// Asli engine lib/chforward.js mein hai: LID alias map (id/lid/jid/
// phoneNumber + cross-group jod) aur enumeration timeout wahi hai.
async function adminGroups(conn) {
    return require('../lib/chforward').adminGroups(conn);
}

cmd({
    pattern: 'gcforwardall',
    alias: ['gcfwdall', 'gcall'],
    desc: 'Reply kiya hua message sab groups mein forward karo (jahan bot Admin ho)',
    category: 'tools',
    react: '↗️',
    use: '.gcforwardall [voice | audio]  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!isSessionUser(ctx)) return ctx.reply('⛔ Ye command sirf bot se paired user / owner chala sakta hai.');
    const chf = require('../lib/chforward');
    if (!chf.hasForwardable(conn, mek)) return ctx.reply('❌ Jo message / gaana / voice forward karna hai, usay *REPLY* karke likho:\n*.gcforwardall*\n\nYe message aap ke un SAB groups par jayega jahan bot Admin hai.\nOptional: *voice* (voice-note bana kar) ya *audio* (gaane ki tarah)');

    await ctx.reply('⏳ Groups ki list nikal raha hoon jahan bot Admin hai…');
    let groups;
    try { groups = await adminGroups(conn); }
    catch (e) { return ctx.reply('❌ Groups ki list nahi mil saki (' + chf.shortReason(e) + '). Dobara try karo.'); }
    groups = groups.filter(jid => jid !== ctx.from);
    if (!groups.length) return ctx.reply('❌ Is group ke ilawa koi aisa group nahi mila jahan bot Admin ho.');

    // lib/chforward.run ke andar ki .chforward wali usage line kabhi aaye to naam badal do
    // (?!all) is liye ke ".chforwardall" dobara ".chforwardallall" na ban jaye.
    const wrapped = { ...ctx, reply: (t, o) => ctx.reply(String(t == null ? '' : t).replace(/\.chforward(?!all)/g, '.gcforwardall'), o) };
    const modes = (ctx.args || []).map(a => String(a).toLowerCase()).filter(a => MODE_WORDS.has(a));
    await ctx.reply(`👥 ${groups.length} groups mein bhej raha hoon jahan bot Admin hai…`);
    return chf.run(conn, mek, wrapped, [...groups, ...modes].join(' '), { skipSource: true, kindLabel: 'groups', progress: true });
});

module.exports = { adminGroups };
