// tests/ufpp.test.js — .ufpp full DP dimension ladder (not-acceptable fix)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('ok -', name); });

function ffmpeg() { try { return require('../lib/ffq').ffmpegBin(); } catch (_) { return 'ffmpeg'; } }
function makeImage(w, h, color) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufpp-test-'));
    const out = path.join(dir, 'in.png');
    const r = spawnSync(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}`, '-frames:v', '1', out]);
    assert.strictEqual(r.status, 0, 'ffmpeg test image');
    return fs.readFileSync(out);
}
const notAcceptable = () => { const e = new Error('not-acceptable'); e.output = { statusCode: 406 }; return e; };

(async () => {
    const { makeFull, makeSized, ladderDims, setOwnPP, ppErrorInfo } = require('../plugins3/zz-ahmad-fixes');

    await ok('portrait ladder: fit640 pehle, stretch640 aakhir, koi 1920 nahi', async () => {
        const l = ladderDims(720, 1280);
        assert.deepStrictEqual(l.map(d => d.label), ['fit640', 'width640', 'long1080', 'stretch1080', 'stretch640']);
        assert.strictEqual(l[0].width, 360); assert.strictEqual(l[0].height, 640);
        assert.strictEqual(l[1].width, 640); assert.strictEqual(l[1].height, 1138);
        assert.ok(l.every(d => Math.max(d.width, d.height) <= 1138), '1920 wala size gaya');
        assert.ok(!l.some(d => d.stretch && d.label.startsWith('fit')), 'asal aspect par stretch nahi');
    });

    await ok('landscape ladder: width640 duplicate hat jata hai', async () => {
        const l = ladderDims(1280, 720);
        assert.deepStrictEqual(l.map(d => d.label), ['fit640', 'long1080', 'stretch1080', 'stretch640']);
        assert.strictEqual(l[0].width, 640); assert.strictEqual(l[0].height, 360);
    });

    await ok('square photo: sirf square size, stretch duplicate nahi', async () => {
        const l = ladderDims(1000, 1000);
        assert.deepStrictEqual(l.map(d => d.width + 'x' + d.height), ['640x640', '1080x1080']);
    });

    await ok('dims na milen to sirf stretch640', async () => {
        assert.deepStrictEqual(ladderDims(0, 0).map(d => d.label), ['stretch640']);
    });

    await ok('makeSized exact dims jpeg deta hai (stretch bhi)', async () => {
        const img = await makeSized(makeImage(720, 1280, 'red'), 640, 640);
        assert.strictEqual(img[0], 0xff); assert.strictEqual(img[1], 0xd8);
        assert.ok(img.length > 500);
    });

    await ok('makeFull asal aspect rakhta hai, lambi side 640', async () => {
        const { width, height } = await makeFull(makeImage(720, 1280, 'blue'));
        assert.strictEqual(width, 360); assert.strictEqual(height, 640);
    });

    await ok('fake socket: not-acceptable par agla size, phir success', async () => {
        const sent = [];
        let calls = 0;
        const sock = {
            query: async (node) => {
                calls++;
                assert.strictEqual(node.attrs.xmlns, 'w:profile:picture');
                assert.strictEqual(node.content[0].attrs.type, 'image');
                sent.push(node.content[0].content.length);
                if (calls < 3) throw notAcceptable();
                return {};
            },
            updateProfilePicture: async () => { throw new Error('baileys nahi chalna chahiye tha'); }
        };
        const buf = makeImage(720, 1280, 'green');
        const attempts = [];
        for (const d of ladderDims(720, 1280)) attempts.push({ ...d, img: await makeSized(buf, d.width, d.height) });
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(calls, 3);
        assert.strictEqual(done.label, 'long1080');
        assert.strictEqual(done.attempt, 3);
    });

    await ok('fake socket: sab direct reject hon to Baileys 640 fallback', async () => {
        let baileysDims = null;
        const sock = {
            query: async () => { throw notAcceptable(); },
            updateProfilePicture: async (jid, img, dims) => { baileysDims = dims; return {}; }
        };
        const attempts = [{ label: 'fit640', width: 360, height: 640, img: Buffer.alloc(100) },
                          { label: 'stretch640', width: 640, height: 640, img: Buffer.alloc(100) }];
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(done.attempt, 'baileys');
        assert.deepStrictEqual(baileysDims, { width: 640, height: 640 });
    });

    await ok('permission error par ladder ruk jata hai', async () => {
        let calls = 0;
        const sock = {
            query: async () => { calls++; const e = new Error('not-authorized'); e.output = { statusCode: 401 }; throw e; },
            updateProfilePicture: async () => { calls += 100; }
        };
        const attempts = [{ label: 'fit640', width: 360, height: 640, img: Buffer.alloc(10) },
                          { label: 'stretch640', width: 640, height: 640, img: Buffer.alloc(10) }];
        await assert.rejects(() => setOwnPP(sock, 'x@s.whatsapp.net', attempts), /not-authorized/);
        assert.strictEqual(calls, 1);
    });

    await ok('error category: 406 size-reject, 401 permission', async () => {
        assert.strictEqual(ppErrorInfo(notAcceptable()).category, 'size-reject');
        assert.strictEqual(ppErrorInfo(new Error('not-authorized')).category, 'permission');
    });

    await ok('default mode full hai, blur/white/black default nahi, 1920 gaya', async () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'zz-ahmad-fixes.js'), 'utf8');
        assert.ok(src.includes("|| 'full')"), 'default full');
        assert.ok(src.includes('ladderDims('), 'ladder use hota hai');
        assert.ok(!/1920/.test(src.replace(/\/\/.*$/gm, '')), 'code mein 1920 nahi raha');
    });

    console.log(`\n${passed} passed`);
})().catch(e => { console.error(e); process.exit(1); });
