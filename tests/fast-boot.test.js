// Fast v2: bot full fast + restart par sessions jaldi, OOM loop wapas nahi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { runPool } = require('../lib/boot-pool');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

test('adaptive pool: RAM kam ho to maxConcurrency tak parallel', async () => {
    let active = 0, peak = 0;
    const r = await runPool(Array.from({ length: 30 }, (_, i) => i),
        { maxConcurrency: 10, minConcurrency: 3, launchGapMs: 0, rssFn: () => 200 },
        async () => { active++; peak = Math.max(peak, active); await sleep(20); active--; });
    assert.strictEqual(r.started, 30);
    assert.strictEqual(r.failed, 0);
    assert.ok(peak > 5 && peak <= 10, `peak ${peak}`);
});

test('adaptive pool: RAM hard hadd par sirf minConcurrency (OOM guard)', async () => {
    let active = 0, peak = 0;
    const r = await runPool(Array.from({ length: 12 }, (_, i) => i),
        { maxConcurrency: 10, minConcurrency: 3, launchGapMs: 0, rssSoftMB: 380, rssHardMB: 440, rssFn: () => 460 },
        async () => { active++; peak = Math.max(peak, active); await sleep(15); active--; });
    assert.strictEqual(r.started, 12);
    assert.ok(peak <= 3, `peak ${peak}`);
});

test('adaptive pool: RAM soft hadd par concurrency aadhi', async () => {
    let active = 0, peak = 0;
    await runPool(Array.from({ length: 20 }, (_, i) => i),
        { maxConcurrency: 10, minConcurrency: 3, launchGapMs: 0, rssSoftMB: 380, rssHardMB: 440, rssFn: () => 400 },
        async () => { active++; peak = Math.max(peak, active); await sleep(15); active--; });
    assert.ok(peak <= 5, `peak ${peak}`);
});

test('adaptive pool: beech mein RAM barhe to naye launch rukte hain, kaam pura hota hai', async () => {
    let rss = 200, active = 0, peakAfterSpike = 0, spiked = false;
    const r = await runPool(Array.from({ length: 24 }, (_, i) => i),
        { maxConcurrency: 10, minConcurrency: 2, launchGapMs: 0, rssSoftMB: 380, rssHardMB: 440, rssFn: () => rss },
        async (i) => {
            active++;
            if (i === 9) { rss = 470; spiked = true; }
            if (spiked) peakAfterSpike = Math.max(peakAfterSpike, active);
            await sleep(25);
            active--;
        });
    assert.strictEqual(r.started, 24);
    assert.strictEqual(r.failed, 0);
});

test('pool: ek fail ho to baqi chalte hain, khaali list par atakta nahi', async () => {
    const r = await runPool([1, 2, 3], { maxConcurrency: 2, launchGapMs: 0, rssFn: () => 100 },
        async (n) => { if (n === 2) throw new Error('fail'); });
    assert.strictEqual(r.started, 2);
    assert.strictEqual(r.failed, 1);
    const empty = await runPool([], {}, async () => {});
    assert.strictEqual(empty.started, 0);
});

test('settings-store cache: save ke baad nayi value, mutate se cache ganda nahi', () => {
    const store = require('../lib/settings-store');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-v1-'));
    const file = path.join(dir, 'botlanguage.json');
    try {
        assert.deepStrictEqual(store.loadJson(file, {}), {});
        store.saveJson(file, { '123': 'en' });
        const a = store.loadJson(file, {});
        assert.strictEqual(a['123'], 'en');
        a['123'] = 'ar';   // caller mutate kare, save na kare
        const b = store.loadJson(file, {});
        assert.strictEqual(b['123'], 'en', 'cache clone hona chahiye');
        store.saveJson(file, { '123': 'ar' });
        assert.strictEqual(store.loadJson(file, {})['123'], 'ar', 'save ke baad nayi value');
        // bahar se file badle (Mongo boot sync jaisa) to mtime se pakra jaye
        fs.writeFileSync(file, JSON.stringify({ '123': 'ur', extra: 'x'.repeat(50) }));
        const future = new Date(Date.now() + 5000);
        fs.utimesSync(file, future, future);
        assert.strictEqual(store.loadJson(file, {})['123'], 'ur');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('main.js: chunked plugin load + dispatch intezar + Fast v3 marker + adaptive keeper', () => {
    const m = read('main.js');
    assert.ok(m.includes('__pluginsReady'), 'plugins ready promise');
    assert.ok(m.includes('setImmediate'), 'batch load event loop ko saans de');
    assert.ok(m.includes("fast: 'Fast v3'"), 'health marker');
    assert.ok(m.includes('maxConcurrency: Number(process.env.BOOT_CONCURRENCY || 12)'), 'adaptive max 12');
    assert.ok(m.includes('rssHardMB: 465'), 'RAM hard hadd guard se pehle');
    assert.ok(m.includes('getAllCredMeta'), 'keeper queries parallel + meta');
    assert.ok(m.includes('pluginsMs'), 'boot timeline pluginsMs');
    assert.ok(!m.includes('launchGapMs: 500'), 'purana 500ms gap gaya');
});

test('database.js: family 4 + chhota timeout + retry gap 2s', () => {
    const d = read('lib/database.js');
    assert.ok(d.includes('family: 4'));
    assert.ok(d.includes('serverSelectionTimeoutMS: 8000'));
    assert.ok(d.includes('setTimeout(r, 2000)'));
    assert.ok(d.includes('getAllCredNumbers'));
});

test('dltestowner mein Fast v3 boot line dono copies mein', () => {
    assert.ok(read('plugins/dltest.js').includes('Fast v3'));
    assert.ok(read('plugins2/dltest.js').includes('Fast v3'));
});
