// Stable v1: session flapping (process har 2-3 min restart) ka fix guard tests.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { runPool } = require('../lib/boot-pool');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('boot pool default concurrency 5 se zyada ek saath nahi chalata', async () => {
    let active = 0, peak = 0;
    await runPool([1,2,3,4,5,6,7,8,9,10,11,12], {}, async () => {
        active++; peak = Math.max(peak, active);
        await new Promise(r => setTimeout(r, 30));
        active--;
    });
    assert.ok(peak <= 5, `peak ${peak}`);
});

test('boot pool ek fail ho to baqi chalte hain', async () => {
    const r = await runPool([1,2,3], { concurrency: 2, launchGapMs: 0 }, async (n) => {
        if (n === 2) throw new Error('fail');
    });
    assert.strictEqual(r.started, 2);
    assert.strictEqual(r.failed, 1);
});

test('main.js adaptive boot (Fast v1) RAM guard ke andar, health mein Stable v1 + rssMB', () => {
    const m = read('main.js');
    // Fast v1: fixed 5 ki jagah adaptive max 10, lekin RAM hard hadd
    // 440MB par pool khud min par aa jata hai — OOM loop wapas nahi.
    assert.ok(m.includes("BOOT_CONCURRENCY || 12"));
    assert.ok(!m.includes("BOOT_CONCURRENCY || 15"));
    assert.ok(m.includes('rssHardMB: 465'));
    assert.ok(m.includes('minConcurrency: 5'));
    assert.ok(m.includes("stable: 'Stable v1'"));
    assert.ok(m.includes('rssMB'));
});

test('Dockerfile heap cap 320MB', () => {
    assert.ok(read('Dockerfile').includes('--max-old-space-size=320'));
});

test('selfheal mem guard Fast v3: 490MB, 5 lagatar checks, boot grace, 60s interval', () => {
    const s = read('lib/selfheal.js');
    assert.ok(s.includes('MAX_RSS_MB || 490'));
    assert.ok(s.includes('memOver >= 5'));
    assert.ok(s.includes('__bootGrace'));
    assert.ok(s.includes('}, 60 * 1000);'));
});

test('bgutil heap cap + idle kill', () => {
    const d = read('lib/media-dl.js');
    assert.ok(d.includes("'--max-old-space-size=128'"));
    assert.ok(d.includes('10 * 60 * 1000'));
});
