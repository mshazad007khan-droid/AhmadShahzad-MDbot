// plugins/universal-dl.js — download commands + autodl
//   .mediafire <link>   .terabox <link>   .moviebox <naam/link>
//   .dl <kisi bhi link>   .autodl on | off   (owner, per-chat)
// Har site ka engine lib/universal-dl.js mein hai. Menu khud ban jata hai
// (carousel-menu registry se category 'download' uthata hai).
// .mediafire yahan is liye hai ke ported wala (sirf ek dead API) override
// ho jaye — loader pehle se registered naam skip karta hai.
const fs = require('fs');
const path = require('path');
const { cmd } = require('../ahmadcore');
const uni = require('../lib/universal-dl');
const mediaDl = require('../lib/media-dl');
const langMod = require('../lib/language');
const settingsStore = require('../lib/settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'autodl.json');
// FIX: isOnFor() har message par disk parhta tha — chhota in-memory cache (mtime check ke saath).
// File badle to mtime badal jata hai aur cache dobara parhta hai; saveAll cache ko reset karta hai.
let autodlCache = null; // { mtimeMs, data }
function loadAll() {
    try {
        const st = fs.statSync(FILE);
        if (autodlCache && autodlCache.mtimeMs === st.mtimeMs) return autodlCache.data;
        // FIX: non-atomic save ki wajah se corrupt file par settings chup-chaap gum ho jati thin —
        // shared settings-store corrupt file ko side par karke fresh start deta hai.
        const data = settingsStore.loadJson(FILE, {});
        autodlCache = { mtimeMs: st.mtimeMs, data };
        return data;
    } catch (_) { return {}; }
}
function saveAll(all) {
    const r = settingsStore.saveJson(FILE, all);
    if (r.ok) { autodlCache = null; return true; }
    console.error('[AUTODL] save failed:', r.code || '', r.message);
    return false;
}
function getLastSaveError() { return settingsStore.lastError(); }
// Save fail ho to user ko asal wajah (volume FULL waghera) uski language mein
function saveFailReply(sender) {
    const lang = langMod.getLang(sender);
    const err = getLastSaveError();
    if (err && err.code === 'ENOSPC') return langMod.t('save_failed_disk_full', lang);
    return langMod.t('save_failed', lang, { code: (err && err.code) || 'ERROR' });
}
const isOnFor = (chat) => loadAll()[String(chat)] === true;
function setOnFor(chat, value) { const all = loadAll(); all[String(chat)] = !!value; return saveAll(all); }

const URL_RE = /https?:\/\/[^\s]+/i;
// FIX (autodl): users aksar link bina scheme ke paste karte hain
// (terabox.com/s/... ya www.youtube.com/...) — WhatsApp usay link bana
// deta hai lekin URL_RE (https?:// lazmi) usay pakarta hi nahi tha, to
// autodl chup-chaap skip kar deta tha. Pehchani hui download sites ka
// bare-domain link bhi pakdo aur https:// laga do.
const BARE_URL_RE = /\b(?:www\.)?(?:vt\.tiktok\.com|vm\.tiktok\.com|terabox\.com|1024terabox\.com|terabox\.app|1024tera\.com|mirrobox\.com|nephobox\.com|freemibox\.com|4funbox\.com|teraboxapp\.com|dubox\.com|terasharelink\.com|mediafire\.com|youtu\.be|music\.youtube\.com|youtube\.com|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com|twitter\.com|x\.com|pinterest\.com|pin\.it)\/[^\s]*/i;
const stripUrlTail = (u) => String(u || '').trim().replace(/[),.]+$/, '');
function extractUrl(raw) {
    const s = String(raw || '');
    const hit = s.match(URL_RE);
    if (hit) return stripUrlTail(hit[0]);
    const bare = s.match(BARE_URL_RE);
    if (bare) return 'https://' + stripUrlTail(bare[0]);
    return '';
}
const pickUrl = (q, m) => {
    const raw = String(q || (m && m.quoted && (m.quoted.text || m.quoted.body)) || '');
    return extractUrl(raw);
};
// FIX (autodl): user aksar link wale message par REPLY karke likhta hai
// ("download karo" / emoji) — .dl/.terabox commands quoted link parhte
// hain (pickUrl), lekin autodl sirf apne message ka body dekhta tha, to
// reply wali link kabhi detect hi nahi hoti thi. Quoted message ka text/
// caption bhi nikalo (mek.message main.js mein pehle se unwrapped hota hai).
function quotedTextOf(mek) {
    try {
        const msg = mek && mek.message;
        if (!msg) return '';
        for (const k of Object.keys(msg)) {
            const node = msg[k];
            const ci = node && typeof node === 'object' ? node.contextInfo : null;
            const q = ci && ci.quotedMessage;
            if (!q) continue;
            let qm = q;
            for (let i = 0; i < 3 && qm; i++) {
                const inner = qm.ephemeralMessage?.message || qm.viewOnceMessage?.message || qm.viewOnceMessageV2?.message || qm.documentWithCaptionMessage?.message;
                if (!inner) break;
                qm = inner;
            }
            if (!qm) continue;
            if (typeof qm.conversation === 'string') return qm.conversation;
            if (qm.extendedTextMessage && typeof qm.extendedTextMessage.text === 'string') return qm.extendedTextMessage.text;
            for (const t of ['imageMessage', 'videoMessage', 'documentMessage']) {
                if (qm[t] && typeof qm[t].caption === 'string') return qm[t].caption;
            }
            return '';
        }
    } catch (_) {}
    return '';
}
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

