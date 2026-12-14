'use strict';
// lib/premiumpacks.js — .premiumsticker 1..5 ke numbered ANIMATED packs.
//
// User ki shart (2026-12-14): bara animated character, hanse to pura
// chat animated lage, roye to aansu har taraf, har pack 60 stickers.
// Ye packs bot ke APNE original animated characters hain — runtime par
// programmatic art se bante hain (512x512 animated WebP, 12 frames).
// Koi Meta/WhatsApp Plus paid pack asset nahi, na paid-pack format relay,
// na first-party daawa: full-screen effect aur premium badge Meta ke
// paid packs ke liye hain, user-created pack ko nahi milte. Character
// frame ko bhar kar particles kinaron tak jate hain — yahi qareeb tareen
// jaiz effect hai. WhatsApp pack limit 30 hai, is liye 60 stickers do
// pack cards (30+30) mein jate hain. Pack card/Add/tray
// lib/stickerpack.js se, premium:1, origin USER_CREATED.
// Bane hue stickers DATA_DIR/premium-packs mein cache hote hain taake
// doosri dafa foran aayein.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { tmpdir } = require('os');
const { execFile } = require('child_process');

const SIZE = 512;
const SS = 1; // hard-edge flat art: size chhota rehta hai, chat size par smooth lagta hai
const RS = SIZE * SS;
const FRAMES = 12;
const FPS = 10;
const STICKERS_PER_PACK = 60;
const CACHE_VERSION = 'v2-animated';

const PACKS = [
    { name: 'Premium Pack 1', theme: 'Laugh', kind: 'laugh', emoji: '😂', accent: [255, 170, 0] },
    { name: 'Premium Pack 2', theme: 'Cry', kind: 'cry', emoji: '😭', accent: [70, 160, 255] },
    { name: 'Premium Pack 3', theme: 'Love', kind: 'love', emoji: '😍', accent: [255, 77, 120] },
    { name: 'Premium Pack 4', theme: 'Fire', kind: 'fire', emoji: '🔥', accent: [255, 110, 30] },
    { name: 'Premium Pack 5', theme: 'Crown', kind: 'crown', emoji: '👑', accent: [255, 201, 40] }
];

const SPECIES = ['cat', 'bear', 'rabbit', 'frog', 'panda'];
const ACCESSORIES = ['bow', 'cap', 'flower'];
// 5 species x 4 fur rang x 3 accessory = 60 distinct stickers har pack mein
const FURS = [
    { fur: [255, 183, 77], ear: [255, 140, 160], muzzle: [255, 240, 214] },
    { fur: [255, 150, 180], ear: [255, 110, 150], muzzle: [255, 238, 244] },
    { fur: [140, 200, 255], ear: [255, 170, 200], muzzle: [235, 246, 255] },
    { fur: [165, 230, 165], ear: [255, 190, 170], muzzle: [240, 255, 235] }
];

function packListText() {
    const lines = PACKS.map((p, i) => `${i + 1}. ${p.emoji} ${p.name} (${p.theme}) — 60 animated`);
    return ['👑 *Premium Animated Sticker Packs*', ...lines, '', 'Pack lene ke liye likho: `.premiumsticker 1` (1 se 5 tak)'].join('\n');
}

