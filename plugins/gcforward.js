const { cmd } = require('../ahmadcore');
const { isSessionUser } = require('../lib/premium-check');

// ═══════════════════════════════════════════════════════════════════════
//  ↗️ .gcforward — kisi bhi message / gaane / voice / video / photo / sticker / file ko GROUP (ya chat) mein forward karo
//
//  Jo forward karna hai usay REPLY karke:
//    .gcforward <group jid | group invite link | number | here>
//    .gcforward jid1 jid2 jid3          -> ek saath kai groups
//    .gcforward <jid> voice             -> gaana/audio ko voice-note bana kar
//    .gcforward <jid> audio             -> voice ko gaane (audio file) ki tarah
//  Gaana hamesha PLAYER ke saath jata hai (sahi format + lambai), voice note seconds + waveform ke saath.
//  Engine wahi hai jo .chforward ka hai (lib/chforward.js).
// ═══════════════════════════════════════════════════════════════════════
cmd({
    pattern: 'gcforward',
    alias: ['gcfwd', 'gcfw', 'groupforward', 'gforward'],
    desc: 'Reply kiya hua message / gaana / voice kisi group mein forward karo',
    category: 'tools',
    react: '↗️',
    use: '.gcforward <group jid / link / here> [voice | audio]  (message par reply)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!isSessionUser(ctx)) return ctx.reply('⛔ Ye command sirf bot se paired user / owner chala sakta hai.');
    const wrapped = { ...ctx, reply: (t, o) => ctx.reply(String(t == null ? '' : t).replace(/\.chforward/g, '.gcforward'), o) };
    return require('../lib/chforward').run(conn, mek, wrapped, (ctx.args || []).join(' '));
});
