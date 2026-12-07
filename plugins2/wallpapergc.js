// plugins2/wallpapergc.js — .wallpapergc : photo par reply -> GROUP ka chat BACKGROUND WALLPAPER (WhatsApp beta "shared chat theme")
//
//   .wallpapergc              (photo par reply, ya photo ke caption mein)  wallpaper set
//   .wallpapergc 0.3          dim level (0 - 1)
//   .wallpapergc <image-url>  URL se
//   .wallpapergc clear        wallpaper / theme hata do
//   .wallpapergc check        library + patch ka self-test
//
// LIBRARY BADALNE KI ZAROORAT NAHI. Official Baileys 7.0.0-rc14 mein CHAT_THEME_SETTING (ProtocolMessage type 34, field 30) nahi hai,
// is liye ye plugin davexbaileys 2.5.28 / plogme 2.2.17 ka protocol (verbatim proto field numbers) rc14 par khud lagata hai:
//   1) ProtocolMessage.encode ko runtime par wrap karta hai (field 30 = ChatThemeSetting bytes append)
//   2) MEDIA_PATH_MAP / MEDIA_HKDF_KEY_MAPPING mein 'chat-wallpaper-image' jodta hai
//   3) photo ko WhatsApp media-encryption (AES-256-CBC + HMAC, HKDF info "WhatsApp Chat Wallpaper Keys") se encrypt karke upload karta hai
//   4) relayMessage(jid, {protocolMessage}, {additionalAttributes:{type:'media'}}) bhejta hai
//   5) scripts/patch-baileys.js ka 'chat-theme-mediatype' fix enc node par mediatype="chat_theme" lagata hai (fork ki tarah)
// IMANDARI: server ka accept karna / members ke phone par lagna Baileys se confirm nahi hota (fork bhi "unconfirmed" kehta hai).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { cmd } = require('../ahmadcore');

const MEDIA_TYPE = 'chat-wallpaper-image';
const CHAT_THEME_SETTING = 34;

// ---------------- protobuf helpers (field numbers: plogme WAProto.proto 3965-4009 + davex encode) ----------------
function varint(n) {                      // n: number | bigint (unsigned)
    let v = BigInt(n);
    const out = [];
    while (v > 0x7fn) { out.push(Number(v & 0x7fn) | 0x80); v >>= 7n; }
    out.push(Number(v));
    return Buffer.from(out);
}
const tag = (field, wire) => varint((field << 3) | wire);
const fLen = (field, buf) => Buffer.concat([tag(field, 2), varint(buf.length), buf]);
const fStr = (field, s) => fLen(field, Buffer.from(String(s), 'utf8'));
const fVar = (field, n) => Buffer.concat([tag(field, 0), varint(n)]);
const fBool = (field, b) => fVar(field, b ? 1 : 0);
const fFloat = (field, f) => { const b = Buffer.alloc(4); b.writeFloatLE(f, 0); return Buffer.concat([tag(field, 5), b]); };

// ChatThemeSetting { settingTimestampMs=1 int64, clearTheme=2 bool, colorSchemeId=3 string,
//   oneof wallpaper: defaultWallpaper=10, solidColor=11, stockImage=12, customImage=13, animatedWallpaper=14 }
// ChatCustomImageWallpaper { directPath=1, mediaKey=2, fileEncSha256=3, fileSha256=4, dimLevel=5 float }
function buildThemeSetting(o = {}) {
    const parts = [fVar(1, o.settingTimestampMs ?? Date.now())];
    if (o.clearTheme) parts.push(fBool(2, true));
    if (o.defaultWallpaper) parts.push(fLen(10, fBool(1, o.defaultWallpaper.isDoodleEnabled !== false)));
    if (o.customImage) {
        const c = o.customImage;
        parts.push(fLen(13, Buffer.concat([
            fStr(1, c.directPath), fLen(2, Buffer.from(c.mediaKey)), fLen(3, Buffer.from(c.fileEncSha256)),
            fLen(4, Buffer.from(c.fileSha256)), fFloat(5, c.dimLevel ?? 0)
        ])));
    }
    return Buffer.concat(parts);
}

// ---------------- library patches (runtime, idempotent) ----------------
let baileys = null;
function lib() { if (!baileys) baileys = require('@whiskeysockets/baileys'); return baileys; }

