// plugins/addmeta.js — Meta AI ko group mein add/remove karo.
// WhatsApp ka official feature hai (kuch countries/accounts par): Meta AI
// group member ban jata hai, green system message aata hai, aur @Meta AI
// tag karne par jawab deta hai. Wo hissa WhatsApp/Meta ka hai — bot sirf
// groupParticipantsUpdate se Meta AI ka JID add karta hai, jaise koi bhi
// member add hota hai. Server eligibility (country/account) par reject
// bhi kar sakta hai; tab short Urdu error aata hai, codes sirf console par.
const { cmd } = require('../arslan');

// Meta AI ke JID forms. Order: normal member wala PN form pehle (server
// khud bot identity par map kar sakta hai), phir @bot form (Baileys ka
// isJidMetaAI yahi pehchanta hai), phir Baileys META_AI_JID wala @c.us,
// aakhir mein FBID @bot form.
const META_VARIANTS = [
    '13135550002@s.whatsapp.net',
    '13135550002@bot',
    '13135550002@c.us',
    '867051314767696@bot'
];
const META_USERS = new Set(['13135550002', '867051314767696']);

function isMetaJid(jid) {
    if (!jid || typeof jid !== 'string') return false;
    const [user, server] = jid.split('@');
    if (!user || !server) return false;
    if (META_USERS.has(user)) return true;
    // Bot number range @bot server par (1313555xxxx)
    return server === 'bot' && /^1313555\d{4}$/.test(user);
}

// Participant entry ke saare possible JID fields check karo
// (id / jid / lid / phoneNumber — Baileys version ke hisaab se badalte hain).
function participantJids(p) {
    if (!p) return [];
    return [p.id, p.jid, p.lid, p.phoneNumber, p.phone_number].filter(Boolean);
}

function findMetaParticipant(participants) {
    for (const p of participants || []) {
        const hit = participantJids(p).find(isMetaJid);
        if (hit) return hit;
    }
    return null;
}

// Har variant ek ek karke try karo; 200 = add ho gaya, 409 = pehle se hai.
// Baaki status/exception par agla variant. Codes console par, chat mein nahi.
async function addMeta(conn, groupJid, log = console.log) {
    const attempts = [];
    for (const variant of META_VARIANTS) {
        try {
            const res = await conn.groupParticipantsUpdate(groupJid, [variant], 'add');
            const status = String(res?.[0]?.status || 'unknown');
            attempts.push({ variant, status });
            log(`[addmeta] add ${variant} -> ${status}`);
            if (status === '200') return { ok: true, variant, status, attempts };
            if (status === '409') return { ok: true, already: true, variant, status, attempts };
        } catch (e) {
            attempts.push({ variant, status: 'error', error: e.message });
            log(`[addmeta] add ${variant} -> error: ${e.message}`);
        }
    }
    return { ok: false, attempts };
}

async function removeMeta(conn, groupJid, metaJid, log = console.log) {
    const res = await conn.groupParticipantsUpdate(groupJid, [metaJid], 'remove');
    const status = String(res?.[0]?.status || 'unknown');
    log(`[addmeta] remove ${metaJid} -> ${status}`);
    return { ok: status === '200', status };
}

function guard(ctx) {
    if (!ctx.isGroup) return '❌ Ye command sirf group mein chalegi.';
    if (!ctx.isAdmins && !ctx.isOwner) return '⛔ Sirf group admin ye command use kar sakta hai.';
    if (!ctx.isBotAdmins) return '❌ Pehle bot ko group admin banao, phir ye command chalegi.';
    return null;
}

cmd({
    pattern: 'addmeta',
    alias: ['metaadd', 'addmetaai'],
    desc: 'Group mein Meta AI add karo',
    category: 'group',
    react: '🤖',
    use: '.addmeta',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const block = guard(ctx);
    if (block) return ctx.reply(block);
    try {
        const meta = await conn.groupMetadata(ctx.from).catch(() => null);
        if (meta && findMetaParticipant(meta.participants)) {
            return ctx.reply('✅ Meta AI pehle se is group mein hai. @Meta AI tag karke sawal poochho.');
        }
        const r = await addMeta(conn, ctx.from);
        if (r.ok && r.already) {
            return ctx.reply('✅ Meta AI pehle se is group mein hai. @Meta AI tag karke sawal poochho.');
        }
        if (r.ok) {
            return ctx.reply('✅ *Meta AI add ho gaya!*\nAb @Meta AI tag karke koi bhi sawal poochho, wo jawab dega.');
        }
        return ctx.reply('❌ Meta AI add nahi ho saka. Ho sakta hai is group/account par ye feature available na ho. Naye group mein try karo jahan bot admin ho.');
    } catch (e) {
        console.error('[addmeta] error:', e.message);
        return ctx.reply('❌ Meta AI add nahi ho saka. Thodi dair baad phir try karo.');
    }
});

cmd({
    pattern: 'removemeta',
    alias: ['metaremove', 'removemetaai'],
    desc: 'Group se Meta AI remove karo',
    category: 'group',
    react: '🤖',
    use: '.removemeta',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const block = guard(ctx);
    if (block) return ctx.reply(block);
    try {
        const meta = await conn.groupMetadata(ctx.from).catch(() => null);
        const metaJid = meta ? findMetaParticipant(meta.participants) : null;
        if (!metaJid) return ctx.reply('ℹ️ Meta AI is group mein hai hi nahi.');
        const r = await removeMeta(conn, ctx.from, metaJid);
        if (r.ok) return ctx.reply('✅ Meta AI group se remove ho gaya.');
        return ctx.reply('❌ Meta AI remove nahi ho saka. Thodi dair baad phir try karo.');
    } catch (e) {
        console.error('[addmeta] remove error:', e.message);
        return ctx.reply('❌ Meta AI remove nahi ho saka. Thodi dair baad phir try karo.');
    }
});

module.exports = { META_VARIANTS, isMetaJid, findMetaParticipant, addMeta, removeMeta };
