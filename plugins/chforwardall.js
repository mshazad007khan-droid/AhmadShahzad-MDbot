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
//    .chforwardall <channel link>  -> wo channel bhi list mein shamil
//  Channel list lib/chforward.adminChannels se aati hai: mex role list mile
//  to pakke OWNER/ADMIN; Android argo wall par panel + own + config
//  (CHANNEL_LINK/FORCE) + proven registry (jis channel par post pehle
//  delivery-verify ho chuki ho — ek dafa .chforward <link> kamyab chalao,
//  channel auto-register ho jata hai), har ek par send + delivery check.
//  Bhejna wahi engine karta hai jo .chforward ka hai (lib/chforward.js):
//  ek channel fail ho to baaqi phir bhi bheje jate hain (aakhir mein
//  sent/failed summary).
// ═══════════════════════════════════════════════════════════════════════
const MODE_WORDS = new Set(['voice', 'ptt', 'vn', 'audio', 'song', 'gana', 'music']);

cmd({
    pattern: 'chforwardall',
    alias: ['chfwdall', 'chfall'],
    desc: 'Reply kiya hua message sab channels mein forward karo (jahan bot Admin/Owner ho)',
    category: 'tools',
    react: '📢',
    use: '.chforwardall [voice | audio] [channel link]  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!isSessionUser(ctx)) return ctx.reply('⛔ Ye command sirf bot se paired user / owner chala sakta hai.');
    const chf = require('../lib/chforward');
    if (!chf.hasForwardable(conn, mek)) return ctx.reply('❌ Jo post / gaana / voice forward karna hai, usay *REPLY* karke likho:\n*.chforwardall*\n\nYe message aap ke un SAB channels par jayega jahan bot Admin/Owner hai.\nOptional: *voice* (voice-note bana kar) ya *audio* (gaane ki tarah)');

    // Mode words ke ilawa jo bhi likha hai wo explicit target hai
    // (channel link / poora @newsletter JID) — list mein shamil karo.
    const args = (ctx.args || []).map(a => String(a));
    const modes = args.map(a => a.toLowerCase()).filter(a => MODE_WORDS.has(a));
    const explicit = args.filter(a => !MODE_WORDS.has(a.toLowerCase()));

    await ctx.reply('⏳ Channels ki list nikal raha hoon jahan bot Admin/Owner hai…');
    let channels;
    try { channels = await chf.adminChannels(conn); }
    catch (e) { return ctx.reply('❌ Channels ki list nahi mil saki (' + chf.shortReason(e) + '). Dobara try karo.'); }
    if (channels) channels.delete(ctx.from);
    const discovered = channels ? [...channels.keys()] : [];
    if (!discovered.length && !explicit.length) return ctx.reply(
        '❌ Koi aisa channel nahi mila jahan bot Admin/Owner ho.\n\n' +
        '💡 Channel add karne ke tareeqe:\n' +
        '1️⃣ Ek dafa reply karke chalao: *.chforward <channel link>* — post jate hi channel yaad ho jayega, phir *.chforwardall* mein khud aayega.\n' +
        '2️⃣ Ya seedha: *.chforwardall <channel link>*\n' +
        '3️⃣ Ya panel se channel add karo.\n' +
        'Link ki jagah poora JID bhi chalega: *120363...@newsletter*');

    // lib/chforward.run ke andar ki .chforward wali usage line kabhi aaye to naam badal do
    // (?!all) is liye ke ".chforwardall" dobara ".chforwardallall" na ban jaye.
    const wrapped = { ...ctx, reply: (t, o) => ctx.reply(String(t == null ? '' : t).replace(/\.chforward(?!all)/g, '.chforwardall'), o) };
    const total = new Set([...discovered, ...explicit]).size;
    await ctx.reply(`📢 ${total} channels mein bhej raha hoon${channels && channels.declaredMode ? ' (panel/apne/config channels — har ek ki delivery check hogi)' : ' jahan bot Admin/Owner hai'}…`);
    return chf.run(conn, mek, wrapped, [...discovered, ...explicit, ...modes].join(' '), { skipSource: true, kindLabel: 'channels', progress: true });
});
