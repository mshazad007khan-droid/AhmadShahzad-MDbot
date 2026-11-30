// lib/circledp.js (v14) — user ki DP ko gol (circle) karke VIP card par lagata hai.
// Card = dhundhla banner background + sunehri frame + rangeen glow ring + naam + role badge.
// Sharp hi use hota hai (already dependency). Fail ho to null — caller seedha DP / bot pic use karta hai.
const fs = require('fs');
const axios = require('axios');

let sharp = null;
try { sharp = require('sharp'); } catch (_) { sharp = null; }

const W = 900, H = 640, D = 330;   // canvas aur circle ka size

async function toBuffer(src) {
    if (!src) return null;
    if (Buffer.isBuffer(src)) return src;
    const s = String(src.url || src);
    if (/^https?:/i.test(s)) {
        const r = await axios.get(s, { responseType: 'arraybuffer', timeout: 7000, maxContentLength: 8 * 1024 * 1024 });
        return Buffer.from(r.data);
    }
    return fs.existsSync(s) ? fs.readFileSync(s) : null;
}

const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (t, n) => { const a = Array.from(String(t || '')); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };

// dp: Buffer/URL/path, bg: Buffer/URL/path (bot banner, optional), opts: { name, role, bot }
// Return: JPEG Buffer ya null
async function makeCircleCard(dp, bg, opts = {}) {
    if (!sharp) return null;
    try {
        const dpBuf = await toBuffer(dp);
        if (!dpBuf) return null;
        let bgBuf = null;
        try { bgBuf = await toBuffer(bg); } catch (_) {}

        // 1) background: banner dhundhla + dark; na ho to gradient
        let base;
        if (bgBuf) {
            base = await sharp(bgBuf).resize(W, H, { fit: 'cover' }).blur(16).modulate({ brightness: 0.4, saturation: 1.2 }).jpeg().toBuffer();
        } else {
            const grad = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1035"/><stop offset=".55" stop-color="#0c0a1d"/><stop offset="1" stop-color="#05060f"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#g)"/></svg>`;
            base = await sharp(Buffer.from(grad)).jpeg().toBuffer();
        }

        const cx = W / 2, cy = 255;
        const name = esc(clip(opts.name || '', 22));
        const role = esc(clip(opts.role || '', 18));
        const bot = esc(clip(opts.bot || '', 30));

        // 2) frame + glow + ring + text (ek SVG layer)
        const deco = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".5" stop-color="#ffd166"/><stop offset="1" stop-color="#b8860b"/></linearGradient>
<linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd86b"/><stop offset=".5" stop-color="#ff5fd2"/><stop offset="1" stop-color="#4fd8ff"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="#ff5fd2" stop-opacity=".38"/><stop offset=".6" stop-color="#4fd8ff" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
</defs>
<rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="34" fill="none" stroke="url(#gold)" stroke-width="5"/>
<rect x="28" y="28" width="${W - 56}" height="${H - 56}" rx="26" fill="none" stroke="#ffd166" stroke-opacity=".28" stroke-width="2"/>
<circle cx="${cx}" cy="${cy}" r="300" fill="url(#glow)"/>
<g fill="#ffd166" fill-opacity=".55"><circle cx="90" cy="100" r="4"/><circle cx="810" cy="130" r="5"/><circle cx="120" cy="520" r="3"/><circle cx="790" cy="500" r="4"/><circle cx="230" cy="170" r="2.5"/><circle cx="680" cy="190" r="2.5"/></g>
<circle cx="${cx}" cy="${cy}" r="${D / 2 + 20}" fill="none" stroke="url(#ring)" stroke-width="13"/>
<circle cx="${cx}" cy="${cy}" r="${D / 2 + 36}" fill="none" stroke="#ffffff" stroke-opacity=".18" stroke-width="2"/>
<g font-family="DejaVu Sans, Arial, Helvetica, sans-serif" text-anchor="middle">
${bot ? `<text x="${cx}" y="76" font-size="22" fill="#ffe29a" letter-spacing="6" opacity=".9">${bot.toUpperCase()}</text>` : ''}
${name ? `<text x="${cx}" y="512" font-size="52" font-weight="bold" fill="#ffffff" stroke="#000" stroke-opacity=".35" stroke-width="1">${name}</text>` : ''}
${role ? `<rect x="${cx - 105}" y="535" width="210" height="44" rx="22" fill="url(#gold)"/><text x="${cx}" y="565" font-size="24" font-weight="bold" fill="#241a05" letter-spacing="3">★ ${role.toUpperCase()} ★</text>` : ''}
</g></svg>`;

        // 3) gol DP
        const mask = Buffer.from(`<svg width="${D}" height="${D}"><circle cx="${D / 2}" cy="${D / 2}" r="${D / 2}" fill="#fff"/></svg>`);
        const circle = await sharp(dpBuf).resize(D, D, { fit: 'cover', position: 'attention' })
            .composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();

        return await sharp(base).composite([
            { input: Buffer.from(deco), left: 0, top: 0 },
            { input: circle, left: Math.round(cx - D / 2), top: Math.round(cy - D / 2) }
        ]).jpeg({ quality: 90 }).toBuffer();
    } catch (e) {
        console.warn('[circledp]', e && e.message);
        return null;
    }
}

module.exports = { makeCircleCard };
