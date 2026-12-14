'use strict';
// tests/premiumsticker.test.js — .premiumsticker content + proto patch anchors.
// Dummy data only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { premiumContent } = require('../plugins/premiumsticker');
const { GROUPS } = require('../scripts/patch-baileys');
const { findCommand } = require('../ahmadcore');

test('premiumContent: sticker buffer + premium flag 1', () => {
    const buf = Buffer.from('webp');
    const c = premiumContent(buf);
    assert.equal(c.sticker, buf);
    assert.equal(c.premium, 1);
});

test('sticker-premium patch group: WAProto/index.js, field 24 encode/decode', () => {
    const g = GROUPS.find(x => x.id === 'sticker-premium');
    assert.ok(g, 'patch group missing');
    assert.equal(g.file, 'WAProto/index.js');
    const all = g.edits.map(([, to]) => to).join('\n');
    assert.match(all, /w\.uint32\(192\)\.int32\(m\.premium\)/); // field 24 varint
    assert.match(all, /case 24:/);
    assert.match(all, /m\.premium = r\.int32\(\)/);
    assert.match(all, /StickerMessage\.prototype\.premium/);
    // anchors StickerMessage-specific hain (isLottie ke saath), aam nahi
    for (const [from] of g.edits) assert.match(from, /StickerMessage|isLottie/);
});

test('plugin pack bhejta hai, fallback single premium sticker, koi FIRST_PARTY nahi', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'premiumsticker.js'), 'utf8');
    assert.match(src, /sendStickerPack/);
    assert.match(src, /premium: 1/);            // fallback single sticker
    assert.doesNotMatch(src, /FIRST_PARTY/);
    const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'stickerpack.js'), 'utf8');
    assert.match(lib, /ORIGIN_USER_CREATED = 2/);
    assert.doesNotMatch(lib, /FIRST_PARTY/);
});

test('sticker-pack-premium patch group: nested Sticker premium field 7', () => {
    const g = GROUPS.find(x => x.id === 'sticker-pack-premium');
    assert.ok(g, 'patch group missing');
    assert.equal(g.file, 'WAProto/index.js');
    const all = g.edits.map(([, to]) => to).join('\n');
    assert.match(all, /w\.uint32\(56\)\.int32\(m\.premium\)/); // field 7 varint
    assert.match(all, /case 7:/);
    assert.match(all, /Sticker\.prototype\.premium/);
    for (const [from] of g.edits) assert.match(from, /mimetype|isLottie/);
    assert.equal(typeof g.skip, 'function');
});

test('ZIP writer: structure, CRC, entries', () => {
    const { buildZip, crc32 } = require('../lib/stickerpack');
    const zip = buildZip([{ name: '0.webp', data: Buffer.from('hello') }, { name: 'tray.png', data: Buffer.from('png') }]);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
    assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 2);
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
    assert.ok(zip.includes(Buffer.from('0.webp')) && zip.includes(Buffer.from('tray.png')));
});

test('pack message: origin USER_CREATED, har sticker premium 1, pad min 3', () => {
    const { buildPackMessage, padStickers } = require('../lib/stickerpack');
    assert.equal(padStickers([Buffer.from('a')]).length, 3);
    const m = buildPackMessage({
        packId: 'x', name: 'N', publisher: 'P',
        stickers: [{ isAnimated: false }, {}, {}],
        zipLength: 10, fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32),
        mediaKey: Buffer.alloc(32), directPath: '/v/x', trayIconFileName: 'tray.png'
    }).stickerPackMessage;
    assert.equal(m.stickerPackOrigin, 2);
    assert.ok(m.stickers.every(s => s.premium === 1 && s.mimetype === 'image/webp'));
});

test('sendStickerPack dummy socket: upload + relay, thumbnail wahi mediaKey', async () => {
    const { sendStickerPack } = require('../lib/stickerpack');
    const uploads = [];
    let relayed = null;
    const conn = {
        user: { id: '923000000000@s.whatsapp.net' },
        waUploadToServer: async (tmp, o) => { uploads.push(o.mediaType); return { directPath: '/v/' + o.mediaType }; },
        relayMessage: async (jid, message, opts) => { relayed = { jid, message, opts }; }
    };
    await sendStickerPack(conn, '923000000001@s.whatsapp.net', {
        webps: [Buffer.from('RIFFxxxxWEBP')], trayPng: Buffer.from('png'),
        name: 'N', publisher: 'P'
    });
    assert.deepEqual(uploads, ['sticker-pack', 'thumbnail-sticker-pack']);
    const sp = relayed.message.stickerPackMessage;
    assert.equal(sp.stickers.length, 3);
    assert.equal(sp.thumbnailDirectPath, '/v/thumbnail-sticker-pack');
    assert.equal(relayed.opts.additionalAttributes.type, 'media');
});

test('sendStickerPack upload fail par throw (caller fallback karega)', async () => {
    const { sendStickerPack } = require('../lib/stickerpack');
    const conn = {
        user: { id: 'x' },
        waUploadToServer: async () => { throw new Error('upload down'); },
        relayMessage: async () => { throw new Error('relay nahi hona chahiye tha'); }
    };
    await assert.rejects(() => sendStickerPack(conn, 'j', { webps: [Buffer.from('w')], trayPng: null, name: 'N', publisher: 'P' }), /upload down/);
});

test('command register hota hai', () => {
    require('../plugins/premiumsticker');
    assert.ok(findCommand('premiumsticker'));
    assert.ok(findCommand('psticker'));
});
