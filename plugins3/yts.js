const { cmd } = require('../ahmadcore')
const mediaDl = require('../lib/media-dl')
const langMod = require('../lib/language')

cmd({
    pattern: "yts",
    alias: ["ytsearch"],
    react: "☺️",
    desc: "Search videos on YouTube",
    category: "search",
    use: ".yts <video name>",
    filename: __filename
},
async (conn, mek, m, { from, q, reply, senderNumber }) => {
    // User ki .botlanguage (default Urdu) — is command ki replies isi mein
    const LANG = langMod.getLang(senderNumber);
    const t = (k, vars) => langMod.t(k, LANG, vars);
    try {
        if (!q) {
            return reply(t('yts_usage'))
        }

        // FIX: pehle bare yts() (scraping) use hota tha — Railway IP par YouTube
        // scraping block ho to search hamesha fail/timeout hoti thi aur koi
        // fallback nahi tha. Ab shared mediaDl.searchYouTube: yt-search (15s
        // timeout) fail ho to yt-dlp search (cookies ke saath) try karta hai.
        const videos = (await mediaDl.searchYouTube(q)).slice(0, 10) // top 10 results

        if (videos.length === 0) {
            return reply(t('yts_no_result'))
        }

        let text = t('yts_results_title') + "\n\n"

        for (let i = 0; i < videos.length; i++) {
            const v = videos[i]
            // yt-dlp fallback wale result mein views nahi hota — "undefined" na likho
            const views = (v.views != null && v.views !== '') ? `👁️ ${Number(v.views).toLocaleString()} views\n` : ''
            text +=
`*${i + 1}. ${v.title}*
⏱️ ${v.timestamp || 'Unknown'}
${views}🔗 ${v.url}

`
        }

        text += "*👑 AHMADSHAHZAD MD-BOT WHATSAPP BOT 👑*"

        await conn.sendMessage(
            from,
            { text },
            { quoted: mek }
        )

    } catch (e) {
        console.log("YTS ERROR:", e.message)
        reply(t('yts_error'))
    }
})
