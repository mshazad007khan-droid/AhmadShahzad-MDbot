'use strict';
// lib/stickerpack.js — .premiumsticker ke liye asal StickerPackMessage.
//
// Research (2026-12-14): single sticker par premium:1 flag WhatsApp client
// mein kahin dikhta hi nahi (field ka koi consumer nahi). Jo cheez asal
// mein dikhti hai wo sticker PACK card hai: cover, pack name, publisher,
// tap karke "Add to library", phir sticker tray mein. Doosre bots yahi
// bhejte hain. Pack user ki apni media se banta hai, origin USER_CREATED —
// ye Meta ka paid pack nahi, na us ke assets hain, na first-party daawa.
//
// Tareeqa (wallpapergc precedent): ZIP khud banao (koi nayi dependency
// nahi), WhatsApp media-encryption (AES-256-CBC + HMAC, HKDF info
// "WhatsApp Sticker Pack Keys") se encrypt karke /mms/sticker-pack par
// upload, tray thumbnail alag /mms/thumbnail-sticker-pack par (wahi
// mediaKey, HKDF info "WhatsApp Sticker Pack Thumbnail Keys"), phir
// relayMessage se { stickerPackMessage } bhej do. Har sticker entry par
// premium:1 (nested Sticker.premium field 7 — scripts/patch-baileys.js
// ka 'sticker-pack-premium' group rc14 proto mein ye field jodta hai).
// Relay par type:'media' ke saath <enc> mediatype="sticker_pack" bhi
// zaroori hai (patch-baileys 'sticker-pack-mediatype' group); us ke
// baghair server pack chup-chaap drop kar deta tha — na error, na
// fallback, user ko kuch nahi milta tha.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ORIGIN_USER_CREATED = 2;
const MIN_STICKERS = 3;   // WhatsApp pack rule 3-30; kam hon to copies pad hoti hain
const MAX_STICKERS = 30;
const PACK_MEDIA_TYPE = 'sticker-pack';
const THUMB_MEDIA_TYPE = 'thumbnail-sticker-pack';
const THUMB_SIZE = 252;   // tray/cover thumbnail 252x252 (96 chhota padta tha)

// ---------------- ZIP writer (stored, koi compression nahi — webp pehle hi compressed hai) ----------------
const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// files: [{ name, data:Buffer }] -> ZIP Buffer (local headers + central directory + EOCD)
function buildZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8');
        const crc = crc32(f.data);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);       // local file header signature
        lh.writeUInt16LE(20, 4);               // version needed
        lh.writeUInt16LE(0x0800, 6);           // UTF-8 filename flag
        lh.writeUInt16LE(0, 8);                // stored
        lh.writeUInt16LE(0, 10);               // mod time
        lh.writeUInt16LE(0x21, 12);            // mod date 1980-01-01
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(f.data.length, 18);
        lh.writeUInt32LE(f.data.length, 22);
        lh.writeUInt16LE(name.length, 26);
        lh.writeUInt16LE(0, 28);
        locals.push(lh, name, f.data);

        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);       // central directory signature
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(0x0800, 8);
        ch.writeUInt16LE(0, 10);
        ch.writeUInt16LE(0, 12);
        ch.writeUInt16LE(0x21, 14);
        ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(f.data.length, 20);
        ch.writeUInt32LE(f.data.length, 24);
        ch.writeUInt16LE(name.length, 28);
        ch.writeUInt32LE(offset, 42);
        centrals.push(ch, name);
        offset += lh.length + name.length + f.data.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, eocd]);
}

// ---------------- media encryption (wallpapergc wala hi envelope) ----------------
function encryptMedia(plain, hkdfInfo, mediaKey) {
    const key = mediaKey || crypto.randomBytes(32);
    const expanded = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(32), Buffer.from(hkdfInfo), 112));
    const iv = expanded.subarray(0, 16), cipherKey = expanded.subarray(16, 48), macKey = expanded.subarray(48, 80);
    const aes = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
    const enc = Buffer.concat([aes.update(plain), aes.final()]);
    const mac = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
    const fileEnc = Buffer.concat([enc, mac]);
    return {
        mediaKey: key, fileEnc,
        fileSha256: crypto.createHash('sha256').update(plain).digest(),
        fileEncSha256: crypto.createHash('sha256').update(fileEnc).digest()
    };
}

