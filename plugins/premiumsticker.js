// plugins/premiumsticker.js — .premiumsticker: apni photo/sticker ko
// premium sticker PACK bana kar bhejo (pack card, cover, name, publisher,
// tap karke Add to library — yahi asal dikhne wala effect hai; single
// sticker par premium flag client mein dikhta hi nahi tha).
// Pack lib/stickerpack.js banata hai, origin USER_CREATED, har sticker
// entry par premium:1. Pack fail ho jaye to purana single premium-flag
// sticker (StickerMessage premium field 24, patch-baileys 'sticker-premium')
// fallback hai. Ye Meta ka paid pack nahi hai aur na hi us ke assets
// hain: sticker user ki apni media se banta hai.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tmpdir } = require('os');
const { cmd } = require('../arslan');
const { sendStickerPack } = require('../lib/stickerpack');
const { packListText, buildNumberedPack, isPackCached, parsePackNumber, BRANDED_PACK, buildBrandedPack, isBrandedCached, addBrandedExif } = require('../lib/premiumpacks');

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

// Tray icon: 252x252 PNG (pack cover). Fail ho to null — pack bina cover bhi jata hai.
async function toTrayPng(webpBuffer) {
    const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
    const ffmpeg = require('fluent-ffmpeg');
    ffmpeg.setFfmpegPath(ffmpegPath);
    const id = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(tmpdir(), `psticker-tray-${id}.webp`);
    const outPath = path.join(tmpdir(), `psticker-tray-${id}.png`);
    fs.writeFileSync(inPath, webpBuffer);
    try {
        await new Promise((resolve, reject) => {
            ffmpeg(inPath).on('error', reject).on('end', () => resolve(true))
                .addOutputOptions(['-frames:v', '1', '-vf', 'scale=252:252:force_original_aspect_ratio=decrease,pad=252:252:-1:-1:color=white@0.0'])
                .toFormat('png').save(outPath);
        });
        return fs.readFileSync(outPath);
    } catch (_) { return null; }
    finally {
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
    desc: 'AhmadShahzad-MD premium animated sticker pack lo',
    category: 'image',
    react: '👑',
    use: '.premiumsticker (ek branded pack, 30 heavy animated stickers)',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const reply = ctx.reply;
    try {
        // Numbered pack: .premiumsticker 1..5, reply ki shart nahi.
        // Har pack 60 ANIMATED stickers; WhatsApp ek pack mein max 30
        // rakhta hai, is liye do pack cards (30+30) jate hain.
        const sel = parsePackNumber(ctx.q);
        if (sel.kind === 'pack') {
            if (!isPackCached(sel.n)) {
                await reply('⏳ Animated pack ban raha hai, pehli dafa thora time lagega...');
            }
            const built = await buildNumberedPack(sel.n);
            const trayPng = await toTrayPng(built.webps[0]);
            try {
                for (let part = 0; part < built.parts.length; part++) {
                    await sendStickerPack(conn, ctx.from, {
                        webps: built.parts[part], trayPng,
                        name: `${built.pack.name} (${part + 1}/2)`,
                        publisher: BRANDED_PACK.publisher,
                        emojis: [built.pack.emoji],
                        description: `${built.pack.name} (${built.pack.theme}) 60 animated stickers — AhmadShahzad-MD`
                    });
                }
            } catch (e) {
                console.error('[premiumsticker] pack fail, single sticker fallback:', e.message);
                await conn.sendMessage(ctx.from, premiumContent(built.webps[0]), { quoted: mek });
                return reply('👑 Pack nahi ban saka, premium animated sticker bhej diya hai.');
            }
            return;
        }
        if (sel.kind === 'invalid') {
            return reply('❌ Sirf `.premiumsticker` likho, pack aa jayega.\n\n' + packListText());
        }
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
            // Default: sirf EK branded pack card — naam AhmadShahzad-MD,
            // neeche publisher/description mein pair site ka link. Jo bhi
            // sticker aage bheje, save karne par yahi naam+link dikhega.
            if (!isBrandedCached()) {
                await reply('⏳ Premium pack ban raha hai, pehli dafa thora time lagega...');
            }
            const built = await buildBrandedPack();
            const trayPng = await toTrayPng(built.webps[0]);
            try {
                await sendStickerPack(conn, ctx.from, {
                    webps: built.webps, trayPng,
                    name: BRANDED_PACK.name,
                    publisher: BRANDED_PACK.publisher,
                    emojis: [BRANDED_PACK.emoji],
                    description: BRANDED_PACK.description
                });
            } catch (e) {
                console.error('[premiumsticker] branded pack fail, single sticker fallback:', e.message);
                await conn.sendMessage(ctx.from, premiumContent(built.webps[0]), { quoted: mek });
                return reply('👑 Pack nahi ban saka, premium animated sticker bhej diya hai.');
            }
            return;
        }
        if (buffer.length > MAX_INPUT) {
            return reply('❌ File bohat bari hai. Chhoti photo/video par try karo.');
        }
        // Pehle se webp sticker hai to dobara convert ki zaroorat nahi
        const isWebp = buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
        const webp = await addBrandedExif(isWebp ? buffer : await toStickerWebp(buffer, kind));
        try {
            const trayPng = await toTrayPng(webp);
            await sendStickerPack(conn, ctx.from, {
                webps: [webp], trayPng,
                name: BRANDED_PACK.name,
                publisher: BRANDED_PACK.publisher,
                description: BRANDED_PACK.description
            });
        } catch (e) {
            console.error('[premiumsticker] pack fail, single sticker fallback:', e.message);
            await conn.sendMessage(ctx.from, premiumContent(webp), { quoted: mek });
            return reply('👑 Pack nahi ban saka, premium sticker bhej diya hai.');
        }
    } catch (e) {
        console.error('[premiumsticker] error:', e.message);
        return reply('❌ Premium sticker nahi ban saka. Doosri photo/sticker par try karo.');
    }
});

// Background prewarm: redeploy ke baad packs pehle se ban jayein taake
// user ko pehli dafa intezaar na karna pare. Test mein band, kill-switch
// PREMIUM_PREWARM=0. Ek ek karke, bot ke kaam ke saath yield hota hai.
if (process.env.PREMIUM_PREWARM !== '0' && !process.env.NODE_TEST_CONTEXT) {
    const prewarmTimer = setTimeout(async () => {
        try { if (!isBrandedCached()) await buildBrandedPack(); } catch (_) {}
    }, 20000);
    if (prewarmTimer.unref) prewarmTimer.unref();
}

module.exports = { premiumContent, toStickerWebp, toTrayPng };
