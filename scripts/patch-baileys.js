// scripts/patch-baileys.js  (v18)
// WhatsApp ne linking flow badla (Jul 2026) aur Baileys 7.0.0-rc14 us se match nahi karta. Upstream ne abhi tak release nahi nikali,
// is liye ye script installed rc14 files mein upstream ke open PRs ka fix laga deti hai. Idempotent hai (dobara chalane se kuch nahi bigarta).
//
//   A) companion-refresh  (QR pairing)       upstream #2765 + #2749 + #2602   -> "Couldn't link device" (QR)
//   B) pair-nonce         (PAIRING CODE)     upstream #2872                   -> code milta hai magar phone "could not link device" deta hai
//   C) pair-spoof-id      (PAIRING CODE)     Android identity par code link karwana -> WhatsApp id 9 reject karta hai, id 1 accept karta hai
//   D) pair-web-identity  (PAIRING CODE)     fork (@pontalabs) jaisi WEB-consistent registration -> Android code link karwana; DEFAULT OFF (BAILEYS_PAIR_WEB_IDENTITY=1)
//   E) pair-display       (PAIRING CODE)     Android pairing display 'Chrome (Android)' (stablebail jaisa; stock 'Android (Chrome)' server reject karta hai)
//   F) pair-ua-device     (PAIRING CODE)     Android UA device 'Android' (stock hamesha 'Desktop' bhejta hai)
//   G) mex-nonjson        (CHANNELS)         mex.js: bare JSON.parse non-JSON server jawab par crash karta hai -> clear error + payload preview
//   H) pair-dynamic-macos-ua (PAIRING CODE)  v26: Safari/Mac tuple par MACOS UA (dyn/mac pairing mode) — DEFAULT ON, band: WA_DYNAMIC_PAIR=0
//   I) pair-android-safari-display/-id       WA_ANDROID_SAFARI_DISPLAY=1 experiment: Android registration, pairing display
//      (PAIRING CODE)                        'Safari (Mac OS)' + platform id '6' (WA_ANDROID_SAFARI_ID=1 se id '1'); DEFAULT OFF
//   J) pair-android-safari-class/-display/-id WA_ANDROID_SAFARI_CLASS=1 experiment B3: Android tuple/UA, DeviceProps
//      (PAIRING CODE)                        SAFARI + os 'Mac OS', display 'Safari (Mac OS)' + id '6'; DEFAULT OFF
//   K) newsletter-media-* (CHANNELS)         upstream #2199/#2434/#2562: channel media /mms paths se upload hoti thi,
//                                            server /o1/ directPath deta tha -> post channel par dikhti hi nahi (ACK 479).
//                                            Ab /newsletter/newsletter-* paths, image/video par server_thumb_gen=1,
//                                            thumbnailDirectPath/Sha256 proto mein, plaintext par mediatype.
//                                            Document upstream/WA-Web ke mutabiq /mms/document hi rehta hai.
//                                            K4-K6 upstream #2992 wala hissa: upload handle stanza ke media_id
//                                            attr mein, aur newsletter proto mein url field omit (sirf directPath).
//                                            Band karna ho: env BAILEYS_NEWSLETTER_MEDIA=0 (patch + runtime dono)
//   L) sticker-pack-*    (.premiumsticker)  rc14 getMediaType stickerPackMessage ko nahi pehchanta, is liye <enc> par
//                                            mediatype attr lagta hi nahi tha aur server pack chup-chaap drop kar deta tha
//                                            (type:'media' akela kaafi nahi; WA Web mediatype="sticker_pack" bhejta hai).
//                                            Saath mein Defaults ke MEDIA_PATH_MAP/HKDF maps mein sticker-pack types bake.
//                                            Band karna ho: BAILEYS_STICKER_PACK_MEDIATYPE=0 / BAILEYS_STICKER_PACK_MEDIA_MAPS=0
//
// v18 changes: (1) ab Dockerfile ke ilawa `npm install` (postinstall) aur har bot start (index.js) par bhi chalti hai, taake panel/Heroku/VPS
//              par bhi patch lage; (2) package.json ka path "exports" map ki wajah se na milay to bhi root dhoondh leti hai;
//              (3) har fix alag/atomic hai — ek anchor na mile to baqi lagte hain aur build crash nahi hota (PATCH_STRICT=1 se crash karwa sakte ho).
const fs = require('fs');
const path = require('path');

const OLD_MARK = '/* ahmad-patch:companion_reg_refresh */';   // v17 ka single marker (A ke teeno groups ke liye)
const STRICT = process.env.PATCH_STRICT === '1';

function findRoot() {
    const base = path.join(__dirname, '..');
    try { return path.dirname(require.resolve('@whiskeysockets/baileys/package.json', { paths: [base] })); } catch (_) {}
    try {
        let d = path.dirname(require.resolve('@whiskeysockets/baileys', { paths: [base] }));
        for (let i = 0; i < 6; i++, d = path.dirname(d)) {
            const pj = path.join(d, 'package.json');
            if (fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, 'utf8')).name === '@whiskeysockets/baileys') return d;
        }
    } catch (_) {}
    for (const b of [process.cwd(), base]) {
        const d = path.join(b, 'node_modules', '@whiskeysockets', 'baileys');
        if (fs.existsSync(path.join(d, 'package.json'))) return d;
    }
    return null;
}

