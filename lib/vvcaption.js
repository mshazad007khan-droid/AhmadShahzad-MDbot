// lib/vvcaption.js (v29) — view-once khulne par neeche aane wala caption: VIP design, sirf zaroori cheezein.
//   👁️ ONCE VIEW OPENED · type · size · from (+ asli caption agar sender ne likha ho) · powered by Ahmad Shahzad MD
// Sirf text banata hai (koi baileys / network dependency nahi). .vv / .vv2 / keyword / react / .antivv sab yahi use karte hain.
'use strict';
const vipui = require('./vipui');

const formatBytes = (bytes) => {
    bytes = Number(bytes) || 0;
    if (!bytes) return '0 B';
    const k = 1024, sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const POWERED = `✦ ${vipui.smallCaps('powered by')} ${vipui.bold('Ahmad Shahzad MD')} ✦`;

// vvCaption({ kind: 'image', bytes: 123456, from: '9230...', caption: 'sender ka text' })
function vvCaption({ kind, bytes, from, caption } = {}) {
    const label = String(kind || 'media').replace(/^./, c => c.toUpperCase());
    const rows = [
        `📁 ${vipui.smallCaps('type')} ➜ ${label}`,
        `📦 ${vipui.smallCaps('size')} ➜ ${formatBytes(bytes)}`,
    ];
    if (from) rows.push(`👤 ${vipui.smallCaps('from')} ➜ ${from}`);
    const cap = String(caption || '').trim();
    if (cap) rows.push(`📝 ${vipui.smallCaps('caption')} ➜ ${cap}`);
    return `╭━━❮ 👁️ ${vipui.bold('ONCE VIEW OPENED')} ❯━━⬣\n` +
        rows.map(r => `┃ ${r}`).join('\n') +
        `\n╰━━━━━━━━━━━━━━━━━━⬣\n${POWERED}`;
}

module.exports = { vvCaption, formatBytes, POWERED };
