// plugins/addmeta.js — Meta AI ko group mein add/remove karo + .metagroup fallback.
// WhatsApp ka official feature hai (kuch countries/accounts par): Meta AI
// group member ban jata hai aur @Meta AI tag par jawab deta hai. Wo hissa
// WhatsApp/Meta ka hai — bot sirf w:g2 stanza se Meta AI ka bot JID add
// karta hai, jaise koi bhi member add hota hai.
//
// Fix2 notes (research-based):
// - Pehli koshish hamesha 867051314767696@bot (Meta AI ka asal bot JID;
//   whatsmeow ka NewMetaAIJID aur MD forks ka aiGroupAddBot yahi hardcode
//   karte hain). Purana code PN form pehle try karta tha aur 4 variants
//   spam karta tha — server har form par alag reject deta tha.
// - Raw conn.query w:g2 stanza pehle (Baileys ki JID translation bypass),
//   warna groupParticipantsUpdate usi JID par. Zyada se zyada 2 attempts:
//   doosri sirf tab jab pehli ka status 408 (identity issue) ho, tab PN form.
// - Guard relax: official tareeqay mein koi bhi member Meta AI add kar sakta
//   hai; bot-admin sirf tab lazmi hai jab group ka memberAddMode=admin_add
//   ho. Sender-admin/owner wali shart spam safety ke liye barqarar hai.
//   Admin check fresh groupMetadata se hota hai (cached ctx naye group mein
//   false-negative deta tha), LID/PN dono forms match hote hain.
// - 200/409 ke baad verify: metadata dobara la kar member list mein Meta AI
//   confirm karo. Sirf status par bharosa nahi.
// - Har attempt ka sanitized result console par: status, returned jid,
//   error/add_request node hai ya nahi (invite code kabhi log nahi hota),
//   exception statusCode, guard values, memberAddMode. Chat mein sirf short
//   Urdu error; owner ko chhota sa code bhi dikh sakta hai.
// - Eligibility server decide karta hai (country/account/group). Agar server
//   mana kar de to koi JID form zabardasti add nahi kar sakta — tab
//   .metagroup fallback aur phone par manual test ka mashwara milta hai.
const { cmd } = require('../arslan');

const META_BOT_JID = '867051314767696@bot'; // Meta AI ka asal bot JID (FBID form)
const META_PN_JID = '13135550002@s.whatsapp.net'; // sirf 408 identity issue par
const META_LID_JID = '165332417282214@lid'; // member list mein is form mein bhi aata hai
// Purani export compatibility: ab sirf yehi 2 forms, isi order mein.
const META_VARIANTS = [META_BOT_JID, META_PN_JID];

const ATTEMPT_TIMEOUT_MS = 15000;

function isMetaJid(jid) {
    if (!jid || typeof jid !== 'string') return false;
    const [user, server] = jid.split('@');
    if (!user || !server) return false;
    const bareUser = user.split(':')[0];
    if (bareUser === '867051314767696' && server === 'bot') return true;
    if (bareUser === '165332417282214' && server === 'lid') return true;
    if (bareUser === '13135550002') return true; // PN / @bot / @c.us sab forms
    // Bot number range @bot server par (1313555xxxx)
    return server === 'bot' && /^1313555\d{4}$/.test(bareUser);
}

// Participant entry ke saare possible JID fields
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

function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const e = new Error(`${label} timeout (${ms}ms)`);
            e.code = 'ADDMETA_TIMEOUT';
            reject(e);
        }, ms);
        if (timer.unref) timer.unref();
    });
    return Promise.race([Promise.resolve(promise), timeout])
        .finally(() => clearTimeout(timer));
}

// Raw w:g2 stanza — bilkul waisa jaisa Baileys groupParticipantsUpdate
// banata hai, magar JID bilkul waisa hi jata hai jaisa diya gaya hai.
function buildParticipantsStanza(groupJid, jid, action) {
    return {
        tag: 'iq',
        attrs: { type: 'set', xmlns: 'w:g2', to: groupJid },
        content: [{
            tag: action,
            attrs: {},
            content: [{ tag: 'participant', attrs: { jid } }]
        }]
    };
}

