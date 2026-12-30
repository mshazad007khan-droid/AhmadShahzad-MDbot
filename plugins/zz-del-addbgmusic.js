// Del AddBgMusic v1
// .del/.delete reply: asal message + command dono delete, reply nazar na aye.
// .addbgmusic reply audio/video: wo is bot ki bgmusic ban jaye, voice par lage.
const { cmd } = require('../arslan');
const bgm = require('../lib/bgmusic');
const qm = require('../lib/quoted-media');

const ownerOnly = ctx => ctx.isCreator || ctx.isOwner;

cmd({
    pattern: 'del',
    alias: ['delete'],
    desc: 'Reply wala message aur command dono delete kar do',
    category: 'owner',
    use: '.del (message ke reply mein)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!ownerOnly(ctx)) return ctx.reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*');
    const q = qm.quotedContext(mek, m);
    if (!q || !q.stanzaId) return ctx.reply('❌ Kisi message ke reply mein `.del` likho.');
    const chat = mek.key.remoteJid;
    const meNum = String((conn.user && conn.user.id) || '').split(':')[0].split('@')[0];
    const partNum = String(q.participant || '').split(':')[0].split('@')[0];
    const target = { remoteJid: chat, id: q.stanzaId, fromMe: !!partNum && partNum === meNum, ...(q.participant ? { participant: q.participant } : {}) };
    try { await conn.sendMessage(chat, { delete: target }); } catch (_) {}
    try { await conn.sendMessage(chat, { delete: mek.key }); } catch (_) {}
    // koi reply nahi — command bhi gayab, reply nazar nahi ana chahiye
});

cmd({
    pattern: 'addbgmusic',
    alias: ['addbgm'],
    desc: 'Reply wali audio/video ko apni voice ki bgmusic bana do',
    category: 'voice',
    react: '🎶',
    use: '.addbgmusic (audio/video ke reply mein) | .addbgmusic off',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    if (!ownerOnly(ctx)) return ctx.reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*');
    const a = String((ctx.args || [])[0] || '').toLowerCase();
    if (['off', 'stop', 'disable'].includes(a)) { bgm.setAlways(conn, false); return ctx.reply('*🎶 ADDBGMUSIC OFF*'); }
    let got;
    try { got = await qm.downloadQuotedMedia(conn, mek, m, { kinds: ['audio', 'video'] }); }
    catch (_) { got = null; }
    if (!got || !got.buffer) return ctx.reply('❌ Kisi audio ya video ke reply mein `.addbgmusic` likho.');
    try {
        await bgm.saveCustomMusic(conn, got.buffer);
    } catch (_) { return ctx.reply('❌ Is media se music nahi ban saka, dusri audio/video try karo.'); }
    bgm.setAlways(conn, true);
    return ctx.reply('*🎶 ADDBGMUSIC ON*\nAb jo bhi voice note bhejoge, usme yehi music lagegi.\nBand: `.addbgmusic off`');
});
