'use strict';
// lib/premiumpacks.js — .premiumsticker 1..5 ke numbered ANIMATED packs v3.
//
// User ki shikayat (2026-12-14 16:27): pack ke saare stickers ek jaise
// the, animation kam thi. v3 mein har pack ke 60 stickers 12 ALAG scene
// templates x 5 species se bante hain: har scene ka pose, prop,
// background, expression aur motion type alag hai (sirf rang nahi).
// 18 frames @14fps, bara character frame bhar kar, particles kinaron
// aur corners tak urte hain.
//
// Ye packs bot ke APNE original animated characters hain — runtime par
// programmatic art se bante hain (512x512 animated WebP). Koi paid pack
// asset nahi, na paid-pack format relay, na first-party daawa:
// full-screen effect aur premium badge Meta ke paid packs ke liye hain
// (un ka format signed hota hai), user-created pack ko nahi milte —
// aansu/sticker box ke andar hi rehta hai, ye platform ki hadd hai.
// Character edge-to-edge + tez particles hi qareeb tareen jaiz effect
// hai. WhatsApp pack limit 30 hai aur user spec sirf EK card hai,
// is liye har numbered pack 30 stickers ka ek hi card jata hai.
// Pack card/Add/tray lib/stickerpack.js se,
// premium:1, origin USER_CREATED. Bane hue stickers
// DATA_DIR/premium-packs mein cache hote hain.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { tmpdir } = require('os');
const { execFile } = require('child_process');

const SIZE = 512;
const RS = SIZE;
const FRAMES = 20;
const FPS = 14;
const STICKERS_PER_PACK = 30; // user spec 2026-12-14 19:41: sirf EK pack card, do nahi
const CACHE_VERSION = 'v5-single';
const MAX_WEBP_BYTES = 480 * 1024; // WhatsApp animated limit 500KB se neeche

const PACKS = [
    { name: 'Premium Pack 1', theme: 'Laugh', kind: 'laugh', emoji: '😂', accent: [255, 170, 0] },
    { name: 'Premium Pack 2', theme: 'Cry', kind: 'cry', emoji: '😭', accent: [70, 160, 255] },
    { name: 'Premium Pack 3', theme: 'Love', kind: 'love', emoji: '😍', accent: [255, 77, 120] },
    { name: 'Premium Pack 4', theme: 'Fire', kind: 'fire', emoji: '🔥', accent: [255, 110, 30] },
    { name: 'Premium Pack 5', theme: 'Crown', kind: 'crown', emoji: '👑', accent: [255, 201, 40] }
];

const PAIR_SITE = 'https://ahmadshahzadmd.vercel.app';
const BRANDED_PACK = {
    name: 'AhmadShahzad-MD',
    publisher: PAIR_SITE,
    description: '👑 Premium animated stickers — AhmadShahzad-MD\nPair site: ' + PAIR_SITE,
    emoji: '👑',
    stickers: 30
};
// Ek branded pack ke 30 stickers: paanchon themes mixed, har theme ke
// 6 sab se heavy scenes (fountain/waterfall/burst/close-up/group...),
// species bhi rotate — 30 ke 30 design+animation distinct.
const BRANDED_SCENES = [4, 0, 7, 10, 6, 11];

const SPECIES = ['cat', 'bear', 'rabbit', 'frog', 'panda'];
const ACCESSORIES = ['bow', 'cap', 'flower'];
const FURS = [
    { fur: [255, 183, 77], ear: [255, 140, 160], muzzle: [255, 240, 214] },
    { fur: [255, 150, 180], ear: [255, 110, 150], muzzle: [255, 238, 244] },
    { fur: [140, 200, 255], ear: [255, 170, 200], muzzle: [235, 246, 255] },
    { fur: [165, 230, 165], ear: [255, 190, 170], muzzle: [240, 255, 235] }
];

// 12 scene templates har theme mein. [id, motion, pose, bg, prop, scale, cy]
// pose: head|up|point|belly|cover|wave|hug|hold|sit|group
// motion: bounce|shake|spin|fall|zoom|sway|squash|roll|float|splash
const SCENES = {
    laugh: [
        ['rolling', 'roll', 'up', 'rays', 'confetti', 0.92, 292],
        ['jumping', 'bounce', 'up', 'circles', 'stars', 0.94, 300],
        ['pointing', 'sway', 'point', 'stripes', 'bubble', 0.9, 300],
        ['belly-hold', 'squash', 'belly', 'dots', 'none', 0.96, 302],
        ['tears-fountain', 'shake', 'head', 'none', 'fountain', 1.02, 296],
        ['dizzy-spin', 'spin', 'head', 'circles', 'orbit-stars', 0.9, 272],
        ['confetti-burst', 'zoom', 'head', 'burst', 'confetti', 0.98, 282],
        ['close-up', 'zoom', 'head', 'rays', 'stars', 1.34, 300],
        ['tiny-big-head', 'bounce', 'head', 'dots', 'bubble', 0.6, 330],
        ['upside-down', 'sway', 'up', 'stripes', 'confetti', 0.92, 256],
        ['group-3', 'bounce', 'group', 'circles', 'confetti', 1, 292],
        ['speech-bubble', 'float', 'wave', 'none', 'big-bubble', 0.78, 322]
    ],
    cry: [
        ['waterfall', 'shake', 'head', 'none', 'waterfall', 1.0, 290],
        ['puddle-splash', 'splash', 'sit', 'circles', 'puddle', 0.92, 296],
        ['rain-cloud', 'sway', 'hold', 'none', 'rain-cloud', 0.88, 330],
        ['tissue', 'shake', 'head', 'dots', 'tissue', 1.04, 292],
        ['umbrella', 'float', 'hold', 'stripes', 'umbrella', 0.88, 336],
        ['flooded', 'float', 'head', 'none', 'flood', 1.06, 272],
        ['giant-tear', 'zoom', 'head', 'circles', 'giant-tear', 0.62, 330],
        ['sobbing-closeup', 'shake', 'head', 'rays', 'tears-radial', 1.3, 300],
        ['head-in-paws', 'squash', 'cover', 'dots', 'puddle', 0.94, 302],
        ['river-raft', 'sway', 'sit', 'none', 'river', 0.9, 296],
        ['group-3', 'bounce', 'group', 'stripes', 'rain', 1, 292],
        ['wail-fountain', 'fall', 'head', 'burst', 'fountain', 0.96, 300]
    ],
    love: [
        ['heart-eyes-closeup', 'zoom', 'head', 'rays', 'hearts', 1.3, 300],
        ['gift', 'bounce', 'hold', 'dots', 'gift', 0.92, 296],
        ['heart-balloon', 'float', 'hold', 'circles', 'balloon', 0.86, 336],
        ['rose', 'sway', 'hold', 'stripes', 'rose', 0.92, 300],
        ['ring-box', 'bounce', 'sit', 'burst', 'ring', 0.9, 296],
        ['group-3', 'bounce', 'group', 'circles', 'hearts', 1, 292],
        ['heart-burst', 'zoom', 'head', 'burst', 'hearts', 0.98, 282],
        ['big-hug', 'squash', 'hug', 'none', 'giant-heart', 0.9, 302],
        ['cupid-arrow', 'sway', 'head', 'dots', 'cupid', 0.96, 306],
        ['balloon-bunch', 'fall', 'hold', 'stripes', 'balloons', 0.84, 340],
        ['tiny-giant-heart', 'zoom', 'head', 'circles', 'giant-heart', 0.6, 338],
        ['blow-kiss', 'sway', 'wave', 'rays', 'kiss-stream', 0.94, 300]
    ],
    fire: [
        ['flame-wall', 'shake', 'head', 'none', 'flame-wall', 1.02, 290],
        ['volcano', 'bounce', 'up', 'dots', 'volcano', 0.84, 272],
        ['fire-ring', 'spin', 'head', 'none', 'fire-ring', 0.82, 272],
        ['cool-shades', 'sway', 'head', 'stripes', 'embers', 1.18, 296],
        ['rocket', 'fall', 'up', 'circles', 'rocket-trail', 0.9, 268],
        ['group-3', 'bounce', 'group', 'rays', 'embers', 1, 292],
        ['explosion', 'zoom', 'head', 'burst', 'embers', 1.0, 282],
        ['fire-breath', 'shake', 'head', 'none', 'fire-breath', 0.94, 292],
        ['campfire', 'bounce', 'sit', 'dots', 'campfire', 0.88, 282],
        ['flame-crown', 'sway', 'head', 'circles', 'flame-crown', 1.04, 306],
        ['tiny-giant-flame', 'zoom', 'head', 'none', 'giant-flame', 0.6, 338],
        ['meteor', 'fall', 'head', 'stripes', 'meteor', 0.92, 300]
    ],
    crown: [
        ['throne', 'squash', 'sit', 'rays', 'throne', 0.9, 300],
        ['king-shades', 'sway', 'head', 'stripes', 'sparkles', 1.2, 306],
        ['sword-shield', 'bounce', 'hold', 'dots', 'sword-shield', 0.9, 300],
        ['trophy', 'zoom', 'hold', 'burst', 'trophy', 0.9, 300],
        ['cape-hero', 'float', 'up', 'circles', 'cape', 0.92, 302],
        ['group-3', 'bounce', 'group', 'rays', 'confetti', 1, 292],
        ['coronation', 'zoom', 'head', 'burst', 'confetti', 1.0, 296],
        ['giant-crown', 'bounce', 'head', 'dots', 'giant-crown', 0.62, 344],
        ['medal', 'sway', 'hold', 'circles', 'medal', 0.94, 300],
        ['red-carpet', 'float', 'wave', 'none', 'carpet', 0.88, 296],
        ['diamond', 'zoom', 'head', 'stripes', 'diamond', 0.8, 312],
        ['crown-fall', 'fall', 'head', 'rays', 'crown-fall', 0.98, 316]
    ]
};
const MOTIONS = [...new Set(Object.values(SCENES).flat().map(s => s[1]))];

