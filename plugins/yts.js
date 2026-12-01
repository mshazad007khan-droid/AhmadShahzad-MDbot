const { cmd } = require('../ahmadcore')
const yts = require('yt-search')

cmd({
    pattern: "yts",
    alias: ["ytsearch"],
    react: "☺️",
    desc: "Search videos on YouTube",
    category: "search",
    use: ".yts <video name>",
    filename: __filename
},
async (conn, mek, m, { from, q, reply }) => {
    try {
        if (!q) {
            return reply(
                "*🔍 AP NE YOUTUBE KI VIDEOS SEARCH KARNI HAI 🥺*\n\n" +
                "*Use:*\n.yts Video name\n\n" +
                "*Example:*\n.yts Tajdar e Haram"
            )
        }

        // AREA-4 FIX: yt-search baghair timeout ke hang ho sakta tha.
        const search = await Promise.race([
            yts(q),
            new Promise((_, reject) => setTimeout(() => reject(new Error('SEARCH_TIMEOUT')), 15000))
        ])
        const videos = search.videos.slice(0, 10) // top 10 results

        if (videos.length === 0) {
            return reply("*❌ KOI VIDEO NAHI MILI 🥺*")
        }

        let text = "*📺 YOUTUBE SEARCH RESULTS 📺*\n\n"

        for (let i = 0; i < videos.length; i++) {
            const v = videos[i]
            text +=
`*${i + 1}. ${v.title}*
⏱️ ${v.timestamp}
👁️ ${v.views} views
🔗 ${v.url}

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
        if (e.message === 'SEARCH_TIMEOUT') return reply("*❌ SEARCH ME ZYADA WAQT LAG GAYA 🥺 DOBARA TRY KARO*")
        reply("*❌ YOUTUBE SEARCH ME ERROR AYA 🥺*")
    }
})
