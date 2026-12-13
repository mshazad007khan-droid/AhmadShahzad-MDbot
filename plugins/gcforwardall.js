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
const bare = (jid) => String(jid || '').split('@')[0].split(':')[0];

// Groups jahan bot Admin ho (groupFetchAllParticipating + apna participant entry dekho)
// LID groups mein participant sirf @lid se aata hai aur conn.user.lid kabhi
// ghayab hota hai — is liye id/lid/jid/phoneNumber sab forms, aur signal
// lidMapping (getLIDForPN/getPNForLID) accessible ho to wo bhi, bounded.
async function adminGroups(conn) {
    const chats = await conn.groupFetchAllParticipating();
    const me = new Set([bare(conn.user && conn.user.id), bare(conn.user && conn.user.lid)].filter(Boolean));
    try {
        const lm = conn.signalRepository && conn.signalRepository.lidMapping;
        if (lm) {
            const withTO = (p) => Promise.race([p, new Promise(r => setTimeout(() => r(null), 5000))]);
            const pn = conn.user && conn.user.id;
            const lid = conn.user && conn.user.lid;
            if (pn && typeof lm.getLIDForPN === 'function') {
                const v = await withTO(lm.getLIDForPN(pn)).catch(() => null);
                if (v) me.add(bare(v));
            }
            if (lid && typeof lm.getPNForLID === 'function') {
                const v = await withTO(lm.getPNForLID(lid)).catch(() => null);
                if (v) me.add(bare(v));
            }
        }
    } catch (_) { /* mapping na mile to upar wale forms hi kaafi */ }
    const out = [];
    for (const [jid, g] of Object.entries(chats || {})) {
        const mine = (g && g.participants || []).find(p => [p.id, p.lid, p.jid, p.phoneNumber, p.phone_number].some(v => v && me.has(bare(v))));
        if (mine && (mine.admin === 'admin' || mine.admin === 'superadmin' || mine.admin === true)) out.push(jid);
    }
    return out;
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

    let groups;
    try { groups = await adminGroups(conn); }
    catch (e) { return ctx.reply('❌ Groups ki list nahi mil saki: ' + (e.message || e)); }
    if (!groups.length) return ctx.reply('❌ Koi aisa group nahi mila jahan bot Admin ho.');

    // lib/chforward.run ke andar ki .chforward wali usage line kabhi aaye to naam badal do
    // (?!all) is liye ke ".chforwardall" dobara ".chforwardallall" na ban jaye.
    const wrapped = { ...ctx, reply: (t, o) => ctx.reply(String(t == null ? '' : t).replace(/\.chforward(?!all)/g, '.gcforwardall'), o) };
    const modes = (ctx.args || []).map(a => String(a).toLowerCase()).filter(a => MODE_WORDS.has(a));
    await ctx.reply(`👥 ${groups.length} groups mein bhej raha hoon jahan bot Admin hai…`);
    return chf.run(conn, mek, wrapped, [...groups, ...modes].join(' '), { skipSource: true, kindLabel: 'groups', progress: true });
});

module.exports = { adminGroups };