function packListText() {
    const lines = PACKS.map((p, i) => `${i + 1}. ${p.emoji} ${p.name} (${p.theme}) — 30 animated`);
    return ['👑 *Premium Animated Sticker Packs*', ...lines, '', 'Pack lene ke liye likho: `.premiumsticker 1` (1 se 5 tak)'].join('\n');
}

// sticker index 0..29 -> design spec: scene (idx%12), species variant
// scene+round se rotate — 30 ke 30 scene+species distinct, saare 12
// scenes aur paanchon species ek hi card mein aa jate hain.
function stickerSpec(pack, idx) {
    const sceneIdx = idx % 12;
    const variant = (sceneIdx + Math.floor(idx / 12) * 2) % 5;
    const s = SCENES[pack.kind][sceneIdx];
    return {
        pack, idx, sceneIdx, variant,
        scene: s[0], motion: s[1], pose: s[2], bg: s[3], prop: s[4],
        scale: Math.max(s[5], 1.16), cy: s[6], // heavy: character frame tod kar kinaron se bahir, aadhi-chat feel
        species: SPECIES[variant],
        fur: FURS[(sceneIdx + variant) % 4],
        accessory: ACCESSORIES[(sceneIdx + variant) % 3],
        expr: (sceneIdx + variant) % 4,
        phase: (idx % 18) / 18,
        seed: 1234 + idx * 7919 + pack.kind.length * 104729
    };
}
function brandedSpec(idx) {
    const pack = PACKS[idx % PACKS.length];
    const round = Math.floor(idx / PACKS.length); // 0..5
    const sceneIdx = BRANDED_SCENES[round];
    const variant = (round + (idx % PACKS.length)) % 5;
    const spec = stickerSpec(pack, sceneIdx + variant * 12);
    // heavy feel: character aur bara, frame tod kar kinaron se bahir
    spec.scale = Math.max(spec.scale, 1.16);
    spec.branded = true;
    return spec;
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
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len / Math.max(2, w * 0.75)));
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        circle(buf, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, w, c);
    }
}
function arc(buf, cx, cy, r, a0, a1, w, c) {
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += Math.PI * 2;
    const steps = Math.max(2, Math.ceil((sweep * r) / Math.max(2, w * 0.75)));
    for (let i = 0; i <= steps; i++) {
        const a = a0 + sweep * (i / steps);
        circle(buf, cx + Math.cos(a) * r, cy + Math.sin(a) * r, w, c);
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
// layer ko dst par scale/rotate/flip karke chipkao (nearest, alpha blend)
function blit(dst, src, cx, cy, sx, sy, angleDeg, flipX) {
    const a = (angleDeg || 0) * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    const R = 282 * Math.max(sx, sy);
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(RS - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(RS - 1, Math.ceil(cy + R));
    const dlx = (flipX ? -cos : cos) / sx, dly = -sin / sy;
    for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        let lx = ((x0 - cx) * cos + dy * sin) / sx;
        if (flipX) lx = -lx;
        let ly = (-(x0 - cx) * sin + dy * cos) / sy;
        for (let x = x0; x <= x1; x++, lx += dlx, ly += dly) {
            const px = Math.round(lx + 256), py = Math.round(ly + 256);
            if (px < 0 || px >= RS || py < 0 || py >= RS) continue;
            const so = (py * RS + px) * 4, sa = src[so + 3];
            if (!sa) continue;
            const o = (y * RS + x) * 4;
            if (sa === 255) { dst[o] = src[so]; dst[o + 1] = src[so + 1]; dst[o + 2] = src[so + 2]; dst[o + 3] = 255; }
            else {
                const sA = sa / 255, dA = dst[o + 3] / 255, oA = sA + dA * (1 - sA);
                if (oA <= 0) continue;
                for (let k = 0; k < 3; k++) dst[o + k] = Math.round((src[so + k] * sA + dst[o + k] * dA * (1 - sA)) / oA);
                dst[o + 3] = Math.round(oA * 255);
            }
        }
    }
}

const WHITE = [255, 255, 255];
const DARK = [58, 40, 36];
const PINK = [255, 120, 160];
const shade = (c, f) => [Math.min(255, Math.round(c[0] * f)), Math.min(255, Math.round(c[1] * f)), Math.min(255, Math.round(c[2] * f))];

// ---------------- character layer (256,256 center, blit se transform) ----------------
// pose ke hisaab se body+paws, expr ke hisaab se aankhein/munh (4 variants/theme)
function drawCharacter(spec, t, pose, species, fur, expr, headProp) {
    const buf = makeCanvas();
    const kind = spec.pack.kind;
    const w = Math.PI * 2 * t;
    const hasBody = pose !== 'head' && pose !== 'group';
    const hx = 256, hy = hasBody ? 238 : 272;
    const rx = 170, ry = 150;
    const furCol = species === 'panda' ? [250, 250, 250] : fur.fur;
    const earCol = species === 'panda' ? [70, 70, 80] : furCol;
    const bodyCol = shade(furCol, 0.92);

    if (hasBody) {
        // paon
        for (const s of [-1, 1]) {
            ellipse(buf, hx + s * 96, 492, 56, 26, WHITE);
            ellipse(buf, hx + s * 96, 490, 47, 20, bodyCol);
            circle(buf, hx + s * 96 - 18, 488, 8, fur.ear);
            circle(buf, hx + s * 96 + 4, 484, 8, fur.ear);
            circle(buf, hx + s * 96 + 24, 488, 8, fur.ear);
        }
        // body + pait
        ellipse(buf, hx, 442, 116, 86, WHITE);
        ellipse(buf, hx, 442, 106, 77, bodyCol);
        ellipse(buf, hx, 458, 64, 52, fur.muzzle);
        // baazu pose ke hisaab se (safed outline pehle, phir fur)
        const paw = (x, y) => { circle(buf, x, y, 34, WHITE); circle(buf, x, y, 27, bodyCol); circle(buf, x, y + 4, 12, fur.ear); };
        const arm = (sx, sy, ex, ey) => { thickLine(buf, sx, sy, ex, ey, 30, WHITE); thickLine(buf, sx, sy, ex, ey, 23, bodyCol); paw(ex, ey); };
        const waveSwing = Math.sin(w * 2) * 26;
        if (pose === 'up') { arm(hx - 92, 420, hx - 176, 318 + Math.sin(w) * 14); arm(hx + 92, 420, hx + 176, 318 - Math.sin(w) * 14); }
        else if (pose === 'point') { arm(hx - 92, 430, hx - 150, 492); arm(hx + 92, 412, hx + 212, 372 + Math.sin(w * 2) * 10); }
        else if (pose === 'belly') { arm(hx - 96, 424, hx - 52, 470); arm(hx + 96, 424, hx + 52, 470); }
        else if (pose === 'cover') { arm(hx - 92, 420, hx - 72, hy + 6); arm(hx + 92, 420, hx + 72, hy + 6); }
        else if (pose === 'wave') { arm(hx - 92, 430, hx - 152, 492); arm(hx + 92, 414, hx + 178 + waveSwing, 300); }
        else if (pose === 'hug') { arm(hx - 94, 418, hx - 214, 402 + Math.sin(w) * 10); arm(hx + 94, 418, hx + 214, 402 - Math.sin(w) * 10); }
        else if (pose === 'sit') { arm(hx - 96, 428, hx - 168, 486); arm(hx + 96, 428, hx + 168, 486); }
        else { arm(hx - 94, 424, hx - 128, 486); arm(hx + 94, 424, hx + 128, 486); } // hold
    }

    // kaan
    const earDraw = (grow, col, inner) => {
        if (species === 'cat') {
            for (const s of [-1, 1]) {
                poly(buf, [[hx + s * 76, hy - ry * 0.78], [hx + s * (148 + grow), hy - ry - 64 - grow], [hx + s * 156, hy - ry * 0.3]], col);
                if (inner) poly(buf, [[hx + s * 102, hy - ry * 0.72], [hx + s * 138, hy - ry - 40], [hx + s * 140, hy - ry * 0.42]], inner);
            }
        } else if (species === 'rabbit') {
            for (const s of [-1, 1]) {
                ellipse(buf, hx + s * 82, hy - ry - 68, 38 + grow, 94 + grow, col);
                if (inner) ellipse(buf, hx + s * 82, hy - ry - 60, 19, 68, inner);
            }
        } else if (species === 'frog') {
            for (const s of [-1, 1]) circle(buf, hx + s * 92, hy - ry * 0.88, 48 + grow, col);
        } else {
            for (const s of [-1, 1]) {
                circle(buf, hx + s * 130, hy - ry * 0.8, 55 + grow, col);
                if (inner) circle(buf, hx + s * 130, hy - ry * 0.8, 29, inner);
            }
        }
    };
    earDraw(12, WHITE, null);
    earDraw(0, earCol, species === 'panda' ? [120, 120, 135] : fur.ear);

    // sar: glow-ish safed outline + fur + halki shading
    ellipse(buf, hx, hy, rx + 12, ry + 12, WHITE);
    ellipse(buf, hx, hy, rx, ry, furCol);
    ellipse(buf, hx - rx * 0.34, hy - ry * 0.42, rx * 0.52, ry * 0.4, [255, 255, 255, 70]); // chamak
    ellipse(buf, hx, hy + ry * 0.42, rx * 0.52, ry * 0.4, fur.muzzle);
    const cheekA = kind === 'love' ? 210 : 145;
    ellipse(buf, hx - rx * 0.62, hy + ry * 0.3, 36, 23, [255, 130, 160, cheekA]);
    ellipse(buf, hx + rx * 0.62, hy + ry * 0.3, 36, 23, [255, 130, 160, cheekA]);

    const eyeY = species === 'frog' ? hy - ry * 0.6 : hy - ry * 0.14;
    const eyeCol = species === 'panda' ? WHITE : DARK;
    const eyeDX = species === 'frog' ? 92 : 76;
    if (species === 'panda') {
        ellipse(buf, hx - eyeDX, eyeY, 43, 53, [70, 70, 80]);
        ellipse(buf, hx + eyeDX, eyeY, 43, 53, [70, 70, 80]);
    }
    const shades = String(headProp).includes('sunglasses');
    if (!shades && pose !== 'cover') {
        for (const s of [-1, 1]) {
            const ex = hx + s * eyeDX;
            const wink = expr === 3 && s > 0 && (kind === 'laugh' || kind === 'love' || kind === 'crown');
            if (wink) { arc(buf, ex, eyeY - 8, 28, Math.PI * 0.15, Math.PI * 0.85, 8, eyeCol); continue; }
            if (kind === 'laugh') {
                if (expr === 1) { // >_<
                    thickLine(buf, ex - s * 27, eyeY - 22, ex + s * 25, eyeY, 9, eyeCol);
                    thickLine(buf, ex + s * 25, eyeY, ex - s * 27, eyeY + 22, 9, eyeCol);
                } else if (expr === 2) {
                    ellipse(buf, ex, eyeY, 19, 26, species === 'panda' ? WHITE : DARK); if (species === 'panda') circle(buf, ex, eyeY + 3, 10, DARK); circle(buf, ex - 6, eyeY - 9, 7, species === 'panda' ? DARK : WHITE); circle(buf, ex + 6, eyeY + 8, 4, WHITE);
                } else arc(buf, ex, eyeY + 16, 31, Math.PI * 1.08, Math.PI * 1.92, 9, eyeCol); // ^^
            } else if (kind === 'cry') {
                if (expr === 1) arc(buf, ex, eyeY - 14, 29, Math.PI * 0.12, Math.PI * 0.88, 8, eyeCol); // band, neeche jhuki
                else if (expr === 2) { // aansu bhari gol aankh
                    ellipse(buf, ex, eyeY, 24, 29, WHITE); circle(buf, ex, eyeY + 5, 14, [50, 90, 160]);
                    circle(buf, ex - 5, eyeY - 4, 5, WHITE);
                    ellipse(buf, ex, eyeY + 24, 22, 9, [120, 200, 255, 220]);
                } else {
                    thickLine(buf, ex - s * 27, eyeY - 21, ex + s * 25, eyeY + 2, 9, eyeCol);
                    thickLine(buf, ex + s * 25, eyeY + 2, ex - s * 27, eyeY + 25, 9, eyeCol);
                }
            } else if (kind === 'love') {
                if (expr === 1 || expr === 3) arc(buf, ex, eyeY + 16, 29, Math.PI * 1.1, Math.PI * 1.9, 8, eyeCol); // ^^
                else if (expr === 2) { ellipse(buf, ex, eyeY, 20, 27, DARK); circle(buf, ex - 6, eyeY - 10, 8, WHITE); heart(buf, ex + 7, eyeY + 9, 9, [255, 120, 170]); }
                else { const hs = 36 * (1 + Math.sin(w * 2) * 0.17); heart(buf, ex, eyeY, hs, [255, 60, 110]); circle(buf, ex - 11, eyeY - 13, 6, [255, 255, 255, 220]); }
            } else if (kind === 'fire') {
                if (expr === 1) {
                    thickLine(buf, ex - s * 27, eyeY - 20, ex + s * 25, eyeY, 9, eyeCol);
                    thickLine(buf, ex + s * 25, eyeY, ex - s * 27, eyeY + 20, 9, eyeCol);
                } else if (expr === 2) {
                    ellipse(buf, ex, eyeY, 27, 31, WHITE); circle(buf, ex, eyeY + 3, 13, [200, 60, 20]); circle(buf, ex, eyeY + 3, 6, DARK);
                } else {
                    ellipse(buf, ex, eyeY, 30, 34, WHITE); circle(buf, ex, eyeY + 4, 15, DARK); circle(buf, ex - 5, eyeY - 3, 5, WHITE);
                    thickLine(buf, ex - s * 35, eyeY - 54, ex + s * 31, eyeY - 31, 10, eyeCol);
                }
            } else { // crown
                if (expr === 1) { ellipse(buf, ex, eyeY, 18, 24, DARK); circle(buf, ex - 6, eyeY - 8, 6, WHITE); }
                else if (expr === 2) { ellipse(buf, ex, eyeY, 18, 24, DARK); circle(buf, ex - 6, eyeY - 8, 6, WHITE); thickLine(buf, ex - 24, eyeY - 40, ex + 24, eyeY - 44, 6, eyeCol); }
                else arc(buf, ex, eyeY + 16, 30, Math.PI * 1.08, Math.PI * 1.92, 8, eyeCol);
            }
        }
    }
    if (shades) {
        for (const s of [-1, 1]) {
            const ex = hx + s * eyeDX;
            poly(buf, [[ex - 52, eyeY - 30], [ex + 52, eyeY - 30], [ex + 42, eyeY + 38], [ex - 42, eyeY + 38]], [30, 30, 40]);
            poly(buf, [[ex - 40, eyeY - 20], [ex - 8, eyeY - 20], [ex - 26, eyeY + 26], [ex - 38, eyeY + 26]], [255, 255, 255, 90]);
        }
        thickLine(buf, hx - eyeDX + 50, eyeY - 22, hx + eyeDX - 50, eyeY - 22, 11, [30, 30, 40]);
        thickLine(buf, hx - eyeDX - 50, eyeY - 24, hx - rx - 6, eyeY - 40, 9, [30, 30, 40]);
        thickLine(buf, hx + eyeDX + 50, eyeY - 24, hx + rx + 6, eyeY - 40, 9, [30, 30, 40]);
    }

    // naak + moonchhein
    if (species === 'frog') { circle(buf, hx - 16, hy + ry * 0.18, 5, DARK); circle(buf, hx + 16, hy + ry * 0.18, 5, DARK); }
    else ellipse(buf, hx, hy + ry * 0.3, 17, 12, species === 'cat' || species === 'rabbit' ? PINK : DARK);
    if (species === 'cat') {
        for (const s of [-1, 1]) for (let i = 0; i < 3; i++)
            thickLine(buf, hx + s * 92, hy + ry * 0.34 + i * 13, hx + s * 172, hy + ry * 0.25 + i * 18, 3, [120, 100, 90, 200]);
    }

    // munh
    const my = hy + ry * 0.52;
    if (kind === 'laugh') {
        if (expr === 2) { // daanton wali bari grin
            halfEllipse(buf, hx, my - 14, 80, 62, [120, 40, 40], false);
            halfEllipse(buf, hx, my - 10, 72, 54, WHITE, false);
            for (let i = -2; i <= 2; i++) thickLine(buf, hx + i * 29, my - 4, hx + i * 29, my + 34 - Math.abs(i) * 7, 4, [200, 200, 200]);
        } else {
            const open = 0.85 + Math.abs(Math.sin(w)) * 0.35;
            halfEllipse(buf, hx, my - 8, 78, 84 * open, [120, 40, 40], false);
            halfEllipse(buf, hx, my + 38 * open, 46, 32 * open, [255, 120, 150], false);
            poly(buf, [[hx - 74, my - 10], [hx + 74, my - 10], [hx + 65, my + 13], [hx - 65, my + 13]], WHITE);
            if (expr === 1) ellipse(buf, hx + 30, my + 62 * open, 26, 17, [255, 110, 150]); // zubaan bahir
        }
    } else if (kind === 'cry') {
        if (expr === 2) { ellipse(buf, hx, my + 14, 26, 30, [120, 40, 40]); ellipse(buf, hx, my + 30, 15, 11, [255, 120, 150]); }
        else {
            const wob = Math.sin(w * 4) * 5;
            ellipse(buf, hx, my + 16 + wob, 44, 38, [120, 40, 40]);
            ellipse(buf, hx, my + 36 + wob, 26, 16, [255, 120, 150]);
            arc(buf, hx, my - 28, 54, Math.PI * 1.15, Math.PI * 1.85, 7, DARK);
        }
    } else if (kind === 'love') {
        if (expr === 3) { circle(buf, hx + 16, my + 8, 17, [255, 90, 140]); circle(buf, hx + 16, my + 8, 8, [200, 50, 95]); } // kiss munh
        else if (expr === 0) heart(buf, hx, my + 10, 28 * (1 + Math.sin(w * 2) * 0.16), [255, 90, 140]);
        else { arc(buf, hx, my - 14, 46, Math.PI * 0.12, Math.PI * 0.88, 8, DARK); halfEllipse(buf, hx, my + 18, 24, 15, [255, 120, 150], false); }
    } else if (kind === 'fire') {
        if (expr === 2) { ellipse(buf, hx, my + 12, 52, 46, [120, 30, 20]); halfEllipse(buf, hx, my + 34, 34, 22, [255, 140, 60], false); }
        else {
            halfEllipse(buf, hx, my - 16, 76, 56, DARK, false);
            halfEllipse(buf, hx, my - 12, 68, 48, WHITE, false);
            for (let i = -2; i <= 2; i++) thickLine(buf, hx + i * 27, my - 8, hx + i * 27, my + 28 - Math.abs(i) * 6, 4, DARK);
            thickLine(buf, hx - 68, my + 7, hx + 68, my + 7, 4, DARK);
        }
    } else {
        if (expr === 2) arc(buf, hx + 10, my - 12, 40, Math.PI * 0.15, Math.PI * 0.8, 8, DARK); // smirk
        else { arc(buf, hx, my - 18, 50, Math.PI * 0.1, Math.PI * 0.9, 8, DARK); halfEllipse(buf, hx, my + 24, 23, 15, [255, 120, 150], false); }
    }

    // sar par accessory / crown
    const accX = hx + rx * 0.58, accY = hy - ry * 0.84;
    if (String(headProp).includes('crown')) { const cyy = hy - ry - 34 + Math.sin(w) * 6; crownShape(buf, hx, cyy, 126, 110, [185, 125, 0], [185, 125, 0]); crownShape(buf, hx, cyy, 116, 102, [255, 201, 40], [255, 70, 90]); }
    else if (headProp === 'bow') {
        poly(buf, [[accX, accY], [accX - 50, accY - 33], [accX - 50, accY + 33]], spec.pack.accent);
        poly(buf, [[accX, accY], [accX + 50, accY - 33], [accX + 50, accY + 33]], spec.pack.accent);
        circle(buf, accX, accY, 16, WHITE); circle(buf, accX, accY, 12, spec.pack.accent);
    } else if (headProp === 'cap' && species === 'frog') {
        for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2 + w * 0.3; circle(buf, accX + Math.cos(a) * 26, accY + Math.sin(a) * 26, 20, [255, 170, 205]); }
        circle(buf, accX, accY, 16, [255, 220, 80]);
    } else if (headProp === 'cap') {
        halfEllipse(buf, hx, hy - ry * 0.88, 110, 66, [70, 160, 255], true);
        ellipse(buf, hx + 94, hy - ry * 0.88, 66, 18, [50, 130, 230]);
        circle(buf, hx, hy - ry * 0.88 - 64, 14, WHITE);
    } else if (headProp === 'flower') {
        for (let i = 0; i < 5; i++) {
            const a = (i / 5) * Math.PI * 2 + w * 0.3;
            circle(buf, accX + Math.cos(a) * 26, accY + Math.sin(a) * 26, 20, [255, 170, 205]);
        }
        circle(buf, accX, accY, 16, [255, 220, 80]);
    } else if (headProp === 'party') {
        poly(buf, [[hx - 52, hy - ry - 6], [hx + 52, hy - ry - 6], [hx + 8, hy - ry - 128]], spec.pack.accent);
        poly(buf, [[hx - 34, hy - ry - 44], [hx + 38, hy - ry - 44], [hx + 28, hy - ry - 74], [hx - 20, hy - ry - 74]], [255, 255, 255, 200]);
        circle(buf, hx + 8, hy - ry - 132, 19, [255, 220, 80]);
    }
    return buf;
}
function headPropFor(spec) {
    if (spec.scene === 'cool-shades' || spec.scene === 'king-shades') return spec.pack.kind === 'crown' ? 'crown+sunglasses' : 'sunglasses';
    if (spec.pack.kind === 'crown') {
        if (spec.prop === 'giant-crown' || spec.prop === 'crown-fall') return spec.accessory;
        return 'crown';
    }
    if (spec.scene === 'confetti-burst' || spec.scene === 'jumping') return 'party';
    return spec.accessory;
}

// ---------------- background (VIP glow, poora canvas) ----------------
function drawBg(buf, spec, t) {
    const w = Math.PI * 2 * t;
    const acc = spec.pack.accent;
    // radial glow: bare halke dairay, kinaron tak
    for (let i = 4; i >= 1; i--) ellipse(buf, 256, 262, i * 60, i * 56, [acc[0], acc[1], acc[2], 8]);
    const bg = spec.bg;
    if (bg === 'rays') {
        for (let i = 0; i < 12; i++) {
            const a = w * 0.5 + (i / 12) * Math.PI * 2, a2 = a + 0.16;
            poly(buf, [[256, 262], [256 + Math.cos(a) * 430, 262 + Math.sin(a) * 430],
                       [256 + Math.cos(a2) * 430, 262 + Math.sin(a2) * 430]], [acc[0], acc[1], acc[2], 30]);
        }
    } else if (bg === 'circles') {
        for (let i = 0; i < 4; i++) {
            const r = 92 + i * 62 + Math.sin(w + i) * 9;
            arc(buf, 256, 262, r, 0, Math.PI * 2, 7, [acc[0], acc[1], acc[2], 62 - i * 12]);
        }
    } else if (bg === 'stripes') {
        const off = (t * 90) % 90;
        for (let i = -6; i < 12; i++) {
            const x = i * 90 + off;
            poly(buf, [[x, 512], [x + 42, 512], [x + 42 + 300, 0], [x + 300, 0]], [acc[0], acc[1], acc[2], 22]);
        }
    } else if (bg === 'dots') {
        for (let gy = 0; gy < 7; gy++) for (let gx = 0; gx < 7; gx++) {
            const px = 36 + gx * 74, py = 36 + gy * 74;
            const r = 7 + Math.abs(Math.sin(w + gx * 1.3 + gy * 2.1)) * 8;
            circle(buf, px, py, r, [acc[0], acc[1], acc[2], 48]);
        }
    } else if (bg === 'burst') {
        const pts = [];
        const rot = w * 0.25, pulse = 1 + Math.sin(w * 2) * 0.05;
        for (let i = 0; i < 32; i++) {
            const rr = (i % 2 ? 235 : 375) * pulse, a = rot + (i / 32) * Math.PI * 2;
            pts.push([256 + Math.cos(a) * rr, 262 + Math.sin(a) * rr]);
        }
        poly(buf, pts, [acc[0], acc[1], acc[2], 38]);
        const pts2 = pts.map(p => [256 + (p[0] - 256) * 0.72, 262 + (p[1] - 262) * 0.72]);
        poly(buf, pts2, [255, 255, 255, 28]);
    }
    // zameen ki parchhai
    ellipse(buf, 256, 494, 165, 19, [0, 0, 0, 26]);
}

// ---------------- props (back = character ke peeche, front = saamne) ----------------
const CONFETTI_COLS = [[255, 90, 140], [80, 200, 255], [120, 255, 150], [255, 201, 40], [190, 130, 255], [255, 130, 60]];
function confettiRain(buf, spec, t, count) {
    const rand = rng(spec.seed + 77);
    for (let i = 0; i < count; i++) {
        const ox = rand(), oy = rand(), sp = 0.7 + rand() * 0.7, rot = rand() * 6.28, ci = Math.floor(rand() * 6);
        const fall = (t * sp + oy) % 1;
        const px = ox * 540 - 14 + Math.sin(t * 6.28 * 2 + rot) * 22;
        const py = fall * 560 - 24;
        const a = rot + t * 12, s = 11 + (i % 3) * 4;
        const c = CONFETTI_COLS[ci];
        poly(buf, [[px - s, py - s * 0.45], [px + s, py - s * 0.45], [px + s, py + s * 0.45], [px - s, py + s * 0.45]]
            .map(p => { const dx = p[0] - px, dy = p[1] - py; return [px + dx * Math.cos(a) - dy * Math.sin(a), py + dx * Math.sin(a) + dy * Math.cos(a)]; }),
            [c[0], c[1], c[2], 235]);
    }
}
function rainLines(buf, spec, t, count, alpha) {
    const rand = rng(spec.seed + 31);
    for (let i = 0; i < count; i++) {
        const ox = rand(), oy = rand();
        const fall = (t * 1.9 + oy) % 1;
        const px = ox * 560 - 24, py = fall * 580 - 40;
        thickLine(buf, px, py, px - 11, py + 46, 4.5, [110, 190, 255, alpha]);
    }
}
function drawProp(buf, spec, t, phase) {
    const w = Math.PI * 2 * t;
    const prop = spec.prop, acc = spec.pack.accent;
    const cy = spec.cy;
    if (phase === 'back') {
        if (prop === 'flame-wall' || prop === 'giant-flame') {
            const base = prop === 'giant-flame' ? 512 : 512;
            for (let i = 0; i < 10; i++) {
                const fx = 26 + i * 52, fh = (prop === 'giant-flame' ? 330 : 215) + Math.sin(w * 3 + i * 1.7) * 55 + (i % 3) * 34;
                flame(buf, fx, base, fh + 110, 50, [255, 90, 10, 235], Math.sin(w * 2 + i) * 20);
                flame(buf, fx, base, fh, 34, [255, 160, 20, 242], Math.sin(w * 2 + i) * 15);
                flame(buf, fx, base, fh * 0.55, 19, [255, 220, 80], Math.sin(w * 2 + i) * 9);
            }
        } else if (prop === 'fire-ring') {
            for (let i = 0; i < 16; i++) {
                const a = w * 0.7 + (i / 16) * Math.PI * 2;
                const px = 256 + Math.cos(a) * 218, py = 262 + Math.sin(a) * 218;
                const fh = 74 + Math.sin(w * 4 + i * 2.3) * 22;
                flame(buf, px, py + 34, fh, 27, [255, 110, 15, 238], Math.cos(a) * 18);
                flame(buf, px, py + 34, fh * 0.58, 15, [255, 215, 80], Math.cos(a) * 10);
            }
        } else if (prop === 'giant-heart') {
            const s = 205 * (1 + Math.sin(w * 2) * 0.07);
            heart(buf, 256, 248, s * 1.1, [255, 255, 255, 200]);
            heart(buf, 256, 248, s, [255, 77, 120, 225]);
            heart(buf, 196, 168, 52, [255, 255, 255, 90]);
        } else if (prop === 'throne') {
            poly(buf, [[86, 512], [86, 150], [150, 84], [256, 132], [362, 84], [426, 150], [426, 512]], [150, 40, 70]);
            poly(buf, [[112, 512], [112, 172], [166, 118], [256, 158], [346, 118], [400, 172], [400, 512]], [190, 55, 90]);
            crownShape(buf, 256, 96, 56, 50, [255, 201, 40], [255, 70, 90]);
            for (const gx of [128, 384]) for (let i = 0; i < 4; i++) circle(buf, gx, 210 + i * 76, 13, [255, 201, 40]);
        } else if (prop === 'cape') {
            const sway = Math.sin(w) * 30;
            poly(buf, [[170, 330], [342, 330], [452 + sway, 512], [60 - sway, 512]], [200, 40, 60]);
            poly(buf, [[196, 340], [316, 340], [400 + sway, 512], [112 - sway, 512]], [230, 65, 85]);
        } else if (prop === 'volcano') {
            poly(buf, [[-20, 512], [150, 330], [362, 330], [532, 512]], [120, 85, 80]);
            poly(buf, [[150, 330], [362, 330], [400, 392], [112, 392]], [255, 110, 25]);
            for (let i = 0; i < 5; i++) {
                const lx = 150 + i * 54, len = 70 + Math.sin(w * 2 + i * 1.9) * 30 + i * 12;
                thickLine(buf, lx, 352, lx + Math.sin(i * 7) * 26, 352 + len, 13, [255, 140, 30, 235]);
            }
        } else if (prop === 'rain-cloud' || prop === 'umbrella' || prop === 'rain') {
            if (prop === 'rain-cloud') {
                const cx = 256 + Math.sin(w) * 22;
                for (const [ox, oy, r] of [[-110, 16, 58], [-40, -16, 74], [42, -20, 80], [116, 14, 56], [0, 22, 72]]) {
                    circle(buf, cx + ox, 92 + oy, r + 9, WHITE);
                }
                for (const [ox, oy, r] of [[-110, 16, 58], [-40, -16, 74], [42, -20, 80], [116, 14, 56], [0, 22, 72]])
                    circle(buf, cx + ox, 92 + oy, r, [150, 175, 205]);
                ellipse(buf, cx, 126, 168, 34, [150, 175, 205]);
                // gussa/bhadda munh badal par
                thickLine(buf, cx - 52, 84, cx - 18, 100, 8, DARK);
                thickLine(buf, cx + 52, 84, cx + 18, 100, 8, DARK);
                arc(buf, cx, 138, 30, Math.PI * 1.15, Math.PI * 1.85, 7, DARK);
            }
            rainLines(buf, spec, t, prop === 'rain' ? 34 : 30, 205);
        } else if (prop === 'meteor') {
            for (let i = 0; i < 3; i++) {
                const p = (t * 1.2 + i / 3) % 1;
                const px = 560 - p * 620, py = -40 + p * 420 + i * 60;
                for (let k = 0; k < 6; k++)
                    circle(buf, px + k * 30, py - k * 21, 30 - k * 4, [255, 140 - k * 12, 30, 220 - k * 30]);
                circle(buf, px, py, 34, [255, 210, 90]);
            }
        } else if (prop === 'rocket-trail') {
            const flick = Math.sin(w * 6) * 16;
            flame(buf, 256, 512, 190 + flick, 86, [255, 100, 15, 240], Math.sin(w * 3) * 14);
            flame(buf, 256, 512, 128 + flick, 54, [255, 180, 40, 245], Math.sin(w * 3) * 10);
            flame(buf, 256, 512, 74, 30, [255, 235, 140], 0);
            for (let i = 0; i < 14; i++) {
                const p = (t * 1.6 + i / 14) % 1;
                circle(buf, 60 + (i * 67) % 400, p * 540 - 14, 4 + (i % 3) * 2, [255, 255, 255, 200]);
            }
        } else if (prop === 'carpet') {
            poly(buf, [[168, 392], [344, 392], [512, 512], [0, 512]], [185, 30, 50]);
            poly(buf, [[196, 400], [316, 400], [448, 512], [64, 512]], [215, 50, 70]);
            for (const s of [-1, 1]) { thickLine(buf, 256 + s * 150, 398, 256 + s * 252, 512, 7, [255, 201, 40]); }
        } else if (prop === 'cupid') {
            heart(buf, 256, 108, 74 * (1 + Math.sin(w * 2) * 0.08), [255, 77, 120]);
            thickLine(buf, 118, 168, 392, 48, 8, [170, 120, 70]);
            poly(buf, [[392, 48], [356, 44], [374, 74]], [255, 201, 40]);
            poly(buf, [[118, 168], [152, 176], [140, 142]], [255, 170, 205]);
            poly(buf, [[132, 156], [166, 148], [148, 122]], [255, 200, 225]);
        }
        return;
    }
    // ---- front props ----
    if (prop === 'confetti') confettiRain(buf, spec, t, 42);
    else if (prop === 'stars' || prop === 'sparkles' || prop === 'orbit-stars') {
        const rand = rng(spec.seed + 55);
        for (let i = 0; i < 16; i++) {
            const a = rand() * 6.28, rr = 196 + rand() * 70, oo = rand();
            const ang = prop === 'orbit-stars' ? a + w : a;
            const px = 256 + Math.cos(ang) * rr, py = 262 + Math.sin(ang) * rr;
            const s = (15 + oo * 20) * Math.abs(Math.sin(w * 1.6 + oo * 9));
            if (s < 4) continue;
            if (prop === 'sparkles') sparkle(buf, px, py, s * 1.3, [255, 225, 90]);
            else { star(buf, px, py, s * 1.28, WHITE, oo * 3 + w * 0.4); star(buf, px, py, s, [255, 201, 40], oo * 3 + w * 0.4); }
        }
    } else if (prop === 'hearts') {
        const rand = rng(spec.seed + 91);
        for (let i = 0; i < 15; i++) {
            const ox = rand(), oy = rand(), ss = 0.65 + rand() * 0.8;
            const rise = (t * 0.85 + oy) % 1;
            const px = ox * 540 - 14 + Math.sin(w * 2 + oy * 20) * 16;
            const py = 540 - rise * 580;
            const s = (17 + ss * 20) * (1 + Math.sin(w * 2 + oy * 9) * 0.15);
            const alpha = Math.round(245 * Math.min(1, Math.sin(rise * Math.PI) * 1.7));
            heart(buf, px, py, s * 1.24, [255, 255, 255, alpha]);
            heart(buf, px, py, s, [255, 77, 120, alpha]);
        }
    } else if (prop === 'embers') {
        const rand = rng(spec.seed + 63);
        for (let i = 0; i < 30; i++) {
            const ox = rand(), oy = rand();
            const rise = (t * 1.35 + oy) % 1;
            const px = ox * 540 - 14 + Math.sin(w * 3 + oy * 24) * 18;
            const py = 540 - rise * 580;
            circle(buf, px, py, 4 + (i % 4) * 2.4, [255, 170, 55, Math.round(255 * (1 - rise * 0.75))]);
        }
    } else if (prop === 'bubble' || prop === 'big-bubble') {
        const big = prop === 'big-bubble';
        const bx = big ? 368 : 404, by = big ? 150 : 128, brx = big ? 138 : 96, bry = big ? 112 : 80;
        const bob = Math.sin(w) * 9;
        ellipse(buf, bx, by + bob, brx + 8, bry + 8, DARK);
        ellipse(buf, bx, by + bob, brx, bry, WHITE);
        poly(buf, [[bx - brx * 0.55, by + bry * 0.72 + bob], [bx - brx * 1.02, by + bry * 1.34 + bob], [bx - brx * 0.1, by + bry * 0.86 + bob]], DARK);
        poly(buf, [[bx - brx * 0.5, by + bry * 0.68 + bob], [bx - brx * 0.9, by + bry * 1.2 + bob], [bx - brx * 0.12, by + bry * 0.8 + bob]], WHITE);
        // bubble ke andar nishan (text nahi): theme shape
        const kind = spec.pack.kind, s = (big ? 46 : 34) * (1 + Math.sin(w * 2) * 0.14);
        if (kind === 'laugh') { star(buf, bx, by + bob, s, [255, 170, 0], w * 0.3); }
        else if (kind === 'love') heart(buf, bx, by + bob, s * 0.85, [255, 77, 120]);
        else if (kind === 'cry') teardrop(buf, bx, by + bob, s * 0.8, [70, 165, 255]);
        else if (kind === 'fire') flame(buf, bx, by + s + bob, s * 2, s * 0.62, [255, 120, 20], Math.sin(w * 3) * 8);
        else crownShape(buf, bx, by + bob, s * 0.95, s * 0.85, [255, 201, 40], [255, 70, 90]);
    } else if (prop === 'fountain') {
        // aankhon se fawwara: dono taraf arcs poore frame tak
        for (const s of [-1, 1]) {
            for (let i = 0; i < 9; i++) {
                const p = (t * 1.5 + i / 9) % 1;
                const px = 256 + s * (66 + p * 300);
                const py = cy - 66 - Math.sin(p * Math.PI) * 190 + p * p * 330;
                const sz = 15 + p * 30;
                teardrop(buf, px, py, sz * 1.24, [255, 255, 255, Math.round(255 * (1 - p * 0.4))]);
                teardrop(buf, px, py, sz, [80, 180, 255, Math.round(255 * (1 - p * 0.3))]);
            }
        }
    } else if (prop === 'waterfall') {
        for (const s of [-1, 1]) {
            const x0 = s < 0 ? -6 : 512 - 104;
            poly(buf, [[x0, 60], [x0 + 110, 60], [x0 + 96, 512], [x0 + 8, 512]], [90, 175, 255, 215]);
            for (let i = 0; i < 7; i++) {
                const lx = x0 + 16 + i * 14;
                const off = (t * 260 + i * 47) % 130;
                for (let y = -60 + off; y < 512; y += 130) thickLine(buf, lx, y, lx - 4, y + 62, 5, [215, 242, 255, 230]);
            }
            ellipse(buf, x0 + 52, 500, 92, 24, [170, 220, 255, 235]);
        }
        ellipse(buf, 256, 506, 270, 26, [110, 195, 255, 225]);
    } else if (prop === 'puddle' || prop === 'river' || prop === 'flood') {
        const top = prop === 'flood' ? 372 : prop === 'river' ? 428 : 462;
        // poori width paani, kinaron se bahir
        poly(buf, [[-10, 522], [-10, top + 16], [522, top + 16], [522, 522]], [80, 170, 255, 232]);
        for (let i = 0; i < 9; i++) {
            const wx = -20 + i * 66 + Math.sin(w * 2 + i * 1.6) * 14;
            ellipse(buf, wx, top + 14, 46, 17, [140, 210, 255, 235]);
        }
        ellipse(buf, 256, top + 40, 200, 20, [190, 232, 255, 200]);
        // splash boondein upar uchhalti
        for (let i = 0; i < 14; i++) {
            const p = (t * 1.7 + i / 14) % 1;
            const px = 26 + ((i * 83) % 470);
            const py = top + 8 - Math.sin(p * Math.PI) * (66 + (i % 3) * 30);
            teardrop(buf, px, py, 11 + (i % 3) * 5, [150, 218, 255, Math.round(245 * (1 - p * 0.5))]);
        }
        if (prop === 'river') { // lakri ka raft
            for (let i = 0; i < 4; i++) ellipse(buf, 150 + i * 72, 452 + Math.sin(w * 2 + i) * 5, 44, 17, [150, 105, 65]);
        }
    } else if (prop === 'tissue') {
        const shake = Math.sin(w * 6) * 9;
        poly(buf, [[330 + shake, 330], [472 + shake, 286], [512 + shake, 420], [392 + shake, 486], [318 + shake, 428]], WHITE);
        poly(buf, [[352 + shake, 346], [456 + shake, 312], [486 + shake, 408], [396 + shake, 456], [342 + shake, 418]], [235, 246, 255]);
        circle(buf, 348 + shake, 412, 34, WHITE); // paw tissue pakre
        teardrop(buf, 428 + shake, 372, 26, [120, 200, 255, 220]);
    } else if (prop === 'umbrella') {
        const tilt = Math.sin(w) * 14;
        thickLine(buf, 256 + tilt, 196, 316 + tilt, 430, 8, [120, 85, 60]);
        halfEllipse(buf, 256 + tilt, 208, 262, 138, [255, 90, 140], true);
        halfEllipse(buf, 256 + tilt, 208, 176, 104, [255, 150, 190], true);
        halfEllipse(buf, 256 + tilt, 208, 90, 70, [255, 90, 140], true);
        for (let i = -3; i <= 3; i++) circle(buf, 256 + tilt + i * 74, 208 - Math.abs(i) * -2, 17, [255, 90, 140]);
        thickLine(buf, 256 + tilt, 208, 256 + tilt, 52, 8, [120, 85, 60]);
        circle(buf, 256 + tilt, 46, 13, [255, 201, 40]);
        rainLines(buf, spec, t, 22, 190);
    } else if (prop === 'giant-tear') {
        const bob = Math.sin(w * 2) * 12, s = 118 * (1 + Math.sin(w * 2) * 0.05);
        teardrop(buf, 392, 300 + bob, s * 1.12, WHITE);
        teardrop(buf, 392, 300 + bob, s, [70, 165, 255]);
        ellipse(buf, 356, 336 + bob, 20, 30, [255, 255, 255, 170]);
        // aansu ke andar chhota dil-ish chamak nahi, sirf boondein girti
        for (let i = 0; i < 3; i++) {
            const p = (t * 1.3 + i / 3) % 1;
            teardrop(buf, 392 + (i - 1) * 44, 420 + p * 90, 15 + p * 9, [120, 200, 255, Math.round(240 * (1 - p))]);
        }
    } else if (prop === 'tears-radial') {
        // diagonal streams poora frame cross karte hue
        for (let i = 0; i < 12; i++) {
            const p = (t * 1.6 + i / 12) % 1;
            const s = i % 2 ? 1 : -1;
            const px = 256 + s * p * 330;
            const py = 210 + p * 320 - Math.sin(p * Math.PI) * 90;
            teardrop(buf, px, py, 17 + p * 30, [80, 180, 255, Math.round(250 * (1 - p * 0.45))]);
        }
    } else if (prop === 'gift') {
        const bob = Math.abs(Math.sin(w)) * -14;
        poly(buf, [[166, 404 + bob], [346, 404 + bob], [346, 522], [166, 522]], [255, 90, 140]);
        poly(buf, [[146, 372 + bob], [366, 372 + bob], [366, 412 + bob], [146, 412 + bob]], [230, 60, 115]);
        poly(buf, [[238, 372 + bob], [274, 372 + bob], [274, 522], [238, 522]], [255, 220, 80]);
        ellipse(buf, 216, 356 + bob, 36, 20, [255, 220, 80]);
        ellipse(buf, 296, 356 + bob, 36, 20, [255, 220, 80]);
        heart(buf, 256, 462 + bob, 34, [255, 255, 255, 235]);
    } else if (prop === 'balloon' || prop === 'balloons') {
        const n = prop === 'balloons' ? 3 : 1;
        for (let i = 0; i < n; i++) {
            const bx = n === 1 ? 404 : 118 + i * 138;
            const by = (n === 1 ? 138 : 118 + (i % 2) * 52) + Math.sin(w + i * 2) * 13;
            const s = n === 1 ? 96 : 72;
            thickLine(buf, bx, by + s * 0.9, bx + (352 - bx) * 0.45, 400, 4, [160, 120, 140]); thickLine(buf, bx + (352 - bx) * 0.45, 400, 352, 462, 4, [160, 120, 140]);
            heart(buf, bx, by, s * 1.1, WHITE);
            heart(buf, bx, by, s, [255, 77, 120]);
            ellipse(buf, bx - s * 0.34, by - s * 0.34, s * 0.2, s * 0.3, [255, 255, 255, 150]);
        }
    } else if (prop === 'rose') {
        thickLine(buf, 352, 512, 392, 372, 11, [70, 170, 90]);
        ellipse(buf, 338, 452, 40, 18, [90, 200, 110]);
        ellipse(buf, 408, 428, 38, 17, [90, 200, 110]);
        const bob = Math.sin(w * 2) * 7;
        for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2 + w * 0.2;
            circle(buf, 398 + Math.cos(a) * 40, 322 + bob + Math.sin(a) * 40, 36, [235, 60, 95]);
        }
        circle(buf, 398, 322 + bob, 40, [255, 90, 130]);
        arc(buf, 398, 322 + bob, 22, w, w + Math.PI * 1.5, 7, [200, 40, 80]);
        arc(buf, 398, 322 + bob, 11, w + 2, w + 2 + Math.PI * 1.5, 6, [200, 40, 80]);
    } else if (prop === 'ring') {
        const bob = Math.sin(w * 2) * 8;
        poly(buf, [[176, 442 + bob], [336, 442 + bob], [356, 522], [156, 522]], [150, 40, 80]);
        poly(buf, [[176, 442 + bob], [150, 356 + bob], [362, 356 + bob], [336, 442 + bob]], [190, 55, 100]);
        ellipse(buf, 256, 448 + bob, 72, 20, [255, 170, 200]);
        arc(buf, 256, 392 + bob, 44, 0, Math.PI * 2, 13, [255, 201, 40]);
        const ds = 42 * (1 + Math.abs(Math.sin(w * 2)) * 0.25);
        poly(buf, [[256, 306 + bob - ds], [256 + ds * 0.8, 322 + bob], [256, 344 + bob], [256 - ds * 0.8, 322 + bob]], [170, 235, 255]);
        sparkle(buf, 312, 300 + bob, 30 * Math.abs(Math.sin(w * 2)), [255, 240, 170]);
        sparkle(buf, 198, 330 + bob, 22 * Math.abs(Math.cos(w * 2)), [255, 240, 170]);
    } else if (prop === 'kiss-stream') {
        for (let i = 0; i < 7; i++) {
            const p = (t * 1.15 + i / 7) % 1;
            const px = 330 + p * 230, py = 330 - p * 260 + Math.sin(p * 9) * 22;
            const s = 16 + p * 40;
            heart(buf, px, py, s * 1.22, [255, 255, 255, Math.round(255 * (1 - p * 0.55))]);
            heart(buf, px, py, s, [255, 77, 120, Math.round(255 * (1 - p * 0.45))]);
        }
    } else if (prop === 'fire-breath') {
        const len = 0.82 + Math.abs(Math.sin(w * 2)) * 0.3;
        // munh se aag ka cone daayein kinare se bahir
        poly(buf, [[330, 336], [540, 252 - 40 * len], [540, 452 + 40 * len], [330, 392]], [255, 100, 15, 238]);
        poly(buf, [[330, 348], [540, 300 - 26 * len], [540, 420 + 26 * len], [330, 384]], [255, 170, 35, 242]);
        poly(buf, [[330, 358], [520, 336], [520, 396], [330, 376]], [255, 230, 130]);
        for (let i = 0; i < 8; i++) {
            const p = (t * 2 + i / 8) % 1;
            circle(buf, 360 + p * 190, 366 + Math.sin(i * 5 + w * 3) * (20 + p * 66), 7 + p * 8, [255, 190, 70, Math.round(245 * (1 - p))]);
        }
    } else if (prop === 'campfire') {
        for (const s of [-1, 1]) thickLine(buf, 256 - s * 108, 500, 256 + s * 108, 452, 24, [130, 88, 55]);
        const fh = 168 + Math.sin(w * 4) * 26;
        flame(buf, 256, 496, fh + 60, 92, [255, 100, 15, 242], Math.sin(w * 3) * 16);
        flame(buf, 256, 496, fh, 62, [255, 170, 35, 245], Math.sin(w * 3) * 11);
        flame(buf, 256, 496, fh * 0.58, 34, [255, 230, 130], Math.sin(w * 3) * 7);
        for (const s of [-1, 1]) circle(buf, 256 + s * 150, 498, 30, [150, 150, 160]);
    } else if (prop === 'flame-crown') {
        for (let i = 0; i < 7; i++) {
            const fx = 96 + i * 54;
            const fh = 104 + Math.sin(w * 4 + i * 1.8) * 34 + (i === 3 ? 44 : 0);
            flame(buf, fx, 176, fh, 34, [255, 110, 15, 240], Math.sin(w * 3 + i) * 13);
            flame(buf, fx, 176, fh * 0.6, 19, [255, 220, 90], Math.sin(w * 3 + i) * 8);
        }
    } else if (prop === 'sword-shield') {
        // talwaar daayein, dhaal baayein — dono kinaron tak
        const bob = Math.sin(w * 2) * 10;
        poly(buf, [[428, 120 + bob], [462, 88 + bob], [452, 330 + bob], [416, 330 + bob]], [215, 228, 240]);
        poly(buf, [[428, 120 + bob], [440, 104 + bob], [436, 330 + bob], [416, 330 + bob]], [245, 250, 255]);
        poly(buf, [[392, 330 + bob], [476, 330 + bob], [476, 356 + bob], [392, 356 + bob]], [255, 201, 40]);
        thickLine(buf, 434, 356 + bob, 434, 412 + bob, 15, [130, 88, 55]);
        circle(buf, 434, 428 + bob, 19, [255, 70, 90]);
        poly(buf, [[18, 300], [142, 268], [142, 420], [80, 500], [18, 420]], [90, 140, 230]);
        poly(buf, [[38, 316], [122, 292], [122, 408], [80, 466], [38, 408]], [130, 180, 250]);
        crownShape(buf, 80, 372, 36, 34, [255, 201, 40], [255, 70, 90]);
    } else if (prop === 'trophy') {
        const bob = Math.sin(w * 2) * 9;
        halfEllipse(buf, 256, 392 + bob, 104, 108, [255, 201, 40], false);
        poly(buf, [[152, 384 + bob], [360, 384 + bob], [360, 404 + bob], [152, 404 + bob]], [240, 175, 25]);
        for (const s of [-1, 1]) arc(buf, 256 + s * 118, 428 + bob, 42, s < 0 ? Math.PI * 0.5 : Math.PI * 1.5, s < 0 ? Math.PI * 1.5 : Math.PI * 2.5, 14, [240, 175, 25]);
        poly(buf, [[236, 492 + bob], [276, 492 + bob], [276, 522], [236, 522]], [240, 175, 25]);
        star(buf, 256, 438 + bob, 44 * (1 + Math.sin(w * 2) * 0.12), [255, 240, 170], w * 0.2);
        sparkle(buf, 150, 380 + bob, 28 * Math.abs(Math.sin(w * 2)), [255, 240, 170]);
        sparkle(buf, 364, 396 + bob, 24 * Math.abs(Math.cos(w * 2)), [255, 240, 170]);
    } else if (prop === 'medal') {
        poly(buf, [[202, 386], [240, 386], [262, 448], [226, 448]], [230, 60, 80]);
        poly(buf, [[310, 386], [272, 386], [250, 448], [286, 448]], [70, 120, 230]);
        const bob = Math.sin(w * 2) * 6;
        circle(buf, 256, 470 + bob, 56, [240, 175, 25]);
        circle(buf, 256, 470 + bob, 46, [255, 215, 80]);
        star(buf, 256, 470 + bob, 32, [255, 250, 220], w * 0.15);
    } else if (prop === 'diamond') {
        const bob = Math.sin(w * 2) * 12, s = 92;
        const cx = 398, cyy = 268 + bob;
        poly(buf, [[cx - s, cyy - 30], [cx - s * 0.45, cyy - 84], [cx + s * 0.45, cyy - 84], [cx + s, cyy - 30], [cx, cyy + 118]], [150, 225, 255]);
        poly(buf, [[cx - s, cyy - 30], [cx + s, cyy - 30], [cx, cyy + 118]], [110, 200, 250]);
        poly(buf, [[cx - s * 0.45, cyy - 84], [cx + s * 0.45, cyy - 84], [cx + s, cyy - 30], [cx - s, cyy - 30]], [215, 245, 255]);
        thickLine(buf, cx - s, cyy - 30, cx + s, cyy - 30, 5, WHITE);
        thickLine(buf, cx, cyy - 84, cx, cyy + 118, 4, [255, 255, 255, 200]);
        sparkle(buf, cx - 70, cyy - 96, 34 * Math.abs(Math.sin(w * 2)), [255, 255, 255]);
        sparkle(buf, cx + 84, cyy + 30, 26 * Math.abs(Math.cos(w * 2)), [255, 240, 190]);
    } else if (prop === 'giant-crown') {
        const bob = Math.sin(w) * 13;
        crownShape(buf, 256, 138 + bob, 208, 180, [185, 125, 0], [185, 125, 0]); crownShape(buf, 256, 138 + bob, 196, 168, [255, 201, 40], [255, 70, 90]);
        sparkle(buf, 84, 96 + bob, 30 * Math.abs(Math.sin(w * 2)), [255, 240, 170]);
        sparkle(buf, 432, 120 + bob, 26 * Math.abs(Math.cos(w * 2)), [255, 240, 170]);
    } else if (prop === 'crown-fall') {
        // taaj upar se gir kar sar par, phir loop (smooth: cos)
        const drop = (0.5 - 0.5 * Math.cos(w)) ; // 0..1..0
        const cyy = 66 + drop * 108;
        const squashC = drop > 0.92 ? 0.86 : 1;
        crownShape(buf, 256, cyy, 128, 110 * squashC, [185, 125, 0], [185, 125, 0]); crownShape(buf, 256, cyy, 118, 102 * squashC, [255, 201, 40], [255, 70, 90]);
        if (drop > 0.85) for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            sparkle(buf, 256 + Math.cos(a) * 150, cyy + 40 + Math.sin(a) * 44, 17, [255, 225, 90]);
        }
    }
    void acc;
}

