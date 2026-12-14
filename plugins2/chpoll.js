// plugins/chpoll.js (v12 — command ka asal naam ab .chvote)
//  .chvote <channel post link> <option>   -> SAB connected bot users (sessions) ki taraf se vote
//  .chvoteme <link> <option>              -> sirf apne account se vote
//  .pollstats                             -> kitne users connected hain
// Purane naam .chpoll / .chpollme alias ke tor par chalte rahenge.
// Option: number (1-5) / letter (A-E) / poll wala poora naam — teeno chalte hain.
// Link poll wali post ka hona chahiye: https://whatsapp.com/channel/XXXX/1673

const { cmd } = require('../ahmadcore');
const voter = require('../lib/pollvoter');
const { isSessionUser } = require('../lib/premium-check');

const HELP =
`🗳️ *CHVOTE — Channel Poll Vote*

📌 *Use:* .chvote <poll link> <option>

📖 *Misal:*
.chvote https://whatsapp.com/channel/0029VbCx2Sb5q08a3fe3KZ42/1673 2
.chvote https://whatsapp.com/channel/0029VbCx2Sb5q08a3fe3KZ42/1673 B
.chvote https://whatsapp.com/channel/0029VbCx2Sb5q08a3fe3KZ42/1673 Yes

💡 Option number (1-5), letter (A-E) ya poora naam likho
👥 Sab connected users apni taraf se vote karte hain
🙋 Sirf apna vote: .chvoteme <link> <option>
🔁 Purana naam .chpoll bhi chalta hai`;

async function prepare(conn, args, reply) {
    const link = args[0];
    const choice = args.slice(1).join(' ').replace(/^["']|["']$/g, '').trim();
    if (!link || !choice) { await reply(HELP); return null; }
    if (!/whatsapp\.com\/channel\//.test(link) && !/@newsletter/.test(link)) { await reply('❌ *Link galat hai.* Poll wali post ka link do (…/1673) ya channel JID.'); return null; }

    const resolved = await voter.resolveChannelLink(conn, link);
    if (!resolved.ok) {
        const tried = (resolved.sources && resolved.sources.length) ? resolved.sources.join(', ') : 'cache, panel, page, mex';
        await reply('❌ *Channel nahi mila.*\n🔍 Try kiya: ' + tried + '\n💡 Channel ko panel mein add karo, ya JID se try karo: .chvote 120363...@newsletter/1673 2');
        return null;
    }
    let info = null;
    try { info = await voter.fetchPollOptions(conn, resolved.channelJid, resolved.serverId); } catch (_) {}
    if (!resolved.serverId && info && info.serverId) resolved.serverId = info.serverId;
    if (!resolved.serverId) { await reply('❌ *Poll nahi mili.* Poll wali post ka poora link do (…/1673).'); return null; }
    const options = info && info.options;
    const parsed = voter.parseOption(choice, options);
    if (!parsed.ok) {
        if (parsed.reason === 'options-unknown') {
            await reply('❌ *Poll nahi mili* (options fetch nahi hue), isliye number/letter nahi chalega. Option ka *poora naam* likho jaisa poll mein hai — naam se vote phir bhi jayega.');
        } else if (options && options.length) {
            const list = options.map((o, i) => `${i + 1} (${String.fromCharCode(65 + i)}). ${o}`).join('\n');
            await reply(parsed.reason === 'ambiguous'
                ? `❌ *Option samajh nahi aaya* — ye naam ek se zyada options se milta hai. Number, letter ya poora naam likho.\n\n📋 *Options:*\n${list}`
                : `❌ *Option galat hai.* Number (1-5), letter (A-E) ya poora naam likho.\n\n📋 *Options:*\n${list}`);
        } else {
            await reply('❌ *Poll nahi mili* (options fetch nahi hue).');
        }
        return null;
    }
    return { resolved, option: parsed.option, options };
}

cmd({
    pattern: 'chvote',
    alias: ['chpoll', 'cpoll', 'pollvote', 'channelpoll', 'masspoll', 'mpoll', 'bulkvote', 'voteall'],
    desc: 'Channel poll par sab connected users se vote (link + option)',
    category: 'general',
    react: '🗳️',
    use: '.chvote <poll link> <option>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply, from } = ctx;
    try {
        if (!(ctx.isOwner || ctx.isMe || isSessionUser(ctx))) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
        const stats = voter.getAccountStats();
        if (!stats.total) return reply('❌ Koi user connected nahi.');
        const p = await prepare(conn, args, reply);
        if (!p) return;
        const { resolved, option } = p;

        await reply(`🗳️ *VOTING*\n👥 Users: *${stats.total}*\n✅ Option: *${option}*\n🎯 Poll: #${resolved.serverId}\n_(har user ke beech chhota gap hai — thora wait)_`);
        let lastPct = 0;
        const r = await voter.voteAllSessions(resolved.channelJid, resolved.serverId, option, {
            onProgress: (done, total, ok, bad) => {
                const pct = Math.floor(done / total * 100);
                if (total > 8 && pct >= lastPct + 25 && pct < 100) {
                    lastPct = pct;
                    conn.sendMessage(from, { text: `⏳ ${pct}% — ✅ ${ok} ❌ ${bad}` }).catch(() => {});
                }
            }
        });
        const errs = Object.entries(r.errors || {}).map(([k, v]) => `• ${k} ×${v}`).join('\n');
        return reply(
`${r.success ? '✅' : '⚠️'} *CHVOTE DONE*
👥 Users   : ${r.total}
✅ Vote hue : *${r.success}*
❌ Fail     : ${r.failed}${r.uncertain ? `\n❔ Ack nahi mila: ${r.uncertain} (vote gaya ho sakta hai — tally dekho)` : ''}
🎯 Option   : *${option}* (poll #${resolved.serverId})${r.tallyAfter != null && r.tallyBefore != null ? `\n📊 Votes    : ${r.tallyBefore} → *${r.tallyAfter}*` : ''}${errs ? `\n\n⚠️ Wajah:\n${errs}` : ''}`);
    } catch (err) { return reply(`❌ ${err.message}`); }
});

cmd({
    pattern: 'chvoteme',
    alias: ['chpollme', 'pollme', 'myvote'],
    desc: 'Channel poll par sirf apne account se vote',
    category: 'general',
    react: '🗳️',
    use: '.chvoteme <poll link> <option>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const { args, reply } = ctx;
    try {
        const p = await prepare(conn, args, reply);
        if (!p) return;
        const r = await voter.voteOneAccount(conn, p.resolved.channelJid, p.resolved.serverId, p.option);
        return reply(r.ok ? `✅ *VOTE SENT*\n🎯 Poll #${p.resolved.serverId}\n✅ Option: *${p.option}*`
            : r.uncertain ? '❔ *Vote bheja, ack nahi mila* — poll par tally check karo, vote gaya ho sakta hai.'
            : '❌ *Vote reject ho gaya.* Poll link/option dobara check karo.');
    } catch (err) { return reply(`❌ ${err.message}`); }
});

cmd({
    pattern: 'pollstats',
    alias: ['votestats'],
    desc: 'Poll vote ke liye connected users',
    category: 'general',
    react: '📊',
    filename: __filename
}, async (conn, mek, m, { reply }) => {
    const stats = voter.getAccountStats();
    return reply(`📊 *POLL VOTE STATS*\n\n👥 Connected users: *${stats.total}*\n📈 Max votes/poll: *${stats.total}*`);
});
