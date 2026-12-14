// tests/ufpp.test.js — .ufpp full DP: asal aspect ladder, image+preview, NO square-stretch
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

    await ok('portrait ladder: fit720+preview pehle, koi stretch/square nahi', async () => {
        const l = ladderDims(720, 1280);
        assert.deepStrictEqual(l.map(d => d.label),
            ['fit720+preview', 'fit720', 'fit640+preview', 'width640+preview', 'long1080+preview', 'fit480+preview']);
        assert.strictEqual(l[0].width, 406); assert.strictEqual(l[0].height, 720);
        assert.strictEqual(l[0].preview, 'same');
        assert.strictEqual(l[1].preview, 'none');
        assert.ok(l.every(d => d.width !== d.height), 'non-square photo ka koi square size nahi');
        assert.ok(l.every(d => Math.abs(d.width / d.height - 720 / 1280) < 0.01), 'har size asal aspect');
        assert.ok(!l.some(d => d.stretch), 'stretch flag gaya');
    });

    await ok('landscape ladder: width640 duplicate hat jata hai, aspect asal', async () => {
        const l = ladderDims(1280, 720);
        assert.deepStrictEqual(l.map(d => d.label),
            ['fit720+preview', 'fit720', 'fit640+preview', 'long1080+preview', 'fit480+preview']);
        assert.strictEqual(l[0].width, 720); assert.strictEqual(l[0].height, 406);
        assert.ok(l.every(d => d.width !== d.height));
    });

    await ok('square photo: square size asal aspect hai (stretch nahi)', async () => {
        const l = ladderDims(1000, 1000);
        assert.ok(l.length >= 2);
        assert.ok(l.every(d => d.width === d.height));
        assert.strictEqual(l[0].width, 720);
    });

    await ok('dims na milen to ladder khaali (square dabaa kar nahi)', async () => {
        assert.deepStrictEqual(ladderDims(0, 0), []);
        await assert.rejects(() => makeFull(Buffer.from('not an image')), /size nahi parha/);
    });

    await ok('makeSized exact asal-aspect dims jpeg deta hai', async () => {
        const img = await makeSized(makeImage(720, 1280, 'red'), 406, 720);
        assert.strictEqual(img[0], 0xff); assert.strictEqual(img[1], 0xd8);
        assert.ok(img.length > 500);
    });

    await ok('makeFull asal aspect rakhta hai, lambi side 640', async () => {
        const { width, height } = await makeFull(makeImage(720, 1280, 'blue'));
        assert.strictEqual(width, 360); assert.strictEqual(height, 640);
    });

    await ok('fake socket: pehla attempt image+preview dono children bhejta hai', async () => {
        let node = null;
        const sock = {
            query: async (n) => { node = n; return {}; },
            updateProfilePicture: async () => { throw new Error('baileys nahi chalna chahiye tha'); }
        };
        const buf = makeImage(720, 1280, 'green');
        const attempts = [];
        for (const d of ladderDims(720, 1280)) {
            const img = await makeSized(buf, d.width, d.height);
            attempts.push({ ...d, img, preview: d.preview === 'same' ? img : null });
        }
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(done.label, 'fit720+preview');
        assert.strictEqual(done.attempt, 1);
        assert.strictEqual(node.attrs.xmlns, 'w:profile:picture');
        assert.strictEqual(node.attrs.type, 'set');
        assert.strictEqual(node.content.length, 2);
        assert.strictEqual(node.content[0].attrs.type, 'image');
        assert.strictEqual(node.content[1].attrs.type, 'preview');
        assert.strictEqual(node.content[0].content, node.content[1].content);
    });

    await ok('fake socket: 406 par agla attempt, preview=none par sirf image child', async () => {
        const shapes = [];
        let calls = 0;
        const sock = {
            query: async (n) => {
                calls++;
                shapes.push(n.content.map(c => c.attrs.type).join('+'));
                if (calls < 3) throw notAcceptable();
                return {};
            },
            updateProfilePicture: async () => { throw new Error('baileys nahi chalna chahiye tha'); }
        };
        const attempts = ladderDims(720, 1280).map(d => ({ ...d, img: Buffer.alloc(50), preview: d.preview === 'same' ? Buffer.alloc(50) : null }));
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(calls, 3);
        assert.strictEqual(done.label, 'fit640+preview');
        assert.deepStrictEqual(shapes, ['image+preview', 'image', 'image+preview']);
    });

    await ok('sab reject hon to error — Baileys square fallback full mode mein NAHI', async () => {
        let baileysCalled = false;
        const sock = {
            query: async () => { throw notAcceptable(); },
            updateProfilePicture: async () => { baileysCalled = true; return {}; }
        };
        const attempts = ladderDims(720, 1280).map(d => ({ ...d, img: Buffer.alloc(50), preview: d.preview === 'same' ? Buffer.alloc(50) : null }));
        await assert.rejects(() => setOwnPP(sock, '923001234567@s.whatsapp.net', attempts), /not-acceptable/);
        assert.strictEqual(baileysCalled, false, 'dabbi square photo kabhi nahi lagegi');
    });

    await ok('explicit square mode (allowBaileys) par hi Baileys fallback', async () => {
        let baileysDims = null;
        const sock = {
            query: async () => { throw notAcceptable(); },
            updateProfilePicture: async (jid, img, dims) => { baileysDims = dims; return {}; }
        };
        const attempts = [{ label: 'blur640', width: 640, height: 640, img: Buffer.alloc(100), preview: Buffer.alloc(100), allowBaileys: true }];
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
        const attempts = ladderDims(720, 1280).map(d => ({ ...d, img: Buffer.alloc(10), preview: null }));
        await assert.rejects(() => setOwnPP(sock, 'x@s.whatsapp.net', attempts), /not-authorized/);
        assert.strictEqual(calls, 1);
    });

    await ok('error category: 406 size-reject, 401 permission', async () => {
        assert.strictEqual(ppErrorInfo(notAcceptable()).category, 'size-reject');
        assert.strictEqual(ppErrorInfo(new Error('not-authorized')).category, 'permission');
    });

    await ok('source: default full, stretch code gaya, imaandaar fallback maujood', async () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'zz-ahmad-fixes.js'), 'utf8');
        const code = src.replace(/\/\/.*$/gm, '');
        assert.ok(src.includes("|| 'full')"), 'default full');
        assert.ok(!/stretch1080|stretch640/.test(code), 'square-stretch code gaya');
        assert.ok(!/1920/.test(code), 'code mein 1920 nahi');
        assert.ok(src.includes('dabaa kar square nahi lagayi'), 'imaandaar Urdu fallback');
        assert.ok(src.includes("attrs: { type: 'preview' }"), 'preview child jata hai');
    });

    console.log(`\n${passed} passed`);
})().catch(e => { console.error(e); process.exit(1); });
