'use strict';
// tests/mongo-state.test.js — Mongo State v1 + boot parallel pool.
// Mock MongoDB (in-memory), koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mongo-state-test-'));
const DATA = process.env.DATA_DIR;

// ── mock mongoose + models ──────────────────────────────────────────
const stateDocs = new Map();       // key -> { key, value, updatedAt }
const keyDocs = new Map();         // number|file -> { number, file, content }
const mockConnection = { readyState: 1, on() {}, once() {} };
function setPath(obj, fieldPath, value) {
    const parts = fieldPath.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = cur[parts[i]] || {};
    cur[parts[parts.length - 1]] = value;
}
function incPath(obj, fieldPath, delta) {
    const parts = fieldPath.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = cur[parts[i]] || {};
    const last = parts[parts.length - 1];
    cur[last] = (Number(cur[last]) || 0) + delta;
}
const MockBotState = {
    findOne: (q) => ({ lean: async () => stateDocs.get(q.key) || null }),
    findOneAndUpdate: (q, update, opts) => {
        let doc = stateDocs.get(q.key);
        if (!doc) { doc = { key: q.key, value: {} }; stateDocs.set(q.key, doc); }
        if (update.$set) for (const [k, v] of Object.entries(update.$set)) {
            if (k === 'value') doc.value = JSON.parse(JSON.stringify(v));
            else if (k.startsWith('value.')) setPath(doc.value, k.slice(6), v);
            else doc[k] = v;
        }
        if (update.$inc) for (const [k, v] of Object.entries(update.$inc)) {
            if (k.startsWith('value.')) incPath(doc.value, k.slice(6), v);
        }
        const out = JSON.parse(JSON.stringify(doc));
        // mongoose query jaisa: thenable + .lean()
        return { lean: async () => out, then: (res, rej) => Promise.resolve(out).then(res, rej) };
    },
    updateOne: async (q, update, opts) => {
        if (!stateDocs.has(q.key) && update.$setOnInsert) {
            stateDocs.set(q.key, JSON.parse(JSON.stringify(update.$setOnInsert)));
        }
        return { acknowledged: true };
    },
};
const MockSessionKey = {
    find: (q) => ({ lean: async () => [...keyDocs.values()].filter(d => d.number === q.number) }),
    findOneAndUpdate: async (q, update) => {
        keyDocs.set(q.number + '|' + q.file, { number: q.number, file: q.file, content: update.$set.content });
        return {};
    },
    deleteOne: async (q) => { keyDocs.delete(q.number + '|' + q.file); return { deletedCount: 1 }; },
    bulkWrite: async (ops) => {
        for (const op of ops) {
            const u = op.updateOne;
            keyDocs.set(u.filter.number + '|' + u.filter.file,
                { number: u.filter.number, file: u.filter.file, content: u.update.$set.content });
        }
        return {};
    },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === 'mongoose') {
        return {
            Schema: class { constructor() {} index() {} },
            models: {},
            model: (name) => (name === 'BotState' ? MockBotState : MockSessionKey),
            connection: mockConnection,
        };
    }
    if (req === '@whiskeysockets/baileys') {
        return { delay: (ms) => new Promise(r => setTimeout(r, ms)), generateMessageID: () => 'TESTID' };
    }
    return origLoad.call(this, req, ...rest);
};

const mongoState = require('../lib/mongo-state');
const settingsStore = require('../lib/settings-store');
const { runPool } = require('../lib/boot-pool');

function freshState() {
    mongoState._resetForTest(MockBotState, MockSessionKey);
    mockConnection.readyState = 1;
}

test('keyForFile: state files shamil, session/cache files bahar', () => {
    assert.equal(mongoState.keyForFile(path.join(DATA, 'chauto.json')), 'chauto');
    assert.equal(mongoState.keyForFile(path.join(DATA, 'gcstatreact.json')), 'gcstatreact');
    assert.equal(mongoState.keyForFile(path.join(DATA, 'assistant.json')), 'assistant');
    assert.equal(mongoState.keyForFile(path.join(DATA, 'botlanguage.json')), 'botlanguage');
    assert.equal(mongoState.keyForFile(path.join(DATA, 'chforward-channels.json')), 'chforward-channels');
    assert.equal(mongoState.keyForFile(path.join(DATA, 'sessions', '923.json')), null);
    assert.equal(mongoState.keyForFile(path.join(DATA, 'user-configs.json')), null);
    assert.equal(mongoState.keyForFile(path.join(DATA, 'channels.json')), null);
    assert.equal(mongoState.keyForFile(path.join(DATA, 'status-cache-923.json')), null);
});

