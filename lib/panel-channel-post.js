// lib/panel-channel-post.js — Group Status v1 (panel CH count + post)
// Panel user par CH 1 / CH 2 = kitne channels mein Admin/Owner hai.
// CH tap -> us user ke admin channels list -> chun kar bot ki post
// (link/text/photo/video, through bot owner caption) un channels mein.
'use strict';

const { buildContent } = require('./status-broadcast');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function listUserChannels(sock, deps) {
    deps = deps || {};
    if (!sock || !sock.user) throw new Error('user offline hai, connect hone par list milegi');
    const adminChannels = deps.adminChannels || require('./chforward').adminChannels;
    const map = await adminChannels(sock, { strict: true });
    const channels = [...(map && typeof map.entries === 'function' ? map.entries() : [])]
        .filter(([jid]) => String(jid).endsWith('@newsletter'))
        .map(([jid, name]) => ({ jid, name: name || jid, verified: true }));
    // Panel Tool v2: role maloom na ho (argo) to attempt channel bhi list
    // mein — post delivery-verify se pakka hoga, count verified ka hi hai.
    const attempt = (map && map.attemptChannels && typeof map.attemptChannels.entries === 'function')
        ? [...map.attemptChannels.entries()] : [];
    for (const [jid, name] of attempt) {
        if (String(jid).endsWith('@newsletter') && !channels.some(c => c.jid === jid)) channels.push({ jid, name: name || jid, verified: false, attempt: true });
    }
    return { count: channels.filter(c => c.verified).length, attemptCount: channels.filter(c => c.attempt).length, channels };
}

async function postToUserChannels(sock, { channels, text, media, botName } = {}, deps) {
    deps = deps || {};
    if (!sock || !sock.user) throw new Error('user offline hai');
    const wanted = [...new Set((channels || []).map(String).filter(j => j.endsWith('@newsletter')))];
    if (!wanted.length) throw new Error('koi channel nahi chuna');
    if (!String(text || '').trim() && !media) throw new Error('post likhein ya photo/video attach karein');
    // Sirf wohi channels jin mein ye user asal Admin/Owner hai — panel se
    // aya jid bharosa nahi, dobara verify.
    const { channels: mine } = await listUserChannels(sock, deps);
    const mineSet = new Set(mine.map(c => c.jid));
    const sendChannel = deps.sendChannel || (async (jid, content) => {
        const cf = require('./chforward');
        if (typeof cf.sendToChannelChecked === 'function') return cf.sendToChannelChecked(sock, jid, content);
        return sock.sendMessage(jid, content);
    });
    const content = buildContent({ text, media, botName });
    const gapMs = deps.gapMs != null ? deps.gapMs : 1200;
    const stats = { ok: 0, fail: 0, skipped: 0, fails: [] };
    for (const jid of wanted) {
        if (!mineSet.has(jid)) { stats.skipped++; stats.fails.push({ jid, reason: 'is channel mein admin nahi' }); continue; }
        try { await sendChannel(jid, content); stats.ok++; }
        catch (e) {
            stats.fail++;
            let reason = String((e && e.message) || e || 'fail').slice(0, 90);
            try { reason = require('./chforward').shortReason(e); } catch (_) {}
            stats.fails.push({ jid, reason });
        }
        if (gapMs) await sleep(gapMs + Math.floor(Math.random() * 600));
    }
    return stats;
}

module.exports = { listUserChannels, postToUserChannels };
