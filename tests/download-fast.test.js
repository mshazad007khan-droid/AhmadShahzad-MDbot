// Download Fast v1 tests: per-user 10-min RAM safai, cache-hit file stream,
// queue mana-nahi, markers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cleanup = require('../lib/download-cleanup');
const mediaDl = require('../lib/media-dl');
const { runMediaJob } = require('../lib/media-queue');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

test('per-user 10-min safai: har user ka alag timer, saath saath', async () => {
    const done = [];
    cleanup.scheduleDownloadCleanup('userA', () => done.push('A'), { delayMs: 30 });
    cleanup.scheduleDownloadCleanup('userB', () => done.push('B'), { delayMs: 60 });
    assert.equal(cleanup.cleanupStatus().pending >= 2, true);
    assert.equal(cleanup.DEFAULT_DELAY_MS, 10 * 60 * 1000);
    await sleep(45);
    assert.deepEqual(done, ['A']); // B abhi pending, A saaf
    await sleep(40);
    assert.deepEqual(done, ['A', 'B']);
    assert.equal(cleanup.cleanupStatus().lastUser, 'userB');
});

test('safai ghalti download/bot ko nahi rokti', async () => {
    cleanup.scheduleDownloadCleanup('userC', () => { throw new Error('boom'); }, { delayMs: 10 });
    const r = await runMediaJob('test', async () => 'download-ok');
    assert.equal(r, 'download-ok');
    await sleep(25); // timer ghalti ke saath bhi process zinda
});

test('queue: ek heavy job, dusra line mein, mana nahi', async () => {
    const order = [];
    const p1 = runMediaJob('a', async () => { await sleep(40); order.push(1); return 1; });
    const p2 = runMediaJob('b', async () => { order.push(2); return 2; });
    assert.deepEqual(await Promise.all([p1, p2]), [1, 2]);
    assert.deepEqual(order, [1, 2]);
});

test('disk cache hit: file path + size, buffer lazy (RAM load nahi)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlfast-'));
    process.env.DATA_DIR = dir;
    try {
        const key = mediaDl.mediaCacheKey('audio', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
        const buf = Buffer.alloc(6000, 7);
        mediaDl.diskCacheSet(key, { buffer: buf, ext: 'm4a' });
        const hit = mediaDl.diskCacheGet(key);
        assert.ok(hit && hit.file && fs.existsSync(hit.file));
        assert.equal(hit.size, 6000);
        assert.equal(hit.cached, 'disk');
        assert.equal(hit.buffer.length, 6000); // maangne par banta hai
        // query lookup bhi file deta hai (search skip)
        mediaDl.mediaCacheRememberQuery('audio', 'test gaana', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'T' }, { file: hit.file, size: hit.size, ext: 'm4a' });
        const q = mediaDl.mediaCacheLookupQuery('audio', 'test gaana');
        assert.ok(q && q.file && q.video.title === 'T');
    } finally {
        delete process.env.DATA_DIR;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('boot sweep: sirf apni temp saaf, baqi mehfooz', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsweep-'));
    fs.mkdirSync(path.join(dir, 'ahmad-dl-abc123'));
    fs.writeFileSync(path.join(dir, 'aman-yt-cookies-xyz.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'x');
    assert.equal(cleanup.bootTempSweep(dir), 2);
    assert.ok(fs.existsSync(path.join(dir, 'keep-me.txt')));
    fs.rmSync(dir, { recursive: true, force: true });
});

test('markers: Download Fast v1 health + dltestowner + version', () => {
    assert.match(mediaDl.MEDIA_VERSION, /Download Fast v1/);
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.match(main, /downloadFast: 'Download Fast v1'/);
    for (const p of ['plugins/dltest.js', 'plugins2/dltest.js']) {
        assert.match(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'), /Download Fast v1/);
    }
    assert.deepEqual(mediaDl.HEDGE_DEFAULTS, { audio: 2000, video: 2500, search: 1200 });
});