// sticker index 0..59 -> design spec (deterministic)
function stickerSpec(pack, idx) {
    return {
        pack, idx,
        species: SPECIES[idx % 5],
        fur: FURS[Math.floor(idx / 5) % 4],
        accessory: ACCESSORIES[Math.floor(idx / 20) % 3],
        phase: (idx % 12) / 12,
        seed: 1234 + idx * 7919 + pack.kind.length * 104729
    };
}
function rng(seed) {
    let a = seed >>> 0;
    return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------------- canvas primitives (RGBA, span fills) ----------------
function makeCanvas() { return Buffer.alloc(RS * RS * 4); }
function span(buf, y, x0, x1, c) {
    if (y < 0 || y >= RS) return;
    x0 = Math.max(0, Math.round(x0)); x1 = Math.min(RS - 1, Math.round(x1));
    const a = c.length > 3 ? c[3] : 255;
    for (let x = x0; x <= x1; x++) {
        const o = (y * RS + x) * 4;
        if (a === 255) { buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2]; buf[o + 3] = 255; }
        else {
            const sa = a / 255, da = buf[o + 3] / 255, oa = sa + da * (1 - sa);
            if (oa <= 0) continue;
            for (let k = 0; k < 3; k++) buf[o + k] = Math.round((c[k] * sa + buf[o + k] * da * (1 - sa)) / oa);
            buf[o + 3] = Math.round(oa * 255);
        }
    }
}
function ellipse(buf, cx, cy, rx, ry, c) {
    cx *= SS; cy *= SS; rx *= SS; ry *= SS;
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) {
        const dy = (y - cy) / ry;
        if (dy < -1 || dy > 1) continue;
        const dx = rx * Math.sqrt(1 - dy * dy);
        span(buf, y, cx - dx, cx + dx, c);
    }
}
function circle(buf, cx, cy, r, c) { ellipse(buf, cx, cy, r, r, c); }
function poly(buf, pts, c) {
    pts = pts.map(p => [p[0] * SS, p[1] * SS]);
    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    for (let y = Math.floor(minY); y <= maxY; y++) {
        const xs = [];
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > y) !== (yj > y)) xs.push(xi + ((y - yi) / (yj - yi)) * (xj - xi));
        }
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) span(buf, y, xs[i], xs[i + 1], c);
    }
}
function thickLine(buf, x0, y0, x1, y1, w, c) {
    x0 *= SS; y0 *= SS; x1 *= SS; y1 *= SS; w *= SS;
    const minX = Math.floor(Math.min(x0, x1) - w), maxX = Math.ceil(Math.max(x0, x1) + w);
    const minY = Math.floor(Math.min(y0, y1) - w), maxY = Math.ceil(Math.max(y0, y1) + w);
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy || 1;
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        let t = ((x - x0) * dx + (y - y0) * dy) / len2; t = Math.max(0, Math.min(1, t));
        const px = x0 + t * dx - x, py = y0 + t * dy - y;
        if (px * px + py * py <= w * w) span(buf, y, x, x, c);
    }
}
// arc: angles rad, 0 = right, PI/2 = neeche (screen y)
function arc(buf, cx, cy, r, a0, a1, w, c) {
    cx *= SS; cy *= SS; r *= SS; w *= SS;
    const R = r + w;
    for (let y = Math.floor(cy - R); y <= cy + R; y++) for (let x = Math.floor(cx - R); x <= cx + R; x++) {
        const dx = x - cx, dy = y - cy, d = Math.sqrt(dx * dx + dy * dy);
        if (Math.abs(d - r) > w) continue;
        let a = Math.atan2(dy, dx); if (a < 0) a += Math.PI * 2;
        let s = a0, e = a1;
        if (e < s) e += Math.PI * 2;
        if ((a >= s && a <= e) || (a + Math.PI * 2 >= s && a + Math.PI * 2 <= e)) span(buf, y, x, x, c);
    }
}
function halfEllipse(buf, cx, cy, rx, ry, c, upper) {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * Math.PI;
        pts.push([cx - rx * Math.cos(a), cy + (upper ? -1 : 1) * ry * Math.sin(a)]);
    }
    poly(buf, pts, c);
}
function heart(buf, cx, cy, s, c) {
    circle(buf, cx - s * 0.42, cy - s * 0.28, s * 0.46, c);
    circle(buf, cx + s * 0.42, cy - s * 0.28, s * 0.46, c);
    poly(buf, [[cx - s * 0.84, cy - s * 0.1], [cx + s * 0.84, cy - s * 0.1], [cx, cy + s * 0.95]], c);
}
function teardrop(buf, cx, cy, s, c) {
    circle(buf, cx, cy + s * 0.3, s * 0.62, c);
    poly(buf, [[cx - s * 0.55, cy + s * 0.35], [cx + s * 0.55, cy + s * 0.35], [cx, cy - s * 0.95]], c);
    circle(buf, cx - s * 0.22, cy + s * 0.42, s * 0.16, [255, 255, 255, 190]);
}
function star(buf, cx, cy, r, c, rot) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
        const rr = i % 2 ? r * 0.45 : r, a = (rot || 0) - Math.PI / 2 + (i * Math.PI) / 5;
        pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
    poly(buf, pts, c);
}
function sparkle(buf, cx, cy, r, c) {
    poly(buf, [[cx, cy - r], [cx + r * 0.22, cy - r * 0.22], [cx + r, cy], [cx + r * 0.22, cy + r * 0.22],
               [cx, cy + r], [cx - r * 0.22, cy + r * 0.22], [cx - r, cy], [cx - r * 0.22, cy - r * 0.22]], c);
}
function flame(buf, cx, baseY, h, w, c, lean) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        pts.push([cx - w * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 - t * 0.55) + lean * t * t, baseY - h * t]);
    }
    for (let i = 10; i >= 0; i--) {
        const t = i / 10;
        pts.push([cx + w * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 - t * 0.55) + lean * t * t, baseY - h * t]);
    }
    poly(buf, pts, c);
}
function crownShape(buf, cx, cy, w, h, c, gem) {
    poly(buf, [[cx - w, cy + h * 0.5], [cx - w, cy - h * 0.45], [cx - w * 0.45, cy + h * 0.05],
               [cx, cy - h * 0.62], [cx + w * 0.45, cy + h * 0.05], [cx + w, cy - h * 0.45], [cx + w, cy + h * 0.5]], c);
    circle(buf, cx - w, cy - h * 0.55, w * 0.14, c);
    circle(buf, cx, cy - h * 0.74, w * 0.16, c);
    circle(buf, cx + w, cy - h * 0.55, w * 0.14, c);
    ellipse(buf, cx, cy + h * 0.32, w * 0.98, h * 0.2, [230, 160, 0]);
    circle(buf, cx, cy + h * 0.05, w * 0.16, gem);
    circle(buf, cx - w * 0.55, cy + h * 0.18, w * 0.11, [80, 220, 255]);
    circle(buf, cx + w * 0.55, cy + h * 0.18, w * 0.11, [255, 90, 140]);
}