function childNodes(node) {
    return Array.isArray(node?.content) ? node.content : [];
}

// Raw iq result parse karo. add_request ka code kabhi bahar nahi aata —
// sirf ye ke node mojood tha ya nahi.
function parseRawResult(result, action) {
    const actionNode = childNodes(result).find(n => n?.tag === action)
        || (result?.tag === action ? result : null);
    const participant = childNodes(actionNode).find(n => n?.tag === 'participant');
    if (!participant) {
        return { status: 'unknown', returnedJid: null, hasError: false, hasAddRequest: false };
    }
    const kids = childNodes(participant);
    return {
        status: String(participant.attrs?.error || '200'),
        returnedJid: participant.attrs?.jid || null,
        hasError: kids.some(n => n?.tag === 'error'),
        hasAddRequest: kids.some(n => n?.tag === 'add_request')
    };
}

// groupParticipantsUpdate ka result: [{ status, jid, content: [nodes] }]
function parseUpdateResult(res) {
    const first = Array.isArray(res) ? res[0] : res;
    if (!first) {
        return { status: 'unknown', returnedJid: null, hasError: false, hasAddRequest: false };
    }
    const kids = Array.isArray(first.content) ? first.content : [];
    return {
        status: String(first.status || 'unknown'),
        returnedJid: first.jid || null,
        hasError: kids.some(n => n?.tag === 'error'),
        hasAddRequest: kids.some(n => n?.tag === 'add_request')
    };
}

function errorStatusCode(e) {
    const code = e?.statusCode ?? e?.output?.statusCode ?? e?.data?.statusCode ?? e?.status;
    return code == null ? null : String(code);
}

// Ek attempt: raw stanza pehle, warna groupParticipantsUpdate. 15s timeout.
async function attemptParticipants(conn, groupJid, jid, action, log, timeoutMs) {
    const via = typeof conn.query === 'function' ? 'raw' : 'update';
    try {
        let parsed;
        if (via === 'raw') {
            const stanza = buildParticipantsStanza(groupJid, jid, action);
            const result = await withTimeout(
                conn.query(stanza, timeoutMs), timeoutMs, `addmeta ${action}`);
            parsed = parseRawResult(result, action);
        } else {
            const res = await withTimeout(
                conn.groupParticipantsUpdate(groupJid, [jid], action),
                timeoutMs, `addmeta ${action}`);
            parsed = parseUpdateResult(res);
        }
        const attempt = { variant: jid, action, via, ...parsed };
        log(`[addmeta] ${action} ${jid} via=${via} status=${attempt.status}`
            + ` returned=${attempt.returnedJid || '-'}`
            + ` errorNode=${attempt.hasError} addRequest=${attempt.hasAddRequest}`);
        return attempt;
    } catch (e) {
        const attempt = {
            variant: jid, action, via, status: 'error',
            returnedJid: null, hasError: false, hasAddRequest: false,
            errorStatusCode: errorStatusCode(e),
            timedOut: e?.code === 'ADDMETA_TIMEOUT'
        };
        log(`[addmeta] ${action} ${jid} via=${via} status=error`
            + ` errorStatusCode=${attempt.errorStatusCode || '-'}`
            + ` timeout=${attempt.timedOut} msg=${String(e?.message || e).slice(0, 120)}`);
        return attempt;
    }
}