// rc14 ke MEDIA_PATH_MAP/HKDF maps mein sticker-pack types nahi hain;
// patch-baileys 'sticker-pack-media-maps' group inhein Defaults mein bake
// karta hai, ye runtime wala idempotent belt hai (wallpapergc ki tarah).
function patchMediaMaps(libOverride) {
    const targets = [];
    if (libOverride) targets.push(libOverride);
    else {
        try { targets.push(require('@whiskeysockets/baileys')); } catch (_) {}
        try { targets.push(require('@whiskeysockets/baileys/lib/Defaults')); } catch (_) {}
    }
    let ok = false;
    for (const t of targets) {
        try {
            if (t && t.MEDIA_PATH_MAP) {
                t.MEDIA_PATH_MAP[PACK_MEDIA_TYPE] = '/mms/sticker-pack';
                t.MEDIA_PATH_MAP[THUMB_MEDIA_TYPE] = '/mms/thumbnail-sticker-pack';
                ok = true;
            }
            if (t && t.MEDIA_HKDF_KEY_MAPPING) {
                t.MEDIA_HKDF_KEY_MAPPING[PACK_MEDIA_TYPE] = 'Sticker Pack';
                t.MEDIA_HKDF_KEY_MAPPING[THUMB_MEDIA_TYPE] = 'Sticker Pack Thumbnail';
            }
        } catch (_) {}
    }
    return ok;
}

// Maps asal mein lage bhi hain ya nahi. Baileys load hi na ho (test/dummy)
// to null — caller purani tarah aage badhta hai. Load ho magar entries na
// hon to false: upload chup-chaap fail/drop hoga, is liye caller throw
// karke single-sticker fallback chalata hai.
function mediaMapsReady(libOverride) {
    const targets = [];
    if (libOverride) targets.push(libOverride);
    else {
        try { targets.push(require('@whiskeysockets/baileys')); } catch (_) {}
        try { targets.push(require('@whiskeysockets/baileys/lib/Defaults')); } catch (_) {}
    }
    if (!targets.length) return null;
    return targets.some(t => t && t.MEDIA_PATH_MAP && t.MEDIA_HKDF_KEY_MAPPING
        && t.MEDIA_PATH_MAP[PACK_MEDIA_TYPE] === '/mms/sticker-pack'
        && t.MEDIA_PATH_MAP[THUMB_MEDIA_TYPE] === '/mms/thumbnail-sticker-pack'
        && t.MEDIA_HKDF_KEY_MAPPING[PACK_MEDIA_TYPE] === 'Sticker Pack'
        && t.MEDIA_HKDF_KEY_MAPPING[THUMB_MEDIA_TYPE] === 'Sticker Pack Thumbnail');
}

function isAnimatedWebp(buf) {
    return Buffer.isBuffer(buf) && buf.includes(Buffer.from('ANIM'));
}

// Pack ki sticker list: kam se kam MIN_STICKERS (WhatsApp pack rule).
// Ek hi sticker ho to usi ki copies pad hoti hain — naya design nahi banta.
function padStickers(webps) {
    const list = webps.slice(0, MAX_STICKERS);
    if (!list.length) return list;
    let i = 0;
    while (list.length < MIN_STICKERS) list.push(list[i++ % webps.length]);
    return list;
}

// Proto object (relayMessage seedha encode karta hai). Fields: WAProto
// StickerPackMessage 1-22, nested Sticker premium=7.
function buildPackMessage(o) {
    const stickers = o.stickers.map((s, i) => ({
        fileName: s.fileName || `${i}.webp`,
        isAnimated: !!s.isAnimated,
        emojis: s.emojis && s.emojis.length ? s.emojis : ['👑'],
        mimetype: 'image/webp',
        premium: 1
    }));
    const msg = {
        stickerPackId: o.packId,
        name: o.name,
        publisher: o.publisher,
        stickers,
        // fileLength ENCRYPTED file ki length hai (baqi media messages ki
        // tarah); stickerPackSize plain ZIP ki. Pehle dono plain the.
        fileLength: o.fileLength != null ? o.fileLength : o.zipLength,
        fileSha256: o.fileSha256,
        fileEncSha256: o.fileEncSha256,
        mediaKey: o.mediaKey,
        directPath: o.directPath,
        packDescription: o.description || '',
        mediaKeyTimestamp: Math.floor(Date.now() / 1000),
        stickerPackSize: o.zipLength,
        stickerPackOrigin: ORIGIN_USER_CREATED
    };
    // tray ZIP mein ho tabhi naam do; warna dangling trayIconFileName
    // client ko ghayab file dhoondhne par lagata hai.
    if (o.trayIconFileName) msg.trayIconFileName = o.trayIconFileName;
    if (o.thumbnail) {
        msg.thumbnailDirectPath = o.thumbnail.directPath;
        msg.thumbnailSha256 = o.thumbnail.fileSha256;
        msg.thumbnailEncSha256 = o.thumbnail.fileEncSha256;
        msg.thumbnailHeight = o.thumbnail.height || THUMB_SIZE;
        msg.thumbnailWidth = o.thumbnail.width || THUMB_SIZE;
    }
    return { stickerPackMessage: msg };
}

