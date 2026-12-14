'use strict';
// lib/premiumpacks.js — .premiumsticker 1..5 ke numbered premium packs.
//
// User ki shart (2026-12-14): photo reply ki shart nahi, bas number do
// aur premium pack aaye, har pack alag. Ye packs bot ke APNE original
// stickers hain — runtime par simple geometric art se bante hain, koi
// Meta/WhatsApp Plus paid pack asset nahi, na first-party daawa.
// Pack card/Add/tray lib/stickerpack.js se jata hai, premium:1,
// origin USER_CREATED. Premium badge Meta-controlled hai, nahi aayega.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { tmpdir } = require('os');

const SIZE = 512;

// Har pack: naam, rang, 4 alag shapes. Sticker har pack mein distinct.
const PACKS = [
    { name: 'Premium Pack 1', theme: 'Crown', bg: [24, 18, 48], fg: [255, 201, 40], accent: [255, 140, 0], shapes: ['crown', 'star', 'diamond', 'bolt'] },
    { name: 'Premium Pack 2', theme: 'Heart', bg: [48, 10, 28], fg: [255, 77, 120], accent: [255, 180, 200], shapes: ['heart', 'star', 'circle', 'diamond'] },
    { name: 'Premium Pack 3', theme: 'Fire', bg: [32, 12, 8], fg: [255, 110, 30], accent: [255, 210, 60], shapes: ['flame', 'bolt', 'star', 'circle'] },
    { name: 'Premium Pack 4', theme: 'Diamond', bg: [6, 28, 44], fg: [80, 220, 255], accent: [200, 245, 255], shapes: ['diamond', 'star', 'crown', 'circle'] },
    { name: 'Premium Pack 5', theme: 'Royal', bg: [20, 36, 20], fg: [120, 255, 150], accent: [255, 220, 90], shapes: ['crown', 'heart', 'bolt', 'flame'] }
];

function packListText() {
    const lines = PACKS.map((p, i) => `${i + 1}. 👑 ${p.name} (${p.theme})`);
    return ['👑 *Premium Sticker Packs*', ...lines, '', 'Pack lene ke liye likho: `.premiumsticker 1` (1 se 5 tak)'].join('\n');
}

// ---- shape tests: x,y in [-1,1] ----
function inPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
function starPts(n, rO, rI, rot) {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
        const r = i % 2 ? rI : rO, a = rot + (i * Math.PI) / n;
        pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return pts;
}
const SHAPES = {
    crown: (x, y) => inPolygon(x, y, [[-0.62, 0.42], [-0.62, -0.34], [-0.3, 0.02], [0, -0.52], [0.3, 0.02], [0.62, -0.34], [0.62, 0.42]]),
    star: (x, y) => inPolygon(x, y, starPts(5, 0.66, 0.28, -Math.PI / 2)),
    diamond: (x, y) => inPolygon(x, y, [[0, -0.66], [0.48, -0.12], [0, 0.68], [-0.48, -0.12]]),
    bolt: (x, y) => inPolygon(x, y, [[0.18, -0.7], [-0.34, 0.08], [-0.02, 0.08], [-0.18, 0.7], [0.38, -0.12], [0.04, -0.12]]),
    heart: (x, y) => {
        const a = x * x + Math.pow(y + 0.18, 2) - 0.34;
        return Math.pow(a, 3) - x * x * Math.pow(y + 0.18, 3) < 0.02 && y > -0.72 && y < 0.62;
    },
    flame: (x, y) => {
        const w = 0.42 * (1 - (y + 0.62) / 1.5) + 0.08 * Math.sin((y + 0.6) * 6);
        return y > -0.68 && y < 0.58 && Math.abs(x - 0.1 * Math.sin((y + 0.6) * 3.2)) < w * (y < -0.2 ? 1 - (-0.2 - y) * 1.1 : 1);
    },
    circle: (x, y) => x * x + y * y < 0.42
};

// ---- minimal PNG encoder (RGBA, filter 0) ----
const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function encodePng(rgba, w, h) {
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))
    ]);
}

// Ek sticker ki PNG: gol badge, ring, beech mein shape, neeche dots.
function renderStickerPng(pack, shapeName, variant) {
    const rgba = Buffer.alloc(SIZE * SIZE * 4);
    const shape = SHAPES[shapeName] || SHAPES.star;
    for (let py = 0; py < SIZE; py++) {
        for (let px = 0; px < SIZE; px++) {
            const x = (px / SIZE) * 2 - 1, y = (py / SIZE) * 2 - 1;
            const r = Math.sqrt(x * x + y * y);
            let col = null;
            if (r < 0.94) {
                const t = (y + 1) / 2;
                col = pack.bg.map((c, i) => Math.round(c + (pack.fg[i] - c) * 0.22 * (1 - t)));
                if (r > 0.86) col = pack.accent;                       // ring
                else if (shape(x * 1.12, y * 1.12 + 0.06)) col = pack.fg;
                else if (shape(x * 1.45, y * 1.45 + 0.06)) col = pack.accent;
                // neeche variant dots (har sticker alag pehchan)
                for (let d = 0; d <= variant; d++) {
                    const dx = x - (d - variant / 2) * 0.16, dy = y - 0.72;
                    if (dx * dx + dy * dy < 0.0036) col = pack.accent;
                }
            }
            if (col) {
                const o = (py * SIZE + px) * 4;
                rgba[o] = col[0]; rgba[o + 1] = col[1]; rgba[o + 2] = col[2]; rgba[o + 3] = 255;
            }
        }
    }
    return encodePng(rgba, SIZE, SIZE);
}

async function pngToWebp(png) {
    const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
    const ffmpeg = require('fluent-ffmpeg');
    ffmpeg.setFfmpegPath(ffmpegPath);
    const id = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(tmpdir(), `ppack-${id}.png`);
    const outPath = path.join(tmpdir(), `ppack-${id}.webp`);
    fs.writeFileSync(inPath, png);
    try {
        await new Promise((resolve, reject) => {
            ffmpeg(inPath).on('error', reject).on('end', () => resolve(true))
                .addOutputOptions(['-vcodec', 'libwebp', '-lossless', '0', '-q:v', '80'])
                .toFormat('webp').save(outPath);
        });
        return fs.readFileSync(outPath);
    } finally {
        try { fs.unlinkSync(inPath); } catch (_) {}
        try { fs.unlinkSync(outPath); } catch (_) {}
    }
}

const cache = new Map(); // packNo -> { webps, trayPng, pack }

// packNo 1..5 -> { webps:[4 distinct], trayPng, pack } (cache hota hai)
async function buildNumberedPack(packNo) {
    const pack = PACKS[packNo - 1];
    if (!pack) return null;
    if (cache.has(packNo)) return cache.get(packNo);
    const pngs = pack.shapes.map((s, i) => renderStickerPng(pack, s, i));
    const webps = [];
    for (const png of pngs) webps.push(await pngToWebp(png));
    const built = { webps, trayPng: pngs[0], pack };
    cache.set(packNo, built);
    console.log(`[premiumsticker] pack ${packNo} tayyar stickers=${webps.length} sizes=${webps.map(w => w.length).join(',')}`);
    return built;
}

function parsePackNumber(q) {
    const s = String(q || '').trim();
    if (!s) return { kind: 'none' };
    const m = s.match(/^(\d{1,2})$/);
    if (!m) return { kind: 'invalid' };
    const n = parseInt(m[1], 10);
    return n >= 1 && n <= PACKS.length ? { kind: 'pack', n } : { kind: 'invalid' };
}

module.exports = { PACKS, packListText, renderStickerPng, buildNumberedPack, parsePackNumber };