function patchProtocolEncode() {
    const PM = lib().proto && lib().proto.Message && lib().proto.Message.ProtocolMessage;
    if (!PM || typeof PM.encode !== 'function') return false;
    if (PM.__wallpapergcPatched) return true;
    const orig = PM.encode;
    PM.encode = function (message, writer, ...rest) {
        const w = orig.call(this, message, writer, ...rest);
        const raw = message && message.__chatThemeBytes;
        if (raw && raw.length) w.uint32(242 /* field 30, wire type 2 */).bytes(raw);
        return w;
    };
    PM.__wallpapergcPatched = true;
    return true;
}

function patchMediaMaps() {
    const targets = [];
    try { targets.push(lib()); } catch (_) {}
    try { targets.push(require('@whiskeysockets/baileys/lib/Defaults')); } catch (_) {}
    let ok = false;
    for (const t of targets) {
        try {
            if (t && t.MEDIA_PATH_MAP) { t.MEDIA_PATH_MAP[MEDIA_TYPE] = '/mms/chat-wallpaper-image'; ok = true; }
            if (t && t.MEDIA_HKDF_KEY_MAPPING) t.MEDIA_HKDF_KEY_MAPPING[MEDIA_TYPE] = 'Chat Wallpaper';
        } catch (_) {}
    }
    return ok;
}

function mediatypePatchState() {
    try {
        const root = path.dirname(require.resolve('@whiskeysockets/baileys/package.json'));
        const src = fs.readFileSync(path.join(root, 'lib/Socket/messages-send.js'), 'utf8');
        return /ahmad-patch:chat-theme-mediatype/.test(src);
    } catch (_) { return null; }   // null = file nahi padh saka
}

// ---------------- media encryption (davex/plogme encryptedStream ke barabar) ----------------
function encryptWallpaper(plain) {
    const mediaKey = crypto.randomBytes(32);
    const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), Buffer.from('WhatsApp Chat Wallpaper Keys'), 112));
    const iv = expanded.subarray(0, 16), cipherKey = expanded.subarray(16, 48), macKey = expanded.subarray(48, 80);
    const aes = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
    const enc = Buffer.concat([aes.update(plain), aes.final()]);
    const mac = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
    const fileEnc = Buffer.concat([enc, mac]);
    return {
        mediaKey, fileEnc,
        fileSha256: crypto.createHash('sha256').update(plain).digest(),
        fileEncSha256: crypto.createHash('sha256').update(fileEnc).digest()
    };
}

function newMessageId(conn) {
    const b = lib();
    try { if (typeof b.generateMessageIDV2 === 'function') return b.generateMessageIDV2(conn.user && conn.user.id); } catch (_) {}
    return b.generateMessageID();
}

async function sendThemeSetting(conn, jid, setting) {
    const message = { protocolMessage: { type: CHAT_THEME_SETTING, __chatThemeBytes: buildThemeSetting(setting) } };
    const messageId = newMessageId(conn);
    await conn.relayMessage(jid, message, { messageId, additionalAttributes: { type: 'media' } });
    return messageId;
}

