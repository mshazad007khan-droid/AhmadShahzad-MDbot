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

test('sticker-pack-mediatype patch group: getMediaType sticker_pack, kill-switch', () => {
    const g = GROUPS.find(x => x.id === 'sticker-pack-mediatype');
    assert.ok(g, 'patch group missing');
    assert.equal(g.file, 'lib/Socket/messages-send.js');
    const [[from, to]] = g.edits;
    assert.ok(from instanceof RegExp);
    assert.match("const getMediaType = (message) => {\n    if (message.imageMessage) { return 'image'; }\n};", from);
    assert.match(to, /message\.stickerPackMessage/);
    assert.match(to, /return 'sticker_pack'/);
    assert.match(to, /BAILEYS_STICKER_PACK_MEDIATYPE !== '0'/);
    assert.equal(typeof g.skip, 'function');
    process.env.BAILEYS_STICKER_PACK_MEDIATYPE = '0';
    try { assert.equal(g.skip(), true); } finally { delete process.env.BAILEYS_STICKER_PACK_MEDIATYPE; }
    assert.equal(g.skip(), false);
});

test('sticker-pack-media-maps patch group: Defaults maps bake, kill-switch', () => {
    const g = GROUPS.find(x => x.id === 'sticker-pack-media-maps');
    assert.ok(g, 'patch group missing');
    assert.equal(g.file, 'lib/Defaults/index.js');
    const sample = "exports.MEDIA_PATH_MAP = {\n    image: '/mms/image'\n};\nexports.MEDIA_HKDF_KEY_MAPPING = {\n    image: 'Image'\n};";
    let out = sample;
    for (const [from, to] of g.edits) {
        assert.ok(from instanceof RegExp && from.test(out), 'anchor sample par match kare');
        out = out.replace(from, to);
    }
    assert.match(out, /'sticker-pack': '\/mms\/sticker-pack'/);
    assert.match(out, /'thumbnail-sticker-pack': '\/mms\/thumbnail-sticker-pack'/);
    assert.match(out, /'sticker-pack': 'Sticker Pack'/);
    assert.match(out, /'thumbnail-sticker-pack': 'Sticker Pack Thumbnail'/);
    const m = { exports: {} };
    new Function('module', 'exports', out)(m, m.exports);
    assert.equal(m.exports.MEDIA_PATH_MAP['sticker-pack'], '/mms/sticker-pack');
    assert.equal(m.exports.MEDIA_HKDF_KEY_MAPPING['thumbnail-sticker-pack'], 'Sticker Pack Thumbnail');
    process.env.BAILEYS_STICKER_PACK_MEDIA_MAPS = '0';
    try { assert.equal(g.skip(), true); } finally { delete process.env.BAILEYS_STICKER_PACK_MEDIA_MAPS; }
});

test('pack message: fileLength encrypted, tray sirf ho to, thumbnail 252', () => {
    const { buildPackMessage } = require('../lib/stickerpack');
    const base = {
        packId: 'x', name: 'N', publisher: 'P', stickers: [{}, {}, {}],
        zipLength: 100, fileLength: 138,
        fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32),
        mediaKey: Buffer.alloc(32), directPath: '/v/x'
    };
    const noTray = buildPackMessage(base).stickerPackMessage;
    assert.equal(noTray.fileLength, 138);
    assert.equal(noTray.stickerPackSize, 100);
    assert.equal('trayIconFileName' in noTray, false);
    assert.equal(noTray.stickerPackOrigin, 2);
    const withTray = buildPackMessage({
        ...base, trayIconFileName: 'tray.png',
        thumbnail: { directPath: '/v/t', fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32) }
    }).stickerPackMessage;
    assert.equal(withTray.trayIconFileName, 'tray.png');
    assert.equal(withTray.thumbnailWidth, 252);
    assert.equal(withTray.thumbnailHeight, 252);
});