async function sendDownload(conn, from, mek, r, label) {
    const cap = `⬇️ *${label || r.label || 'DOWNLOAD'}*${r.title ? `\n🎬 ${String(r.title).slice(0, 100)}` : ''}${r.size ? `\n📦 ${mb(r.size)}` : (r.buffer ? `\n📦 ${mb(r.buffer.length)}` : '')}\n⚡ 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐝𝐳𝐚𝐝-𝐌𝐃`;
    try {
        if (r.filePath) {
            // Badi file (movie/drama) — document ke tor par bhejo, phir temp saaf karo
            try { await conn.sendMessage(from, { document: { url: r.filePath }, mimetype: r.mimetype || 'video/mp4', fileName: r.filename || 'video.mp4', caption: cap }, { quoted: mek }); }
            catch (_) { await conn.sendMessage(from, { video: { url: r.filePath }, mimetype: 'video/mp4', caption: cap }, { quoted: mek }); }
            return;
        }
        if (r.kind === 'images' && r.urls) {
            for (let i = 0; i < r.urls.length; i++) {
                await conn.sendMessage(from, { image: { url: r.urls[i] }, caption: i === 0 ? cap : '' }, { quoted: mek });
            }
            return;
        }
        if (!r.buffer) throw new Error('NO_DATA');
        if (r.buffer.length > uni.MAX_BYTES) throw new Error('TOO_BIG');
        if (r.kind === 'video') await conn.sendMessage(from, { video: r.buffer, mimetype: 'video/mp4', caption: cap }, { quoted: mek });
        else if (r.kind === 'image') await conn.sendMessage(from, { image: r.buffer, mimetype: r.mimetype || 'image/jpeg', caption: cap }, { quoted: mek });
        else if (r.kind === 'audio') await conn.sendMessage(from, { audio: r.buffer, mimetype: r.mimetype || 'audio/mpeg', fileName: r.filename || 'audio.mp3' }, { quoted: mek });
        else await conn.sendMessage(from, { document: r.buffer, mimetype: r.mimetype || 'application/octet-stream', fileName: r.filename || 'file', caption: cap }, { quoted: mek });
    } finally {
        try { if (r.cleanup) r.cleanup(); } catch (_) {}
    }
}