const WHITE = [255, 255, 255];
const DARK = [58, 40, 36];
const PINK = [255, 120, 160];

// ---------------- character frame ----------------
function renderFrame(spec, frameIdx) {
    const buf = makeCanvas();
    const { pack, species, fur, accessory } = spec;
    const kind = pack.kind;
    const t = ((frameIdx / FRAMES) + spec.phase) % 1;
    const w = Math.PI * 2 * t;
    const rand = rng(spec.seed);
    const particles = [];
    for (let i = 0; i < 14; i++) particles.push({ a: rand() * Math.PI * 2, r: 0.72 + rand() * 0.3, s: 0.6 + rand() * 0.8, o: rand() });

    // motion
    let bounce = 0, sway = 0, squash = 1, shake = 0;
    if (kind === 'laugh') { bounce = -Math.abs(Math.sin(w)) * 26; squash = 1 - Math.abs(Math.cos(w)) * 0.07; sway = Math.sin(w) * 8; }
    else if (kind === 'cry') { sway = Math.sin(w) * 12; bounce = Math.sin(w * 2) * 5; squash = 1 + Math.sin(w * 2) * 0.03; }
    else if (kind === 'love') { bounce = Math.sin(w) * 12; sway = Math.sin(w) * 6; }
    else if (kind === 'fire') { shake = Math.sin(w * 6) * 4; bounce = Math.sin(w * 2) * 6; }
    else { bounce = Math.sin(w) * 9; sway = Math.sin(w) * 5; }

    const hx = 256 + sway + shake;
    const hy = (species === 'rabbit' ? 318 : 282) + bounce;
    const rx = 172, ry = 152 * squash;
    const furCol = species === 'panda' ? [250, 250, 250] : fur.fur;
    const earCol = species === 'panda' ? [70, 70, 80] : furCol;

    // peeche wale particles (flames / hearts / confetti kinaron tak)
    if (kind === 'fire') {
        for (let i = 0; i < 9; i++) {
            const fx = 46 + i * 52, fh = 150 + Math.sin(w * 3 + i * 1.7) * 42 + (i % 3) * 26;
            flame(buf, fx, 512, fh + 90, 44, [255, 90, 10, 235], Math.sin(w * 2 + i) * 16);
            flame(buf, fx, 512, fh, 30, [255, 160, 20, 240], Math.sin(w * 2 + i) * 12);
            flame(buf, fx, 512, fh * 0.55, 17, [255, 220, 80], Math.sin(w * 2 + i) * 8);
        }
    }
    if (kind === 'love' || kind === 'crown') {
        for (const p of particles) {
            const rise = (t + p.o) % 1;
            const px = 256 + Math.cos(p.a) * 225 * p.r;
            const py = kind === 'love' ? 500 - rise * 480 : rise * 500;
            if (Math.abs(px - 256) < 150 && py > 130 && py < 430) continue; // chehra saaf rahe
            const alpha = Math.round(255 * Math.min(1, Math.sin(rise * Math.PI) * 1.6));
            if (kind === 'love') {
                const s = (20 + p.s * 16) * (1 + Math.sin(w * 2 + p.o * 9) * 0.18);
                heart(buf, px, py, s * 1.22, [255, 255, 255, alpha]);
                heart(buf, px, py, s, [255, 77, 120, alpha]);
            } else if (p.o > 0.45) {
                const s = (14 + p.s * 14) * Math.abs(Math.sin(w + p.o * 7));
                if (s > 3) sparkle(buf, px, py, s, [255, 210, 60, alpha]);
            } else {
                const cols = [[255, 90, 140], [80, 200, 255], [120, 255, 150], [255, 201, 40]];
                const c = cols[Math.floor(p.o * 40) % 4];
                poly(buf, [[px - 9, py - 5], [px + 9, py - 5], [px + 9, py + 5], [px - 9, py + 5]], [c[0], c[1], c[2], alpha]);
            }
        }
    }
    if (kind === 'cry') {
        // kinaron par barish ki lakeerein
        for (const p of particles) {
            const fall = (t * 1.6 + p.o) % 1;
            const px = 30 + p.o * 452;
            if (px > 105 && px < 407) continue;
            const py = fall * 540 - 20;
            thickLine(buf, px, py, px - 7, py + 34, 4, [120, 190, 255, 200]);
        }
    }

    // kaan (white outline ke saath)
    const earDraw = (grow, col, inner) => {
        if (species === 'cat') {
            for (const s of [-1, 1]) {
                poly(buf, [[hx + s * 78, hy - ry * 0.78], [hx + s * (150 + grow), hy - ry - 62 - grow], [hx + s * 158, hy - ry * 0.32]], col);
                if (inner) poly(buf, [[hx + s * 104, hy - ry * 0.72], [hx + s * 140, hy - ry - 38], [hx + s * 142, hy - ry * 0.42]], inner);
            }
        } else if (species === 'rabbit') {
            for (const s of [-1, 1]) {
                ellipse(buf, hx + s * 84 + sway * 0.6, hy - ry - 66, 38 + grow, 92 + grow, col);
                if (inner) ellipse(buf, hx + s * 84 + sway * 0.6, hy - ry - 58, 19, 66, inner);
            }
        } else if (species === 'frog') {
            for (const s of [-1, 1]) circle(buf, hx + s * 94, hy - ry * 0.86, 47 + grow, col);
        } else { // bear / panda
            for (const s of [-1, 1]) {
                circle(buf, hx + s * 132, hy - ry * 0.8, 54 + grow, col);
                if (inner) circle(buf, hx + s * 132, hy - ry * 0.8, 28, inner);
            }
        }
    };
    earDraw(11, WHITE, null);
    earDraw(0, earCol, species === 'panda' ? [120, 120, 135] : fur.ear);

    // sar: white outline + fur
    ellipse(buf, hx, hy, rx + 11, ry + 11, WHITE);
    ellipse(buf, hx, hy, rx, ry, furCol);
    // muzzle
    ellipse(buf, hx, hy + ry * 0.42, rx * 0.52, ry * 0.4, fur.muzzle);
    // gaal
    const cheekA = kind === 'love' ? 200 : 140;
    ellipse(buf, hx - rx * 0.62, hy + ry * 0.3, 34, 22, [255, 130, 160, cheekA]);
    ellipse(buf, hx + rx * 0.62, hy + ry * 0.3, 34, 22, [255, 130, 160, cheekA]);

    const eyeY = species === 'frog' ? hy - ry * 0.86 : hy - ry * 0.14;
    const eyeDX = species === 'frog' ? 94 : 76;
    if (species === 'panda') {
        ellipse(buf, hx - eyeDX, eyeY, 42, 52, [70, 70, 80]);
        ellipse(buf, hx + eyeDX, eyeY, 42, 52, [70, 70, 80]);
    }

    // aankhein theme ke hisaab se
    for (const s of [-1, 1]) {
        const ex = hx + s * eyeDX;
        if (kind === 'laugh' || (kind === 'crown' && spec.idx % 2 === 0)) {
            arc(buf, ex, eyeY + 16, 30, Math.PI * 1.08, Math.PI * 1.92, 8, DARK); // ^^
        } else if (kind === 'cry') {
            thickLine(buf, ex - s * 26, eyeY - 20, ex + s * 24, eyeY + 2, 8, DARK); // > <
            thickLine(buf, ex + s * 24, eyeY + 2, ex - s * 26, eyeY + 24, 8, DARK);
        } else if (kind === 'love') {
            const hs = 34 * (1 + Math.sin(w * 2) * 0.16);
            heart(buf, ex, eyeY, hs, [255, 60, 110]);
            circle(buf, ex - 10, eyeY - 12, 6, [255, 255, 255, 220]);
        } else if (kind === 'fire') {
            ellipse(buf, ex, eyeY, 30, 34, WHITE);
            circle(buf, ex, eyeY + 4, 15, DARK);
            circle(buf, ex - 5, eyeY - 3, 5, WHITE);
            thickLine(buf, ex - s * 34, eyeY - 52, ex + s * 30, eyeY - 30, 9, DARK); // gussa brow
        } else {
            ellipse(buf, ex, eyeY, 17, 23, DARK);
            circle(buf, ex - 6, eyeY - 8, 6, WHITE);
        }
    }

    // naak
    if (species === 'frog') {
        circle(buf, hx - 16, hy + ry * 0.18, 5, DARK);
        circle(buf, hx + 16, hy + ry * 0.18, 5, DARK);
    } else {
        ellipse(buf, hx, hy + ry * 0.3, 17, 12, species === 'cat' || species === 'rabbit' ? PINK : DARK);
    }
    // moonchhein (cat)
    if (species === 'cat') {
        for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
            thickLine(buf, hx + s * 92, hy + ry * 0.34 + i * 13, hx + s * 168, hy + ry * 0.26 + i * 17, 3, [120, 100, 90, 200]);
        }
    }

    // munh theme ke hisaab se
    const my = hy + ry * 0.52;
    if (kind === 'laugh') {
        const open = 0.82 + Math.abs(Math.sin(w)) * 0.3;
        halfEllipse(buf, hx, my - 8, 74, 78 * open, [120, 40, 40], false);
        halfEllipse(buf, hx, my + 34 * open, 44, 30 * open, [255, 120, 150], false); // zubaan
        poly(buf, [[hx - 70, my - 10], [hx + 70, my - 10], [hx + 62, my + 12], [hx - 62, my + 12]], WHITE); // daant
    } else if (kind === 'cry') {
        const wob = Math.sin(w * 4) * 4;
        ellipse(buf, hx, my + 16 + wob, 40, 34, [120, 40, 40]);
        ellipse(buf, hx, my + 34 + wob, 24, 15, [255, 120, 150]);
        arc(buf, hx, my - 26, 52, Math.PI * 1.15, Math.PI * 1.85, 7, DARK);
    } else if (kind === 'love') {
        if (spec.idx % 2 === 0) { heart(buf, hx, my + 8, 26 * (1 + Math.sin(w * 2) * 0.15), [255, 90, 140]); }
        else arc(buf, hx, my - 14, 42, Math.PI * 0.12, Math.PI * 0.88, 8, DARK);
    } else if (kind === 'fire') {
        halfEllipse(buf, hx, my - 16, 72, 52, DARK, false);
        halfEllipse(buf, hx, my - 12, 64, 44, WHITE, false);
        for (let i = -2; i <= 2; i++) thickLine(buf, hx + i * 26, my - 8, hx + i * 26, my + 26 - Math.abs(i) * 6, 4, DARK);
        thickLine(buf, hx - 64, my + 6, hx + 64, my + 6, 4, DARK);
    } else {
        arc(buf, hx, my - 18, 48, Math.PI * 0.1, Math.PI * 0.9, 8, DARK);
        halfEllipse(buf, hx, my + 22, 22, 14, [255, 120, 150], false);
    }

    // accessory / crown
    const accX = hx + rx * 0.58, accY = hy - ry * 0.82;
    if (kind === 'crown') {
        crownShape(buf, hx, hy - ry - 26 + Math.sin(w) * 5, 96, 84, [255, 201, 40], [255, 70, 90]);
    }
    if (accessory === 'bow') {
        const bx = kind === 'crown' ? hx - rx * 0.72 : accX, by = kind === 'crown' ? hy - ry * 0.55 : accY;
        poly(buf, [[bx, by], [bx - 46, by - 30], [bx - 46, by + 30]], pack.accent);
        poly(buf, [[bx, by], [bx + 46, by - 30], [bx + 46, by + 30]], pack.accent);
        circle(buf, bx, by, 15, WHITE);
        circle(buf, bx, by, 11, pack.accent);
    } else if (accessory === 'cap' && kind !== 'crown') {
        halfEllipse(buf, hx, hy - ry * 0.86, 104, 62, pack.accent, true);
        ellipse(buf, hx + 88, hy - ry * 0.86, 62, 17, pack.accent);
        circle(buf, hx, hy - ry * 0.86 - 60, 13, WHITE);
    } else if (accessory === 'flower') {
        const fx = kind === 'crown' ? hx + rx * 0.74 : accX, fy = kind === 'crown' ? hy - ry * 0.5 : accY;
        for (let i = 0; i < 5; i++) {
            const a = (i / 5) * Math.PI * 2 + w * 0.25;
            circle(buf, fx + Math.cos(a) * 24, fy + Math.sin(a) * 24, 19, [255, 170, 205]);
        }
        circle(buf, fx, fy, 15, [255, 220, 80]);
    }

    // saamne wale particles: aansu / stars / embers / sparkles
    if (kind === 'laugh') {
        for (const s of [-1, 1]) {
            for (let i = 0; i < 3; i++) {
                const p = (t * 1.4 + i / 3 + (s > 0 ? 0.17 : 0)) % 1;
                const px = hx + s * (eyeDX + 30 + p * 165);
                const py = eyeY + 6 - p * 60 + p * p * 190;
                const sz = 15 + p * 17;
                teardrop(buf, px, py, sz * 1.25, [255, 255, 255, Math.round(255 * (1 - p * 0.5))]);
                teardrop(buf, px, py, sz, [90, 190, 255, Math.round(255 * (1 - p * 0.4))]);
            }
        }
        for (const p of particles.slice(0, 8)) {
            const px = 256 + Math.cos(p.a) * 232, py = 256 + Math.sin(p.a) * 232;
            const s = (13 + p.s * 13) * Math.abs(Math.sin(w * 1.5 + p.o * 8));
            if (s > 3) { star(buf, px, py, s * 1.25, WHITE, p.o * 3); star(buf, px, py, s, [255, 201, 40], p.o * 3); }
        }
    }
    if (kind === 'cry') {
        for (const s of [-1, 1]) {
            for (let i = 0; i < 4; i++) {
                const p = (t * 1.25 + i / 4 + (s > 0 ? 0.12 : 0)) % 1;
                const px = hx + s * (eyeDX + 26 + p * 120);
                const py = eyeY + 34 + p * (468 - eyeY);
                const sz = 17 + p * 22;
                teardrop(buf, px, py, sz * 1.22, [255, 255, 255, Math.round(255 * (1 - p * 0.35))]);
                teardrop(buf, px, py, sz, [70, 165, 255, Math.round(255 * (1 - p * 0.25))]);
            }
            // aankh se behti dhaar
            thickLine(buf, hx + s * (eyeDX + 22), eyeY + 26, hx + s * (eyeDX + 62), eyeY + 150, 11, [110, 195, 255, 215]);
        }
        const pud = 120 + Math.sin(w) * 18;
        ellipse(buf, 256, 492, pud, 20, [110, 195, 255, 220]);
        ellipse(buf, 256, 488, pud * 0.6, 12, [170, 220, 255, 220]);
    }
    if (kind === 'fire') {
        for (const p of particles.slice(0, 10)) {
            const rise = (t * 1.3 + p.o) % 1;
            const px = 40 + p.o * 432 + Math.sin(w * 3 + p.o * 20) * 12;
            const py = 500 - rise * 470;
            if (Math.abs(px - 256) < 140 && py > 150 && py < 420) continue;
            circle(buf, px, py, 5 + p.s * 6, [255, 180, 60, Math.round(255 * (1 - rise))]);
        }
        // sar ke gird chhoti aag ki laptein
        for (let i = 0; i < 5; i++) {
            const fx = hx - 140 + i * 70;
            const fh = 62 + Math.sin(w * 4 + i * 2.1) * 20;
            flame(buf, fx, hy - ry * 0.72, fh, 26, [255, 120, 20, 230], Math.sin(w * 3 + i) * 10);
            flame(buf, fx, hy - ry * 0.72, fh * 0.6, 15, [255, 215, 80], Math.sin(w * 3 + i) * 7);
        }
    }
    if (kind === 'crown') {
        for (const p of particles.slice(0, 6)) {
            const px = 256 + Math.cos(p.a) * 228, py = 240 + Math.sin(p.a) * 218;
            const s = (15 + p.s * 15) * Math.abs(Math.sin(w * 1.5 + p.o * 9));
            if (s > 3) sparkle(buf, px, py, s, [255, 225, 90]);
        }
    }
    if (kind === 'love') {
        for (let i = 0; i < 3; i++) {
            const p = (t + i / 3) % 1;
            const px = hx + 120 + p * 95, py = my - p * 130;
            const s = 13 + p * 15;
            heart(buf, px, py, s * 1.22, [255, 255, 255, Math.round(255 * (1 - p * 0.6))]);
            heart(buf, px, py, s, [255, 77, 120, Math.round(255 * (1 - p * 0.5))]);
        }
    }
    return buf;
}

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
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))
    ]);
}
function renderFramePng(pack, idx, frameIdx) {
    return encodePng(renderFrame(stickerSpec(pack, idx), frameIdx), RS, RS);
}