async function uploadEncrypted(conn, enc, mediaType) {
    const tmp = path.join(os.tmpdir(), `stickerpack-${crypto.randomBytes(6).toString('hex')}-enc`);
    fs.writeFileSync(tmp, enc.fileEnc);
    try {
        const up = await conn.waUploadToServer(tmp, {
            mediaType, fileEncSha256B64: enc.fileEncSha256.toString('base64'), timeoutMs: 60000
        });
        if (!up || !up.directPath) throw new Error(`${mediaType} upload se directPath nahi mila`);
        return up.directPath;
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
}

function newMessageId(conn) {
    try {
        const b = require('@whiskeysockets/baileys');
        if (typeof b.generateMessageIDV2 === 'function') return b.generateMessageIDV2(conn.user && conn.user.id);
        return b.generateMessageID();
    } catch (_) { return crypto.randomBytes(8).toString('hex').toUpperCase(); }
}

// webps: [Buffer], trayPng: Buffer|null -> pack card bhejta hai.
// Koi bhi step fail ho to throw — caller purane single premium sticker par girta hai.
async function sendStickerPack(conn, jid, opts) {
    const { webps, trayPng, name, publisher, description, emojis } = opts;
    if (!webps || !webps.length) throw new Error('pack ke liye sticker nahi');
    if (!patchMediaMaps()) console.warn('[stickerpack] media maps patch nahi laga, upload fail ho sakta hai');
    // Baileys load ho raha hai magar maps mein sticker-pack entries nahi:
    // pack chup-chaap drop hoga, is liye yahin throw — caller ka single
    // sticker fallback chalega, user ko kuch to milega.
    if (mediaMapsReady() === false) throw new Error('sticker-pack media maps nahi lage (patch-baileys sticker-pack-media-maps check karo)');

    const padded = padStickers(webps);
    const hasTray = !!(trayPng && trayPng.length);
    const trayIconFileName = hasTray ? 'tray.png' : undefined;
    const files = padded.map((data, i) => ({ name: `${i}.webp`, data }));
    if (hasTray) files.push({ name: trayIconFileName, data: trayPng });
    const zip = buildZip(files);

    const packEnc = encryptMedia(zip, 'WhatsApp Sticker Pack Keys');
    const directPath = await uploadEncrypted(conn, packEnc, PACK_MEDIA_TYPE);

    let thumbnail = null;
    if (hasTray) {
        try {
            // thumbnail wahi mediaKey share karta hai, HKDF info alag hai
            const thumbEnc = encryptMedia(trayPng, 'WhatsApp Sticker Pack Thumbnail Keys', packEnc.mediaKey);
            const thumbPath = await uploadEncrypted(conn, thumbEnc, THUMB_MEDIA_TYPE);
            thumbnail = { directPath: thumbPath, fileSha256: thumbEnc.fileSha256, fileEncSha256: thumbEnc.fileEncSha256 };
        } catch (e) {
            console.warn('[stickerpack] thumbnail upload fail, bina thumbnail bhej raha hoon:', e.message);
        }
    }

    const message = buildPackMessage({
        packId: crypto.randomBytes(16).toString('hex'),
        name, publisher, description,
        stickers: padded.map(data => ({ isAnimated: isAnimatedWebp(data), emojis })),
        zipLength: zip.length,
        fileLength: packEnc.fileEnc.length,
        fileSha256: packEnc.fileSha256,
        fileEncSha256: packEnc.fileEncSha256,
        mediaKey: packEnc.mediaKey,
        directPath, trayIconFileName, thumbnail
    });
    const messageId = newMessageId(conn);
    // type:'media' wallpapergc ki tarah zor se lagao; <enc> par
    // mediatype="sticker_pack" patch-baileys 'sticker-pack-mediatype'
    // group getMediaType se lagata hai — us ke baghair server pack
    // chup-chaap drop kar deta tha.
    await conn.relayMessage(jid, message, { messageId, additionalAttributes: { type: 'media' } });
    console.log(`[stickerpack] pack bheja id=${message.stickerPackMessage.stickerPackId} stickers=${padded.length} zip=${zip.length}B enc=${packEnc.fileEnc.length}B thumb=${!!thumbnail} tray=${hasTray} mediatype=sticker_pack msgId=${messageId}`);
    return message;
}

module.exports = {
    buildZip, crc32, encryptMedia, patchMediaMaps, mediaMapsReady, isAnimatedWebp,
    padStickers, buildPackMessage, sendStickerPack,
    ORIGIN_USER_CREATED, MIN_STICKERS, MAX_STICKERS, THUMB_SIZE
};