test('sendStickerPack dummy: fileLength = encrypted length, tray na ho to naam bhi nahi', async () => {
    const { sendStickerPack } = require('../lib/stickerpack');
    const mk = () => {
        const uploads = [];
        let relayed = null;
        return {
            uploads, get relayed() { return relayed; },
            conn: {
                user: { id: '923000000000@s.whatsapp.net' },
                waUploadToServer: async (tmp, o) => { uploads.push(o.mediaType); return { directPath: '/v/' + o.mediaType }; },
                relayMessage: async (jid, message, opts) => { relayed = { jid, message, opts }; }
            }
        };
    };
    const a = mk();
    await sendStickerPack(a.conn, 'j', { webps: [Buffer.from('RIFFxxxxWEBP')], trayPng: Buffer.from('png'), name: 'N', publisher: 'P' });
    const sp = a.relayed.message.stickerPackMessage;
    // AES-256-CBC padded length + 10 byte MAC
    assert.equal(sp.fileLength, Math.ceil((sp.stickerPackSize + 1) / 16) * 16 + 10);
    assert.ok(sp.fileLength > sp.stickerPackSize);
    assert.equal(sp.trayIconFileName, 'tray.png');
    assert.equal(sp.thumbnailWidth, 252);
    assert.equal(sp.stickerPackOrigin, 2);
    assert.ok(sp.stickers.every(s => s.premium === 1));

    const b = mk();
    await sendStickerPack(b.conn, 'j', { webps: [Buffer.from('RIFFxxxxWEBP')], trayPng: null, name: 'N', publisher: 'P' });
    const sp2 = b.relayed.message.stickerPackMessage;
    assert.deepEqual(b.uploads, ['sticker-pack']);
    assert.equal('trayIconFileName' in sp2, false);
    assert.equal(sp2.thumbnailDirectPath, undefined);
});

test('sendStickerPack relay fail par throw (caller fallback karega)', async () => {
    const { sendStickerPack } = require('../lib/stickerpack');
    const conn = {
        user: { id: 'x' },
        waUploadToServer: async () => ({ directPath: '/v/x' }),
        relayMessage: async () => { throw new Error('relay down'); }
    };
    await assert.rejects(() => sendStickerPack(conn, 'j', { webps: [Buffer.from('w')], trayPng: null, name: 'N', publisher: 'P' }), /relay down/);
});

test('mediaMapsReady: entries hon to true, na hon to false', () => {
    const { mediaMapsReady, patchMediaMaps } = require('../lib/stickerpack');
    assert.equal(mediaMapsReady({ MEDIA_PATH_MAP: {}, MEDIA_HKDF_KEY_MAPPING: {} }), false);
    const lib = { MEDIA_PATH_MAP: {}, MEDIA_HKDF_KEY_MAPPING: {} };
    patchMediaMaps(lib);
    assert.equal(mediaMapsReady(lib), true);
});