// -------- foreground: bare particles character se AAGE, kinaron se bahir --------
// (asal full-screen chat effect paid packs ka hai; ye usi feel ke qareeb
// tareen jaiz tareeqa hai — particles canvas ke kinare par kat-te hue
// bahir jate hue lagte hain, corners par dev-haikal shapes aadhe bahir)
function fgShape(buf, kind, px, py, s, alpha, rot) {
    if (kind === 'laugh') {
        if (rot > 0.55) { star(buf, px, py, s * 1.24, [255, 255, 255, alpha]); star(buf, px, py, s, [255, 190, 30, alpha], rot * 4); }
        else { teardrop(buf, px, py, s * 1.24, [255, 255, 255, alpha]); teardrop(buf, px, py, s, [80, 185, 255, alpha]); }
    } else if (kind === 'cry') {
        teardrop(buf, px, py, s * 1.24, [255, 255, 255, alpha]);
        teardrop(buf, px, py, s, [65, 160, 255, alpha]);
    } else if (kind === 'love') {
        heart(buf, px, py, s * 1.24, [255, 255, 255, alpha]);
        heart(buf, px, py, s, [255, 70, 115, alpha]);
    } else if (kind === 'fire') {
        flame(buf, px, py + s, s * 2.1, s * 0.66, [255, 110, 15, alpha], Math.sin(rot * 9) * 10);
        flame(buf, px, py + s, s * 1.25, s * 0.38, [255, 220, 90, alpha], Math.sin(rot * 9) * 6);
    } else {
        sparkle(buf, px, py, s * 1.5, [255, 222, 80, alpha]);
        circle(buf, px, py, s * 0.3, [255, 255, 255, alpha]);
    }
}
function drawForeground(buf, spec, t) {
    const kind = spec.pack.kind;
    const rand = rng(spec.seed + 123);
    // radial burst: center se kinaron/corners ke paar tak
    for (let i = 0; i < 15; i++) {
        const a = rand() * Math.PI * 2, oo = rand(), ss = 0.7 + rand() * 0.7;
        const p = (t * 1.25 + oo) % 1;
        const dist = 90 + p * 360; // 450 tak: kinare se bahir kat-ta hai
        const px = 256 + Math.cos(a) * dist;
        const py = 262 + Math.sin(a) * dist + (kind === 'cry' || kind === 'laugh' ? p * p * 90 : 0);
        const s = (13 + p * 34) * ss;
        const alpha = Math.round(250 * Math.min(1, p * 5) * (1 - Math.max(0, p - 0.78) * 2.6));
        if (alpha > 12) fgShape(buf, kind, px, py, s, alpha, oo);
    }
    // corners par dev-haikal shapes, aadhe canvas se bahir, andar-bahir saans lete
    const corners = [[-6, 6], [518, 2], [-10, 506], [522, 512]];
    corners.forEach(([cx, cy], i) => {
        const pulse = 0.5 - 0.5 * Math.cos(Math.PI * 2 * ((t + i * 0.25) % 1));
        const inw = pulse * 34;
        const px = cx + (cx < 256 ? inw : -inw);
        const py = cy + (cy < 256 ? inw * 0.8 : -inw * 0.8);
        const s = 52 + pulse * 26;
        fgShape(buf, kind, px, py, s, 242, 0.3 + i * 0.21);
    });
}

