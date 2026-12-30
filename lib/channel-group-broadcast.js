// lib/channel-group-broadcast.js — Channel Group Broadcast v1
// Status Broadcast ki extension: owner link/text/photo/video de to har live
// bot user ke apne session se
//   • un channels mein post lage jahan wo Admin/Owner hai
//     (lib/chforward.adminChannels — mex role / proven / panel declared)
//   • un sab groups mein message jaye jahan wo hai
//     (announce-only group mein sirf tab jab wo admin ho, warna wahan
//      message ja hi nahi sakta — skip gin kar report hota hai)
// caption mein "through bot owner" ke saath. Ek hi channel/group par do
// bot users admin hon to post sirf ek dafa jati hai (shared claimed set).
'use strict';

const { buildContent } = require('./status-broadcast');

const MAX_TARGETS_PER_USER = 300;   // rate-limit/ban se bachne ke liye cap

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const bareId = (jid) => String(jid || '').split('@')[0].split(':')[0];

// Groups: saare participating; announce-only mein admin lazmi.
async function discoverGroups(sock, deps) {
    deps = deps || {};
    if (!sock || typeof sock.groupFetchAllParticipating !== 'function') return { groups: [], skippedAnnounce: 0 };
    const chats = await sock.groupFetchAllParticipating();
    let me = new Set([sock.user && sock.user.id, sock.user && sock.user.lid]
        .filter(Boolean).map(bareId).filter(Boolean));
    try {
        const selfAliasSet = deps.selfAliasSet || require('./chforward').selfAliasSet;
        if (typeof selfAliasSet === 'function') me = await selfAliasSet(sock, chats);
    } catch (_) {}
    const groups = [];
    let skippedAnnounce = 0;
    for (const [jid, g] of Object.entries(chats || {})) {
        if (!String(jid).endsWith('@g.us')) continue;
        const mine = ((g && g.participants) || []).find(pt =>
            [pt && pt.id, pt && pt.lid, pt && pt.jid, pt && pt.phoneNumber, pt && pt.phone_number]
                .filter(Boolean).map(bareId).some(id => me.has(id)));
        const isAdmin = !!(mine && (mine.admin === 'admin' || mine.admin === 'superadmin' || mine.admin === true));
        if (g && g.announce && !isAdmin) { skippedAnnounce++; continue; }
        groups.push({ jid, name: (g && g.subject) || jid, admin: isAdmin });
    }
    return { groups, skippedAnnounce };
}

async function discoverTargets(sock, deps) {
    deps = deps || {};
    const adminChannels = deps.adminChannels || require('./chforward').adminChannels;
    const [chMap, grp] = await Promise.all([
        Promise.resolve().then(() => adminChannels(sock, { strict: true })).catch(() => new Map()),
        discoverGroups(sock, deps).catch(() => ({ groups: [], skippedAnnounce: 0 }))
    ]);
    const channels = [...(chMap && typeof chMap.entries === 'function' ? chMap.entries() : [])]
        .filter(([jid]) => String(jid).endsWith('@newsletter'))
        .map(([jid, name]) => ({ jid, name: name || jid }));
    // Panel Tool v2: argo wall par role maloom na ho to attempt channels
    // bhi post try karte hain — delivery verify pakka kare to proven
    // registry mein ja kar CH count sahi ho jata hai.
    const attempt = (chMap && chMap.attemptChannels && typeof chMap.attemptChannels.entries === 'function')
        ? [...chMap.attemptChannels.entries()] : [];
    for (const [jid, name] of attempt) {
        if (String(jid).endsWith('@newsletter') && !channels.some(c => c.jid === jid)) channels.push({ jid, name: name || jid, attempt: true });
    }
    return { channels, groups: grp.groups, skippedAnnounce: grp.skippedAnnounce };
}

// claimed: broadcast-wide Set (sab users mein shared) — ek channel/group
// par ek hi post, chahe kitne bot users wahan admin hon.
async function postToTargets(sock, { text, media, botName, mode, targets } = {}, deps) {
    mode = mode === 'post' ? 'post' : 'status';
    targets = targets || { channel: true, group: true };
    deps = deps || {};
    if (!sock || !sock.user || typeof sock.sendMessage !== 'function') throw new Error('offline');
    const claimed = deps.claimed || new Set();
    const gapMs = deps.gapMs != null ? deps.gapMs : 1200;
    const sendChannel = deps.sendChannel || (async (jid, content) => {
        const cf = require('./chforward');
        if (typeof cf.sendToChannelChecked === 'function') return cf.sendToChannelChecked(sock, jid, content);
        return sock.sendMessage(jid, content);
    });
    const { channels, groups, skippedAnnounce } = await discoverTargets(sock, deps);
    const content = buildContent({ text, media, botName });
    const stats = {
        channels: { found: channels.length, ok: 0, fail: 0, dup: 0 },
        groups: { found: groups.length, ok: 0, fail: 0, dup: 0, skippedAnnounce },
        fails: []
    };
    let sent = 0;
    const run = async (list, bucket, send) => {
        for (const t of list) {
            if (claimed.has(t.jid)) { stats[bucket].dup++; continue; }
            if (sent >= MAX_TARGETS_PER_USER) { stats[bucket].fail++; stats.fails.push({ jid: t.jid, name: t.name, reason: 'limit (300) poori' }); continue; }
            claimed.add(t.jid);   // pehle claim: dusra user yahan dobara na bheje
            try {
                await send(t.jid, content);
                stats[bucket].ok++; sent++;
            } catch (e) {
                stats[bucket].fail++;
                let reason = String((e && e.message) || e || 'fail').slice(0, 90);
                try { reason = require('./chforward').shortReason(e); } catch (_) {}
                stats.fails.push({ jid: t.jid, name: t.name, reason });
            }
            if (gapMs) await sleep(gapMs + Math.floor(Math.random() * 600));
        }
    };
    if (targets.channel !== false) await run(channels, 'channels', sendChannel);
    // Group Status v1: groups mein normal message nahi, asal Group Status
    // (24h, sirf group members ko). Fail ho to fail ginna hai, chupke se
    // normal message nahi bhejna.
    const sendGroup = deps.sendGroup || (mode === 'post'
        ? ((jid, c) => sock.sendMessage(jid, c))
        : ((jid, c) => require('./group-status').sendGroupStatus(sock, jid, c, deps.groupStatusDeps)));
    if (targets.group !== false) await run(groups, 'groups', sendGroup);
    stats.fails = stats.fails.slice(0, 10);
    return stats;
}

module.exports = { discoverGroups, discoverTargets, postToTargets, MAX_TARGETS_PER_USER };