// 200/409 ke baad member list mein Meta AI waqai hai ya nahi — fresh
// metadata se confirm karo (ek chhoti retry, propagation lag ke liye).
async function verifyMetaPresent(conn, groupJid, log, opts = {}) {
    if (typeof conn.groupMetadata !== 'function') return { verified: null, metaJid: null };
    const delayMs = opts.verifyDelayMs ?? 2000;
    for (let i = 0; i < 2; i++) {
        if (i > 0 && delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        try {
            const meta = await withTimeout(
                conn.groupMetadata(groupJid), opts.timeoutMs || ATTEMPT_TIMEOUT_MS,
                'addmeta verify');
            const metaJid = findMetaParticipant(meta?.participants);
            log(`[addmeta] verify try=${i + 1} present=${Boolean(metaJid)} jid=${metaJid || '-'}`);
            if (metaJid) return { verified: true, metaJid };
        } catch (e) {
            log(`[addmeta] verify try=${i + 1} error msg=${String(e?.message || e).slice(0, 120)}`);
        }
    }
    return { verified: false, metaJid: null };
}

function reasonCategory(attempt) {
    if (!attempt) return 'unknown';
    if (attempt.timedOut) return 'timeout';
    const status = attempt.status === 'error' ? attempt.errorStatusCode : attempt.status;
    if (status === '401' || status === '403') return 'eligibility';
    if (status === '408') return 'identity';
    if (status === '409') return 'verify';
    if (status === '404') return 'notfound';
    if (status === '429') return 'ratelimit';
    return 'unknown';
}

// Meta AI add karo: @bot pehle, zyada se zyada 2 attempts, doosri sirf 408 par.
async function addMeta(conn, groupJid, log = console.log, opts = {}) {
    const timeoutMs = opts.timeoutMs || ATTEMPT_TIMEOUT_MS;
    const attempts = [];

    const first = await attemptParticipants(conn, groupJid, META_BOT_JID, 'add', log, timeoutMs);
    attempts.push(first);

    const settle = async (attempt) => {
        // 200 = add hua, 409 = pehle se hai — dono par member list verify karo.
        const v = await verifyMetaPresent(conn, groupJid, log, opts);
        if (v.verified) {
            return {
                ok: true, already: attempt.status === '409',
                variant: attempt.variant, status: attempt.status,
                verified: true, metaJid: v.metaJid, attempts
            };
        }
        if (v.verified === null) {
            // Metadata hi nahi mil sakta (dummy/adhura socket) — status par jao.
            return {
                ok: true, already: attempt.status === '409',
                variant: attempt.variant, status: attempt.status,
                verified: null, metaJid: null, attempts
            };
        }
        return {
            ok: false, reason: 'verify', variant: attempt.variant,
            status: attempt.status, verified: false, attempts
        };
    };

    if (first.status === '200' || first.status === '409') return settle(first);

    const identityIssue = first.status === '408' || first.errorStatusCode === '408';
    if (!identityIssue) {
        return {
            ok: false, reason: reasonCategory(first), variant: first.variant,
            status: first.status, errorStatusCode: first.errorStatusCode || null, attempts
        };
    }

    log('[addmeta] pehli attempt 408 (identity) — PN form se doosri aur aakhri koshish');
    const second = await attemptParticipants(conn, groupJid, META_PN_JID, 'add', log, timeoutMs);
    attempts.push(second);
    if (second.status === '200' || second.status === '409') return settle(second);
    return {
        ok: false, reason: reasonCategory(second), variant: second.variant,
        status: second.status, errorStatusCode: second.errorStatusCode || null, attempts
    };
}

// Remove: jo JID member list mein mila wahi pehle, fail ho to @bot fallback.
async function removeMeta(conn, groupJid, metaJid, log = console.log, opts = {}) {
    const timeoutMs = opts.timeoutMs || ATTEMPT_TIMEOUT_MS;
    const attempts = [];
    const order = [metaJid, META_BOT_JID].filter((v, i, a) => v && a.indexOf(v) === i);
    for (const jid of order) {
        const attempt = await attemptParticipants(conn, groupJid, jid, 'remove', log, timeoutMs);
        attempts.push(attempt);
        if (attempt.status === '200') {
            return { ok: true, variant: jid, status: attempt.status, attempts };
        }
    }
    const last = attempts[attempts.length - 1];
    return {
        ok: false, reason: reasonCategory(last), status: last?.status,
        errorStatusCode: last?.errorStatusCode || null, attempts
    };
}

// --- Guards (fresh metadata, LID/PN dono forms) ---

function bareJid(jid) {
    if (!jid || typeof jid !== 'string') return '';
    const [user, server] = jid.split('@');
    return server ? `${user.split(':')[0]}@${server}` : '';
}

function participantState(meta, jids) {
    const wanted = new Set((jids || []).map(bareJid).filter(Boolean));
    for (const p of meta?.participants || []) {
        if (participantJids(p).some(j => wanted.has(bareJid(j)))) {
            return { present: true, admin: Boolean(p.admin) };
        }
    }
    return { present: false, admin: false };
}

function memberAddModeOf(meta) {
    const raw = meta?.memberAddMode ?? meta?.member_add_mode ?? null;
    if (typeof raw === 'string') return raw;
    if (raw && typeof raw === 'object') return raw.mode || null;
    return null;
}

// Sender admin/owner lazmi (spam safety). Bot-admin sirf admin_add mode mein
// lazmi — warna official tareeqay ki tarah koi bhi member add kar sakta hai.
function evaluateGuards({ meta, senderJids, botJids, isOwner, ctxIsAdmins, ctxIsBotAdmins }) {
    const sender = participantState(meta, senderJids);
    const bot = participantState(meta, botJids);
    const memberAddMode = memberAddModeOf(meta);
    const senderAdmin = Boolean(isOwner || sender.admin || ctxIsAdmins);
    const botAdmin = Boolean(bot.admin || ctxIsBotAdmins);
    const botAdminRequired = memberAddMode === 'admin_add';
    return {
        senderAdmin, botAdmin, memberAddMode, botAdminRequired,
        senderPresent: sender.present, botPresent: bot.present,
        blocked: !senderAdmin ? 'sender' : (botAdminRequired && !botAdmin ? 'botadmin' : null)
    };
}

async function freshMetadata(conn, groupJid) {
    if (typeof conn.groupMetadata !== 'function') return null;
    return withTimeout(conn.groupMetadata(groupJid), ATTEMPT_TIMEOUT_MS, 'addmeta metadata')
        .catch(() => null);
}

function guardInputs(conn, ctx) {
    return {
        senderJids: [ctx.sender, ctx.senderAlt],
        botJids: [conn.user?.id, conn.user?.lid, ctx.botNumber2],
        isOwner: ctx.isOwner,
        ctxIsAdmins: ctx.isAdmins,
        ctxIsBotAdmins: ctx.isBotAdmins
    };
}

function logGuards(log, g) {
    log(`[addmeta] guard senderAdmin=${g.senderAdmin} botAdmin=${g.botAdmin}`
        + ` memberAddMode=${g.memberAddMode || 'unknown'}`
        + ` botAdminRequired=${g.botAdminRequired} blocked=${g.blocked || '-'}`);
}

// --- .metagroup fallback: naya group Meta AI ke saath banao ---

async function createMetaGroup(conn, { subject, requesterJid, botJid }, log = console.log, opts = {}) {
    const timeoutMs = opts.timeoutMs || ATTEMPT_TIMEOUT_MS;
    const participants = [...new Set([requesterJid, META_BOT_JID].filter(Boolean))]
        .filter(j => bareJid(j) !== bareJid(botJid));
    log(`[addmeta] metagroup create subject="${subject}" participants=${participants.join(',')}`);
    const created = await withTimeout(
        conn.groupCreate(subject, participants), opts.createTimeoutMs || 30000,
        'addmeta groupCreate');
    const groupJid = created?.id || created?.gid || null;
    let metaJid = findMetaParticipant(created?.participants);
    if (!metaJid && groupJid && typeof conn.groupMetadata === 'function') {
        const meta = await withTimeout(conn.groupMetadata(groupJid), timeoutMs, 'addmeta metagroup verify')
            .catch(() => null);
        metaJid = findMetaParticipant(meta?.participants);
    }
    log(`[addmeta] metagroup created group=${groupJid || '-'} metaPresent=${Boolean(metaJid)} jid=${metaJid || '-'}`);

    let promoted = false;
    const requesterIsBot = bareJid(requesterJid) === bareJid(botJid);
    if (groupJid && requesterJid && !requesterIsBot
        && typeof conn.groupParticipantsUpdate === 'function') {
        try {
            const res = await withTimeout(
                conn.groupParticipantsUpdate(groupJid, [requesterJid], 'promote'),
                timeoutMs, 'addmeta promote');
            promoted = parseUpdateResult(res).status === '200';
        } catch (e) {
            log(`[addmeta] metagroup promote error msg=${String(e?.message || e).slice(0, 120)}`);
        }
        log(`[addmeta] metagroup promote requester=${requesterJid} ok=${promoted}`);
    }

    let inviteLink = null;
    if (groupJid && typeof conn.groupInviteCode === 'function') {
        try {
            const code = await withTimeout(
                conn.groupInviteCode(groupJid), timeoutMs, 'addmeta invite');
            if (code) inviteLink = `https://chat.whatsapp.com/${code}`;
        } catch (e) {
            log(`[addmeta] metagroup invite error msg=${String(e?.message || e).slice(0, 120)}`);
        }
    }
    return {
        ok: Boolean(groupJid), groupJid, subject,
        metaPresent: Boolean(metaJid), metaJid, promoted, inviteLink
    };
}

// --- Short Urdu replies (codes sirf owner ko, wo bhi chhote se) ---

const PHONE_TEST_HINT = 'Phone par test: group kholo → group name → Add → dekho "Meta AI" list mein hai ya nahi. Agar wahan bhi nahi, to is account/country par ye feature abhi available nahi.';

function failureReply(r, isOwner) {
    const code = r?.status && r.status !== 'error' ? r.status : r?.errorStatusCode;
    const suffix = isOwner && code ? `\n(code: ${code})` : '';
    switch (r?.reason) {
        case 'eligibility':
            return `❌ Meta AI add nahi ho saka — lagta hai is account/group par ye feature available nahi (server ne mana kar diya).\n${PHONE_TEST_HINT}\nNaya group bana kar try karna ho to: .metagroup <name>${suffix}`;
        case 'identity':
            return `❌ Meta AI add nahi ho saka — server ne Meta AI ki identity accept nahi ki. Thodi dair baad phir try karo, ya .metagroup <name> se naya group banao.${suffix}`;
        case 'verify':
            return `⚠️ Server ne ok kaha magar Meta AI member list mein nahi aaya — matlab add asal mein nahi hua. Thodi dair baad .addmeta phir try karo, ya .metagroup <name> use karo.${suffix}`;
        case 'timeout':
            return `❌ Jawab nahi aaya (timeout). Thodi dair baad phir try karo.${suffix}`;
        case 'ratelimit':
            return `❌ Bohat zyada koshishein ho gayi hain — kuch dair ruk kar phir try karo.${suffix}`;
        default:
            return `❌ Meta AI add nahi ho saka. Thodi dair baad phir try karo, ya .metagroup <name> se naya group banao.${suffix}`;
    }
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
    if (!ctx.isGroup) return ctx.reply('❌ Ye command sirf group mein chalegi. Naya group Meta AI ke saath banana ho to: .metagroup <name>');
    try {
        const meta = await freshMetadata(conn, ctx.from);
        const guards = evaluateGuards({ meta, ...guardInputs(conn, ctx) });
        logGuards(console.log, guards);
        if (guards.blocked === 'sender') {
            return ctx.reply('⛔ Sirf group admin ye command use kar sakta hai.');
        }
        if (guards.blocked === 'botadmin') {
            return ctx.reply('❌ Is group mein sirf admin members add kar sakte hain — pehle bot ko group admin banao, phir .addmeta chalao.');
        }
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
        return ctx.reply(failureReply(r, ctx.isOwner));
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
    if (!ctx.isGroup) return ctx.reply('❌ Ye command sirf group mein chalegi.');
    try {
        const meta = await freshMetadata(conn, ctx.from);
        const guards = evaluateGuards({ meta, ...guardInputs(conn, ctx) });
        logGuards(console.log, guards);
        if (!guards.senderAdmin) {
            return ctx.reply('⛔ Sirf group admin ye command use kar sakta hai.');
        }
        const metaJid = meta ? findMetaParticipant(meta.participants) : null;
        if (!metaJid) return ctx.reply('ℹ️ Meta AI is group mein hai hi nahi.');
        // Remove ke liye bot-admin asal mein lazmi hai (member nikalna admin
        // ka kaam hai) — magar check fresh metadata se, cached ctx se nahi.
        if (!guards.botAdmin && meta) {
            return ctx.reply('❌ Meta AI remove karne ke liye bot ko group admin banao.');
        }
        const r = await removeMeta(conn, ctx.from, metaJid);
        if (r.ok) return ctx.reply('✅ Meta AI group se remove ho gaya.');
        const suffix = ctx.isOwner && (r.status || r.errorStatusCode)
            ? `\n(code: ${r.status !== 'error' ? r.status : r.errorStatusCode})` : '';
        return ctx.reply(`❌ Meta AI remove nahi ho saka. Thodi dair baad phir try karo.${suffix}`);
    } catch (e) {
        console.error('[addmeta] remove error:', e.message);
        return ctx.reply('❌ Meta AI remove nahi ho saka. Thodi dair baad phir try karo.');
    }
});

cmd({
    pattern: 'metagroup',
    alias: ['createmetagroup', 'newmetagroup'],
    desc: 'Naya group Meta AI ke saath banao',
    category: 'group',
    react: '🤖',
    use: '.metagroup <name>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    try {
        // Spam safety: owner kahin se bhi, group admin apne group se.
        let allowed = Boolean(ctx.isOwner);
        if (!allowed && ctx.isGroup) {
            const meta = await freshMetadata(conn, ctx.from);
            const guards = evaluateGuards({ meta, ...guardInputs(conn, ctx) });
            logGuards(console.log, guards);
            allowed = guards.senderAdmin;
        }
        if (!allowed) {
            return ctx.reply('⛔ .metagroup sirf bot owner ya group admin use kar sakta hai.');
        }
        const subject = String(ctx.q || ctx.text || (ctx.args || []).join(' ') || '')
            .trim().slice(0, 100) || 'Meta AI Group';
        // Requester ka PN form prefer karo (LID se groupCreate fail ho sakta hai).
        const requesterJid = (ctx.senderAlt && ctx.senderAlt.endsWith('@s.whatsapp.net'))
            ? ctx.senderAlt : ctx.sender;
        const r = await createMetaGroup(conn, {
            subject, requesterJid, botJid: conn.user?.id
        });
        if (!r.ok) {
            return ctx.reply('❌ Group nahi ban saka. Thodi dair baad phir try karo.');
        }
        const linkLine = r.inviteLink ? `\n🔗 Invite link: ${r.inviteLink}` : '';
        if (r.metaPresent) {
            return ctx.reply(`✅ *Group ban gaya: ${r.subject}*\n🤖 Meta AI group mein hai — @Meta AI tag karke sawal poochho.${r.promoted ? '\n👑 Tumhein group admin bhi bana diya hai.' : ''}${linkLine}`);
        }
        return ctx.reply(`⚠️ *Group ban gaya: ${r.subject}* — magar Meta AI ko server ne group mein rehne nahi diya. Lagta hai is account/country par Meta AI group feature abhi available nahi.\n${PHONE_TEST_HINT}${linkLine}`);
    } catch (e) {
        console.error('[addmeta] metagroup error:', e.message);
        const suffix = ctx.isOwner && errorStatusCode(e) ? `\n(code: ${errorStatusCode(e)})` : '';
        return ctx.reply(`❌ Group nahi ban saka. Thodi dair baad phir try karo.${suffix}`);
    }
});

module.exports = {
    META_BOT_JID, META_PN_JID, META_LID_JID, META_VARIANTS,
    isMetaJid, findMetaParticipant, addMeta, removeMeta,
    buildParticipantsStanza, parseRawResult, parseUpdateResult,
    evaluateGuards, memberAddModeOf, createMetaGroup, failureReply
};
