const { cmd } = require('../ahmadcore')
const { downloadMediaMessage } = require('@whiskeysockets/baileys')
// saaf helper (sirf official Baileys) — unwrap (3 view-once wrappers) + official downloadMediaMessage + reuploadRequest
const { extractViewOnce, isViewOnceUnavailable, revealViewOnce } = require('../lib/viewonce-clean')
const extras = require('../lib/extras-hooks')
const settings = require('../lib/botsettings')
const userAntivv = require('../lib/user-antivv')   // per-user .antivv (har user ka apna DM)
const config = require('../config')

// ═══════════════════════════════════════════════════════════════════════
//  👁️ VIEW ONCE (v15) — photo / video / voice / audio — sirf Owner
//
//    .vv            -> view-once par reply karo, media usi chat mein NEECHE aa jayegi
//    .vv2 / .vvdm   -> media sirf aap ke apne inbox (Message yourself) mein
//    keyword        -> view-once par reply mein sirf ek lafz/emoji (nice, wow, ⚡, 💜 ...) = .vv  (chup chap, bina dot)
//    reaction       -> view-once par apne phone se KOI BHI emoji react karo = aap ke DM mein save (.vvreact on/off)
//
//    .vvkeywords · .addkeyword <lafz> · .removekeyword <lafz> · .vvreact on|off · .antivv on|off
//    .antivv: owner ke liye GLOBAL (har view-once owner ke DM mein); baqi har user ke liye PER-USER
//    (jisne on kiya ho, har view-once uske APNE DM mein) — lib/user-antivv.js
//
//  Media nikalne ke 5 tareeqe (jo pehle chal jaye):
//    1) bot ka view-once cache (message aate hi memory + disk par save hota hai)
//    2) reply ke quoted message se seedha
//    3) bot ke message-store se
//    4) lib/viewonce-clean.js helper: official downloadMediaMessage + re-upload request (link expire ho to dobara mangta hai)
//       image / video / audio(ptt) / document / sticker — teeno view-once wrapper (V1 / V2 / V2Extension) khulte hain
//       khaali lifafa ya khaali mediaKey ho to jhooti success nahi — seedha sach (sirf phone par khulegi)
//    5) quoted ke andar chhupe wrappers (ephemeral / document-caption) kholkar
// ═══════════════════════════════════════════════════════════════════════

const DEFAULT_KEYWORDS = [
    '⚡', '💜', '✨', '👑', '😍', '🥰', '🌝', '🥵', '💋', '👍', '🌚', '😩',
    'nice', 'good', 'cute', 'beautiful', 'gorgeous', 'lovely', 'wow', 'super', 'amazing', 'queen', 'princess',
    'ok', 'theek', 'acha', 'sahi', 'thanks'
]
// emoji ke peeche aane wala invisible selector (⚡️ aur ⚡ ek hi maane jayein)
const norm = (t) => String(t == null ? '' : t).replace(/[︎️‍]/g, '').trim().toLowerCase()

const getKeywords = (conn) => {
    const saved = settings.get(conn, 'vvkeywords', null)
    return Array.isArray(saved) && saved.length ? saved : DEFAULT_KEYWORDS.slice()
}
const isKeyword = (conn, text) => {
    const t = norm(text)
    return Boolean(t) && getKeywords(conn).some(k => norm(k) === t)
}
// main.js: apne phone se likhe huye (fromMe) message ko normally ignore karta hai — keyword ko guzarne do
global.__vvIsKeyword = isKeyword

const WRAPPERS = ['viewOnceMessageV2', 'viewOnceMessageV2Extension', 'viewOnceMessage']
const OTHER_WRAPPERS = ['ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage']
const MEDIA_RE = /^(image|video|audio|document|sticker)Message$/

const unwrap = (message) => {
    let msg = message || {}
    let viewOnce = false
    for (let i = 0; i < 8 && msg; i++) {
        let inner = null
        for (const k of WRAPPERS) if (msg[k] && msg[k].message) { inner = msg[k].message; viewOnce = true; break }
        if (!inner) for (const k of OTHER_WRAPPERS) if (msg[k] && msg[k].message) { inner = msg[k].message; break }
        if (!inner) break
        msg = inner
    }
    return { msg: msg || {}, viewOnce }
}
const mediaTypeOf = (msg) => Object.keys(msg || {}).find(k => MEDIA_RE.test(k))