function failMsg(e, label, sender) {
    const lang = langMod.getLang(sender);
    const msg = String((e && e.message) || '') + JSON.stringify((e && e.details) || []);
    if (/TOO_BIG|max-filesize/i.test(msg)) return langMod.t('dl_too_big', lang);
    // Issue C: Terabox ghalat file / invalid share — saaf wajah, user ki
    // language mein (generic "download nahi ho saka" nahi). Naam 60 chars
    // tak chhote rakho taake reply lambi na ho.
    if (/TERABOX_MISMATCH/.test(msg)) {
        const short = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        const expected = short(e && e.expected), got = short(e && e.got);
        const names = (expected && got) ? { expected, got } : null;
        if (lang === 'en') return '❌ Could not verify the Terabox file' + (names ? ` — the share contains “${names.expected}”, but the download service returned “${names.got}”.` : '.') + '\nThe download was stopped instead of sending the wrong file. Send the correct link again, or re-share the link.';
        if (lang === 'ar') return '❌ تعذّر التحقق من ملف Terabox' + (names ? ` — تحتوي المشاركة على “${names.expected}”، لكن خدمة التنزيل أعادت “${names.got}”.` : '.') + '\nتم إيقاف التنزيل بدلًا من إرسال الملف الخطأ. أرسل الرابط الصحيح مرة أخرى أو أعد مشاركته.';
        return '❌ Terabox link ki file verify nahi hui' + (names ? ` — share mein “${names.expected}” hai, lekin download service ne “${names.got}” di.` : '.') + '\nGhalat file bhejne ki bajaye download rok diya gaya. Sahi link dobara bhejo, ya link dobara share karo.';
    }
    if (/TERABOX_SHARE_INVALID|TERABOX_NO_SURL/.test(msg)) {
        if (lang === 'en') return '❌ This Terabox link could not be opened — the share does not exist, has expired, or is private.\nPlease re-share it and send the correct public link.';
        if (lang === 'ar') return '❌ تعذّر فتح رابط Terabox هذا — المشاركة غير موجودة أو منتهية أو خاصة.\nأعد مشاركته وأرسل الرابط العام الصحيح.';
        return '❌ Ye Terabox link khul nahi raha — share maujood nahi, expire ho gaya, ya private hai.\nLink dobara share karke sahi public link bhejo.';
    }
    const why = mediaDl.explainError ? mediaDl.explainError(e, lang) : '';
    return langMod.t('dl_failed', lang) + (why ? `\n\n💡 ${why}` : '');
}

function register(pattern, aliases, desc, use, run) {
    cmd({ pattern, alias: aliases, desc, category: 'download', use, react: '⬇️', filename: __filename }, async (conn, mek, m, ctx) => {
        const { from, reply } = ctx;
        try {
            const url = pickUrl(ctx.q, m);
            if (!url) return reply(langMod.t('dl_link_needed', langMod.getLang(ctx.senderNumber), { use }));
            await conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {});
            const r = await run(url, ctx);
            await sendDownload(conn, from, mek, r);
            await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {});
        } catch (e) {
            console.warn(`[${pattern.toUpperCase()}]`, e.message, e.details || '');
            await conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {});
            await reply(failMsg(e, desc.split(' ')[0], ctx.senderNumber));
        }
    });
}

register('mediafire', ['mf', 'mfdl'], 'MediaFire se file download karo', '.mediafire <MediaFire link>', async (url) => {
    if (!/mediafire\.com\//i.test(url)) throw new Error('NOT_MEDIAFIRE');
    const r = await uni.downloadMediaFire(url);
    r.title = r.filename;
    return r;
});

register('terabox', ['tb', 'tbdl', 'teraboxdl'], 'Terabox se video/file download karo', '.terabox <Terabox link>', async (url) => {
    if (!uni.detect(url).kind || uni.detect(url).kind !== 'terabox') throw new Error('NOT_TERABOX');
    return uni.downloadTerabox(url);
});

cmd({
    pattern: 'moviebox', alias: ['mb', 'movieboxdl'],
    desc: 'MovieBox film download karo (naam ya link)', category: 'download',
    use: '.moviebox <film ka naam ya MovieBox link>', react: '🎬', filename: __filename
}, async (conn, mek, m, { from, q, reply, senderNumber }) => {
    try {
        const name = (q || pickUrl(q, m) || '').trim();
        if (!name) return reply(langMod.t('moviebox_no_name', langMod.getLang(senderNumber)));
        await conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {});
        await reply(langMod.t('dl_downloading', langMod.getLang(senderNumber)));
        const r = await uni.downloadMovieBox(name);
        await sendDownload(conn, from, mek, r, 'MOVIEBOX');
        await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {});
    } catch (e) {
        console.warn('[MOVIEBOX]', e.message, e.details || '');
        await conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {});
        // FIX: film ki 1.5 GB limit ka alag message (aam "100 MB" wala nahi)
        if (/TOO_BIG/.test(String(e.message || ''))) return reply(langMod.t('dl_too_big_movie', langMod.getLang(senderNumber)));
        await reply(failMsg(e, 'MovieBox', senderNumber));
    }
});

register('dl', ['download'], 'Kisi bhi link se download karo (YouTube, TikTok, IG, FB, MediaFire, Terabox…)', '.dl <link>', async (url) => {
    return uni.downloadUniversal(url);
});

