// tests/ufpp.test.js — .ufpp full DP: asal aspect, bina crop, bina background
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

(async () => {
    const { makeFull } = require('../plugins3/zz-ahmad-fixes');

    await ok('portrait photo poori rehti hai (aspect same, square nahi)', async () => {
        const { img, width, height } = await makeFull(makeImage(720, 1280, 'red'));
        assert.strictEqual(width, 720); assert.strictEqual(height, 1280);
        assert.ok(img.length > 1000);
        assert.strictEqual(img[0], 0xff); assert.strictEqual(img[1], 0xd8); // jpeg
    });

    await ok('landscape photo poori rehti hai', async () => {
        const { width, height } = await makeFull(makeImage(1280, 720, 'blue'));
        assert.strictEqual(width, 1280); assert.strictEqual(height, 720);
    });

    await ok('bari photo lambi side 1920 par rukti hai, aspect same', async () => {
        const { width, height } = await makeFull(makeImage(2160, 3840, 'green'));
        assert.strictEqual(height, 1920); assert.strictEqual(width, 1080);
    });

    await ok('default mode full hai, blur/white/black default nahi', async () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'zz-ahmad-fixes.js'), 'utf8');
        assert.ok(src.includes("|| 'full')"), 'default full');
        assert.ok(!src.includes("mode === 'full') img = await makeSquare"), 'full square nahi banata');
        assert.ok(src.includes('makeFull(buf)'), 'full asal aspect use karta hai');
    });

    console.log(`\n${passed} passed`);
})().catch(e => { console.error(e); process.exit(1); });