// ---------------- motion (bara amplitude, smooth loop) ----------------
function motionTransform(motion, t) {
    const w = Math.PI * 2 * t;
    const m = { dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 };
    if (motion === 'bounce') { m.dy = -Math.abs(Math.sin(w)) * 52; m.sy = 1 - Math.abs(Math.cos(w)) * 0.09; m.sx = 1 + Math.abs(Math.cos(w)) * 0.05; m.angle = Math.sin(w) * 5; }
    else if (motion === 'shake') { m.dx = Math.sin(w * 6) * 16; m.dy = Math.cos(w * 6) * 8; m.angle = Math.sin(w * 6) * 5; }
    else if (motion === 'spin') { m.angle = t * 360; const p = 1 + Math.sin(w * 2) * 0.07; m.sx = p; m.sy = p; }
    else if (motion === 'fall') { m.dy = -Math.cos(w) * 74; m.angle = Math.sin(w) * 13; const p = 1 + (0.5 - 0.5 * Math.cos(w)) * 0.14; m.sx = p; m.sy = p; }
    else if (motion === 'zoom') { const p = 0.84 + (0.5 - 0.5 * Math.cos(w)) * 0.42; m.sx = p; m.sy = p; m.angle = Math.sin(w) * 4; } // viewer ki taraf bara hota
    else if (motion === 'sway') { m.dx = Math.sin(w) * 34; m.dy = Math.cos(w * 2) * 8; m.angle = Math.sin(w) * 15; }
    else if (motion === 'squash') { m.sy = 1 + Math.sin(w * 2) * 0.17; m.sx = 1 - Math.sin(w * 2) * 0.1; m.dy = (1 - m.sy) * 74; }
    else if (motion === 'roll') { m.dx = Math.sin(w) * 104; m.angle = Math.sin(w) * 46; m.dy = -Math.abs(Math.cos(w)) * 22; }
    else if (motion === 'float') { m.dy = Math.sin(w) * 36; m.dx = Math.sin(w * 0.5 + 1) * 16; m.angle = Math.sin(w + 1) * 10; }
    else if (motion === 'splash') { m.dy = Math.sin(w * 2) * 15; m.sy = 1 + Math.sin(w * 2) * 0.15; m.sx = 1 - Math.sin(w * 2) * 0.09; m.angle = Math.sin(w * 2) * 4; }
    return m;
}

