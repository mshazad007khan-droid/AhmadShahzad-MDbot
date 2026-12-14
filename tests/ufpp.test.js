// tests/ufpp.test.js — .ufpp full DP v5: lazy attempts, sahi-to pano pehle, 8s query timeout,
// success SIRF profilePictureUrl badalne par (fake ack-success nahi), NO square-stretch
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
// fake sock jiska profilePictureUrl success par asal mein badalta hai (verify ke liye)
function ppSock(queryImpl, extra = {}) {
    let url = 'https://cdn.example/old.jpg';
    const sock = {
        profilePictureUrl: async () => url,
        changePP: () => { url = 'https://cdn.example/new-' + Math.random() + '.jpg'; },
        query: (n) => queryImpl(n, sock),
        ...extra
    };
    return sock;
}

(async () => {
    const { makeFull, makeSized, makeFit, makeCover, ladderDims, previewDims, panoDims, setOwnPP, ppErrorInfo } = require('../plugins3/zz-ahmad-fixes');

    await ok('portrait ladder: fit640 image-only pehle, koi stretch/square/oversize nahi', async () => {
        const l = ladderDims(720, 1280);
        assert.deepStrictEqual(l.map(d => d.label),
            ['fit640', 'fit640+preview', 'fit720', 'fit480', 'fit480+preview', 'fit320']);
        assert.strictEqual(l[0].width, 360); assert.strictEqual(l[0].height, 640);
        assert.strictEqual(l[0].preview, 'none');
        assert.strictEqual(l[1].preview, 'small');
        assert.ok(l[0].width <= 640 && l[0].height <= 640, 'pehla attempt 640 limit ke andar');
        assert.ok(!l.some(d => Math.max(d.width, d.height) > 720), '1080/width640 oversize gaya');
        assert.ok(l.every(d => d.width !== d.height), 'non-square photo ka koi square size nahi');
        assert.ok(l.every(d => Math.abs(d.width / d.height - 720 / 1280) < 0.01), 'har size asal aspect');
        assert.ok(!l.some(d => d.stretch), 'stretch flag gaya');
    });

    await ok('landscape ladder: fit640 pehle, aspect asal', async () => {
        const l = ladderDims(1280, 720);
        assert.deepStrictEqual(l.map(d => d.label),
            ['fit640', 'fit640+preview', 'fit720', 'fit480', 'fit480+preview', 'fit320']);
        assert.strictEqual(l[0].width, 640); assert.strictEqual(l[0].height, 360);
        assert.ok(l.every(d => d.width !== d.height));
    });

    await ok('previewDims: chhota fit96 thumbnail, asal aspect', async () => {
        assert.deepStrictEqual(previewDims(360, 640), { width: 54, height: 96 });
        assert.deepStrictEqual(previewDims(640, 360), { width: 96, height: 54 });
    });

    await ok('makeFit: dims na hon tab bhi asal-aspect fit640 jpeg', async () => {
        const r = await makeFit(makeImage(720, 1280, 'purple'), 640);
        assert.strictEqual(r.width, 360); assert.strictEqual(r.height, 640);
        assert.strictEqual(r.img[0], 0xff); assert.strictEqual(r.img[1], 0xd8);
    });

    await ok('square photo: square size asal aspect hai (stretch nahi)', async () => {
        const l = ladderDims(1000, 1000);
        assert.ok(l.length >= 2);
        assert.ok(l.every(d => d.width === d.height));
        assert.strictEqual(l[0].width, 640);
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

    await ok('fake socket: pehla attempt Baileys-shaped image-only, to=s.whatsapp.net (bina @)', async () => {
        let node = null;
        const sock = ppSock(async (n, sk) => { node = n; sk.changePP(); return {}; },
            { updateProfilePicture: async () => { throw new Error('baileys nahi chalna chahiye tha'); } });
        const buf = makeImage(720, 1280, 'green');
        const attempts = [];
        for (const d of ladderDims(720, 1280)) {
            const img = await makeSized(buf, d.width, d.height);
            let preview = null;
            if (d.preview === 'small') { const pd = previewDims(d.width, d.height); preview = await makeSized(buf, pd.width, pd.height); }
            attempts.push({ ...d, img, preview });
        }
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(done.label, 'fit640');
        assert.strictEqual(done.attempt, 1);
        assert.strictEqual(node.attrs.to, 's.whatsapp.net', 'galat @ wala to har attempt reject karta tha');
        assert.ok(!('target' in node.attrs), 'self par target attr nahi (Baileys shakl)');
        assert.strictEqual(node.attrs.xmlns, 'w:profile:picture');
        assert.strictEqual(node.attrs.type, 'set');
        assert.strictEqual(node.content.length, 1);
        assert.strictEqual(node.content[0].attrs.type, 'image');
        assert.ok(attempts[1].preview.length < attempts[1].img.length, 'preview full-size nahi, chhota thumbnail');
    });

    await ok('fake socket: 406 par agla attempt, doosra chhota preview ke saath', async () => {
        const shapes = [];
        let calls = 0;
        const sock = ppSock(async (n, sk) => {
            calls++;
            shapes.push(n.content.map(c => c.attrs.type).join('+'));
            if (calls < 3) throw notAcceptable();
            sk.changePP(); return {};
        }, { updateProfilePicture: async () => { throw new Error('baileys nahi chalna chahiye tha'); } });
        const attempts = ladderDims(720, 1280).map(d => ({ ...d, img: Buffer.alloc(5000), preview: d.preview === 'small' ? Buffer.alloc(500) : null }));
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(calls, 3);
        assert.strictEqual(done.label, 'fit720');
        assert.deepStrictEqual(shapes, ['image', 'image+preview', 'image']);
    });

    await ok('sab reject hon to error — Baileys square fallback full mode mein NAHI', async () => {
        let baileysCalled = false;
        const sock = ppSock(async () => { throw notAcceptable(); },
            { updateProfilePicture: async () => { baileysCalled = true; return {}; } });
        const attempts = ladderDims(720, 1280).map(d => ({ ...d, img: Buffer.alloc(50), preview: d.preview === 'small' ? Buffer.alloc(50) : null }));
        await assert.rejects(() => setOwnPP(sock, '923001234567@s.whatsapp.net', attempts), /not-acceptable/);
        assert.strictEqual(baileysCalled, false, 'dabbi square photo kabhi nahi lagegi');
    });

    await ok('explicit square mode (allowBaileys) par hi Baileys fallback', async () => {
        let baileysDims = null;
        const sock = ppSock(async () => { throw notAcceptable(); });
        sock.updateProfilePicture = async (jid, img, dims) => { baileysDims = dims; sock.changePP(); return {}; };
        const attempts = [{ label: 'blur640', width: 640, height: 640, img: Buffer.alloc(100), preview: Buffer.alloc(100), allowBaileys: true }];
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(done.attempt, 'baileys');
        assert.deepStrictEqual(baileysDims, { width: 640, height: 640 });
    });

    await ok('permission error par ladder ruk jata hai', async () => {
        let calls = 0;
        const sock = ppSock(async () => { calls++; const e = new Error('not-authorized'); e.output = { statusCode: 401 }; throw e; },
            { updateProfilePicture: async () => { calls += 100; } });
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
        assert.ok(code.includes("'s.whatsapp.net'"), 'sahi to (bina @)');
        assert.ok(code.includes("type: 'fullsize'"), 'panoramic fullsize child');
        assert.ok(code.includes('pano720'), 'pano attempt pehle');
        assert.ok(!/long1080|width640/.test(code), 'oversize attempts gaye');
        // v5: lazy + sahi-to pehle + verify-before-success + 8s timeout
        assert.ok(src.includes('build: panoBuild'), 'pano attempt lazy build');
        assert.ok(!/const full720 = await|const cover = await makeCover/.test(code), 'saari images pehle nahi banti');
        const iPlain = src.indexOf("label: 'pano720',"), iTarget = src.indexOf("label: 'pano720-target'"), iAt = src.indexOf("label: 'pano720-at'");
        assert.ok(iPlain > -1 && iPlain < iTarget && iTarget < iAt, 'sahi-to pano sab se pehle, @ wala aakhir mein');
        assert.ok(!src.slice(iPlain, iTarget).includes('@s.whatsapp.net'), 'pehle attempt par malformed @ to nahi');
        assert.ok(code.includes('profilePictureUrl'), 'before/after verify maujood');
        assert.ok(src.includes('verify=${changed'), '[UFPP] log mein verify result');
        assert.ok(code.includes('queryTimeoutMs || 8000'), 'har query 8s timeout');
        assert.ok(src.includes('change nazar nahi aaya'), 'imaandaar unverified Urdu error');
    });

    await ok('panoDims: fullsize poori photo asal aspect, width 720/324, upscale nahi', async () => {
        assert.deepStrictEqual(panoDims(720, 1280, 720), { width: 720, height: 1280 });
        assert.deepStrictEqual(panoDims(720, 1280, 324), { width: 324, height: 576 });
        assert.deepStrictEqual(panoDims(1280, 720, 720), { width: 720, height: 406 });
        assert.deepStrictEqual(panoDims(300, 400, 720), { width: 300, height: 400 });
        assert.strictEqual(panoDims(0, 0), null);
    });

    await ok('makeCover: 640x640 square thumbnail jpeg (sirf avatar)', async () => {
        const img = await makeCover(makeImage(720, 1280, 'orange'), 640);
        assert.strictEqual(img[0], 0xff); assert.strictEqual(img[1], 0xd8);
        assert.ok(img.length > 500);
    });

    await ok('fake socket panoramic: image square + fullsize poori photo, famous variants', async () => {
        const nodes = [];
        let calls = 0;
        const sock = ppSock(async (n, sk) => { calls++; nodes.push(n); if (calls < 2) throw notAcceptable(); sk.changePP(); return {}; },
            { updateProfilePicture: async () => { throw new Error('baileys nahi'); } });
        const buf = makeImage(720, 1280, 'cyan');
        const cover = await makeCover(buf, 640);
        const pd = panoDims(720, 1280, 720);
        const full = await makeSized(buf, pd.width, pd.height);
        const attempts = [
            { label: 'pano720', width: pd.width, height: pd.height, img: cover, fullsize: full, preview: null },
            { label: 'pano720-target', width: pd.width, height: pd.height, img: cover, fullsize: full, preview: null, target: true }
        ];
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts);
        assert.strictEqual(done.label, 'pano720-target');
        assert.deepStrictEqual(nodes[0].content.map(c => c.attrs.type), ['image', 'fullsize']);
        assert.strictEqual(nodes[0].attrs.to, 's.whatsapp.net', 'sahi-to variant sab se pehle');
        assert.ok(!('target' in nodes[0].attrs), 'pehle attempt par target nahi');
        assert.strictEqual(nodes[1].attrs.to, 's.whatsapp.net');
        assert.strictEqual(nodes[1].attrs.target, '923001234567@s.whatsapp.net');
        assert.strictEqual(nodes[1].content[1].content, full, 'fullsize mein poori photo');
    });


    await ok('v5 fake ack: photo na badle to success NAHI, agla variant chalta hai', async () => {
        let calls = 0;
        const sock = ppSock(async (n, sk) => { calls++; if (calls === 2) sk.changePP(); return {}; },
            { updateProfilePicture: async () => { throw new Error('baileys nahi'); } });
        const attempts = [
            { label: 'pano720-at', width: 720, height: 1280, img: Buffer.alloc(100), to: '@s.whatsapp.net' },
            { label: 'pano720', width: 720, height: 1280, img: Buffer.alloc(100) }
        ];
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts, { verifyDelays: [0] });
        assert.strictEqual(calls, 2, 'pehla ack-unchanged fake success nahi bana');
        assert.strictEqual(done.label, 'pano720');
        assert.strictEqual(done.verified, true);
    });

    await ok('v5 sab ack magar photo kabhi na badle to imaandaar error (fake ho-gayi nahi)', async () => {
        let calls = 0;
        const sock = ppSock(async () => { calls++; return {}; },
            { updateProfilePicture: async () => { throw new Error('baileys nahi'); } });
        const attempts = [1, 2, 3].map(i => ({ label: 'a' + i, width: 100, height: 100, img: Buffer.alloc(10) }));
        await assert.rejects(
            () => setOwnPP(sock, '923001234567@s.whatsapp.net', attempts, { verifyDelays: [0] }),
            (e) => e.ufppUnverified === true && /verify nahi hua/.test(e.message));
        assert.strictEqual(calls, 3, 'teeno variants try hue');
    });

    await ok('v5 lazy: pehla kamyaab ho to baqi attempts ki image banti hi nahi', async () => {
        const built = [];
        const sock = ppSock(async (n, sk) => { sk.changePP(); return {}; });
        const mk = (label) => ({ label, width: 100, height: 100, build: async () => { built.push(label); return { img: Buffer.alloc(10) }; } });
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', [mk('first'), mk('second'), mk('third')], { verifyDelays: [0] });
        assert.strictEqual(done.label, 'first');
        assert.deepStrictEqual(built, ['first'], 'sirf pehli image bani — fast');
    });

    await ok('v5 lazy: pehla fail ho tabhi doosri image banti hai', async () => {
        const built = [];
        let calls = 0;
        const sock = ppSock(async (n, sk) => { calls++; if (calls < 2) throw notAcceptable(); sk.changePP(); return {}; });
        const mk = (label) => ({ label, width: 100, height: 100, build: async () => { built.push(label); return { img: Buffer.alloc(10) }; } });
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', [mk('first'), mk('second'), mk('third')], { verifyDelays: [0] });
        assert.strictEqual(done.label, 'second');
        assert.deepStrictEqual(built, ['first', 'second']);
    });

    await ok('v5 timeout: latki query 8s cap par rukti hai, agla attempt chalta hai', async () => {
        let calls = 0;
        const sock = ppSock(async (n, sk) => { calls++; if (calls < 2) return new Promise(() => {}); sk.changePP(); return {}; });
        const attempts = [1, 2].map(i => ({ label: 'a' + i, width: 100, height: 100, img: Buffer.alloc(10) }));
        const t0 = Date.now();
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net', attempts, { verifyDelays: [0], queryTimeoutMs: 60 });
        assert.strictEqual(done.label, 'a2');
        assert.ok(Date.now() - t0 < 2000, 'latki query par boht der nahi lagi');
    });

    await ok('v5 verify-before: profilePictureUrl pehli query se PEHLE parha jata hai', async () => {
        const events = [];
        let url = 'https://cdn.example/old.jpg';
        const sock = {
            profilePictureUrl: async () => { events.push('pp-url'); return url; },
            query: async () => { events.push('query'); url = 'https://cdn.example/new.jpg'; return {}; }
        };
        const done = await setOwnPP(sock, '923001234567@s.whatsapp.net',
            [{ label: 'a1', width: 100, height: 100, img: Buffer.alloc(10) }], { verifyDelays: [0] });
        assert.strictEqual(done.verified, true);
        assert.deepStrictEqual(events, ['pp-url', 'query', 'pp-url']);
    });

    console.log(`\n${passed} passed`);
})().catch(e => { console.error(e); process.exit(1); });
