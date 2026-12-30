// plugins/chpoll.js (Chvote v10 — link se poll na mile to short Urdu
// hint: poll wali post forward karo, reply mein .chvote <option>;
// forwarded poll se options + newsletterJid/serverMessageId seedha,
// sab live users vote, asal tally report. Link wala rasta waisa hi.
// NOTE duplicate: ye file plugins/ aur plugins2/ dono mein hai aur
// ahmadcore registry mein baad wali (plugins2) jeet-ti hai — dono
// copies hamesha ek jaisi rakho, warna fix shadow ho jayegi.
// v14: poll fetch count=5 parallel sessions + window anchors, follow-retry par user ko note; v13: jawab hamesha aayega —
// immediate progress reply, har stage bounded, watchdog stage ke
// saath short Urdu error; pehle prepare() ke baad pehla reply tha aur
// resolve/fetch ladder minutes khamosh reh sakta tha, sirf react
// dikhta tha)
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
📩 Link se poll na mile to poll wali post idhar *forward* karo, phir us par reply karke likho: .chvote 1
👥 Sab connected users apni taraf se vote karte hain
🙋 Sirf apna vote: .chvoteme <link> <option>
🔁 Purana naam .chpoll bhi chalta hai
_(Chvote v10)_`;

const isLinkArg = (a) => !!a && (/whatsapp\.com\/channel\//.test(a) || /@newsletter/.test(a));
const optionList = (options) => options.map((o, i) => `${i + 1} (${String.fromCharCode(65 + i)}). ${o}`).join('\n');

async function prepare(conn, args, reply, onStage, mek, m) {
    const stage = (x) => { try { if (onStage) onStage(x); } catch (_) {} };
    // Chvote v10: reply forwarded poll par ho to pehchan message se
    // seedhi — options exact, newsletterJid + serverMessageId
    // contextInfo se. Link resolve/fetch ladder ki zaroorat nahi.
    const quoted = voter.extractQuotedPoll(mek, m);
    if (quoted) {
        if (!quoted.channelJid || !quoted.serverId) {
            await reply('❌ *Ye poll channel wali nahi lagi* (channel ki pehchan nahi mili).\n📩 Asal channel se poll wali post *forward* karke us par reply mein *.chvote 1* likho.\n_(Chvote v10)_');
            return null;
        }
        const qChoice = (isLinkArg(args[0]) ? args.slice(1) : args).join(' ').replace(/^["']|["']$/g, '').trim();
        if (!qChoice) {
            await reply(`🗳️ *Poll mil gayi!* Option likho — is post par reply karke:\n.chvote 1\n\n📋 *Options:*\n${optionList(quoted.options)}\n_(Chvote v10)_`);
            return null;
        }
        stage('forwarded poll mil gayi, option check kar raha hoon');
        const qParsed = voter.parseOption(qChoice, quoted.options);
        if (!qParsed.ok) {
            await reply(`❌ *Option galat hai.* Number (1-5), letter (A-E) ya poora naam likho.\n\n📋 *Options:*\n${optionList(quoted.options)}\n_(Chvote v10)_`);
            return null;
        }
        await reply('✅ *Forwarded poll mil gayi* — vote bhej raha hoon… _(Chvote v10)_').catch(() => {});
        return {
            resolved: { channelJid: quoted.channelJid, serverId: quoted.serverId, source: 'forwarded-poll' },
            option: qParsed.option, options: quoted.options, tallyBefore: null
        };
    }
    const link = args[0];
    const choice = args.slice(1).join(' ').replace(/^["']|["']$/g, '').trim();
    if (!link) { await reply(HELP); return null; }
    // Sirf option likha, reply poll par nahi — forward wala rasta batao.
    if (!isLinkArg(link)) { await reply(voter.FORWARD_HINT); return null; }
    if (!choice) { await reply(HELP); return null; }

    stage('channel dhoondh raha hoon');
    const resolved = await voter.resolveChannelLink(conn, link);
    if (!resolved.ok) {
        // Chvote v10: link se channel/poll na mile to lambi wajah ki
        // bajaye short Urdu mein forward wala rasta.
        await reply(voter.FORWARD_HINT);
        return null;
    }
    stage('channel mil gaya, poll dhoondh raha hoon');
    await reply('✅ Channel mil gaya — poll dhoondh raha hoon…').catch(() => {});
    let info = null;
    try { info = await voter.fetchPollOptions(conn, resolved.channelJid, resolved.serverId); } catch (_) {}
    if (info && info.serverId) {
        // v8: vote hamesha asal mili hui poll par — link /122 magar poll
        // #121 ho to server_id bhi #121 (warna sab vote 400 reject)
        if (info.fallback) await reply('ℹ️ Link wali post #' + resolved.serverId + ' par poll nahi, qareebi poll #' + info.serverId + ' par vote hoga.').catch(() => {});
        if (info.followed) await reply('ℹ️ Poll parhne ke liye channel follow karna para — ab poll mil gaya hai.').catch(() => {});
        resolved.serverId = info.serverId;
    }
    if (!resolved.serverId) { await reply(voter.FORWARD_HINT); return null; }
    stage('option check kar raha hoon');
    const options = info && info.options;
    const parsed = voter.parseOption(choice, options);
    if (!parsed.ok) {
        if (parsed.reason === 'options-unknown') {
            await reply(voter.FORWARD_HINT);
        } else if (options && options.length) {
            const list = optionList(options);
            await reply(parsed.reason === 'ambiguous'
                ? `❌ *Option samajh nahi aaya* — ye naam ek se zyada options se milta hai. Number, letter ya poora naam likho.\n\n📋 *Options:*\n${list}`
                : `❌ *Option galat hai.* Number (1-5), letter (A-E) ya poora naam likho.\n\n📋 *Options:*\n${list}`);
        } else {
            await reply(voter.FORWARD_HINT);
        }
        return null;
    }
    const tallyBefore = info && info.tally ? (info.tally[require('crypto').createHash('sha256').update(parsed.option).digest('hex')] || 0) : null;
    return { resolved, option: parsed.option, options, tallyBefore };
}


// v13 watchdog: command kitna bhi atak jaye, itne time par stage ke
// saath jawab zaroor aayega — khamoshi kabhi nahi. Kaam background
// mein chalta rahe to final summary baad mein bhi aa sakti hai.
function startWatchdog(reply, getStage, ms) {
    let done = false;
    const t = setTimeout(() => {
        if (done) return;
        reply('⏳ *Thora time lag raha hai* — abhi stage: ' + getStage() + '.\nAgar 1 minute mein final jawab na aaye to dobara try karo.').catch(() => {});
    }, ms);
    if (t.unref) t.unref();
    return () => { done = true; clearTimeout(t); };
}
const shortErr = (err, stage) =>
    '❌ *CHVOTE ruk gaya* (stage: ' + stage + '). Dobara try karo.' +
    (err && err.message ? '\n⚠️ ' + String(err.message).slice(0, 80) : '');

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
    let stageNow = 'shuru';
    const stopWatchdog = startWatchdog(reply, () => stageNow, 60000);
    try {
        if (!(ctx.isOwner || ctx.isMe || isSessionUser(ctx))) return reply('*YEH COMMAND SIRF PAIRED BOT USER / OWNER KE LIYE HAI 😎*');
        const stats = voter.getAccountStats();
        if (!stats.total) return reply('❌ Koi user connected nahi.');
        // Chvote v10: forwarded poll par reply ho to sirf option
        // (.chvote 1) kaafi hai; bina reply ke link + option.
        if (!args[0] && !voter.extractQuotedPoll(mek, m)) return reply(HELP);
        await reply('🗳️ *CHVOTE shuru* _(Chvote v10)_ — thora wait…').catch(() => {});
        const p = await prepare(conn, args, reply, (x) => { stageNow = x; }, mek, m);
        if (!p) return;
        stageNow = 'vote bhej raha hoon';
        const { resolved, option } = p;

        await reply(`🗳️ *VOTING*\n👥 Users: *${stats.total}*\n✅ Option: *${option}*\n🎯 Poll: #${resolved.serverId}\n_(har user ke beech chhota gap hai — thora wait)_`);
        let lastPct = 0;
        const r = await voter.voteAllSessions(resolved.channelJid, resolved.serverId, option, {
            // tallyBefore sirf tab do jab asal number mila ho;
            // forwarded-poll par voteAllSessions khud pehle/baad
            // asal tally fetch karke report karta hai.
            ...(p.tallyBefore != null ? { tallyBefore: p.tallyBefore } : {}),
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
🎯 Option   : *${option}* (poll #${resolved.serverId})${r.tallyAfter != null ? `\n📊 Votes    : ${r.tallyBefore != null ? r.tallyBefore : '?'} → *${r.tallyAfter}* (asal tally)` : ''}${errs ? `\n\n⚠️ Wajah:\n${errs}` : ''}
_(Chvote v10)_`);
    } catch (err) { return reply(shortErr(err, stageNow)); }
    finally { stopWatchdog(); }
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
    let stageNow = 'shuru';
    const stopWatchdog = startWatchdog(reply, () => stageNow, 45000);
    try {
        if (!args[0] && !voter.extractQuotedPoll(mek, m)) return reply(HELP);
        await reply('🗳️ *CHVOTEME shuru* _(Chvote v10)_ — thora wait…').catch(() => {});
        const p = await prepare(conn, args, reply, (x) => { stageNow = x; }, mek, m);
        if (!p) return;
        stageNow = 'vote bhej raha hoon';
        const r = await voter.voteOneAccount(conn, p.resolved.channelJid, p.resolved.serverId, p.option);
        return reply(r.ok ? `✅ *VOTE SENT*\n🎯 Poll #${p.resolved.serverId}\n✅ Option: *${p.option}*`
            : r.uncertain ? '❔ *Vote bheja, ack nahi mila* — poll par tally check karo, vote gaya ho sakta hai.'
            : '❌ *Vote reject ho gaya.* Poll link/option dobara check karo.');
    } catch (err) { return reply(shortErr(err, stageNow)); }
    finally { stopWatchdog(); }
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