// Branded pack extra layer: aadhi chat wala feel — dev-haikal aansu/dil/
// stars chaaron kinaron ke beech se andar ghuste hue (aadhe bahir kat-te
// hue), upar se poore canvas par theme particles ki barish. Character +
// particles poora 512 canvas bhar dete hain, koi khaali margin nahi.
function drawBrandedForeground(buf, spec, t) {
    const kind = spec.pack.kind;
    const w = Math.PI * 2 * t;
    const edges = [[256, -18, 0], [256, 530, 0.5], [-18, 256, 0.25], [530, 256, 0.75]];
    edges.forEach(([cx, cy, off], i) => {
        const pulse = 0.5 - 0.5 * Math.cos(Math.PI * 2 * ((t + off) % 1));
        const inw = 26 + pulse * 58;
        const px = cx === 256 ? cx + Math.sin(w + i * 1.7) * 90 : cx + (cx < 256 ? inw : -inw);
        const py = cy === 256 ? cy + Math.cos(w + i * 1.3) * 90 : cy + (cy < 256 ? inw : -inw);
        fgShape(buf, kind, px, py, 66 + pulse * 40, 248, 0.15 + i * 0.23);
    });
    const rand = rng(spec.seed + 777);
    for (let i = 0; i < 26; i++) {
        const x0 = rand() * 560 - 24, oo = rand(), ss = 0.6 + rand() * 0.9;
        const p = (t * 1.6 + oo) % 1;
        const py = -50 + p * 620;
        const px = x0 + Math.sin(w * 2 + i * 2.4) * 26;
        const alpha = Math.round(235 * Math.min(1, p * 6) * (1 - Math.max(0, p - 0.85) * 3));
        if (alpha > 12) fgShape(buf, kind, px, py, (16 + p * 30) * ss, alpha, oo);
    }
}

