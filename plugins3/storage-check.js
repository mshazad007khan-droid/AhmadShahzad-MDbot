// plugins3/storage-check.js — .storage : redeploy par data / sessions bachte hain ya nahi, WhatsApp se hi check karo (sirf owner).
// Panel / Railway logs kholne ki zaroorat nahi. Koi setting nahi badalta — sirf dikhata hai.
const fs = require('fs');
const path = require('path');
const { cmd } = require('../ahmadcore');

function freeInfo(dir) {
    try {
        const s = fs.statfsSync(dir);
        const bs = Number(s.bsize), MB = 1048576;
        return { free: Math.floor(Number(s.bavail !== undefined ? s.bavail : s.bfree) * bs / MB), total: Math.floor(Number(s.blocks) * bs / MB) };
    } catch (_) { return null; }
}
function countSessions(dir) {
    let live = 0, paired = 0;
    try {
        for (const d of fs.readdirSync(dir)) {
            if (!/^session_\d+$/.test(d)) continue;
            live++;
            try { const c = JSON.parse(fs.readFileSync(path.join(dir, d, 'creds.json'), 'utf8')); if (c && (c.registered === true || c.account)) paired++; } catch (_) {}
        }
    } catch (_) {}
    return { live, paired };
}

cmd({
    pattern: 'storage',
    alias: ['volumecheck', 'savecheck'],
    desc: 'Redeploy par sessions / channels bachte hain ya nahi — storage check (owner)',
    category: 'system',
    react: '💾',
    filename: __filename
}, async (conn, mek, m, { reply, isOwner, isCreator, fromMe }) => {
    try {
        if (!(isOwner || isCreator || fromMe)) return reply('⛔ Ye command sirf bot owner ke liye hai.');
        const si = global.__storageInfo || {};
        const sessDir = process.env.SESSION_DIR || path.join(__dirname, '..', 'session');
        const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db');
        const fi = freeInfo(sessDir) || freeInfo(dataDir);
        const sc = countSessions(sessDir);
        let mongo = false; try { mongo = require('mongoose').connection.readyState === 1; } catch (_) {}
        let channels = 0; try { channels = (JSON.parse(fs.readFileSync(path.join(dataDir, 'channels.json'), 'utf8')) || []).length; } catch (_) {}

        const mountTxt = (si.realMount === true || si.survivedRedeploy) ? '✅ haan (asli volume)' : si.realMount === false ? '❌ NAHI (container ka apna folder)' : '❔ pata nahi chala';
        const persistTxt = si.survivedRedeploy ? `✅ haan — pichle redeploy se bacha (boot #${si.boots || '?'})` : si.firstBoot ? '🆕 is boot par pehli baar mila — ek redeploy karke dobara .storage chalao' : '❌ volume nahi mila';

        let verdict;
        if ((si.realMount === false && !si.survivedRedeploy) || !si.vol) verdict = mongo
            ? '🟡 Volume nahi hai magar MongoDB connected hai — sessions MongoDB se wapas aayengi.'
            : '🔴 REDEPLOY PAR SAB UD JAYEGA. Railway > Service > Volumes: volume isi service se attached ho, Mount Path /data ho. Ya MONGODB_URI lagao.';
        else if (si.survivedRedeploy) verdict = '🟢 Sab theek: volume redeploy se bach raha hai.';
        else verdict = '🟡 Volume laga hai magar abhi saboot nahi — ek redeploy ke baad dobara .storage chalao, "pichle redeploy se bacha" aana chahiye.';

        const t =
`╭━━❮ 💾 𝐒𝐓𝐎𝐑𝐀𝐆𝐄 𝐂𝐇𝐄𝐂𝐊 ❯━━⬣
┃ 📁 volume ➜ ${si.vol || 'NAHI'}
┃ 🔗 asli mount ➜ ${mountTxt}
┃ ♻️ redeploy se bacha ➜ ${persistTxt}
┃ 🔐 sessions ➜ ${sc.paired} paired / ${sc.live} folders
┃ 📺 panel channels ➜ ${channels}
┃ 🗂️ DATA_DIR ➜ ${dataDir}
┃ 🗝️ SESSION_DIR ➜ ${sessDir}
┃ 💽 jagah ➜ ${fi ? `${fi.free} MB khali / ${fi.total} MB` : 'pata nahi'}
┃ 🍃 MongoDB ➜ ${mongo ? '✅ connected (backup)' : '— nahi (sirf volume)'}
╰━━━━━━━━━━━━━━━━━━⬣

${verdict}`;
        await reply(t);
    } catch (e) {
        try { await reply('❌ Storage check error: ' + e.message); } catch (_) {}
    }
});