// Har group: ek file, edits = [[from, to]] ; from string ya RegExp. Pura group tabhi lagta hai jab SAARE anchors milen.
const GROUPS = [
    {
        id: 'ack-me', file: 'lib/Socket/messages-recv.js', legacy: true,
        // #2749: login se pehle aane wale notification ko ack karte waqt TypeError (creds.me undefined) na aaye
        edits: [['buildAckStanza(node, errorCode, authState.creds.me.id)', 'buildAckStanza(node, errorCode, authState.creds.me?.id)']],
        doneIf: s => s.includes('authState.creds.me?.id)')
    },
    {
        id: 'linkcode-guard', file: 'lib/Socket/messages-recv.js', legacy: true,
        // #2602/#2872: link_code_companion_reg ki wo shakal jis mein primary_identity_pub nahi (shuruaati notification, stage nahi) => "Invalid buffer 400"
        edits: [[
            "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');",
            "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');\n                if (!linkCodeCompanionReg || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub')) { break; }"
        ]],
        doneIf: s => s.includes("'primary_identity_pub')) { break; }")
    },
    {
        id: 'companion-refresh', file: 'lib/Socket/socket.js', legacy: true,
        // #2765: WhatsApp purana adv secret retire kar deta hai -> naya secret banao, usi ref ka QR dobara dikhao
        edits: [
            ['    let qrTimer;\n', '    let qrTimer;\n    let currentPairRef;\n    let pairQrCtx;\n'],
            ['const advB64 = creds.advSecretKey;', 'const advB64 = creds.advSecretKey;\n        pairQrCtx = { noiseKeyB64, identityKeyB64 };'],
            [
                'const qr = buildPairingQRData(ref, noiseKeyB64, identityKeyB64, advB64, browser);',
                'currentPairRef = ref;\n            const qr = buildPairingQRData(ref, noiseKeyB64, identityKeyB64, creds.advSecretKey, browser);'
            ],
            [
                '    // device paired for the first time\n',
                `    ws.on('CB:notification,type:companion_reg_refresh', async () => {
        try {
            if (creds.me || !currentPairRef || !pairQrCtx) return;   // pairing-code flow / already paired: secret na badlo
            creds.advSecretKey = randomBytes(32).toString('base64');
            ev.emit('creds.update', { advSecretKey: creds.advSecretKey });
            const qr = buildPairingQRData(currentPairRef, pairQrCtx.noiseKeyB64, pairQrCtx.identityKeyB64, creds.advSecretKey, browser);
            ev.emit('connection.update', { qr });
        }
        catch (err) {
            logger.warn({ err }, 'companion_reg_refresh handling failed');
        }
    });
    // device paired for the first time
`
            ]
        ],
        doneIf: s => s.includes("CB:notification,type:companion_reg_refresh")
    },
    {
        id: 'pair-nonce', file: 'lib/Socket/socket.js', legacy: false,
        // #2872: requestPairingCode() link_code_pairing_nonce mein ASCII '0' (0x30) bhejta hai; server ko null byte (0x00) chahiye.
        // Isi wajah se code dikhta hai magar phone par "Couldn't link device" aata hai. Band karna ho: env BAILEYS_NONCE_PATCH=0
        edits: [[
            /(tag:\s*['"]link_code_pairing_nonce['"]\s*,\s*attrs:\s*\{\s*\}\s*,\s*content:\s*)(['"]0['"])/,
            '$1Buffer.alloc(1) /* ahmad-patch:pair-nonce */'
        ]],
        doneIf: s => /ahmad-patch:pair-nonce/.test(s) ||
            /link_code_pairing_nonce['"]\s*,\s*attrs:\s*\{\s*\}\s*,\s*content:\s*(Buffer\.alloc\(1\)|new Uint8Array\(1\)|Buffer\.from\(\[\s*0\s*\]\))/.test(s),
        skip: () => process.env.BAILEYS_NONCE_PATCH === '0'
    },
    {
        id: 'pair-spoof-id', file: 'lib/Utils/companion-reg-client-utils.js', legacy: false,
        // Android pairing code: WhatsApp link_code_companion_reg mein companion platform id 9 (OTHER_WEB_CLIENT) reject kar deta hai,
        // jabke id 1 (CHROME) accept karta hai. Dusre MD bots Android identity par bhi code link karwate hain — ye patch pairing code
        // bhejte waqt sirf Android tuple ke liye id '9' ko '1' kar deta hai; socket identity Android hi rehti hai (DeviceProps
        // ANDROID_PHONE, display "Android (Chrome)"), taake view-once media aaye. Handshake spoofing hai — server maan gaya to code
        // link hoga, na mana to code pehle jaisa hi nahi lagega (koi session nahi banta jab tak code link na ho). Band karna ho:
        // env BAILEYS_PAIR_SPOOF_ID=0
        edits: [[
            "export const getCompanionPlatformId = (browser) => {\n    return getCompanionWebClientType(browser).toString();\n};",
            "export const getCompanionPlatformId = (browser) => {\n    const id = getCompanionWebClientType(browser).toString();\n    if (browser && browser[1] === 'Android' && id === '9') { return '1'; } /* ahmad-patch:pair-spoof-id */\n    return id;\n};"
        ]],
        doneIf: s => /ahmad-patch:pair-spoof-id/.test(s) || /ahmad-patch:pair-android-safari-id/.test(s) || /ahmad-patch:pair-android-safari-class-id/.test(s),
        skip: () => process.env.BAILEYS_PAIR_SPOOF_ID === '0'
    },
    {
        id: 'pair-web-identity', file: 'lib/Utils/validate-connection.js', legacy: false,
        // pair-web-identity (EXPERIMENT, DEFAULT OFF): pair-spoof-id (pairing-code id '1') ke baad bhi Android code link nahi hua.
        // Deep fork-diff se pata chala ke kaam karne wali fork (@pontalabs) registration ke HAR machine-readable field mein WEB dikhti hai
        // (UA platform WEB, webInfo hamesha maujood, DeviceProps CHROME) — sirf pairing-code id '1' karna kaafi nahi tha; WhatsApp shayad
        // registration ke Android markers par gate karta hai. Ye patch validate-connection.js mein teeno jagah Android hata deta hai,
        // jabke Android tuple aur display string waise hi rehte hain, aur pair-spoof-id patch bhi ON rehta hai. historySyncConfig aur
        // version {10,15,7} companion object mein waise hi rehte hain (chhede nahi gaye). Chalu karna ho: env BAILEYS_PAIR_WEB_IDENTITY=1
        // (default OFF). HONEST LIMIT: agar code link ho gaya to session WEB-class hoga, is liye .vv shayad PHIR BHI nahi khulega —
        // pairing aur .vv ka test alag-alag karna hoga.
        edits: [
            [
                "        platform: config.browser[1].toLocaleLowerCase().includes('android')\n            ? proto.ClientPayload.UserAgent.Platform.ANDROID\n            : proto.ClientPayload.UserAgent.Platform.WEB,",
                "        platform: proto.ClientPayload.UserAgent.Platform.WEB, /* ahmad-patch:pair-web-identity */"
            ],
            [
                "    if (!config.browser[1].toLocaleLowerCase().includes('android')) {\n        payload.webInfo = getWebInfo(config);\n    }",
                "    payload.webInfo = getWebInfo(config); /* ahmad-patch:pair-web-identity */"
            ],
            [
                "    if (platformType === 'ANDROID') {\n        return proto.DeviceProps.PlatformType.ANDROID_PHONE;\n    }",
                "    /* ahmad-patch:pair-web-identity */"
            ]
        ],
        doneIf: s => /ahmad-patch:pair-web-identity/.test(s),
        skip: () => process.env.BAILEYS_PAIR_WEB_IDENTITY !== '1'
    },
    {
        id: 'pair-display', file: 'lib/Socket/socket.js', legacy: false,
        // Pairing display: stock rc14 hamesha `${browser[1]} (${browser[0]})` bhejta hai = 'Android (Chrome)'.
        // @qadeer-xtech/stablebail ke mutabiq server Android par ye order reject karta hai — uska display
        // Android-aware hai: `${browser[0]} (${browser[1]})` = 'Chrome (Android)'. Ye patch sirf display
        // badalta hai (id, nonce, stage, node order waise hi rehte hain); non-Android par kuch nahi badalta.
        // Band karna ho: env BAILEYS_PAIR_DISPLAY=0
        edits: [[
            "                            content: `${browser[1]} (${browser[0]})`",
            "                            content: browser[1].toLocaleLowerCase().includes('android') ? `${browser[0]} (${browser[1]})` : `${browser[1]} (${browser[0]})` /* ahmad-patch:pair-display */"
        ]],
        // safari-display marker bhi done mana jata hai: us expression ke andar
        // stock substring maujood hai, dobara replace karne se wo bigad jayega.
        doneIf: s => /ahmad-patch:pair-display/.test(s) || /ahmad-patch:pair-android-safari-display/.test(s) || /ahmad-patch:pair-android-safari-class-display/.test(s),
        skip: () => process.env.BAILEYS_PAIR_DISPLAY === '0'
    },
    {
        id: 'pair-ua-device', file: 'lib/Utils/validate-connection.js', legacy: false,
        // UA device: stock rc14 getUserAgent() hamesha device 'Desktop' bhejta hai, chahe identity Android ho.
        // stablebail Android par device 'Android' bhejta hai. Ye patch sirf device field badalta hai (platform,
        // osVersion, osBuildNumber aur baaki sab waise hi rehte hain); non-Android par 'Desktop' hi rehta hai.
        // Band karna ho: env BAILEYS_UA_DEVICE=0
        edits: [[
            "        device: 'Desktop',",
            "        device: config.browser[1].toLocaleLowerCase().includes('android') ? 'Android' : 'Desktop', /* ahmad-patch:pair-ua-device */"
        ]],
        doneIf: s => /ahmad-patch:pair-ua-device/.test(s),
        skip: () => process.env.BAILEYS_UA_DEVICE === '0'
    },
    {
        id: 'pair-dynamic-macos-ua', file: 'lib/Utils/validate-connection.js', legacy: false,
        // Dynamic-pair experiment (DEFAULT OFF, WA_DYNAMIC_PAIR=1): unregistered
        // socket Safari/macOS tuple se pair hoti hai, lekin stock rc14 us par
        // UA platform WEB + device Desktop + osVersion/build 0.1 bhejta hai.
        // Stablebail wali Safari presentation MACOS / Mac / 14.4.1 / 23E224 hai;
        // ye patch sirf wahi UA fields badalta hai. Runtime condition bhi env
        // + exact Safari tuple dono check karti hai, is liye patch node_modules
        // mein reh bhi jaye to gate OFF par purana UA behavior hi rahega.
        // Genuinely paired socket Android tuple leti hai, us par ye no-op hai.
        // pair-web-identity ke saath incompatible hai — dono ek saath ON mat karo.
        edits: [
            [
                "        platform: config.browser[1].toLocaleLowerCase().includes('android')\n            ? proto.ClientPayload.UserAgent.Platform.ANDROID\n            : proto.ClientPayload.UserAgent.Platform.WEB,",
                "        platform: config.browser[1].toLocaleLowerCase().includes('android')\n            ? proto.ClientPayload.UserAgent.Platform.ANDROID\n            : (process.env.WA_DYNAMIC_PAIR !== '0' && config.browser[0] === 'Mac OS' && config.browser[1] === 'Safari')\n                ? proto.ClientPayload.UserAgent.Platform.MACOS /* ahmad-patch:pair-dynamic-macos-ua */\n                : proto.ClientPayload.UserAgent.Platform.WEB,"
            ],
            [
                "        osVersion: '0.1',",
                "        osVersion: (process.env.WA_DYNAMIC_PAIR !== '0' && config.browser[0] === 'Mac OS' && config.browser[1] === 'Safari') ? '14.4.1' : '0.1', /* ahmad-patch:pair-dynamic-macos-ua */"
            ],
            [
                /        device: (?:'Desktop'|config\.browser\[1\]\.toLocaleLowerCase\(\)\.includes\('android'\) \? 'Android' : 'Desktop'),(?: \/\* ahmad-patch:pair-ua-device \*\/)?/,
                "        device: config.browser[1].toLocaleLowerCase().includes('android') ? 'Android' : ((process.env.WA_DYNAMIC_PAIR !== '0' && config.browser[0] === 'Mac OS' && config.browser[1] === 'Safari') ? 'Mac' : 'Desktop'), /* ahmad-patch:pair-dynamic-macos-ua */"
            ],
            [
                "        osBuildNumber: '0.1',",
                "        osBuildNumber: (process.env.WA_DYNAMIC_PAIR !== '0' && config.browser[0] === 'Mac OS' && config.browser[1] === 'Safari') ? '23E224' : '0.1', /* ahmad-patch:pair-dynamic-macos-ua */"
            ]
        ],
        doneIf: s => /ahmad-patch:pair-dynamic-macos-ua/.test(s),
        skip: () => process.env.WA_DYNAMIC_PAIR === '0' || process.env.BAILEYS_PAIR_WEB_IDENTITY === '1'
    },
    {
        id: 'pair-android-safari-display', file: 'lib/Socket/socket.js', legacy: false,
        // Android-Safari-display experiment (DEFAULT OFF, WA_ANDROID_SAFARI_DISPLAY=1):
        // registration poori Android rehti hai (view-once phone-class), sirf
        // pairing hello ka companion display 'Chrome (Android)' ki jagah
        // 'Safari (Mac OS)' jata hai. Hypothesis: Android-class registration
        // + Safari display presentation pairing gate ko zyada numbers par
        // pass karti hai ("Jawad MD" observation: display Safari/macOS,
        // pairing bhi, .vv bhi). Runtime env check hai — patch node_modules
        // mein reh bhi jaye to gate OFF par aaj wali exact presentation
        // ('Chrome (Android)', ya BAILEYS_PAIR_DISPLAY=0 ho to stock order)
        // hi jayegi. Non-Android tuple (dynamic Safari-pair samet) par
        // stock display hi rehta hai — wahan ye no-op hai.
        // Anchor stock aur pair-display-patched dono shaklein qabool karta hai.
        edits: [[
            /content: (?:`\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)`|browser\[1\]\.toLocaleLowerCase\(\)\.includes\('android'\) \? `\$\{browser\[0\]\} \(\$\{browser\[1\]\}\)` : `\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)`(?: \/\* ahmad-patch:pair-display \*\/)?)/,
            "content: browser[1].toLocaleLowerCase().includes('android') ? (process.env.WA_ANDROID_SAFARI_DISPLAY === '1' ? 'Safari (Mac OS)' : (process.env.BAILEYS_PAIR_DISPLAY === '0' ? `${browser[1]} (${browser[0]})` : `${browser[0]} (${browser[1]})`)) : `${browser[1]} (${browser[0]})` /* ahmad-patch:pair-android-safari-display */"
        ]],
        doneIf: s => /ahmad-patch:pair-android-safari-display/.test(s) || /ahmad-patch:pair-android-safari-class-display/.test(s),
        skip: () => process.env.WA_ANDROID_SAFARI_DISPLAY !== '1'
    },
    {
        id: 'pair-android-safari-id', file: 'lib/Utils/companion-reg-client-utils.js', legacy: false,
        // Upar wale experiment ka platform-id hissa: Android tuple par stock
        // id '9' ki jagah aaj pair-spoof-id se '1' jata hai. Experiment ON ho
        // to id display ke saath consistent '6' (SAFARI) jata hai;
        // WA_ANDROID_SAFARI_ID=1 se id '1' (CHROME) force kar sakte ho —
        // dono variants test ke liye document kiye gaye hain, default '6'.
        // Runtime env check: gate OFF par aaj wala exact behavior ('1', ya
        // BAILEYS_PAIR_SPOOF_ID=0 ho to stock id) hi rahega, patch reh bhi
        // jaye to. Anchor stock aur pair-spoof-id-patched dono shaklein
        // qabool karta hai.
        edits: [[
            /export const getCompanionPlatformId = \(browser\) => \{\n(?:    return getCompanionWebClientType\(browser\)\.toString\(\);\n|    const id = getCompanionWebClientType\(browser\)\.toString\(\);\n    if \(browser && browser\[1\] === 'Android' && id === '9'\) \{ return '1'; \}(?: \/\* ahmad-patch:pair-spoof-id \*\/)?\n    return id;\n)\};/,
            "export const getCompanionPlatformId = (browser) => {\n    const id = getCompanionWebClientType(browser).toString();\n    if (browser && browser[1] === 'Android' && id === '9') { return process.env.WA_ANDROID_SAFARI_DISPLAY === '1' ? (process.env.WA_ANDROID_SAFARI_ID === '1' ? '1' : '6') : (process.env.BAILEYS_PAIR_SPOOF_ID === '0' ? id : '1'); } /* ahmad-patch:pair-android-safari-id */\n    return id;\n};"
        ]],
        doneIf: s => /ahmad-patch:pair-android-safari-id/.test(s) || /ahmad-patch:pair-android-safari-class-id/.test(s),
        skip: () => process.env.WA_ANDROID_SAFARI_DISPLAY !== '1'
    },
    {
        id: 'pair-android-safari-class', file: 'lib/Utils/validate-connection.js', legacy: false,
        // B3 experiment (DEFAULT OFF, WA_ANDROID_SAFARI_CLASS=1): B1 sirf
        // display/id badal kar live fail hua (516 -> 401; Linked Devices
        // naam 'Android Chrome' hi raha = rendered naam DeviceProps se
        // banta hai). Jawad MD rendered 'Safari (Mac OS)' + .vv chalta hai
        // => DeviceProps platformType SAFARI (enum 5) + os 'Mac OS', lekin
        // tuple ['Chrome','Android',''] wahi, is liye UA ANDROID/Android
        // aur webInfo nahi (view-once bundle). Ye patch SIRF registration
        // companion object ke os/platformType pin karta hai (Android tuple
        // par hi); historySyncConfig/version/requireFullSync waise hi.
        // LOGIN: DeviceProps login node mein jata hi nahi (sirf UA), is
        // liye maujooda paired Android sessions par gate ON se kuch nahi
        // badalta; asar sirf nayi registrations par hai. Runtime env
        // check: patch reh bhi jaye to gate OFF par aaj wali exact
        // presentation (os browser[0]='Chrome', ANDROID_PHONE) hi jayegi.
        // pair-web-identity ke saath incompatible — dono ON mat karo.
        edits: [
            [
                "        os: config.browser[0],",
                "        os: (process.env.WA_ANDROID_SAFARI_CLASS === '1' && config.browser[1] === 'Android') ? 'Mac OS' : config.browser[0], /* ahmad-patch:pair-android-safari-class */"
            ],
            [
                "        platformType: getPlatformType(config.browser[1]),",
                "        platformType: (process.env.WA_ANDROID_SAFARI_CLASS === '1' && config.browser[1] === 'Android') ? proto.DeviceProps.PlatformType.SAFARI : getPlatformType(config.browser[1]), /* ahmad-patch:pair-android-safari-class */"
            ]
        ],
        doneIf: s => /ahmad-patch:pair-android-safari-class(?!-)/.test(s),
        skip: () => process.env.WA_ANDROID_SAFARI_CLASS !== '1' || process.env.BAILEYS_PAIR_WEB_IDENTITY === '1'
    },
    {
        id: 'pair-android-safari-class-display', file: 'lib/Socket/socket.js', legacy: false,
        // B3 ka display hissa: B3 gate AKELA poori presentation deta hai
        // (B1 gate zaroori nahi). Android tuple par display
        // 'Safari (Mac OS)' jab DISPLAY ya CLASS gate ON ho; dono OFF hon
        // to aaj wala exact display ('Chrome (Android)', ya
        // BAILEYS_PAIR_DISPLAY=0 ho to stock order). Non-Android tuple
        // (dynamic Safari-pair samet) par stock display — no-op.
        // Anchor stock / pair-display / B1 teeno shaklein qabool karta hai.
        edits: [[
            /content: (?:`\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)`|browser\[1\]\.toLocaleLowerCase\(\)\.includes\('android'\) \? `\$\{browser\[0\]\} \(\$\{browser\[1\]\}\)` : `\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)`(?: \/\* ahmad-patch:pair-display \*\/)?|browser\[1\]\.toLocaleLowerCase\(\)\.includes\('android'\) \? \(process\.env\.WA_ANDROID_SAFARI_DISPLAY === '1' \? 'Safari \(Mac OS\)' : \(process\.env\.BAILEYS_PAIR_DISPLAY === '0' \? `\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)` : `\$\{browser\[0\]\} \(\$\{browser\[1\]\}\)`\)\) : `\$\{browser\[1\]\} \(\$\{browser\[0\]\}\)`(?: \/\* ahmad-patch:pair-android-safari-display \*\/)?)/,
            "content: browser[1].toLocaleLowerCase().includes('android') ? ((process.env.WA_ANDROID_SAFARI_DISPLAY === '1' || process.env.WA_ANDROID_SAFARI_CLASS === '1') ? 'Safari (Mac OS)' : (process.env.BAILEYS_PAIR_DISPLAY === '0' ? `${browser[1]} (${browser[0]})` : `${browser[0]} (${browser[1]})`)) : `${browser[1]} (${browser[0]})` /* ahmad-patch:pair-android-safari-class-display */"
        ]],
        doneIf: s => /ahmad-patch:pair-android-safari-class-display/.test(s),
        skip: () => process.env.WA_ANDROID_SAFARI_CLASS !== '1'
    },
    {
        id: 'pair-android-safari-class-id', file: 'lib/Utils/companion-reg-client-utils.js', legacy: false,
        // B3 ka platform-id hissa: Android tuple par id '6' (SAFARI) jab
        // DISPLAY ya CLASS gate ON ho; WA_ANDROID_SAFARI_ID=1 se id '1'
        // force. Dono gate OFF hon to aaj wala exact behavior ('1', ya
        // BAILEYS_PAIR_SPOOF_ID=0 ho to stock id). Anchor stock /
        // pair-spoof-id / B1 teeno shaklein qabool karta hai.
        edits: [[
            /export const getCompanionPlatformId = \(browser\) => \{\n(?:    return getCompanionWebClientType\(browser\)\.toString\(\);\n|    const id = getCompanionWebClientType\(browser\)\.toString\(\);\n    if \(browser && browser\[1\] === 'Android' && id === '9'\) \{ return '1'; \}(?: \/\* ahmad-patch:pair-spoof-id \*\/)?\n    return id;\n|    const id = getCompanionWebClientType\(browser\)\.toString\(\);\n    if \(browser && browser\[1\] === 'Android' && id === '9'\) \{ return process\.env\.WA_ANDROID_SAFARI_DISPLAY === '1' \? \(process\.env\.WA_ANDROID_SAFARI_ID === '1' \? '1' : '6'\) : \(process\.env\.BAILEYS_PAIR_SPOOF_ID === '0' \? id : '1'\); \}(?: \/\* ahmad-patch:pair-android-safari-id \*\/)?\n    return id;\n)\};/,
            "export const getCompanionPlatformId = (browser) => {\n    const id = getCompanionWebClientType(browser).toString();\n    if (browser && browser[1] === 'Android' && id === '9') { return (process.env.WA_ANDROID_SAFARI_DISPLAY === '1' || process.env.WA_ANDROID_SAFARI_CLASS === '1') ? (process.env.WA_ANDROID_SAFARI_ID === '1' ? '1' : '6') : (process.env.BAILEYS_PAIR_SPOOF_ID === '0' ? id : '1'); } /* ahmad-patch:pair-android-safari-class-id */\n    return id;\n};"
        ]],
        doneIf: s => /ahmad-patch:pair-android-safari-class-id/.test(s),
        skip: () => process.env.WA_ANDROID_SAFARI_CLASS !== '1'
    },
    {
        id: 'chat-theme-mediatype', file: 'lib/Socket/messages-send.js', legacy: false,
        // .wallpapergc (plugins2/wallpapergc.js): davexbaileys/plogme chat-theme message ke enc node par mediatype="chat_theme" lagate hain.
        // rc14 ka getMediaType() is message ko '' deta hai, is liye function ke shuru mein ek check jodte hain. Band karna ho: BAILEYS_WALLPAPER_PATCH=0
        edits: [[
            /(const getMediaType\s*=\s*\(\s*message\s*\)\s*=>\s*\{)/,
            "$1\n        if (message && message.protocolMessage && (message.protocolMessage.__chatThemeBytes || message.protocolMessage.chatThemeSetting)) { return 'chat_theme'; } /* ahmad-patch:chat-theme-mediatype */"
        ]],
        doneIf: s => /ahmad-patch:chat-theme-mediatype/.test(s),
        skip: () => process.env.BAILEYS_WALLPAPER_PATCH === '0'
    },
    {
        id: 'mex-nonjson', file: 'lib/Socket/mex.js', legacy: false,
        // mex.js executeWMexQuery: stock rc14 bare JSON.parse karta hai — server jab
        // non-JSON result bheje (channel metadata invite lookup: 'Bz12036340...' jaisa
        // jawab), to SyntaxError 'Unexpected token' aata hai aur asal payload nazar
        // nahi aata. Ye patch sirf error ko saaf karta hai (preview ke saath) — lookup
        // ka behavior nahi badalta. Band karna ho: env BAILEYS_MEX_NONJSON=0
        edits: [[
            "        const data = JSON.parse(child.content.toString());",
            "        let data; try { data = JSON.parse(child.content.toString()); } catch (e) { throw new Boom('newsletter metadata: server returned non-JSON result: ' + String(child.content.toString()).slice(0, 200), { statusCode: 400, data: { preview: String(child.content.toString()).slice(0, 200) } }); } /* ahmad-patch:mex-nonjson */"
        ]],
        doneIf: s => /ahmad-patch:mex-nonjson/.test(s),
        skip: () => process.env.BAILEYS_MEX_NONJSON === '0'
    },
    {
        id: 'newsletter-media-upload', file: 'lib/Utils/messages-media.js', legacy: false,
        // K1: getWAUploadToServer newsletter flag qabool kare; channel upload
        // /newsletter/newsletter-{audio,gif,image,ptt,ptv,sticker,video} par
        // jaye (upstream current map), image/video par server_thumb_gen=1,
        // aur jawab ka thumbnail_info wapas mile. Document map mein nahi —
        // WA Web channel document /mms/document par hi bhejta hai.
        edits: [
            [
                '    return async (filePath, { mediaType, fileEncSha256B64, timeoutMs }) => {',
                '    return async (filePath, { mediaType, fileEncSha256B64, timeoutMs, newsletter }) => { /* ahmad-patch:newsletter-media-upload */'
            ],
            [
                '            const url = `https://${hostname}${MEDIA_PATH_MAP[mediaType]}/${fileEncSha256B64}?auth=${auth}&token=${fileEncSha256B64}`;',
                "            const __nlPaths = { audio: '/newsletter/newsletter-audio', gif: '/newsletter/newsletter-gif', image: '/newsletter/newsletter-image', ptt: '/newsletter/newsletter-ptt', ptv: '/newsletter/newsletter-ptv', sticker: '/newsletter/newsletter-sticker', video: '/newsletter/newsletter-video' }; /* ahmad-patch:newsletter-media-upload */\n" +
                "            const __nl = newsletter && process.env.BAILEYS_NEWSLETTER_MEDIA !== '0';\n" +
                '            const __mediaPath = (__nl ? __nlPaths[mediaType] : undefined) || MEDIA_PATH_MAP[mediaType];\n' +
                "            const url = `https://${hostname}${__mediaPath}/${fileEncSha256B64}?auth=${auth}&token=${fileEncSha256B64}${__nl && (mediaType === 'image' || mediaType === 'video') ? '&server_thumb_gen=1' : ''}`;"
            ],
            [
                '                    urls = {\n                        mediaUrl: result.url,\n                        directPath: result.direct_path,\n                        meta_hmac: result.meta_hmac,\n                        fbid: result.fbid,\n                        ts: result.ts\n                    };',
                '                    urls = {\n                        mediaUrl: result.url,\n                        directPath: result.direct_path,\n                        meta_hmac: result.meta_hmac,\n                        fbid: result.fbid,\n                        ts: result.ts,\n' +
                '                        ...(result.thumbnail_info?.thumbnail_direct_path ? { thumbnailDirectPath: result.thumbnail_info.thumbnail_direct_path, thumbnailSha256: result.thumbnail_info.thumbnail_sha256 } : {}) /* ahmad-patch:newsletter-media-upload */\n' +
                '                    };'
            ]
        ],
        doneIf: s => /ahmad-patch:newsletter-media-upload/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'newsletter-media-prepare', file: 'lib/Utils/messages.js', legacy: false,
        // K2: prepareWAMessageMedia ki newsletter branch upload ko
        // newsletter:true + sahi uploadType (ptt/gif/ptv) de, server
        // thumbnail proto mein lagaye. url upstream ki tarah rehta hai.
        // Channel media mediaCache se bhi na aaye (cached chat proto
        // encrypted hota hai, channel par nahi chalta).
        edits: [
            [
                "    const cacheableKey = typeof uploadData.media === 'object' &&\n        'url' in uploadData.media &&\n        !!uploadData.media.url &&\n        !!options.mediaCache &&\n        mediaType + ':' + uploadData.media.url.toString();",
                "    const cacheableKey = typeof uploadData.media === 'object' &&\n        'url' in uploadData.media &&\n        !!uploadData.media.url &&\n        !!options.mediaCache &&\n        !(options.jid && isJidNewsletter(options.jid)) && /* ahmad-patch:newsletter-media-prepare */\n        mediaType + ':' + uploadData.media.url.toString();"
            ],
            [
                '        const { mediaUrl, directPath } = await options.upload(filePath, {\n            fileEncSha256B64: fileSha256B64,\n            mediaType: mediaType,\n            timeoutMs: options.mediaUploadTimeoutMs\n        });',
                "        const __uploadType = mediaType === 'video' ? (uploadData.ptv ? 'ptv' : uploadData.gifPlayback ? 'gif' : 'video') : (mediaType === 'audio' && uploadData.ptt ? 'ptt' : mediaType); /* ahmad-patch:newsletter-media-prepare */\n" +
                '        const { mediaUrl, directPath, thumbnailDirectPath, thumbnailSha256 } = await options.upload(filePath, {\n            fileEncSha256B64: fileSha256B64,\n            mediaType: __uploadType,\n            timeoutMs: options.mediaUploadTimeoutMs,\n            newsletter: true\n        });'
            ],
            [
                '            [`${mediaType}Message`]: MessageTypeProto[mediaType].fromObject({\n                url: mediaUrl,\n                directPath,\n                fileSha256,\n                fileLength,\n                ...uploadData,\n                media: undefined\n            })',
                '            [`${mediaType}Message`]: MessageTypeProto[mediaType].fromObject({\n                url: mediaUrl,\n                directPath,\n                fileSha256,\n                fileLength,\n' +
                "                ...(thumbnailDirectPath && thumbnailSha256 ? { thumbnailDirectPath, thumbnailSha256: Buffer.from(thumbnailSha256, 'base64') } : {}), /* ahmad-patch:newsletter-media-prepare */\n" +
                '                ...uploadData,\n                media: undefined\n            })'
            ]
        ],
        doneIf: s => /ahmad-patch:newsletter-media-prepare/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'newsletter-plaintext-mediatype', file: 'lib/Socket/messages-send.js', legacy: false,
        // K3: channel stanza ke plaintext node par mediatype attr
        // (upstream NEWSLETTER_MEDIA_TYPES wali list; text par khali).
        edits: [[
            "                binaryNodeContent.push({\n                    tag: 'plaintext',\n                    attrs: {},\n                    content: bytes\n                });",
            "                binaryNodeContent.push({\n                    tag: 'plaintext',\n                    attrs: (process.env.BAILEYS_NEWSLETTER_MEDIA !== '0' && ['audio', 'document', 'gif', 'image', 'ptt', 'ptv', 'sticker', 'url', 'vcard', 'video'].includes(mediaType)) ? { mediatype: mediaType } : {}, /* ahmad-patch:newsletter-plaintext-mediatype */\n                    content: bytes\n                });"
        ]],
        doneIf: s => /ahmad-patch:newsletter-plaintext-mediatype/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'newsletter-media-handle', file: 'lib/Utils/messages-media.js', legacy: false,
        // K4 (upstream #2992): upload jawab ka handle aage bhejo — yahi
        // handle message stanza ka media_id banta hai (K6). Bina is ke
        // server media ko post se jod nahi pata, post khali/grey aati hai.
        edits: [[
            "                        ...(result.thumbnail_info?.thumbnail_direct_path ? { thumbnailDirectPath: result.thumbnail_info.thumbnail_direct_path, thumbnailSha256: result.thumbnail_info.thumbnail_sha256 } : {}) /* ahmad-patch:newsletter-media-upload */",
            "                        ...(result.thumbnail_info?.thumbnail_direct_path ? { thumbnailDirectPath: result.thumbnail_info.thumbnail_direct_path, thumbnailSha256: result.thumbnail_info.thumbnail_sha256 } : {}),\n" +
            "                        handle: result.handle /* ahmad-patch:newsletter-media-handle */"
        ]],
        doneIf: s => /ahmad-patch:newsletter-media-handle/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'newsletter-media-url-omit', file: 'lib/Utils/messages.js', legacy: false,
        // K5 (upstream #2992/#2434): newsletter proto mein url field OMIT
        // karo (WA Web sirf directPath bhejta hai; url rehne par client
        // galat jagah se download try karta hai aur media dikhti nahi).
        // Saath handle ko messageId ke naam registry mein rakho taake
        // relay (K6) usay stanza media_id mein laga sake — proto object
        // par extra field WAProto.Message.create gira deta hai.
        edits: [
            [
                '        const { mediaUrl, directPath, thumbnailDirectPath, thumbnailSha256 } = await options.upload(filePath, {',
                '        const { mediaUrl, directPath, thumbnailDirectPath, thumbnailSha256, handle: __nlHandle } = await options.upload(filePath, { /* ahmad-patch:newsletter-media-url-omit */'
            ],
            [
                '            [`${mediaType}Message`]: MessageTypeProto[mediaType].fromObject({\n                url: mediaUrl,\n                directPath,\n                fileSha256,\n                fileLength,\n' +
                "                ...(thumbnailDirectPath && thumbnailSha256 ? { thumbnailDirectPath, thumbnailSha256: Buffer.from(thumbnailSha256, 'base64') } : {}), /* ahmad-patch:newsletter-media-prepare */\n" +
                '                ...uploadData,\n                media: undefined\n            })',
                '            [`${mediaType}Message`]: MessageTypeProto[mediaType].fromObject({\n                directPath,\n                fileSha256,\n                fileLength,\n' +
                "                ...(thumbnailDirectPath && thumbnailSha256 ? { thumbnailDirectPath, thumbnailSha256: Buffer.from(thumbnailSha256, 'base64') } : {}), /* ahmad-patch:newsletter-media-prepare */\n" +
                "                ...uploadData,\n                url: process.env.BAILEYS_NEWSLETTER_MEDIA === '0' ? mediaUrl : undefined, /* ahmad-patch:newsletter-media-url-omit */\n                media: undefined\n            })"
            ],
            [
                '        if (obj.stickerMessage) {\n            obj.stickerMessage.stickerSentTs = Date.now();\n        }',
                '        if (obj.stickerMessage) {\n            obj.stickerMessage.stickerSentTs = Date.now();\n        }\n' +
                "        if (__nlHandle && process.env.BAILEYS_NEWSLETTER_MEDIA !== '0') { const __reg = globalThis.__ahmadNewsletterMediaHandles || (globalThis.__ahmadNewsletterMediaHandles = new Map()); __reg.set(options.messageId || directPath, __nlHandle); if (__reg.size > 200) __reg.delete(__reg.keys().next().value); } /* ahmad-patch:newsletter-media-url-omit */"
            ]
        ],
        doneIf: s => /ahmad-patch:newsletter-media-url-omit/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'newsletter-media-id', file: 'lib/Socket/messages-send.js', legacy: false,
        // K6 (upstream #2992): newsletter message stanza par media_id =
        // upload handle (whatsmeow sendNewsletter attrs["media_id"]).
        // mediatype plaintext node par K3 pehle hi lagata hai.
        edits: [[
            "                const stanza = {\n                    tag: 'message',\n                    attrs: {\n                        to: jid,\n                        id: msgId,\n                        type: getMessageType(message),\n                        ...(additionalAttributes || {})\n                    },\n                    content: binaryNodeContent\n                };",
            "                const __nlReg = globalThis.__ahmadNewsletterMediaHandles; /* ahmad-patch:newsletter-media-id */\n" +
            "                const __nlDirectPath = (message.audioMessage || message.videoMessage || message.imageMessage || message.documentMessage || message.stickerMessage || message.ptvMessage || {}).directPath;\n" +
            "                const __nlMediaId = (process.env.BAILEYS_NEWSLETTER_MEDIA !== '0' && __nlReg) ? (__nlReg.get(msgId) || (__nlDirectPath && __nlReg.get(__nlDirectPath))) : undefined;\n" +
            "                if (__nlReg) { __nlReg.delete(msgId); if (__nlDirectPath) __nlReg.delete(__nlDirectPath); }\n" +
            "                const stanza = {\n                    tag: 'message',\n                    attrs: {\n                        to: jid,\n                        id: msgId,\n                        type: getMessageType(message),\n                        ...(additionalAttributes || {}),\n                        ...(__nlMediaId ? { media_id: __nlMediaId } : {})\n                    },\n                    content: binaryNodeContent\n                };"
        ]],
        doneIf: s => /ahmad-patch:newsletter-media-id/.test(s),
        skip: () => process.env.BAILEYS_NEWSLETTER_MEDIA === '0'
    },
    {
        id: 'sticker-premium', file: 'WAProto/index.js', legacy: false,
        // .premiumsticker: WhatsApp ke StickerMessage mein premium field
        // (24, int32) hai jo stock rc14 proto mein nahi (aakhri field 23
        // mediaKeyDomain). Bina is ke {sticker, premium:1} ka flag encode
        // mein gir jata hai. Sirf StickerMessage mein field jodte hain.
        // Band karna ho: BAILEYS_STICKER_PREMIUM=0
        edits: [
            [
                '            StickerMessage.prototype.mediaKeyDomain = null;',
                '            StickerMessage.prototype.mediaKeyDomain = null;\n            StickerMessage.prototype.premium = null; /* ahmad-patch:sticker-premium */'
            ],
            [
                '                if (m.isLottie != null && Object.hasOwnProperty.call(m, "isLottie"))\n                    w.uint32(168).bool(m.isLottie);\n                if (m.accessibilityLabel != null && Object.hasOwnProperty.call(m, "accessibilityLabel"))\n                    w.uint32(178).string(m.accessibilityLabel);\n                if (m.mediaKeyDomain != null && Object.hasOwnProperty.call(m, "mediaKeyDomain"))\n                    w.uint32(184).int32(m.mediaKeyDomain);',
                '                if (m.isLottie != null && Object.hasOwnProperty.call(m, "isLottie"))\n                    w.uint32(168).bool(m.isLottie);\n                if (m.accessibilityLabel != null && Object.hasOwnProperty.call(m, "accessibilityLabel"))\n                    w.uint32(178).string(m.accessibilityLabel);\n                if (m.mediaKeyDomain != null && Object.hasOwnProperty.call(m, "mediaKeyDomain"))\n                    w.uint32(184).int32(m.mediaKeyDomain);\n                if (m.premium != null && Object.hasOwnProperty.call(m, "premium"))\n                    w.uint32(192).int32(m.premium);'
            ],
            [
                '                    case 21: {\n                            m.isLottie = r.bool();\n                            break;\n                        }\n                    case 22: {\n                            m.accessibilityLabel = r.string();\n                            break;\n                        }\n                    case 23: {\n                            m.mediaKeyDomain = r.int32();\n                            break;\n                        }',
                '                    case 21: {\n                            m.isLottie = r.bool();\n                            break;\n                        }\n                    case 22: {\n                            m.accessibilityLabel = r.string();\n                            break;\n                        }\n                    case 23: {\n                            m.mediaKeyDomain = r.int32();\n                            break;\n                        }\n                    case 24: {\n                            m.premium = r.int32();\n                            break;\n                        }'
            ],
            [
                '                if (d.isLottie != null) {\n                    m.isLottie = Boolean(d.isLottie);\n                }\n                if (d.accessibilityLabel != null) {\n                    m.accessibilityLabel = String(d.accessibilityLabel);\n                }\n                switch (d.mediaKeyDomain) {',
                '                if (d.isLottie != null) {\n                    m.isLottie = Boolean(d.isLottie);\n                }\n                if (d.accessibilityLabel != null) {\n                    m.accessibilityLabel = String(d.accessibilityLabel);\n                }\n                if (d.premium != null) {\n                    m.premium = d.premium | 0;\n                }\n                switch (d.mediaKeyDomain) {'
            ],
            [
                '                if (m.isLottie != null && m.hasOwnProperty("isLottie")) {\n                    d.isLottie = m.isLottie;\n                    if (o.oneofs)\n                        d._isLottie = "isLottie";\n                }\n                if (m.accessibilityLabel != null && m.hasOwnProperty("accessibilityLabel")) {\n                    d.accessibilityLabel = m.accessibilityLabel;\n                    if (o.oneofs)\n                        d._accessibilityLabel = "accessibilityLabel";\n                }',
                '                if (m.isLottie != null && m.hasOwnProperty("isLottie")) {\n                    d.isLottie = m.isLottie;\n                    if (o.oneofs)\n                        d._isLottie = "isLottie";\n                }\n                if (m.accessibilityLabel != null && m.hasOwnProperty("accessibilityLabel")) {\n                    d.accessibilityLabel = m.accessibilityLabel;\n                    if (o.oneofs)\n                        d._accessibilityLabel = "accessibilityLabel";\n                }\n                if (m.premium != null && m.hasOwnProperty("premium")) {\n                    d.premium = m.premium;\n                    if (o.oneofs)\n                        d._premium = "premium";\n                }'
            ]
        ],
        doneIf: s => /ahmad-patch:sticker-premium/.test(s),
        skip: () => process.env.BAILEYS_STICKER_PREMIUM === '0'
    },
    {
        id: 'sticker-pack-premium', file: 'WAProto/index.js', legacy: false,
        // .premiumsticker pack: StickerPackMessage ke nested Sticker mein
        // premium field (7, int32) upstream proto mein hai magar stock
        // rc14 mein nahi (aakhri field 6 mimetype). Bina is ke pack ki har
        // sticker entry ka premium:1 encode mein gir jata hai.
        // Band karna ho: BAILEYS_STICKER_PACK_PREMIUM=0
        edits: [
            [
                '                Sticker.prototype.mimetype = null;',
                '                Sticker.prototype.mimetype = null;\n                Sticker.prototype.premium = null; /* ahmad-patch:sticker-pack-premium */'
            ],
            [
                '                    if (m.isLottie != null && Object.hasOwnProperty.call(m, "isLottie"))\n                        w.uint32(40).bool(m.isLottie);\n                    if (m.mimetype != null && Object.hasOwnProperty.call(m, "mimetype"))\n                        w.uint32(50).string(m.mimetype);',
                '                    if (m.isLottie != null && Object.hasOwnProperty.call(m, "isLottie"))\n                        w.uint32(40).bool(m.isLottie);\n                    if (m.mimetype != null && Object.hasOwnProperty.call(m, "mimetype"))\n                        w.uint32(50).string(m.mimetype);\n                    if (m.premium != null && Object.hasOwnProperty.call(m, "premium"))\n                        w.uint32(56).int32(m.premium);'
            ],
            [
                '                        case 5: {\n                                m.isLottie = r.bool();\n                                break;\n                            }\n                        case 6: {\n                                m.mimetype = r.string();\n                                break;\n                            }',
                '                        case 5: {\n                                m.isLottie = r.bool();\n                                break;\n                            }\n                        case 6: {\n                                m.mimetype = r.string();\n                                break;\n                            }\n                        case 7: {\n                                m.premium = r.int32();\n                                break;\n                            }'
            ],
            [
                '                    if (d.isLottie != null) {\n                        m.isLottie = Boolean(d.isLottie);\n                    }\n                    if (d.mimetype != null) {\n                        m.mimetype = String(d.mimetype);\n                    }',
                '                    if (d.isLottie != null) {\n                        m.isLottie = Boolean(d.isLottie);\n                    }\n                    if (d.mimetype != null) {\n                        m.mimetype = String(d.mimetype);\n                    }\n                    if (d.premium != null) {\n                        m.premium = d.premium | 0;\n                    }'
            ],
            [
                '                    if (m.isLottie != null && m.hasOwnProperty("isLottie")) {\n                        d.isLottie = m.isLottie;\n                        if (o.oneofs)\n                            d._isLottie = "isLottie";\n                    }\n                    if (m.mimetype != null && m.hasOwnProperty("mimetype")) {\n                        d.mimetype = m.mimetype;\n                        if (o.oneofs)\n                            d._mimetype = "mimetype";\n                    }',
                '                    if (m.isLottie != null && m.hasOwnProperty("isLottie")) {\n                        d.isLottie = m.isLottie;\n                        if (o.oneofs)\n                            d._isLottie = "isLottie";\n                    }\n                    if (m.mimetype != null && m.hasOwnProperty("mimetype")) {\n                        d.mimetype = m.mimetype;\n                        if (o.oneofs)\n                            d._mimetype = "mimetype";\n                    }\n                    if (m.premium != null && m.hasOwnProperty("premium")) {\n                        d.premium = m.premium;\n                        if (o.oneofs)\n                            d._premium = "premium";\n                    }'
            ]
        ],
        doneIf: s => /ahmad-patch:sticker-pack-premium/.test(s) || /Sticker\.prototype\.premium/.test(s),
        skip: () => process.env.BAILEYS_STICKER_PACK_PREMIUM === '0'
    },
    {
        id: 'sticker-pack-mediatype', file: 'lib/Socket/messages-send.js', legacy: false,
        // .premiumsticker pack: rc14 ka getMediaType() stickerPackMessage ko
        // nahi pehchanta, '' deta hai, is liye <enc> node par mediatype attr
        // lagta hi nahi aur server media message chup-chaap drop kar deta
        // hai (koi error nahi, fallback bhi nahi chalta tha). WA Web is par
        // mediatype="sticker_pack" bhejta hai. chat-theme-mediatype wala hi
        // tareeqa: function ke shuru mein check. Runtime env check bhi hai,
        // taake bake ho jane ke baad bhi band ho sake.
        // Band karna ho: BAILEYS_STICKER_PACK_MEDIATYPE=0
        edits: [[
            /(const getMediaType\s*=\s*\(\s*message\s*\)\s*=>\s*\{)/,
            "$1\n        if (process.env.BAILEYS_STICKER_PACK_MEDIATYPE !== '0' && message && message.stickerPackMessage) { return 'sticker_pack'; } /* ahmad-patch:sticker-pack-mediatype */"
        ]],
        doneIf: s => /ahmad-patch:sticker-pack-mediatype/.test(s),
        skip: () => process.env.BAILEYS_STICKER_PACK_MEDIATYPE === '0'
    },
    {
        id: 'sticker-pack-media-maps', file: 'lib/Defaults/index.js', legacy: false,
        // .premiumsticker pack upload: rc14 ke MEDIA_PATH_MAP /
        // MEDIA_HKDF_KEY_MAPPING mein sticker-pack types nahi hain. Pehle ye
        // sirf runtime par lib/stickerpack.js patchMediaMaps() se judte the;
        // ab Defaults mein bake bhi kar do taake upload path/HKDF hamesha
        // mile (runtime wala idempotent belt waisa hi rehta hai).
        // Band karna ho: BAILEYS_STICKER_PACK_MEDIA_MAPS=0
        edits: [
            [
                /(MEDIA_PATH_MAP\s*=\s*\{)/,
                "$1 'sticker-pack': '/mms/sticker-pack', 'thumbnail-sticker-pack': '/mms/thumbnail-sticker-pack', /* ahmad-patch:sticker-pack-media-maps */"
            ],
            [
                /(MEDIA_HKDF_KEY_MAPPING\s*=\s*\{)/,
                "$1 'sticker-pack': 'Sticker Pack', 'thumbnail-sticker-pack': 'Sticker Pack Thumbnail', /* ahmad-patch:sticker-pack-media-maps */"
            ]
        ],
        doneIf: s => /ahmad-patch:sticker-pack-media-maps/.test(s),
        skip: () => process.env.BAILEYS_STICKER_PACK_MEDIA_MAPS === '0'
    }
];

function run(opts = {}) {
    const log = opts.quiet ? () => {} : (...a) => console.log('[patch-baileys]', ...a);
    const warn = (...a) => console.warn('[patch-baileys] ⚠️', ...a);
    const result = { applied: [], already: [], failed: [], root: null };
    const root = opts.root || findRoot();   // opts.root sirf scratch/idempotent test ke liye
    if (!root) {
        warn('@whiskeysockets/baileys install nahi mila (npm install chala?). Patch skip.');
        if (STRICT) throw new Error('baileys not found');
        return result;
    }
    result.root = root;
    let ver = '?'; try { ver = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version; } catch (_) {}
    log(`Baileys ${ver} @ ${root}`);

    const cache = {};
    const dirty = new Set();
    for (const g of GROUPS) {
        if (g.skip && g.skip()) { log(`${g.id}: env se band`); continue; }
        const file = path.join(root, g.file);
        if (!fs.existsSync(file)) { warn(`${g.id}: ${g.file} nahi mili (Baileys ka structure badla?)`); result.failed.push(g.id); continue; }
        if (cache[file] === undefined) cache[file] = fs.readFileSync(file, 'utf8');
        let src = cache[file];
        if ((g.legacy && src.includes(OLD_MARK)) || g.doneIf(src)) { log(`${g.id}: pehle se laga hua`); result.already.push(g.id); continue; }
        const missing = g.edits.filter(([from]) => from instanceof RegExp ? !from.test(src) : !src.includes(from));
        if (missing.length) {
            warn(`${g.id}: anchor nahi mila (${missing.length}/${g.edits.length}) — ye Baileys version alag hai ya upstream ne khud fix kar diya. Is fix ko skip kiya.`);
            result.failed.push(g.id);
            continue;
        }
        for (const [from, to] of g.edits) src = src.replace(from, to);
        cache[file] = `/* ahmad-patch:${g.id} */\n` + src;
        dirty.add(file);
        result.applied.push(g.id);
        log(`${g.id}: patched`);
    }
    for (const file of dirty) {
        try { fs.writeFileSync(file, cache[file]); }
        catch (e) { warn(`${path.basename(file)} likh nahi saka (${e.message}) — node_modules read-only hai?`); result.failed.push(path.basename(file)); }
    }
    // [FWD] marker: channel media chain K1..K6 ek line mein — anchor
    // miss chup-chaap skip hota tha aur channel media invisible (479)
    // ho jati thi, pata hi nahi chalta tha konsa hissa nahi laga.
    // K4 K1 par, K5 K2 par depend karta hai; missing matlab chain tuti.
    const K_CHAIN = [['K1', 'newsletter-media-upload'], ['K2', 'newsletter-media-prepare'],
        ['K3', 'newsletter-plaintext-mediatype'], ['K4', 'newsletter-media-handle'],
        ['K5', 'newsletter-media-url-omit'], ['K6', 'newsletter-media-id']];
    result.newsletterMedia = {};
    for (const [k, id] of K_CHAIN) {
        result.newsletterMedia[k] = process.env.BAILEYS_NEWSLETTER_MEDIA === '0' ? 'off'
            : (result.applied.includes(id) || result.already.includes(id)) ? 'ok' : 'missing';
    }
    const kLine = '[FWD] newsletter-media patch: ' +
        K_CHAIN.map(([k]) => k + '=' + result.newsletterMedia[k]).join(' ');
    if (!opts.quiet) console.log(kLine);
    const kMissing = K_CHAIN.filter(([k]) => result.newsletterMedia[k] === 'missing').map(([k]) => k);
    if (kMissing.length) {
        warn(`newsletter-media chain tuti hai (${kMissing.join(', ')} missing) — channel par media invisible/479 ho sakti hai`);
        if (process.env.PATCH_STRICT_NEWSLETTER === '1') throw new Error('newsletter-media patch missing: ' + kMissing.join(', '));
    }
    if (result.failed.length) {
        warn(`kuch fix nahi lage: ${result.failed.join(', ')}  (PATCH_STRICT=1 se build fail karwa sakte ho)`);
        if (STRICT) throw new Error('patch failed: ' + result.failed.join(', '));
    }
    log('done');
    return result;
}

module.exports = { run, GROUPS };
if (require.main === module) {
    try { run(); } catch (e) { console.error(e.message); process.exit(1); }
}