// ---------------- frame assembly ----------------
function renderFrame(spec, frameIdx) {
    const buf = makeCanvas();
    const t = ((frameIdx / FRAMES) + spec.phase) % 1;
    drawBg(buf, spec, t);
    drawProp(buf, spec, t, 'back');
    const m = motionTransform(spec.motion, t);
    const headProp = headPropFor(spec);
    if (spec.pose === 'group') {
        // 3 mini characters, alag species/rang, staggered bounce, kinaron tak
        const spots = [[118, 330, 0.56], [256, 252, 0.64], [394, 330, 0.56]];
        spots.forEach(([gx, gy, gs], i) => {
            const sp2 = { ...spec, species: SPECIES[(spec.variant + i) % 5], fur: FURS[(spec.sceneIdx + i) % 4] };
            const layer = drawCharacter(sp2, (t + i * 0.18) % 1, 'up', sp2.species, sp2.fur, (spec.expr + i) % 4,
                spec.pack.kind === 'crown' ? 'crown' : ACCESSORIES[(spec.sceneIdx + i) % 3]);
            const bounce = -Math.abs(Math.sin(Math.PI * 2 * ((t + i * 0.18) % 1))) * 40;
            blit(buf, layer, gx, gy + bounce, gs, gs, Math.sin(Math.PI * 2 * t + i * 2.1) * 9, i === 2);
        });
    } else {
        const layer = drawCharacter(spec, t, spec.pose, spec.species, spec.fur, spec.expr, headProp);
        const upside = spec.scene === 'upside-down' ? 180 : 0;
        const flip = spec.scene === 'fire-breath' ? false : (spec.variant % 2 === 1 && spec.pose === 'point');
        blit(buf, layer, 256 + m.dx, spec.cy + m.dy,
            spec.scale * m.sx, spec.scale * m.sy, m.angle + upside, flip);
    }
    drawProp(buf, spec, t, 'front');
    drawForeground(buf, spec, t);
    if (spec.branded) drawBrandedForeground(buf, spec, t);
    return buf;
}

