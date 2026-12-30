// Fast v3 + RAM Guard: session jaldi uthe, bot band na ho, RAM full na ho.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { sortBootEntries, tierOf, withSlotTimeout } = require('../lib/boot-order');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const NOW = Date.now();
const DAY = 24 * 3600 * 1000;

test('boot order: zinda/recent pehle, Mongo registered beech, dead aakhir', () => {
    const entries = [
        { n: 'dead1', local: false, mongoRegistered: false, mongoUpdatedAt: NOW },
        { n: 'mongo1', local: false, mongoRegistered: true, mongoUpdatedAt: NOW - DAY },
        { n: 'localOld', local: true, localMtime: NOW - 30 * DAY },
        { n: 'localRecent', local: true, localMtime: NOW - 3600 * 1000 },
        { n: 'mongoUnknown', local: false, mongoRegistered: null, mongoUpdatedAt: NOW },
        { n: 'localRecent2', local: true, localMtime: NOW - 60 * 1000 },
    ];
    const sorted = sortBootEntries(entries, NOW);
    assert.deepStrictEqual(sorted.map(e => e.n),
        ['localRecent2', 'localRecent', 'localOld', 'mongoUnknown', 'mongo1', 'dead1']);
    assert.strictEqual(sorted[sorted.length - 1].tier, 3, 'dead tier 3');
    assert.strictEqual(tierOf({ local: false, mongoRegistered: null }, NOW), 2, 'unknown fail-open tier 2');
});

test('slot timeout: atka setup slot khali karta hai, kaam peeche chalta hai', async () => {
    let finished = false;
    const t0 = Date.now();
    const r = await withSlotTimeout(async () => { await sleep(300); finished = true; }, 1000);
    // 1000ms minimum limit hai; 300ms wala kaam timeout nahi hona chahiye
    assert.strictEqual(r.timedOut, false);
    assert.ok(finished);
    assert.ok(Date.now() - t0 < 1000);
    let bgDone = false;
    const r2 = await withSlotTimeout(async () => { await sleep(1500); bgDone = true; }, 1000);
    assert.strictEqual(r2.timedOut, true, 'slot khali');
    assert.strictEqual(bgDone, false, 'kaam abhi peeche chal raha hai, mara nahi');
    await sleep(700);
    assert.strictEqual(bgDone, true, 'background kaam pura hua');
});

test('RAM guard: soft/hard par safai, restart kabhi nahi', () => {
    const g = require('../lib/ram-guard');
    let cleans = 0;
    const cleanFn = () => { cleans++; };
    assert.strictEqual(g.checkOnce({ rssFn: () => 300, cleanFn }).action, 'ok');
    assert.strictEqual(cleans, 0);
    assert.strictEqual(g.checkOnce({ rssFn: () => g.SOFT_MB + 5, cleanFn }).action, 'soft-clean');
    assert.strictEqual(g.checkOnce({ rssFn: () => g.HARD_MB + 5, cleanFn }).action, 'hard-clean');
    assert.strictEqual(cleans, 2);
    const src = read('lib/ram-guard.js');
    assert.ok(!/process\.exit|SIGTERM/.test(src), 'guard process restart nahi karta');
});

test('media gate: RAM zyada ho to intezar, phir job phir bhi chalta hai (mana nahi)', async () => {
    const q = require('../lib/media-queue');
    let rss = 500;
    setTimeout(() => { rss = 300; }, 60);
    const r = await q.waitForRamHeadroom({ rssFn: () => rss, gateMB: 445, maxWaitMs: 2000 });
    assert.ok(r.waitedMs >= 50, `intezar hua ${r.waitedMs}ms`);
    assert.strictEqual(r.rssMB, 300);
    // RAM kabhi na gire to bhi max wait ke baad wapas (job chalega)
    const r2 = await q.waitForRamHeadroom({ rssFn: () => 500, gateMB: 445, maxWaitMs: 120 });
    assert.ok(r2.waitedMs >= 100 && r2.waitedMs < 1000);
    const job = await q.runMediaJob('gate-test', async () => 'ho-gaya');
    assert.strictEqual(job, 'ho-gaya');
});

test('janitor throttle: taaza safai ke baad skip, force hamesha', () => {
    const j = require('../lib/ram-janitor');
    j.clean('v3-test', { force: true });
    const r = j.clean('v3-test-again');
    if (j.rssMB() < 430) assert.strictEqual(r.skippedRun, true, 'throttle skip');
    const r2 = j.clean('v3-test-force', { force: true });
    assert.ok(!r2.skippedRun, 'force chala');
});

test('disk-guard media-cache cap: purani pehle bahar, index rehta hai', () => {
    const DG = require('../lib/disk-guard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fastv3-'));
    try {
        const cache = path.join(dir, 'media-cache');
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(path.join(cache, 'index.json'), '{}');
        // L3 cap 40MB: 3 x 20MB files, sab se purani bahar honi chahiye
        const mk = (name, ageMs) => {
            const fp = path.join(cache, name);
            fs.writeFileSync(fp, Buffer.alloc(20 * 1024 * 1024, 1));
            const t = new Date(Date.now() - ageMs);
            fs.utimesSync(fp, t, t);
        };
        mk('old.bin', 3 * DAY); mk('mid.bin', 2 * DAY); mk('new.bin', 1 * DAY);
        const r = DG.pruneMediaCache({ dataDir: dir }, 3);
        assert.ok(r.removed >= 1, `removed ${r.removed}`);
        assert.ok(!fs.existsSync(path.join(cache, 'old.bin')), 'purani gayi');
        assert.ok(fs.existsSync(path.join(cache, 'new.bin')), 'nayi bachi');
        assert.ok(fs.existsSync(path.join(cache, 'index.json')), 'index bacha');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main.js Fast v3 wiring: order, dead skip, prefetch, slot, WA dedupe, handshake cap, marker', () => {
    const m = read('main.js');
    assert.ok(m.includes("fast: 'Fast v3'"), 'health marker');
    assert.ok(m.includes('sortBootEntries'), 'boot order');
    assert.ok(m.includes('e.tier < 3'), 'dead keeper launch nahi');
    assert.ok(m.includes('prefetchSessions(toStart)'), 'batch creds prefetch');
    assert.ok(m.includes('withSlotTimeout'), 'slot timeout');
    assert.ok(m.includes('waVersionInflight'), 'WA version dedupe');
    assert.ok(m.includes('isPairedCreds(state.creds) ? 25000 : 60000'), 'paired handshake cap, pairing waisa hi');
    assert.ok(m.includes('rssSoftMB: 425') && m.includes('rssHardMB: 465'), 'pool haddain asal RAM par');
    assert.ok(m.includes('startRamGuard'), 'RAM guard start');
    assert.ok(m.includes('keeperDbTruncated'), 'DB follow-up tick');
    assert.ok(m.includes('deadSkipped'), 'boot summary dead count');
    // identity/pairing nahi chhui: browser identity wali line waisi hi
    assert.ok(m.includes('browser: socketIdentity.browser'), 'identity untouched');
});

test('database.js: batch prefetch + meta, per-user cleanup waisa hi', () => {
    const d = read('lib/database.js');
    assert.ok(d.includes('prefetchSessions'));
    assert.ok(d.includes('getAllCredMeta'));
    assert.ok(d.includes("'credentials.registered': 1"), 'halki meta query');
    const c = read('lib/download-cleanup.js');
    assert.ok(c.includes('10 * 60 * 1000'), 'per-user 10-min cleanup barqarar');
});
