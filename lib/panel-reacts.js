// lib/panel-reacts.js — panel ki "Auto React" list (channel + group) ek jagah
// dikhane ke liye. Asli data chauto.json (channels) aur gcauto.json (groups)
// mein hai; naam + last react/subscribe status lib/panel-status se aata hai.
// Naam ghayab ho to throttled backfill live socket se resolve kar deta hai —
// agli panel refresh par naam dikh jata hai. React behaviour yahan nahi badalta.
const chauto = require('./chauto');
const gcauto = require('./gcauto');
const panelStatus = require('./panel-status');

function backfillName(type, jid, link) {
    if (!panelStatus.liveSocket()) return;
    if (!panelStatus.shouldBackfill('react:' + jid)) return;
    const code = link ? (String(link).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/) || [])[1] : null;
    const resolve = type === 'channel' ? panelStatus.resolveChannel : panelStatus.resolveGroup;
    resolve({ code, jid, link }).catch(() => {});   // resolve khud naam cache kar deta hai
}

function entry(type, jid, cfg) {
    const st = panelStatus.statusFor(jid);
    const name = cfg.name || (st && st.name) || '';
    if (!name) backfillName(type, jid, cfg.link || '');
    return {
        type, jid, name,
        link: cfg.link || null,
        emojis: cfg.emojis || [], at: cfg.at || 0,
        ...(st && st.lastReact ? { lastReact: st.lastReact } : {}),
        ...(st && st.lastSubscribe ? { lastSubscribe: st.lastSubscribe } : {}),
    };
}

function all() {
    const out = [];
    const ch = chauto.list();
    for (const jid of Object.keys(ch)) out.push(entry('channel', jid, ch[jid]));
    const gc = gcauto.list();
    for (const jid of Object.keys(gc)) out.push(entry('group', jid, gc[jid]));
    // Panel channels/groups ka naam-backfill bhi yahin se trigger ho jaye
    // (stores apni throttle rakhte hain; result agli refresh par dikhega).
    try { require('./channels-store').list().catch(() => {}); } catch (_) {}
    try { require('./groups-store').list().catch(() => {}); } catch (_) {}
    return out.sort((a, b) => b.at - a.at);
}
module.exports = { all };