// ---- minimal PNG encoder (RGBA, filter 0) ----
const CRC_TABLE = (() => {
    const tb = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[n] = c; }
    return tb;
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
    ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))
    ]);
}
function renderFramePng(pack, idx, frameIdx) {
    return encodePng(renderFrame(stickerSpec(pack, idx), frameIdx), RS, RS);
}
function renderSpecFramePng(spec, frameIdx) {
    return encodePng(renderFrame(spec, frameIdx), RS, RS);
}

// ---------------- animated WebP (ffmpeg, size guard ke saath) ----------------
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
// Har sticker ke EXIF mein pack naam + pair site link: single sticker
// aage bheja/save kiya jaye to wahan bhi AhmadShahzad-MD + link dikhta
// hai (pack card ke name/publisher ke ilawa). Sticker ki tasveer par
// kuch nahi likha jata.
async function addBrandedExif(webp, emoji) {
    try {
        const { Image } = require('node-webpmux');
        const json = Buffer.from(JSON.stringify({
            'sticker-pack-id': 'ahmadshahzad-md-premium',
            'sticker-pack-name': BRANDED_PACK.name,
            'sticker-pack-publisher': PAIR_SITE,
            'emojis': [emoji || '👑']
        }), 'utf8');
        const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        head.writeUInt32LE(json.length, 14);
        const img = new Image(); await img.load(webp); img.exif = Buffer.concat([head, json]);
        return await img.save(null);
    } catch (_) { return webp; }
}
async function buildStickerWebp(pack, idx) { return buildSpecWebp(stickerSpec(pack, idx)); }
async function buildSpecWebp(spec) {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'ppack-'));
    try {
        for (let f = 0; f < FRAMES; f++) {
            fs.writeFileSync(path.join(dir, `f${String(f).padStart(2, '0')}.png`), renderSpecFramePng(spec, f));
            await new Promise(r => setImmediate(r)); // bot ke baqi messages na rukein
        }
        const out = path.join(dir, 'out.webp');
        let buf = null;
        for (const q of [26, 20, 14, 8, 4]) {
            await runFfmpeg(['-y', '-framerate', String(FPS), '-i', path.join(dir, 'f%02d.png'),
                '-vf', 'scale=512:512:flags=lanczos',
                '-vcodec', 'libwebp', '-lossless', '0', '-q:v', String(q), '-compression_level', '2', '-loop', '0',
                '-preset', 'default', '-an', '-vsync', '0', out]);
            buf = fs.readFileSync(out);
            if (buf.length <= MAX_WEBP_BYTES) break;
        }
        return addBrandedExif(buf, spec.pack.emoji);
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
            if (!isAnimatedWebp(buf) || buf.length > 500 * 1024) return null;
            webps.push(buf);
        }
        return webps;
    } catch (_) { return null; }
}
function isPackCached(packNo) { return memoryCache.has(packNo) || !!readCached(packNo); }

