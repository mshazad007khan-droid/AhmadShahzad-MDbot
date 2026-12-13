// 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — YouTube drama search and download
// .drama <name> — search + seedha download aur send (reply ki zaroorat nahi)
const { cmd } = require('../ahmadcore');
const yts = require('yt-search');
const path = require('path');
const config = require('../config');
const mediaDl = require('../lib/media-dl');
const vh = require('../lib/vidhelper');
const langMod = require('../lib/language');

function cleanFileName(value) {
    return String(value || 'drama')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100) || 'drama';
}

cmd({
    pattern: 'drama',
    alias: ['darama', 'dramadl'],
    desc: 'YouTube par 15+ minute drama search aur download',
    category: 'download',
    react: '🎬',
    use: '.drama <drama name>',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const reply = ctx.reply || (text => conn.sendMessage(ctx.from || mek.key.remoteJid, { text }, { quoted: mek }));
    const chat = ctx.from || mek.key?.remoteJid;
    const query = String(ctx.q || '').trim();
    // User ki .botlanguage (default Urdu) — is command ki replies isi mein
    const LANG = langMod.getLang(ctx.senderNumber);
    const t = (k, vars) => langMod.t(k, LANG, vars);

    const _t0 = Date.now();
    try {
        if (!query) return reply(t('drama_no_name'));
        if (/youtube\.com\/|youtu\.be\//i.test(query)) {
            return reply(t('drama_no_link'));
        }

        reply(t('drama_searching')).catch(() => {});   // Fix4: searching msg search ko na roke
        let video = null;
        for (const q of [`${query} full episode`, query, `${query} drama`]) {
            // searchYouTube: yt-search 15s timeout, fail ho to yt-dlp search (cookies ke saath).
            // Pehle bare yts() hang ho kar command rok deta tha.
            // FIX: har query 60s mein bandhi (cookies-first yt-dlp search 2 koshishon mein
            // 60s+ le sakti hai — 3 queries pehle 3 minute tak latak sakte the).
            const vids = await mediaDl.withTimeout(mediaDl.searchYouTube(q), 60000, 'SEARCH_TIMEOUT').catch(() => []);
            video = vids.find(item => Number(item.seconds) >= 900) || vids.find(item => Number(item.seconds) >= 420);
            if (video) break;
        }
        if (!video) return reply(t('drama_not_found'));
        const searchMs = Date.now() - _t0;

        const caption = [
            '╭━━━〔 🎬 𝐃𝐑𝐀𝐌𝐀 𝐃𝐎𝐖𝐍𝐋𝐎𝐀𝐃𝐄𝐑 〕━━━╮',
            `┃ 🎞️ Title: ${video.title}`,
            `┃ ⏱️ Duration: ${video.timestamp}`,
            `┃ 👁️ Views: ${Number(video.views || 0).toLocaleString()}`,
            `┃ 📺 Channel: ${video.author?.name || 'Unknown'}`,
            '┃',
            t('drama_downloading'),
            '╰━━━━━━━━━━━━━━━━━━━━╯',
            `\n${config.BOT_FOOTER || '© 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}`
        ].join('\n');

        // Fix4: download PEHLE shuru — card + status parallel, final send se
        // pehle unka wait max 3s. Heights [360,240,144]; >35min seedha 240p.
        const _td = Date.now();
        const downloadP = mediaDl.withTimeout(mediaDl.downloadFullVideoFile(video.url, { maxBytes: 400 * 1024 * 1024, heights: mediaDl.fullVideoHeights(video.seconds), durationSec: video.seconds, timeoutMs: 8 * 60 * 1000 }), 15 * 60 * 1000, 'DOWNLOAD_TIMEOUT');
        const _tc = Date.now();
        const cardP = conn.sendMessage(chat, {
            image: { url: video.thumbnail },
            caption
        }, { quoted: mek }).catch(() => reply(caption)).then(() => Date.now() - _tc).catch(() => Date.now() - _tc);
        const statusP = vh.sendStatus(conn, chat, mek, `⬇️ *Downloading:* ${video.title}`);
        let dl = null;
        let statusKey = null;
        try {
            conn.sendMessage(chat, { react: { text: '⏳', key: mek.key } }).catch(() => {});
            dl = await downloadP;
            const downloadMs = Date.now() - _td;
            const cardMs = await Promise.race([cardP, new Promise(r => setTimeout(() => r(-1), 3000))]);
            statusKey = await Promise.race([statusP, new Promise(r => setTimeout(() => r(null), 3000))]);

            const title = cleanFileName(video.title);
            const mb = (dl.size / 1048576).toFixed(0);
            const cap = `╭━━━〔 🎬 𝐃𝐑𝐀𝐌𝐀 〕━━━╮\n┃ ${video.title}\n┃ 📦 ${mb} MB · ${dl.height}p\n╰━━━━━━━━━━━━━━━━━━━━╯`;
            const ext = (path.extname(dl.path || '').replace(/^\./, '') || 'mp4');
            vh.editStatus(conn, chat, statusKey, `⬆️ *Upload ho rahi hai:* ${video.title}`);
            // FIX: drama DOCUMENT (MP4 file) mein — pehle video bhejti thi, document sirf
            // fail hone par. User ne movies ki tarah dramas bhi document mein mange hain.
            try {
                await conn.sendMessage(chat, { document: { url: dl.path }, mimetype: vh.mimeForExt(ext), fileName: `${title}.${ext}`, caption: cap }, { quoted: mek });
            } catch (e) {
                console.warn('[AHMAD SHAHZAD DRAMA] document send failed, trying video:', e.message);
                await conn.sendMessage(chat, { video: { url: dl.path }, mimetype: 'video/mp4', caption: cap }, { quoted: mek });
            }
            mediaDl.speedLog('drama', { searchMs, cardMs, downloadMs, totalMs: Date.now() - _t0, bytes: dl.size, height: dl.height });
            vh.editStatus(conn, chat, statusKey, `✅ *${video.title}* — bhej di gayi!`);
            await conn.sendMessage(chat, { react: { text: '✅', key: mek.key } }).catch(() => {});
        } catch (error) {
            console.error('[AHMAD SHAHZAD DRAMA] Failed:', (error.details && error.details.join(' | ')) || error.message);
            vh.editStatus(conn, chat, statusKey, t('drama_failed'));
            await conn.sendMessage(chat, { react: { text: '❌', key: mek.key } }).catch(() => {});
            const why = mediaDl.explainError(error, LANG);
            await reply(t('drama_failed') + (why ? '\n\n💡 ' + why : t('failed_retry')));
        } finally {
            if (dl && dl.cleanup) dl.cleanup();
        }
    } catch (error) {
        console.error('[AHMAD SHAHZAD DRAMA] Command failed:', error.message);
        return reply(t('drama_search_error'));
    }
});