// ---------------- animated WebP banana (ffmpeg) ----------------
function ffmpegBin() {
    try { return require('@ffmpeg-installer/ffmpeg').path; } catch (_) { return 'ffmpeg'; }
}
function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        execFile(ffmpegBin(), args, { timeout: 120000 }, (err, stdout, stderr) => {
            if (err) reject(new Error('ffmpeg: ' + String(stderr || err.message).slice(-300)));
            else resolve(true);
        });
    });
}
async function buildStickerWebp(pack, idx) {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'ppack-'));
    try {
        for (let f = 0; f < FRAMES; f++) {
            fs.writeFileSync(path.join(dir, `f${String(f).padStart(2, '0')}.png`), renderFramePng(pack, idx, f));
        }
        const out = path.join(dir, 'out.webp');
        await runFfmpeg(['-y', '-framerate', String(FPS), '-i', path.join(dir, 'f%02d.png'),
            '-vf', 'scale=512:512:flags=lanczos',
            '-vcodec', 'libwebp', '-lossless', '0', '-q:v', '38', '-loop', '0',
            '-preset', 'default', '-an', '-vsync', '0', out]);
        return fs.readFileSync(out);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

function isAnimatedWebp(buf) {
    return Buffer.isBuffer(buf) && buf.length > 20
        && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
        && buf.includes(Buffer.from('ANIM'));
}
function cacheDir(packNo) {
    const base = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
    return path.join(base, 'premium-packs', CACHE_VERSION, `pack${packNo}`);
}
function readCached(packNo) {
    try {
        const dir = cacheDir(packNo);
        const webps = [];
        for (let i = 0; i < STICKERS_PER_PACK; i++) {
            const buf = fs.readFileSync(path.join(dir, `${String(i).padStart(2, '0')}.webp`));
            if (!isAnimatedWebp(buf)) return null;
            webps.push(buf);
        }
        return webps;
    } catch (_) { return null; }
}
function isPackCached(packNo) { return memoryCache.has(packNo) || !!readCached(packNo); }

const memoryCache = new Map(); // packNo -> built
const building = new Map();    // packNo -> Promise (ek hi build chale)

// packNo 1..5 -> { webps:[60 animated], parts:[[30],[30]], pack }
async function buildNumberedPack(packNo) {
    const pack = PACKS[packNo - 1];
    if (!pack) return null;
    if (memoryCache.has(packNo)) return memoryCache.get(packNo);
    if (building.has(packNo)) return building.get(packNo);
    const job = (async () => {
        const started = Date.now();
        let webps = readCached(packNo);
        const fromCache = !!webps;
        if (!webps) {
            webps = new Array(STICKERS_PER_PACK);
            let next = 0;
            const worker = async () => {
                while (next < STICKERS_PER_PACK) {
                    const i = next++;
                    webps[i] = await buildStickerWebp(pack, i);
                }
            };
            await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
            try {
                const dir = cacheDir(packNo);
                fs.mkdirSync(dir, { recursive: true });
                webps.forEach((buf, i) => fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.webp`), buf));
            } catch (e) { console.warn('[premiumsticker] cache save fail:', e.message); }
        }
        const built = {
            webps, pack,
            parts: [webps.slice(0, 30), webps.slice(30, 60)],
            trayPng: renderFramePng(pack, 0, 0)
        };
        memoryCache.set(packNo, built);
        const total = webps.reduce((a, b) => a + b.length, 0);
        console.log(`[premiumsticker] pack ${packNo} tayyar stickers=${webps.length} total=${Math.round(total / 1024)}KB max=${Math.round(Math.max(...webps.map(w => w.length)) / 1024)}KB cache=${fromCache} time=${Date.now() - started}ms`);
        return built;
    })();
    building.set(packNo, job);
    try { return await job; } finally { building.delete(packNo); }
}

function parsePackNumber(q) {
    const s = String(q || '').trim();
    if (!s) return { kind: 'none' };
    const m = s.match(/^(\d{1,2})$/);
    if (!m) return { kind: 'invalid' };
    const n = parseInt(m[1], 10);
    return n >= 1 && n <= PACKS.length ? { kind: 'pack', n } : { kind: 'invalid' };
}

module.exports = {
    PACKS, STICKERS_PER_PACK, FRAMES, packListText, stickerSpec,
    renderFramePng, buildStickerWebp, buildNumberedPack, isPackCached,
    isAnimatedWebp, parsePackNumber
};