const memoryCache = new Map();
const building = new Map();

// packNo 1..5 -> { webps:[30 animated], pack } — sirf EK card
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
        const built = { webps, pack, trayPng: renderFramePng(pack, 0, 0) };
        memoryCache.set(packNo, built);
        const total = webps.reduce((a, b) => a + b.length, 0);
        console.log(`[premiumsticker] pack ${packNo} tayyar stickers=${webps.length} total=${Math.round(total / 1024)}KB max=${Math.round(Math.max(...webps.map(w2 => w2.length)) / 1024)}KB cache=${fromCache} time=${Date.now() - started}ms`);
        return built;
    })();
    building.set(packNo, job);
    try { return await job; } finally { building.delete(packNo); }
}

function brandedCacheDir() {
    const base = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
    return path.join(base, 'premium-packs', CACHE_VERSION, 'branded');
}
function readBrandedCached() {
    try {
        const dir = brandedCacheDir();
        const webps = [];
        for (let i = 0; i < BRANDED_PACK.stickers; i++) {
            const buf = fs.readFileSync(path.join(dir, `${String(i).padStart(2, '0')}.webp`));
            if (!isAnimatedWebp(buf) || buf.length > 500 * 1024) return null;
            webps.push(buf);
        }
        return webps;
    } catch (_) { return null; }
}
function isBrandedCached() { return memoryCache.has('branded') || !!readBrandedCached(); }

// Sirf EK pack card: 30 heavy animated, naam AhmadShahzad-MD,
// publisher/description mein pair site link (save karne par yahi dikhta hai).
async function buildBrandedPack() {
    if (memoryCache.has('branded')) return memoryCache.get('branded');
    if (building.has('branded')) return building.get('branded');
    const job = (async () => {
        const started = Date.now();
        let webps = readBrandedCached();
        const fromCache = !!webps;
        if (!webps) {
            webps = new Array(BRANDED_PACK.stickers);
            let next = 0;
            const worker = async () => {
                while (next < BRANDED_PACK.stickers) {
                    const i = next++;
                    webps[i] = await buildSpecWebp(brandedSpec(i));
                }
            };
            await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
            try {
                const dir = brandedCacheDir();
                fs.mkdirSync(dir, { recursive: true });
                webps.forEach((buf, i) => fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.webp`), buf));
            } catch (e) { console.warn('[premiumsticker] branded cache save fail:', e.message); }
        }
        const built = { webps, pack: BRANDED_PACK, trayPng: renderSpecFramePng(brandedSpec(4), 6) };
        memoryCache.set('branded', built);
        const total = webps.reduce((a, b) => a + b.length, 0);
        console.log(`[premiumsticker] branded pack tayyar stickers=${webps.length} total=${Math.round(total / 1024)}KB max=${Math.round(Math.max(...webps.map(w => w.length)) / 1024)}KB cache=${fromCache} time=${Date.now() - started}ms`);
        return built;
    })();
    building.set('branded', job);
    try { return await job; } finally { building.delete('branded'); }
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
    PACKS, SCENES, MOTIONS, STICKERS_PER_PACK, FRAMES, FPS, CACHE_VERSION,
    PAIR_SITE, BRANDED_PACK, brandedSpec,
    packListText, stickerSpec, renderFrame, renderFramePng, renderSpecFramePng,
    buildStickerWebp, buildSpecWebp, buildNumberedPack, isPackCached,
    buildBrandedPack, isBrandedCached, addBrandedExif,
    isAnimatedWebp, parsePackNumber
};