test('patch-baileys scratch: mediatype + media-maps idempotent, getMediaType asal jawab', () => {
    const os = require('os');
    const { run } = require('../scripts/patch-baileys');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stickerpack-patch-'));
    try {
        fs.mkdirSync(path.join(root, 'lib', 'Socket'), { recursive: true });
        fs.mkdirSync(path.join(root, 'lib', 'Defaults'), { recursive: true });
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@whiskeysockets/baileys', version: '7.0.0-rc14' }));
        fs.writeFileSync(path.join(root, 'lib', 'Socket', 'messages-send.js'),
            "const getMediaType = (message) => {\n    if (message.imageMessage) { return 'image'; }\n    return '';\n};\nmodule.exports = { getMediaType };\n");
        fs.writeFileSync(path.join(root, 'lib', 'Defaults', 'index.js'),
            "exports.MEDIA_PATH_MAP = {\n    image: '/mms/image'\n};\nexports.MEDIA_HKDF_KEY_MAPPING = {\n    image: 'Image'\n};\n");
        process.env.BAILEYS_NEWSLETTER_MEDIA = '0'; // chain warn scratch mein na aaye
        let r1, r2;
        try {
            r1 = run({ root, quiet: true });
            r2 = run({ root, quiet: true });
        } finally { delete process.env.BAILEYS_NEWSLETTER_MEDIA; }
        assert.ok(r1.applied.includes('sticker-pack-mediatype'), JSON.stringify(r1));
        assert.ok(r1.applied.includes('sticker-pack-media-maps'), JSON.stringify(r1));
        assert.ok(r2.already.includes('sticker-pack-mediatype'), JSON.stringify(r2));
        assert.ok(r2.already.includes('sticker-pack-media-maps'), JSON.stringify(r2));
        const sendSrc = fs.readFileSync(path.join(root, 'lib', 'Socket', 'messages-send.js'), 'utf8');
        assert.equal((sendSrc.match(/ahmad-patch:sticker-pack-mediatype/g) || []).length, 2); // header + injected line
        assert.equal((sendSrc.match(/return 'sticker_pack'/g) || []).length, 1);
        const defSrc = fs.readFileSync(path.join(root, 'lib', 'Defaults', 'index.js'), 'utf8');
        assert.equal((defSrc.match(/'sticker-pack': '\/mms\/sticker-pack'/g) || []).length, 1);
        const { getMediaType } = require(path.join(root, 'lib', 'Socket', 'messages-send.js'));
        assert.equal(getMediaType({ stickerPackMessage: {} }), 'sticker_pack');
        assert.equal(getMediaType({ imageMessage: {} }), 'image');
        assert.equal(getMediaType({ conversation: 'hi' }), '');
        process.env.BAILEYS_STICKER_PACK_MEDIATYPE = '0';
        try { assert.equal(getMediaType({ stickerPackMessage: {} }), ''); }
        finally { delete process.env.BAILEYS_STICKER_PACK_MEDIATYPE; }
        const defs = require(path.join(root, 'lib', 'Defaults', 'index.js'));
        assert.equal(defs.MEDIA_PATH_MAP['thumbnail-sticker-pack'], '/mms/thumbnail-sticker-pack');
        assert.equal(defs.MEDIA_HKDF_KEY_MAPPING['sticker-pack'], 'Sticker Pack');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('numbered packs: parse, list, invalid', () => {
    const { parsePackNumber, packListText, PACKS } = require('../lib/premiumpacks');
    assert.deepEqual(parsePackNumber(''), { kind: 'none' });
    assert.deepEqual(parsePackNumber('1'), { kind: 'pack', n: 1 });
    assert.deepEqual(parsePackNumber(' 5 '), { kind: 'pack', n: 5 });
    assert.equal(parsePackNumber('6').kind, 'invalid');
    assert.equal(parsePackNumber('0').kind, 'invalid');
    assert.equal(parsePackNumber('abc').kind, 'invalid');
    assert.equal(PACKS.length, 5);
    assert.deepEqual(PACKS.map(p => p.kind), ['laugh', 'cry', 'love', 'fire', 'crown']);
    const list = packListText();
    for (let i = 1; i <= 5; i++) assert.match(list, new RegExp(`Premium Pack ${i}`));
    assert.match(list, /30 animated/);
    assert.match(list, /\.premiumsticker 1/);
});

test('animated packs: ek card 30 distinct scene+species, motions >=6', () => {
    const { PACKS, SCENES, MOTIONS, stickerSpec, STICKERS_PER_PACK, FRAMES, FPS, CACHE_VERSION } = require('../lib/premiumpacks');
    assert.equal(STICKERS_PER_PACK, 30);
    assert.equal(FRAMES, 20);
    assert.equal(FPS, 14);
    assert.equal(CACHE_VERSION, 'v5-single');
    assert.ok(MOTIONS.length >= 6, 'motion types: ' + MOTIONS.join(','));
    for (const pack of PACKS) {
        const scenes = SCENES[pack.kind];
        assert.ok(scenes.length >= 10, pack.name + ' templates ' + scenes.length);
        assert.equal(new Set(scenes.map(x => x[0])).size, scenes.length, pack.name + ' scene naam distinct');
        assert.ok(new Set(scenes.map(x => x[1])).size >= 6, pack.name + ' motions distinct');
        assert.ok(new Set(scenes.map(x => x[2])).size >= 4, pack.name + ' poses distinct');
        assert.ok(new Set(scenes.map(x => x[4])).size >= 7, pack.name + ' props distinct');
        const combos = new Set();
        const first12Scenes = new Set();
        for (let i = 0; i < 30; i++) {
            const sp = stickerSpec(pack, i);
            combos.add(sp.scene + '|' + sp.species);
            if (i < 12) first12Scenes.add(sp.scene);
        }
        assert.equal(combos.size, 30, pack.name + ' scene+species distinct');
        assert.equal(first12Scenes.size, 12, pack.name + ' pehle 12 hi saare scenes');
    }
});

test('v3 frames: border-breaking foreground, har scene ka frame distinct', () => {
    const crypto = require('crypto');
    const pp = require('../lib/premiumpacks');
    for (const pack of pp.PACKS) {
        const hashes = new Set();
        for (let i = 0; i < 12; i++) {
            const buf = pp.renderFrame(pp.stickerSpec(pack, i), 4);
            hashes.add(crypto.createHash('sha256').update(buf).digest('hex'));
            // kinaron par kuch na kuch ho (particles/props edge tak): chaaron kinare check
            let edge = 0;
            for (let x = 0; x < 512; x += 4) {
                if (buf[(2 * 512 + x) * 4 + 3] > 40) edge++;
                if (buf[(509 * 512 + x) * 4 + 3] > 40) edge++;
            }
            for (let y = 0; y < 512; y += 4) {
                if (buf[(y * 512 + 2) * 4 + 3] > 40) edge++;
                if (buf[(y * 512 + 509) * 4 + 3] > 40) edge++;
            }
            assert.ok(edge > 40, pack.name + ' scene ' + i + ' kinare khaali: ' + edge);
        }
        assert.equal(hashes.size, 12, pack.name + ' 12 scenes ke frames distinct');
    }
});

test('animated pack build: 30 distinct animated WebP, 512x512, limit ke andar, ek card', async (t) => {
    const os = require('os');
    const crypto = require('crypto');
    const pp = require('../lib/premiumpacks');
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ppack-test-'));
    try {
        let built;
        try { built = await pp.buildNumberedPack(1); }
        catch (e) {
            if (/ENOENT/.test(e.message)) return t.skip('ffmpeg nahi mila');
            throw e;
        }
        assert.equal(built.webps.length, 30);
        assert.equal(built.parts, undefined, 'doosra card/parts nahi');
        const hashes = new Set(built.webps.map(w => crypto.createHash('sha256').update(w).digest('hex')));
        assert.equal(hashes.size, 30, 'har sticker distinct');
        for (const w of built.webps) {
            assert.ok(pp.isAnimatedWebp(w), 'RIFF/WEBP + ANIM');
            assert.ok(w.includes(Buffer.from('ANMF')), 'ANMF frames');
            assert.ok(w.length < 500 * 1024, `animated limit 500KB, mila ${w.length}`);
            assert.equal(w.toString('ascii', 12, 16), 'VP8X');
            assert.equal(w.readUIntLE(24, 3) + 1, 512);
            assert.equal(w.readUIntLE(27, 3) + 1, 512);
        }
        // pack proto mein har sticker isAnimated + premium
        const { buildPackMessage, isAnimatedWebp, MAX_STICKERS } = require('../lib/stickerpack');
        assert.equal(MAX_STICKERS, 30);
        const m = buildPackMessage({
            packId: 'x', name: 'N', publisher: 'P',
            stickers: built.webps.map(data => ({ isAnimated: isAnimatedWebp(data), emojis: ['😂'] })),
            zipLength: 10, fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32),
            mediaKey: Buffer.alloc(32), directPath: '/v/x'
        }).stickerPackMessage;
        assert.equal(m.stickers.length, 30);
        assert.ok(m.stickers.every(s => s.isAnimated === true && s.premium === 1));
        // cache: doosri build foran (memory/disk)
        assert.equal(pp.isPackCached(1), true);
    } finally {
        if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
    }
});

test('plugin numbered pack path: sirf EK card, progress, no FIRST_PARTY', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'premiumsticker.js'), 'utf8');
    assert.match(src, /buildNumberedPack/);
    assert.doesNotMatch(src, /built\.parts/);
    assert.doesNotMatch(src, /\(1\/2\)|part \+ 1/);
    assert.match(src, /isPackCached/);
    assert.match(src, /BRANDED_PACK\.publisher/);
    assert.doesNotMatch(src, /FIRST_PARTY/);
    const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'premiumpacks.js'), 'utf8');
    assert.doesNotMatch(lib, /FIRST_PARTY/);
    assert.doesNotMatch(lib, /\.was|isLottie/);
});