// kisi bhi message type ke andar se contextInfo (reply ka hissa) nikalo
const findCtx = (message) => {
    const { msg } = unwrap(message)
    for (const k of Object.keys(msg)) {
        const v = msg[k]
        if (v && typeof v === 'object' && v.contextInfo && (v.contextInfo.stanzaId || v.contextInfo.quotedMessage)) return v.contextInfo
    }
    return {}
}

const vvlog = (m, t) => { try { (global.ahmadLog || ((x) => console.log(x)))(m, t) } catch (_) {} }
const ownerJid = (conn) => settings.ownerJid(conn)
const numOf = (j) => String(j || '').split('@')[0].split(':')[0]

const prettyFrom = (quoted, from) => {
    const p = (quoted && (quoted.sender || quoted.participant)) || ''
    const num = numOf(p || from)
    return String(from).endsWith('@g.us') ? `${num} (group)` : num
}

const formatBytes = (bytes) => {
    if (!bytes) return '0 Bytes'
    const k = 1024, sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

// Helper se download: revealViewOnce ko "pakadne wala" sock dete hain — wo official downloadMediaMessage (+ sock.updateMediaMessage
// reuploadRequest) se bytes nikalta hai aur normal media content banata hai; bhejne ka kaam bot ka apna buildContent karta hai
// (isi se bot ka design / caption / .vv2 DM / quote bilkul pehle jaisa rehta hai).
async function downloadViaHelper(conn, key, message) {
    const cap = {}
    const sock = {
        sendMessage: async (_jid, content) => { cap.content = content; return { captured: true } },
        updateMediaMessage: (...a) => conn.updateMediaMessage(...a),
    }
    await revealViewOnce(sock, { key, message }, (key && key.remoteJid) || 'captured@s.whatsapp.net', { downloadMediaMessage, logger: console })
    const c = cap.content || {}
    const buffer = c.image || c.video || c.audio || c.document || c.sticker
    if (!buffer || !buffer.length) { const e = new Error('empty download'); e.code = 'VIEW_ONCE_EMPTY_DOWNLOAD'; throw e }
    return buffer
}

// 1..5 tareeqe: { buffer, kind, media, isVO } wapas deta hai ya error phenkta hai
async function obtainMedia(conn, mek, from, quoted, ctxInfo, { quiet = false } = {}) {
    const reasons = []
    const stanzaId = (quoted && (quoted.stanzaId || quoted.id)) || ctxInfo.stanzaId
    const qMessage = (quoted && quoted.message) || ctxInfo.quotedMessage || {}
    const participant = (quoted && quoted.participant) || ctxInfo.participant

    // 1) cache — pehle ID se, na mile to usi chat ki sabse nayi view-once se (v17)
    try {
        const found = extras.findViewOnce({ id: stanzaId, chat: from, from: participant })
        const cached = found && found.item
        if (cached && cached.buffer && cached.buffer.length) {
            vvlog(`👁️ .vv cache se mili (${found.how}) [reply-id ${stanzaId || '-'}${found.how === 'chat' ? ' → cache-id ' + found.pickedId : ''}]`, 'info')
            return {
                buffer: cached.buffer, kind: cached.kind, viaCache: true, isVO: true,
                media: { caption: cached.caption, mimetype: cached.mimetype, ptt: cached.ptt, seconds: cached.seconds, waveform: cached.waveform }
            }
        }
        vvlog(`👁️ .vv cache mein nahi mili [reply-id ${stanzaId || '-'} · chat ${from} · cache mein ${found ? found.known : 0} item] — ab seedha download try hoga`, 'warning')
    } catch (e) { reasons.push('cache: ' + e.message) }

    // 1b) khaali lifafa — WhatsApp ne is view-once ki media bheji hi nahi (key.isViewOnce, Nov 2026+).
    // Seedha download bhi nahi chalega (quoted mein mediaKey khaali hoti hai), is liye foran sach batao.
    const unav = typeof extras.findUnavailableViewOnce === 'function' ? extras.findUnavailableViewOnce({ id: stanzaId }) : null
    if (unav) { const e = new Error('VO_UNAVAILABLE'); e.unavailable = unav; throw e }

    let { msg, viewOnce } = unwrap(qMessage)
    let type = mediaTypeOf(msg)

    // 3) store
    let stored = null
    if (conn.ahmadStore && stanzaId) {
        const jids = [...new Set([from, ctxInfo.remoteJid, participant].filter(Boolean))]
        for (const j of jids) {
            try {
                const orig = await conn.ahmadStore.loadMessage(j, stanzaId)
                if (orig && orig.message) {
                    const u = unwrap(orig.message)
                    const t = mediaTypeOf(u.msg)
                    if (t) { stored = { key: orig.key, message: orig.message, msg: u.msg, type: t, vo: u.viewOnce || (u.msg[t] && u.msg[t].viewOnce === true) }; break }
                }
            } catch (_) {}
        }
    }
    if (!type && stored) { msg = stored.msg; type = stored.type }
    if (!type) throw new Error('NOT_MEDIA')
    const isVO = viewOnce || (msg[type] && msg[type].viewOnce === true) || Boolean(stored && stored.vo)
    // keyword / reaction sirf asli view-once par chalte hain — normal media (khaas kar document / sticker) ko download hi na karo
    if (quiet && !isVO) throw new Error('NOT_VO')
    const kind = type.replace('Message', '')

    // 2) + 3) + 4) quoted aur store dono se helper ke zariye download (official downloadMediaMessage + reuploadRequest).
    // Khaali mediaKey wali copy (WhatsApp ne media bheji hi nahi) skip hoti hai; agar koi bhi copy kaam ki na ho aur
    // view-once ho to VO_UNAVAILABLE (jhooti success kabhi nahi).
    const keyed = []
    if (msg[type]) keyed.push({ label: 'quoted', key: { remoteJid: from, id: stanzaId, participant, fromMe: false }, message: msg })
    if (stored && stored.msg[stored.type]) keyed.push({ label: 'store', key: stored.key, message: stored.msg })

    let usable = 0
    for (const k of keyed) {
        if (isViewOnceUnavailable({ key: k.key, message: k.message })) { reasons.push(k.label + ': empty media key'); continue }
        usable++
        try {
            const buffer = await downloadViaHelper(conn, k.key, k.message)
            return { buffer, kind, media: (k.message[type] || msg[type] || {}), isVO }
        } catch (e) { reasons.push(k.label + ': ' + (e.message || e)) }
    }

    const found = keyed.length ? extractViewOnce({ key: keyed[0].key, message: keyed[0].message }) : null
    // koi bhi copy mein mediaKey nahi (ya download ne "empty media key / No valid media URL" kaha) => media bot tak aayi hi nahi
    const withheld = isVO && (usable === 0 || reasons.some(r => /empty media key|No valid media URL/i.test(String(r || ''))))
    const err = new Error(withheld ? 'VO_UNAVAILABLE' : 'MEDIA_EMPTY')
    err.reasons = reasons
    if (found) err.mediaType = found.mediaType
    throw err
}

const BRAND = () => String(config.BOT_FOOTER || config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃').replace(/^[>\s]+/, '').trim()

function buildContent({ buffer, kind, media }, fromText) {
    const label = kind.charAt(0).toUpperCase() + kind.slice(1)
    let caption = '👁️ *View Once Retrieved*\n\n'
    if (media && media.caption) caption += `📝 *Caption:* ${media.caption}\n`
    caption += `📁 *Type:* ${label}\n📦 *Size:* ${formatBytes(buffer.length)}\n👤 *From:* ${fromText}\n\n> *© ${BRAND()}*`

    if (kind === 'image') return { content: { image: buffer, caption }, caption }
    if (kind === 'video') return { content: { video: buffer, caption, mimetype: (media && media.mimetype) || 'video/mp4' }, caption }
    // document / sticker: sticker mein caption nahi hota — audio ki tarah info alag text mein jati hai (isAudio flag = "info alag bhejo")
    if (kind === 'document') return { content: { document: buffer, caption, mimetype: (media && media.mimetype) || 'application/octet-stream', fileName: (media && media.fileName) || 'view-once-file' }, caption }
    if (kind === 'sticker') return { content: { sticker: buffer, ...(media && media.mimetype ? { mimetype: media.mimetype } : {}) }, caption, isAudio: true }
    const audio = { audio: buffer, mimetype: (media && media.mimetype) || 'audio/mp4', ptt: Boolean(media && media.ptt) }
    if (media && media.seconds) audio.seconds = Number(media.seconds)
    if (media && media.waveform && media.waveform.length) audio.waveform = media.waveform
    return { content: audio, caption, isAudio: true }
}

// asli kaam: media nikalo aur dest par bhejo
//   dest   : jahan bhejna hai       quoteMek : (same chat) command message ke neeche quote karke
async function deliver(conn, mek, m, from, dest, quoteMek, { quiet, announce }) {
    const ctxInfo = findCtx(mek.message)
    let quoted = m && m.quoted
    if (!quoted && (ctxInfo.stanzaId || ctxInfo.quotedMessage)) {
        quoted = { stanzaId: ctxInfo.stanzaId, id: ctxInfo.stanzaId, participant: ctxInfo.participant, sender: ctxInfo.participant, message: ctxInfo.quotedMessage || {} }
    }
    if (!quoted || (!quoted.message && !quoted.stanzaId && !ctxInfo.stanzaId)) {
        // v17: reply na ho to bhi `.vv` is chat ki sabse nayi saved view-once utha leta hai (keyword / reaction wale quiet mode mein nahi)
        if (quiet) return { status: 'NO_REPLY' }
        const f = extras.findViewOnce({ chat: from, maxAgeMs: 30 * 60 * 1000 })
        if (!(f && f.item && f.item.buffer && f.item.buffer.length)) {
            // Is chat mein haal hi mein view-once aayi thi lekin WhatsApp ne media bheji hi nahi thi
            if (typeof extras.findUnavailableViewOnce === 'function' && extras.findUnavailableViewOnce({ chat: from, maxAgeMs: 30 * 60 * 1000 })) return { status: 'UNAVAILABLE' }
            return { status: 'NO_REPLY' }
        }
        const it = f.item
        if (announce) conn.sendMessage(from, { react: { text: '👁️', key: mek.key } }).catch(() => {})
        const built = buildContent({ buffer: it.buffer, kind: it.kind, media: it }, numOf(it.from))
        await conn.sendMessage(dest, built.content, quoteMek ? { quoted: quoteMek } : {})
        if (built.isAudio) await conn.sendMessage(dest, { text: built.caption }, quoteMek ? { quoted: quoteMek } : {})
        if (announce) conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
        return { status: 'OK' }
    }

    let got
    try { got = await obtainMedia(conn, mek, from, quoted, ctxInfo, { quiet }) }
    catch (e) {
        if (e.message === 'NOT_MEDIA') return { status: 'NOT_MEDIA' }
        if (e.message === 'NOT_VO') return { status: 'NOT_VO' }
        if (e.message === 'VO_UNAVAILABLE') return { status: 'UNAVAILABLE' }
        return { status: 'FAILED', error: e }
    }
    if (quiet && !got.isVO) return { status: 'NOT_VO' }          // keyword / reaction sirf asli view-once par

    if (announce) conn.sendMessage(from, { react: { text: '👁️', key: mek.key } }).catch(() => {})
    const { content, isAudio, caption } = buildContent(got, prettyFrom(quoted, from))
    await conn.sendMessage(dest, content, quoteMek ? { quoted: quoteMek } : {})
    if (isAudio) await conn.sendMessage(dest, { text: caption }, quoteMek ? { quoted: quoteMek } : {})
    if (announce) conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
    return { status: 'OK' }
}

const failText = (e) => {
    const why = (e && e.message) || String(e)
    if (why === 'MEDIA_EMPTY') {
        return '*❌ MEDIA NAHI MILI*\n\nYa to ye view-once bot ke online hone se *PEHLE* aaya tha, ya WhatsApp se expire ho chuka hai.\n' +
            'Bot online hone ke *BAAD* aane wali view-once par `.vv` hamesha chalega (bot usay aate hi save kar leta hai).' +
            '\n\n🔎 Panel → *Logs* mein "👁️ View-once ... cache ho gayi" ya "save NAHI hui" likha milega — usse pata chalega bot ne usay pakda ya nahi.'
    }
    return '*❌ VIEW ONCE ERROR*\n_' + why + '_'
}

async function runVV(conn, mek, m, ctx, { toDM = false, quiet = false } = {}) {
    const { from, isCreator, reply } = ctx
    try {
        if (!isCreator) { if (!quiet) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*'); return }
        const dest = toDM ? ownerJid(conn) : from
        const r = await deliver(conn, mek, m, from, dest, toDM ? null : mek, { quiet, announce: !quiet })
        if (r.status === 'OK') {
            if (toDM && !quiet && from !== dest) {
                // DM wale command par chhota sa nishan, taake pata chale save ho gaya
                conn.sendMessage(from, { react: { text: '💜', key: mek.key } }).catch(() => {})
            }
            return
        }
        if (quiet) { if (r.status === 'FAILED') console.log('[VV-keyword]', r.error && r.error.message, (r.error && r.error.reasons || []).join(' | ')); return }
        if (r.status === 'NO_REPLY') return reply('*🥺 KISI VIEW ONCE PHOTO / VIDEO / VOICE KO REPLY KARO*\n\n*Phir likho:* `.vv`  _(neeche aa jayegi)_\n*Apne inbox mein chahiye to:* `.vv2`\n*Ya sirf keyword:* nice / wow / ⚡ / 💜 (reply mein)')
        if (r.status === 'NOT_MEDIA') return reply('*❌ Ye view-once ya media message nahi hai* (sirf photo / video / voice / audio).')
        if (r.status === 'UNAVAILABLE') return reply('*👁️ VIEW-ONCE NAHI KHUL SAKTI — WHATSAPP NE MEDIA BHEJI HI NAHI*\n\nWhatsApp ke naye update ke baad view-once photo/video/voice linked device (bot) ko nahi bheji jati, sirf khaali nishan aata hai. Is liye bot usay save bhi nahi kar sakta aur `.vv` bhi nahi khol sakta.\n\nYe view-once *sirf aap ke phone par* khulegi.\n\nJo view-once bot ke paas poori aayi ho, wo `.vv` se khul jati hai.');
        if (r.status === 'FAILED') {
            console.log('VV ERROR:', r.error && r.error.message, (r.error && r.error.reasons || []).join(' | '))
            conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {})
            return reply(failText(r.error))
        }
    } catch (e) {
        console.log('VV ERROR:', e && e.message)
        try { await reply('*❌ VIEW ONCE ERROR*\n_' + (e && e.message || e) + '_') } catch (_) {}
    }
}

cmd({
    pattern: 'vv',
    alias: ['viewonce', 'getvv', 'savemedia', 'view', 'open', 'vv3'],
    desc: 'View-once photo/video/voice usi chat mein neeche (Owner only)',
    category: 'owner',
    use: 'view-once par reply: .vv',
    filename: __filename
}, (conn, mek, m, ctx) => runVV(conn, mek, m, ctx, { toDM: false }))

cmd({
    pattern: 'vv2',
    alias: ['vvdm', 'sendvv', 'dmvv', 'saveto', 'vvme', 'savevo', 'vvprivate'],
    desc: 'View-once media sirf aap ke apne inbox mein (Owner only)',
    category: 'owner',
    use: 'view-once par reply: .vv2',
    filename: __filename
}, (conn, mek, m, ctx) => runVV(conn, mek, m, ctx, { toDM: true }))

// bina dot ke: view-once par reply mein sirf keyword (sirf owner, chup chap; asli view-once na ho to kuch nahi hota)
cmd({
    on: 'body',
    allowUnprefixedInGroups: true,
    dontAddCommandList: true,
    filename: __filename
}, async (conn, mek, m, ctx) => {
    try {
        if (ctx.isCmd || !ctx.isCreator) return
        if (!isKeyword(conn, ctx.body)) return
        const ci = findCtx(mek.message)
        if (!ci.stanzaId && !ci.quotedMessage) return
        await runVV(conn, mek, m, ctx, { toDM: false, quiet: true })
    } catch (e) { console.log('[VV-hook]', e && e.message) }
})

// ── reaction trigger: owner apne phone se view-once par koi bhi emoji react kare -> DM mein save ──
//    extras-hooks.js messages.upsert / messages.reaction se ye function bulata hai (bot ke apne react ko pehle hi chhaan diya jata hai)
const reactDone = new Map()
global.__vvOnReaction = async (conn, targetId) => {
    try {
        if (!targetId || !settings.get(conn, 'vvreact', true)) return
        const last = reactDone.get(targetId)
        if (last && Date.now() - last < 15000) return
        const item = extras.getViewOnce(targetId)          // sirf bot ke view-once cache wali (asli view-once)
        if (!item || !item.buffer || !item.buffer.length) return
        reactDone.set(targetId, Date.now())
        if (reactDone.size > 200) reactDone.delete(reactDone.keys().next().value)
        const who = numOf(item.from)
        const fromText = String(item.chat || '').endsWith('@g.us') ? `${who} (group)` : who
        const { content, isAudio, caption } = buildContent({ buffer: item.buffer, kind: item.kind, media: item }, fromText)
        const dest = ownerJid(conn)
        await conn.sendMessage(dest, content)
        if (isAudio) await conn.sendMessage(dest, { text: caption })
    } catch (e) { console.log('[VV-reaction]', e && e.message) }
}

cmd({
    pattern: 'vvreact',
    alias: ['vvreaction'],
    desc: 'View-once par react karte hi DM mein save: on/off (Owner only)',
    category: 'owner',
    use: '.vvreact on | off',
    filename: __filename
}, async (conn, mek, m, { isCreator, reply, args }) => {
    if (!isCreator) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*')
    const a = String((args && args[0]) || '').toLowerCase()
    if (['on', 'enable'].includes(a)) { settings.set(conn, 'vvreact', true); return reply('👁️ *VV REACTION ON*\nAb kisi view-once par apne phone se *koi bhi emoji* react karo — wo aap ke DM mein save ho jayegi.') }
    if (['off', 'disable'].includes(a)) { settings.set(conn, 'vvreact', false); return reply('👁️ *VV REACTION OFF*') }
    return reply(`👁️ VV Reaction: *${settings.get(conn, 'vvreact', true) ? 'ON' : 'OFF'}*\n\`.vvreact on\` / \`.vvreact off\``)
})

cmd({
    pattern: 'vvkeywords',
    alias: ['vvlist', 'viewkeywords'],
    desc: 'View-once keywords ki list (Owner only)',
    category: 'owner',
    filename: __filename
}, async (conn, mek, m, { isCreator, reply }) => {
    if (!isCreator) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*')
    const list = getKeywords(conn)
    return reply(
`╭━━〔 👁️ 𝐕𝐈𝐄𝐖 𝐎𝐍𝐂𝐄 𝐊𝐄𝐘𝐖𝐎𝐑𝐃𝐒 〕━━╮
┃ 📋 Total: ${list.length}
┃
┃ ${list.join(' , ')}
╰━━━━━━━━━━━━━━━━━━━━━━━━╯

📌 *Kaise use karein:*
• view-once par reply mein sirf keyword likho → neeche aa jayegi
• \`.vv\` → neeche  ·  \`.vv2\` → DM
• react (koi bhi emoji) → DM mein save
• \`.addkeyword <lafz>\` · \`.removekeyword <lafz>\``)
})

cmd({
    pattern: 'addkeyword',
    alias: ['addvv', 'newkeyword'],
    desc: 'Naya view-once keyword jodo (Owner only)',
    category: 'owner',
    use: '.addkeyword <lafz>',
    filename: __filename
}, async (conn, mek, m, { isCreator, reply, q }) => {
    if (!isCreator) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*')
    const word = String(q || '').trim()
    if (!word) return reply('⚡ Keyword likho.\nMisal: `.addkeyword beautiful`')
    const list = getKeywords(conn)
    if (list.some(k => norm(k) === norm(word))) return reply(`⚡ "${word}" pehle se hai! 💜`)
    list.push(word.toLowerCase())
    settings.set(conn, 'vvkeywords', list)
    return reply(`✅ "${word}" jud gaya! Total: ${list.length}`)
})

cmd({
    pattern: 'removekeyword',
    alias: ['removevv', 'delvv', 'deletekeyword'],
    desc: 'View-once keyword hatao (Owner only)',
    category: 'owner',
    use: '.removekeyword <lafz>',
    filename: __filename
}, async (conn, mek, m, { isCreator, reply, q }) => {
    if (!isCreator) return reply('*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*')
    const word = String(q || '').trim()
    if (!word) return reply('⚡ Kaun sa keyword hatana hai?\nMisal: `.removekeyword beautiful`')
    const list = getKeywords(conn)
    const idx = list.findIndex(k => norm(k) === norm(word))
    if (idx === -1) return reply(`⚡ "${word}" mila nahi! 💜`)
    list.splice(idx, 1)
    if (!list.length) { settings.set(conn, 'vvkeywords', null); return reply('⚠️ Saare keywords hat gaye — default list wapas laga di.') }
    settings.set(conn, 'vvkeywords', list)
    return reply(`❌ "${word}" hata diya. Total: ${list.length}`)
})

// .antivv on/off — owner: har view-once khud-ba-khud owner ke DM mein save (GLOBAL, default OFF)
//                  baqi users: har view-once us user ke APNE DM mein save (PER-USER, default OFF)
cmd({
    pattern: 'antivv',
    alias: ['autovv', 'antiviewonce'],
    desc: 'Har view-once khud-ba-khud apne DM mein save (on/off)',
    category: 'owner',
    filename: __filename
}, async (conn, mek, m, { isCreator, reply, args, senderNumber, sender, senderAlt }) => {
    const a = String((args && args[0]) || '').toLowerCase()
    // Owner ka purana global toggle — bilkul pehle jaisa
    if (isCreator) {
        if (['on', 'enable'].includes(a)) { settings.set(conn, 'antivv', true); return reply('👁️ *ANTI VIEW-ONCE ON*\nAb har view-once aate hi aapke DM mein save ho jayegi.\nBand: `.antivv off`') }
        if (['off', 'disable'].includes(a)) { settings.set(conn, 'antivv', false); return reply('👁️ *ANTI VIEW-ONCE OFF*') }
        return reply(`👁️ Abhi: *${settings.get(conn, 'antivv', false) ? 'ON' : 'OFF'}*\n\`.antivv on\` / \`.antivv off\`\nYa kisi view-once par reply karke \`.vv\``)
    }
    // Baqi users: sirf apne liye — har view-once (photo / video / voice) unke APNE DM (IB) mein
    const who = { senderNumber, sender, senderAlt }
    if (['on', 'enable'].includes(a)) {
        if (!userAntivv.set(who, true)) return reply('❌ Setting save nahi hui — dobara try karo.')
        return reply('👁️ *ANTI VIEW-ONCE ON*\nAb har view-once (photo / video / voice) aate hi aapke apne DM mein save ho jayegi.\nBand: `.antivv off`')
    }
    if (['off', 'disable'].includes(a)) {
        if (!userAntivv.set(who, false)) return reply('❌ Setting save nahi hui — dobara try karo.')
        return reply('👁️ *ANTI VIEW-ONCE OFF*')
    }
    return reply(`👁️ Aapka Anti View-Once: *${userAntivv.isOn(who) ? 'ON' : 'OFF'}*\n\`.antivv on\` / \`.antivv off\``)
})

module.exports = { unwrap, findCtx, obtainMedia, isKeyword }