// ---------- .autodl ----------
cmd({
    pattern: 'autodl', alias: ['autodownload'],
    desc: 'Is chat mein link aate hi auto download on/off', category: 'download',
    use: '.autodl on | off', react: '⬇️', filename: __filename
}, async (conn, mek, m, { from, args, isCreator, reply, senderNumber }) => {
    const LANG = langMod.getLang(senderNumber);
    const t = (k, vars) => langMod.t(k, LANG, vars);
    if (!isCreator) return reply(t('owner_only'));
    const a0 = String(args[0] || '').toLowerCase();
    if (a0 === 'on' || a0 === 'true') {
        if (!setOnFor(from, true)) return reply(saveFailReply(mek.key.participant || from));
        return reply(t('autodl_on'));
    }
    if (a0 === 'off' || a0 === 'false') {
        if (!setOnFor(from, false)) return reply(saveFailReply(mek.key.participant || from));
        return reply(t('autodl_off'));
    }
    return reply(t('autodl_status', { state: t(isOnFor(from) ? 'autodl_on_state' : 'autodl_off_state') }));
});

// ---------- autodl hook (main.js har message par bulata hai) ----------
const SKIP_HOSTS = /whatsapp\.com|wa\.me|chat\.whatsapp\.com/i;
const lastDl = new Map();       // chat -> { at, url }  (sirf KAMYAB download)
// FIX (autodl): 5-min dedup pehle HAR koshish par lag jata tha — Terabox
// jaisi dead-API wali link ek dafa fail ho to user dobara bheje to 5 min
// tak chup-chaap skip hoti thi (lagta tha "detect hi nahi kar raha").
// Ab: 15s cooldown har koshish par (anti-spam), 5-min same-URL dedup
// SIRF kamyab download par.
const lastAttempt = new Map();  // chat -> timestamp (15s cooldown, har koshish)
const COOLDOWN_MS = 15000;
// FIX: ek waqt mein ek hi autodl download (per-chat) — doosra shuru na ho jab pehla chal raha ho
const autodlBusy = new Set();
async function maybeAutoDownload(conn, mek, info = {}) {
    try {
        const from = mek.key.remoteJid || '';
        if (!from || from === 'status@broadcast' || from.endsWith('@newsletter') || from.endsWith('@broadcast')) return;
        if (info.isCmd) return;   // commands par autodl nahi (command khud handle karta hai)
        // fromMe par autodl NAHI rokte — issue E ka root cause (autoreact-chat.js
        // mein same fix ho chuka): self-bot hai, owner ke apne phone se bheja gaya
        // har link-message fromMe hota hai. Loop ka khatra nahi: emitOwnEvents:false
        // (main.js) aur sendDownload caption / fail reply mein koi URL hota hi nahi.
        if (!isOnFor(from)) return;
        const body = String(info.body || '');
        const url = extractUrl(body) || extractUrl(quotedTextOf(mek));
        if (!url) return;
        if (SKIP_HOSTS.test(url)) return;
        const { kind } = uni.detect(url);
        // Random web links par autodl nahi (slow + spam) — sirf pehchani
        // hui download sites aur direct media files.
        if (kind === 'generic') return;
        const now = Date.now();
        const att = lastAttempt.get(from);
        if (att && now - att < COOLDOWN_MS) return;
        const prev = lastDl.get(from);
        if (prev && prev.url === url && now - prev.at < 5 * 60 * 1000) return;
        if (autodlBusy.has(from)) return;
        lastAttempt.set(from, now);
        if (lastAttempt.size > 500) lastAttempt.delete(lastAttempt.keys().next().value);
        autodlBusy.add(from);
        await conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {});
        try {
            // FIX: autodl download par 180s overall budget
            const r = await mediaDl.withTimeout(uni.downloadUniversal(url), 180000, 'AUTODL_TIMEOUT');
            await sendDownload(conn, from, mek, r, `AUTODL • ${r.label || ''}`);
            lastDl.set(from, { at: Date.now(), url });
            if (lastDl.size > 500) lastDl.delete(lastDl.keys().next().value);
            await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {});
        } catch (e) {
            console.warn('[AUTODL]', e.message, e.details || '');
            await conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {});
            await conn.sendMessage(from, { text: failMsg(e, 'AutoDL', mek.key.participant || mek.key.remoteJid) }, { quoted: mek }).catch(() => {});
        } finally {
            autodlBusy.delete(from);
        }
    } catch (e) {
        console.warn('[AUTODL]', e && e.message);
    }
}

module.exports = { maybeAutoDownload, isOnFor, failMsg };