test('branded pack: ek card, naam AhmadShahzad-MD, publisher/description mein pair site link, 30 distinct heavy animated', async (t) => {
    const os = require('os');
    const crypto = require('crypto');
    const pp = require('../lib/premiumpacks');
    assert.equal(pp.BRANDED_PACK.name, 'AhmadShahzad-MD');
    assert.equal(pp.BRANDED_PACK.publisher, 'https://ahmadshahzadmd.vercel.app');
    assert.match(pp.BRANDED_PACK.description, /ahmadshahzadmd\.vercel\.app/);
    assert.equal(pp.BRANDED_PACK.stickers, 30);
    // 30 specs: paanchon themes, design combos distinct
    const combos = new Set();
    const kinds = new Set();
    for (let i = 0; i < 30; i++) {
        const sp = pp.brandedSpec(i);
        combos.add(sp.pack.kind + '|' + sp.scene + '|' + sp.species);
        kinds.add(sp.pack.kind);
        assert.ok(sp.scale >= 1.16, 'heavy bara character scale ' + sp.scale);
    }
    assert.equal(combos.size, 30);
    assert.equal(kinds.size, 5);
    // plugin default path branded hai, list nahi
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'premiumsticker.js'), 'utf8');
    assert.match(src, /buildBrandedPack/);
    assert.match(src, /name: BRANDED_PACK\.name/);
    assert.doesNotMatch(src, /FIRST_PARTY/);
    // pack proto branding fields
    const { buildPackMessage } = require('../lib/stickerpack');
    const m = buildPackMessage({
        packId: 'x', name: pp.BRANDED_PACK.name, publisher: pp.BRANDED_PACK.publisher,
        description: pp.BRANDED_PACK.description,
        stickers: [{ isAnimated: true, emojis: ['👑'] }],
        zipLength: 10, fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32),
        mediaKey: Buffer.alloc(32), directPath: '/v/x'
    }).stickerPackMessage;
    assert.equal(m.name, 'AhmadShahzad-MD');
    assert.equal(m.publisher, 'https://ahmadshahzadmd.vercel.app');
    assert.match(m.packDescription, /ahmadshahzadmd\.vercel\.app/);
    // asal build (ffmpeg ho to)
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ppack-branded-'));
    try {
        let built;
        try { built = await pp.buildBrandedPack(); }
        catch (e) {
            if (/ENOENT/.test(e.message)) return t.skip('ffmpeg nahi mila');
            throw e;
        }
        assert.equal(built.webps.length, 30);
        const hashes = new Set(built.webps.map(w => crypto.createHash('sha256').update(w).digest('hex')));
        assert.equal(hashes.size, 30, 'har sticker distinct');
        for (const w of built.webps) {
            assert.ok(pp.isAnimatedWebp(w));
            assert.ok(w.length < 500 * 1024, `limit 500KB, mila ${w.length}`);
            assert.equal(w.readUIntLE(24, 3) + 1, 512);
            assert.equal(w.readUIntLE(27, 3) + 1, 512);
        }
        assert.equal(pp.isBrandedCached(), true);
    } finally {
        if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
    }
});
