// v21 wallpapergc: protobuf bytes, encryption roundtrip, proto-encode wrap, patch-baileys regex (baileys ke baghair)
const Module = require('module'); const crypto = require('crypto');
const origLoad = Module._load;
const fakeProto = { Message: { ProtocolMessage: { encode(m) { const o = []; const w = { uint32(n) { o.push(...(n < 128 ? [n] : [(n & 127) | 128, n >> 7])); return w; }, bytes(b) { o.push(b.length, ...b); return w; }, finish() { return Uint8Array.from([0x10, m.type, ...o]); } }; return w; } } } };
Module._load = function (req, ...a) { if (req === '@whiskeysockets/baileys') return { proto: fakeProto, MEDIA_PATH_MAP: {}, MEDIA_HKDF_KEY_MAPPING: {}, generateMessageID: () => 'ID' }; return origLoad.call(this, req, ...a); };
const plug = require('../plugins2/wallpapergc.js');
let pass = 0, fail = 0; const ok = (n, c) => { c ? pass++ : fail++; console.log(c ? 'PASS:' : 'FAIL:', n); };

// 1) varint / theme bytes (hand-computed from schema)
ok('varint 300 = ac 02', plug._varint(300).toString('hex') === 'ac02');
const clear = plug._buildThemeSetting({ settingTimestampMs: 1, clearTheme: true });
ok('clearTheme bytes = 0801 1001', clear.toString('hex') === '08011001');
const dw = plug._buildThemeSetting({ settingTimestampMs: 1, defaultWallpaper: { isDoodleEnabled: true } });
ok('defaultWallpaper = 0801 52 02 0801', dw.toString('hex') === '080152020801');
const ci = plug._buildThemeSetting({ settingTimestampMs: 1, customImage: { directPath: '/p', mediaKey: Buffer.from([1]), fileEncSha256: Buffer.from([2]), fileSha256: Buffer.from([3]), dimLevel: 0.5 } });
ok('customImage bytes', ci.toString('hex') === '0801' + '6a' + '12' + '0a022f70' + '120101' + '1a0102' + '220103' + '2d0000003f');

// 2) encryption roundtrip (independent decrypt)
const plain = crypto.randomBytes(5000); const e = plug._encryptWallpaper(plain);
const ex = Buffer.from(crypto.hkdfSync('sha256', e.mediaKey, Buffer.alloc(0), 'WhatsApp Chat Wallpaper Keys', 112));
const body = e.fileEnc.subarray(0, -10), mac = e.fileEnc.subarray(-10);
const mac2 = crypto.createHmac('sha256', ex.subarray(48, 80)).update(ex.subarray(0, 16)).update(body).digest().subarray(0, 10);
const d = crypto.createDecipheriv('aes-256-cbc', ex.subarray(16, 48), ex.subarray(0, 16));
ok('mac matches', mac.equals(mac2));
ok('decrypt == original', Buffer.concat([d.update(body), d.final()]).equals(plain));
ok('fileSha256 / fileEncSha256', e.fileSha256.equals(crypto.createHash('sha256').update(plain).digest()) && e.fileEncSha256.equals(crypto.createHash('sha256').update(e.fileEnc).digest()));

// 3) patch-baileys regex on a sample getMediaType
const src = "const getMediaType = (message) => {\n    if (message.imageMessage) { return 'image'; }\n};";
const re = /(const getMediaType\s*=\s*\(\s*message\s*\)\s*=>\s*\{)/;
ok('getMediaType anchor matches', re.test(src));
const ps = fs = require('fs').readFileSync(require('path').join(__dirname, 'patch-baileys.js'), 'utf8');
ok('patch group registered', ps.includes("id: 'chat-theme-mediatype'") && ps.includes('__chatThemeBytes'));
Module._load = origLoad;
console.log(`\nV21 wallpapergc: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
