const { cmd } = require('../ahmadcore');
const { isSessionUser } = require('../lib/premium-check');

// ═══════════════════════════════════════════════════════════════════════
//  📢 .chforwardall — kisi bhi message / gaane / voice / video / photo / sticker / file ko
//  SAB channels mein forward karo jahan bot Admin/Owner ho
//
//  Jo forward karna hai usay REPLY karke:
//    .chforwardall                 -> reply wala message sab admin/owner channels par
//    .chforwardall voice           -> gaana/audio ko voice-note bana kar
//    .chforwardall audio           -> voice ko gaane (audio file) ki tarah
//  Channel ki list wahi hai jo .forwardall use karta hai (plugins/forwardall-links.js:
//  newsletterSubscribed / newsletterFetchAllParticipating / newsletterFetchAllSubscribe,
//  sirf OWNER/ADMIN role) — koi naya channel API nahi banaya gaya.
//  Bhejna wahi engine karta hai jo .chforward ka hai (lib/chforward.js): har channel
//  par bhejne se pehle role check + bhejne ke baad post ki verification, aur ek channel
//  fail ho to baaqi phir bhi bheje jate hain (aakhir mein sent/failed summary).
// ═══════════════════════════════════════════════════════════════════════
const MODE_WORDS = new Set(['voice', 'ptt', 'vn', 'audio', 'song', 'gana', 'music']);

cmd({
    pattern: 'chforwardall',
    alias: ['chfwdall', 'chfall'],
    desc: 'Reply kiya hua message sab channels mein forward karo (jahan bot Admin/Owner ho)',
    category: 'tools',
    react: '📢',
    use: '.chforwardall [voice | audio]  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!isSessionUser(ctx)) return ctx.reply('⛔ Ye command sirf bot se paired user / owner chala sakta hai.');
    const chf = require('../lib/chforward');
    if (!chf.hasForwardable(conn, mek)) return ctx.reply('❌ Jo post / gaana / voice forward karna hai, usay *REPLY* karke likho:\n*.chforwardall*\n\nYe message aap ke un SAB channels par jayega jahan bot Admin/Owner hai.\nOptional: *voice* (voice-note bana kar) ya *audio* (gaane ki tarah)');

    await ctx.reply('⏳ Channels ki list nikal raha hoon jahan bot Admin/Owner hai…');
    let channels;
    try { channels = await chf.adminChannels(conn); }
    catch (e) { return ctx.reply('❌ Channels ki list nahi mil saki (' + chf.shortReason(e) + '). Dobara try karo.'); }
    if (channels) channels.delete(ctx.from);
    if (!channels || !channels.size) return ctx.reply('❌ Koi aisa channel nahi mila jahan bot Admin/Owner ho.\n💡 Apna channel panel mein add karo, ya ek channel ke liye: *.chforward 120363...@newsletter* (poora JID)');

    // lib/chforward.run ke andar ki .chforward wali usage line kabhi aaye to naam badal do
    // (?!all) is liye ke ".chforwardall" dobara ".chforwardallall" na ban jaye.
    const wrapped = { ...ctx, reply: (t, o) => ctx.reply(String(t == null ? '' : t).replace(/\.chforward(?!all)/g, '.chforwardall'), o) };
    const modes = (ctx.args || []).map(a => String(a).toLowerCase()).filter(a => MODE_WORDS.has(a));
    await ctx.reply(`📢 ${channels.size} channels mein bhej raha hoon${channels.argoMode ? ' (panel/apne channels — har ek ki delivery check hogi)' : ' jahan bot Admin/Owner hai'}…`);
    return chf.run(conn, mek, wrapped, [...channels.keys(), ...modes].join(' '), { skipSource: true, kindLabel: 'channels', progress: true });
});
