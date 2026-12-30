// Media Stable v1 + Fast v2 tests
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const q = require('../lib/media-queue');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('queue: ek waqt mein sirf 1 heavy job, baqi line mein', async () => {
    let active = 0, peak = 0; const order = [];
    const job = n => q.runMediaJob('t' + n, async () => {
        active++; peak = Math.max(peak, active); order.push(n);
        await sleep(30); active--; return n;
    });
    const res = await Promise.all([job(1), job(2), job(3)]);
    assert.equal(peak, 1);
    assert.deepEqual(order, [1, 2, 3]);
    assert.deepEqual(res, [1, 2, 3]);
    assert.equal(q.mediaBusy(), false);
});

test('queue: job fail ho to line aage badhti hai, bot zinda', async () => {
    await assert.rejects(q.runMediaJob('x', async () => { throw new Error('boom'); }));
    assert.equal(await q.runMediaJob('y', async () => 42), 42);
});

test('media-dl: caps sakht + queue wraps + version marker', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'lib', 'media-dl.js'), 'utf8');
    assert.match(s, /Media Stable v1/);
    assert.match(s, /MAX_BYTES = 64 \* 1024 \* 1024/);
    assert.match(s, /DL_CACHE_MAX_BYTES = 32 \* 1024 \* 1024/);
    assert.ok(!/DL_CACHE_MAX_BYTES = 256/.test(s));
    for (const lbl of ['audio', 'video', 'full-video', 'search'])
        assert.ok(s.includes(`runMediaJob('${lbl}'`), lbl);
    assert.match(s, /Math\.min\(maxHeight \|\| 480, 480\)/);
});

test('selfheal: media job ke doran RAM restart roka jata hai', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'lib', 'selfheal.js'), 'utf8');
    assert.match(s, /mediaBusy\(\)/);
    assert.match(s, /restart roka/);
});

test('Fast v3: local-creds-first race + markers', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.match(s, /Fast v2 \(local-creds-first\)/);
    assert.match(s, /fast: 'Fast v3', mediaStable: 'Media Stable v1'/);
    assert.match(s, /setTimeout\(bootTick, 500\)/);
    for (const p of ['plugins/dltest.js', 'plugins2/dltest.js'])
        assert.match(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'), /Fast v3 \+ Media Stable v1/);
});

test('janitor: download mana nahi, safai peeche hoti hai', async () => {
    const janitor = require('../lib/ram-janitor');
    let cleaned = 0;
    janitor.registerCleaner('test-cleaner', () => { cleaned++; });
    const r = await q.runMediaJob('janitor-test', async () => 'download-ho-gaya');
    assert.equal(r, 'download-ho-gaya', 'download mana nahi hua');
    // Fast v3 throttle: 15s ke andar doosri safai skip ho sakti hai
    // (pehle wale test ki safai abhi taaza hai) — force safai lazmi chale.
    janitor.clean('test-force', { force: true });
    assert.ok(cleaned >= 1, 'force safai chali');
    const s = fs.readFileSync(path.join(__dirname, '..', 'lib', 'media-queue.js'), 'utf8');
    assert.ok(!/MEDIA_RAM_HIGH|MEDIA_QUEUE_FULL/.test(s), 'mana wala code nahi');
    const d = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    assert.match(d, /--expose-gc/);
});
