// 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — YouTube drama search and download
// .drama <name> — search + seedha download aur send (reply ki zaroorat nahi)
const { cmd } = require('../arslan');
const yts = require('yt-search');
const config = require('../config');
const mediaDl = require('../lib/media-dl');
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

    try {
        if (!query) return reply(t('drama_no_name'));
        if (/youtube\.com\/|youtu\.be\//i.test(query)) {
            return reply(t('drama_no_link'));
        }

        await reply(t('drama_searching'));
        let video = null;
        for (const q of [`${query} full episode`, query, `${query} drama`]) {
            // searchYouTube: yt-search 15s timeout, fail ho to yt-dlp search (cookies ke saath).
            // Pehle bare yts() hang ho kar command rok deta tha.
            const vids = await mediaDl.searchYouTube(q);
            video = vids.find(item => Number(item.seconds) >= 900) || vids.find(item => Number(item.seconds) >= 420);
            if (video) break;
        }
        if (!video) return reply(t('drama_not_found'));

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

        await conn.sendMessage(chat, {
            image: { url: video.thumbnail },
            caption
        }, { quoted: mek }).catch(() => reply(caption));

        // Seedha download aur send — koi reply ki zaroorat nahi
        let dl = null;
        try {
            await conn.sendMessage(chat, { react: { text: '⏳', key: mek.key } }).catch(() => {});

            // Apne server par yt-dlp se download (koi third-party API nahi)
            // FIX: lambi download par 15 min overall timeout (warna command ghanton latki rehti thi)
            dl = await mediaDl.withTimeout(mediaDl.downloadFullVideoFile(video.url, { maxBytes: 400 * 1024 * 1024 }), 15 * 60 * 1000, 'DOWNLOAD_TIMEOUT');

            const title = cleanFileName(video.title);
            const mb = (dl.size / 1048576).toFixed(0);
            const cap = `╭━━━〔 🎬 𝐃𝐑𝐀𝐌𝐀 〕━━━╮\n┃ ${video.title}\n┃ 📦 ${mb} MB · ${dl.height}p\n╰━━━━━━━━━━━━━━━━━━━━╯`;
            try {
                await conn.sendMessage(chat, { video: { url: dl.path }, mimetype: 'video/mp4', caption: cap }, { quoted: mek });
            } catch (e) {
                // video send fail ho to document ke tor par bhej do
                console.warn('[AHMAD SHAHZAD DRAMA] video send failed, trying document:', e.message);
                await conn.sendMessage(chat, { document: { url: dl.path }, mimetype: 'video/mp4', fileName: `${title}.mp4`, caption: cap }, { quoted: mek });
            }
            await conn.sendMessage(chat, { react: { text: '✅', key: mek.key } }).catch(() => {});
        } catch (error) {
            console.error('[AHMAD SHAHZAD DRAMA] Failed:', (error.details && error.details.join(' | ')) || error.message);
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