test('save -> Mongo mirror -> restart par wapis load (panel/language/assistant/gcstatreact)', async () => {
    freshState(); stateDocs.clear();
    const files = {
        'chauto.json': { '120363@newsletter': { emojis: ['❤️'], link: 'https://whatsapp.com/channel/x' } },
        'botlanguage.json': { '923001': 'en' },
        'assistant.json': { '923001': { on: true, ownerName: 'Ahmad' } },
        'gcstatreact.json': { '120363@g.us': { by: '923001', at: 1 } },
    };
    for (const [name, value] of Object.entries(files)) {
        settingsStore.saveJson(path.join(DATA, name), value);
    }
    await mongoState.flushAll();
    for (const name of Object.keys(files)) {
        assert.ok(stateDocs.has(name.slice(0, -5)), `${name} Mongo mein gaya`);
    }
    // Restart simulation: registry saaf, local files delete, phir sync.
    freshState();
    for (const name of Object.keys(files)) fs.rmSync(path.join(DATA, name), { force: true });
    for (const name of Object.keys(files)) settingsStore.loadJson(path.join(DATA, name), {});
    await mongoState.init();
    for (const [name, value] of Object.entries(files)) {
        assert.deepEqual(settingsStore.loadJson(path.join(DATA, name), {}), value, `${name} restart ke baad wapis`);
    }
    assert.match(mongoState.statusLine(), /Mongo State v1/);
});

test('migration: local file ka purana data Mongo khaali ho to import', async () => {
    freshState(); stateDocs.clear();
    const file = path.join(DATA, 'welcome.json');
    fs.writeFileSync(file, JSON.stringify({ '923|120363@g.us': { welcome: true } }));
    settingsStore.loadJson(file, {});
    await mongoState.init();
    assert.deepEqual(stateDocs.get('welcome').value, { '923|120363@g.us': { welcome: true } });
    assert.ok(mongoState.status().imported.includes('welcome'));
});

test('Mongo down: local file se kaam, crash nahi, status saaf', async () => {
    freshState(); stateDocs.clear();
    mockConnection.readyState = 0;
    const file = path.join(DATA, 'vip.json');
    settingsStore.saveJson(file, { '923': { '111': 0 } });
    assert.deepEqual(settingsStore.loadJson(file, {}), { '923': { '111': 0 } });
    assert.equal(await mongoState.flushAll(), 0);
    assert.match(mongoState.statusLine(), /connect nahi/);
    // Mongo wapas aaye to pending save chala jaye
    mockConnection.readyState = 1;
    await mongoState.flushAll();
    assert.deepEqual(stateDocs.get('vip').value, { '923': { '111': 0 } });
});

test('atomicIncrement: pointer $inc se, do baar takrao nahi', async () => {
    freshState(); stateDocs.clear();
    const a = await mongoState.atomicIncrement('panel-react-queue', 'targets.120363@newsletter.offset', 33, { targets: {} });
    const b = await mongoState.atomicIncrement('panel-react-queue', 'targets.120363@newsletter.offset', 33, { targets: {} });
    assert.equal(a, 33);
    assert.equal(b, 66);
    mockConnection.readyState = 0;
    assert.equal(await mongoState.atomicIncrement('panel-react-queue', 'targets.x.offset', 1, {}), null);
});

test('panel queue pointer Mongo se restart ke baad wahi', async () => {
    freshState(); stateDocs.clear();
    const queue = require('../lib/panel-react-queue');
    queue._resetForTest();
    const CH = '120363999999999999@newsletter';
    const p1 = await queue.nextAssignments(CH, 10);
    assert.equal(p1.offset, 0);
    assert.equal(queue.offsetFor(CH), 10);
    // Restart: local file delete + registry saaf, Mongo se sync
    fs.rmSync(path.join(DATA, 'panel-react-queue.json'), { force: true });
    freshState();
    queue._resetForTest();
    mongoState.registerKey('panel-react-queue', path.join(DATA, 'panel-react-queue.json'));
    await mongoState.init();
    assert.equal(queue.offsetFor(CH), 10);
    const p2 = await queue.nextAssignments(CH, 5);
    assert.equal(p2.offset, 10);
    assert.equal(queue.offsetFor(CH), 15);
});

test('boot pool: 30 sessions parallel, sequential se tez, ek fail baqi theek', async () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    const fakeConnect = async (i) => {
        await new Promise(r => setTimeout(r, 200));   // WhatsApp handshake jaisa waqt
        if (i === 7) throw new Error('handshake fail');
    };
    const t0 = Date.now();
    const r = await runPool(items, { concurrency: 15, launchGapMs: 10 }, fakeConnect);
    const parallelMs = Date.now() - t0;
    assert.equal(r.started, 29);
    assert.equal(r.failed, 1);
    // Sequential hota to 30 x 200ms = 6000ms; parallel 5s se kahin kam
    assert.ok(parallelMs < 2000, `parallel ${parallelMs}ms`);
    assert.ok(r.ms < 2000);
});
