// plugins/premiumsticker.js — .premiumsticker: apni photo/sticker ko
// premium-flag wala sticker bana kar bhejo.
// WhatsApp ke naye StickerMessage mein `premium` field (24, int32) hai jo
// stock Baileys rc14 ke proto mein nahi — scripts/patch-baileys.js ka
// 'sticker-premium' group wo field jod deta hai. Ye Meta ka paid pack
// nahi hai aur na hi us ke assets hain: sticker user ki apni media se
// banta hai, sirf premium flag lagta hai (jaise doosre bots karte hain).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tmpdir } = require('os');
const { cmd } = require('../arslan');

const MAX_INPUT = 20 * 1024 * 1024;

function premiumContent(webpBuffer) {
    return { sticker: webpBuffer, premium: 1 };
}

// Media buffer -> 512x512 webp sticker (animated source animated rehta hai).
async function toStickerWebp(buffer, kind) {
    const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
    const ffmpeg = require('fluent-ffmpeg');
    ffmpeg.setFfmpegPath(ffmpegPath);
    const id = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(tmpdir(), `psticker-${id}.in`);
    const outPath = path.join(tmpdir(), `psticker-${id}.webp`);
    fs.writeFileSync(inPath, buffer);
    try {
        await new Promise((resolve, reject) => {
            const cmdF = ffmpeg(inPath)
                .on('error', reject)
                .on('end', () => resolve(true))
                .addOutputOptions([
                    '-vcodec', 'libwebp',
                    '-vf', "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0",
                    '-loop', '0',
                    '-preset', 'default',
                    '-an',
                    '-vsync', '0'
                ]);
            if (kind === 'video') cmdF.duration(6);
            cmdF.toFormat('webp').save(outPath);
        });
        return fs.readFileSync(outPath);
    } finally {
        try { fs.unlinkSync(inPath); } catch (_) {}
        try { fs.unlinkSync(outPath); } catch (_) {}
    }
}

async function downloadOwn(m, kind) {
    const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
    const stream = await downloadContentFromMessage(m.msg, kind);
    const chunks = [];
    let got = 0;
    for await (const c of stream) {
        got += c.length;
        if (got > MAX_INPUT) { try { stream.destroy(); } catch (_) {} throw new Error('TOO_BIG'); }
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}

cmd({
    pattern: 'premiumsticker',
    alias: ['psticker', 'premiumstiker'],
    desc: 'Photo/sticker ko premium sticker banao',
    category: 'image',
    react: '👑',
    use: '.premiumsticker (photo/sticker par reply karo)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const reply = ctx.reply;
    try {
        let buffer = null;
        let kind = null;
        const q = m.quoted;
        if (q && ['imageMessage', 'stickerMessage', 'videoMessage'].includes(q.mtype)) {
            kind = q.mtype.replace('Message', '');
            buffer = await q.download();
        } else if (['imageMessage', 'stickerMessage', 'videoMessage'].includes(m.mtype)) {
            kind = m.mtype.replace('Message', '');
            buffer = await downloadOwn(m, kind);
        }
        if (!buffer || !buffer.length) {
            return reply('👑 *Premium Sticker*\nKisi photo, sticker ya chhoti video par reply karke `.premiumsticker` likho, wo premium sticker ban kar aayega.');
        }
        if (buffer.length > MAX_INPUT) {
            return reply('❌ File bohat bari hai. Chhoti photo/video par try karo.');
        }
        // Pehle se webp sticker hai to dobara convert ki zaroorat nahi
        const isWebp = buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
        const webp = isWebp ? buffer : await toStickerWebp(buffer, kind);
        await conn.sendMessage(ctx.from, premiumContent(webp), { quoted: mek });
    } catch (e) {
        console.error('[premiumsticker] error:', e.message);
        return reply('❌ Premium sticker nahi ban saka. Doosri photo/sticker par try karo.');
    }
});

module.exports = { premiumContent, toStickerWebp };
