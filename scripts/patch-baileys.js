// scripts/patch-baileys.js
// WhatsApp ne ~28 July 2026 se device-linking mein naya step "companion_reg_refresh" add kiya hai.
// Baileys 7.0.0-rc14 isay ack karke phenk deta hai, isliye pair-success kabhi nahi aata aur phone par
// "Couldn't link device / could not link device" aata hai (upstream: WhiskeySockets/Baileys #2737).
// Upstream PRs #2765 + #2602 + #2749 ka fix ye script rc14 ki installed files mein laga deti hai.
// Dobara chalane se kuch nahi bigarta (idempotent). Anchor na mile to error deti hai taake build chup-chap kharab na ho.
const fs = require('fs');
const path = require('path');

const root = path.dirname(require.resolve('@whiskeysockets/baileys/package.json'));
const MARK = '/* ahmad-patch:companion_reg_refresh */';

function patchFile(rel, edits) {
    const file = path.join(root, rel);
    let src = fs.readFileSync(file, 'utf8');
    if (src.includes(MARK)) { console.log(`[patch-baileys] ${rel}: pehle se patched`); return; }
    for (const [from, to, label] of edits) {
        if (!src.includes(from)) throw new Error(`[patch-baileys] ${rel}: anchor nahi mila (${label}). Baileys version badli hui hai?`);
        src = src.replace(from, to);
    }
    fs.writeFileSync(file, MARK + '\n' + src);
    console.log(`[patch-baileys] ${rel}: patched`);
}

// ---- messages-recv.js ----
patchFile('lib/Socket/messages-recv.js', [
    // #2749: login se pehle aane wale notification ko ack karte waqt TypeError (creds.me undefined) na aaye
    ['buildAckStanza(node, errorCode, authState.creds.me.id)', 'buildAckStanza(node, errorCode, authState.creds.me?.id)', 'ack me?.id'],
    // #2602: link_code_companion_reg ki wo shakal jis mein primary_identity_pub nahi hota => "Invalid buffer 400" crash
    [
        "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');",
        "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');\n                if (!linkCodeCompanionReg || !getBinaryNodeChildBuffer(linkCodeCompanionReg, 'primary_identity_pub')) { break; }",
        'link_code guard'
    ]
]);

// ---- socket.js ----
patchFile('lib/Socket/socket.js', [
    ['    let qrTimer;\n', '    let qrTimer;\n    let currentPairRef;\n    let pairQrCtx;\n', 'state vars'],
    [
        'const advB64 = creds.advSecretKey;',
        'const advB64 = creds.advSecretKey;\n        pairQrCtx = { noiseKeyB64, identityKeyB64 };',
        'qr ctx'
    ],
    [
        'const qr = buildPairingQRData(ref, noiseKeyB64, identityKeyB64, advB64, browser);',
        'currentPairRef = ref;\n            const qr = buildPairingQRData(ref, noiseKeyB64, identityKeyB64, creds.advSecretKey, browser);',
        'qr uses live adv secret'
    ],
    [
        '    // device paired for the first time\n',
        `    // #2765: WhatsApp purana adv secret retire kar deta hai -> naya secret banao, usi ref ka QR dobara dikhao (ref kharch nahi hota)
    ws.on('CB:notification,type:companion_reg_refresh', async () => {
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
`,
        'refresh handler'
    ]
]);
console.log('[patch-baileys] done');