async function setWallpaper(conn, jid, image, dimLevel) {
    const enc = encryptWallpaper(image);
    const tmp = path.join(os.tmpdir(), `gcwall_${Date.now()}_${crypto.randomBytes(4).toString('hex')}-enc`);
    fs.writeFileSync(tmp, enc.fileEnc);
    let directPath;
    try {
        const up = await conn.waUploadToServer(tmp, { mediaType: MEDIA_TYPE, fileEncSha256B64: enc.fileEncSha256.toString('base64'), timeoutMs: 60000 });
        directPath = up && up.directPath;
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    if (!directPath) throw new Error('wallpaper upload se directPath nahi mila');
    return sendThemeSetting(conn, jid, { customImage: { directPath, mediaKey: enc.mediaKey, fileEncSha256: enc.fileEncSha256, fileSha256: enc.fileSha256, dimLevel } });
}

async function selfCheck(conn) {
    const lines = [];
    let ver = '?'; try { ver = require('@whiskeysockets/baileys/package.json').version; } catch (_) {}
    lines.push(`📦 Baileys: ${ver}`);
    let protoOk = false;
    try {
        if (patchProtocolEncode()) {
            const out = Buffer.from(lib().proto.Message.ProtocolMessage.encode({ type: CHAT_THEME_SETTING, __chatThemeBytes: Buffer.from([8, 1]) }).finish());
            protoOk = out.toString('hex') === '1022f20102' + '0801';   // type=34, field30 len2 [08 01]
        }
    } catch (_) {}
    lines.push(`${protoOk ? '✅' : '❌'} proto patch (ChatThemeSetting field 30)`);
    lines.push(`${patchMediaMaps() ? '✅' : '❌'} media maps (chat-wallpaper-image)`);
    const mt = mediatypePatchState();
    lines.push(`${mt ? '✅' : (mt === null ? '⚠️' : '❌')} mediatype="chat_theme" patch${mt ? '' : mt === null ? ' (file padh nahi saka)' : ' (patch-baileys nahi laga — bot restart karo / PATCH log dekho)'}`);
    lines.push(`${typeof conn.relayMessage === 'function' ? '✅' : '❌'} relayMessage   ${typeof conn.waUploadToServer === 'function' ? '✅' : '❌'} waUploadToServer`);
    return lines.join('\n');
}

cmd({
    pattern: 'wallpapergc',
    alias: ['chatwallpaper', 'gcwallpaperchat'],
    desc: 'Photo par reply karke group ka chat wallpaper lagao (clear = hatao, check = test)',
    category: 'group',
    react: '🖼️',
    use: '.wallpapergc (photo par reply) | .wallpapergc 0.3 | .wallpapergc clear | .wallpapergc check',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const reply = ctx.reply;
    const from = ctx.from;
    try {
        if (!ctx.isGroup) return reply('⛔ Ye command sirf group mein chalti hai.');

        const args = String(ctx.q || (ctx.args && ctx.args.join(' ')) || '').trim().split(/\s+/).filter(Boolean);
        const first = (args[0] || '').toLowerCase();

        if (first === 'check') return reply('🔎 *wallpapergc check*\n' + await selfCheck(conn));

        if (!patchProtocolEncode() || !patchMediaMaps()) {
            return reply('❌ Is Baileys version mein wallpaper patch nahi laga (proto structure alag hai). `.wallpapergc check` chalao aur result bhejo.');
        }

        if (['clear', 'reset', 'remove', 'off', 'hata'].includes(first)) {
            await sendThemeSetting(conn, from, { clearTheme: true });
            return reply('✅ Group ka wallpaper hatane ka message bhej diya.');
        }

        let dim = 0;
        const dimArg = args.find(a => /^(0(\.\d+)?|1(\.0+)?)$/.test(a));
        if (dimArg !== undefined) dim = parseFloat(dimArg);
        const urlArg = args.find(a => /^https?:\/\//i.test(a));

        let image = null;
        const quoted = m && m.quoted;
        if (quoted && /image/i.test(quoted.mtype || '')) image = await quoted.download();
        else if (m && /image/i.test(m.mtype || '') && typeof m.download === 'function') image = await m.download();
        else if (urlArg) {
            const res = await fetch(urlArg);
            if (!res.ok) return reply('❌ URL se photo nahi mili (HTTP ' + res.status + ').');
            image = Buffer.from(await res.arrayBuffer());
        }
        if (!image || !image.length) {
            return reply('🖼️ Kisi *photo* par reply karke likho: *.wallpapergc*\nDim: *.wallpapergc 0.3*\nURL: *.wallpapergc https://...jpg*\nHatane ke liye: *.wallpapergc clear*');
        }
        if (image.length > 10 * 1024 * 1024) return reply('❌ Photo bohat badi hai (10MB se kam rakho).');

        try { await conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }); } catch (_) {}
        await setWallpaper(conn, from, image, dim);
        try { await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }); } catch (_) {}
        return reply('✅ Wallpaper ka message bhej diya 🖼️\n_Naye WhatsApp beta (shared chat themes) par hi nazar aata hai. Server accept kare ya na kare, bot ko confirmation nahi milti — group khol kar dekho._');
    } catch (e) {
        console.error('wallpapergc error:', e && e.stack || e);
        try { await conn.sendMessage(from, { react: { text: '❌', key: mek.key } }); } catch (_) {}
        return reply('❌ Wallpaper nahi laga: ' + String((e && e.message) || e).slice(0, 200));
    }
});

module.exports = { _buildThemeSetting: buildThemeSetting, _encryptWallpaper: encryptWallpaper, _varint: varint };
