// Unpair Delete v1 tests — node tests/unpair-delete.test.js
// Confirmed loggedOut/401 par Mongo Session + session_keys + ActiveNumber +
// panel registry delete; aam disconnect (440/403/515/conflict/verify-401) par
// kuch delete nahi. Pair queue/retry/stall/reconnect/identity untouched.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'unpair-'));
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let passed = 0;
function ok(name, fn) {
    return Promise.resolve().then(fn).then(() => { passed++; console.log('ok -', name); });
}

// ── mongoose/config stub ke saath database.js load karo ──────────────────
// deleteSession mongo-auth ko runtime par require karta hai, is liye stub
// agle loadDatabase / restoreStubs() tak active rehta hai.
let restoreStubs = () => {};
function loadDatabase({ mongoAuth }) {
    restoreStubs();
    const calls = { sessionDelete: [], activeDelete: [], keysDelete: [], mongoAuthRemove: [] };
    const models = {};
    const mongooseStub = {
        Schema: class Schema {
            constructor(def, opts) { this.def = def; this.opts = opts; }
            index() {}
        },
        model(name) {
            if (!models[name]) {
                models[name] = {
                    modelName: name,
                    deleteOne: async (q) => {
                        if (name === 'Session') calls.sessionDelete.push(q);
                        if (name === 'ActiveNumber') calls.activeDelete.push(q);
                        return { deletedCount: 1 };
                    },
                    find: () => ({ lean: async () => [] }),
                    findOne: () => ({ lean: async () => null }),
                };
            }
            return models[name];
        },
        models: {},
        connection: {
            readyState: 1,
            on: () => {},
            collection: (name) => ({
                deleteMany: async (q) => { calls.keysDelete.push({ name, q }); return { deletedCount: 3 }; },
            }),
        },
        set: () => {},
    };
    mongooseStub.Schema.Types = { Mixed: class Mixed {} };

    const Module = require('module');
    const origLoad = Module._load;
    Module._load = function (req, parent, ...rest) {
        if (req === 'mongoose') return mongooseStub;
        if (req === '../config' && parent && /lib[\/\\]database\.js$/.test(parent.filename)) {
            return { MONGODB_URI: '', DEFAULT_COUNTRY_CODE: '92' };
        }
        if (req === './mongo-auth' && parent && /lib[\/\\]database\.js$/.test(parent.filename)) {
            if (mongoAuth === 'missing') {
                const e = new Error("Cannot find module './mongo-auth'");
                e.code = 'MODULE_NOT_FOUND';
                throw e;
            }
            return {
                removeNumber: async (n) => {
                    calls.mongoAuthRemove.push(n);
                    if (mongoAuth === 'throws') throw new Error('mongo-auth transient fail');
                },
            };
        }
        return origLoad.call(this, req, parent, ...rest);
    };
    const dbPath = require.resolve(path.join(ROOT, 'lib', 'database.js'));
    delete require.cache[dbPath];
    // settings-store/mongo-state bhi stubbed mongoose ke saath taaza load hon
    for (const f of ['lib/settings-store.js', 'lib/mongo-state.js']) {
        delete require.cache[require.resolve(path.join(ROOT, f))];
    }
    const db = require(dbPath);
    restoreStubs = () => { Module._load = origLoad; restoreStubs = () => {}; };
    return { db, calls };
}

async function main() {
    // 1) mongo-auth ghayab ho tab bhi Session + session_keys + ActiveNumber teeno delete
    await ok('deleteSession: mongo-auth missing par bhi teeno delete (ActiveNumber nahi rukta)', async () => {
        const { db, calls } = loadDatabase({ mongoAuth: 'missing' });
        const r = await db.deleteSessionFromMongoDB('+92 300-1111111');
        assert.strictEqual(r, true);
        assert.deepStrictEqual(calls.sessionDelete, [{ number: '923001111111' }]);
        assert.deepStrictEqual(calls.activeDelete, [{ number: '923001111111' }]);
        assert.deepStrictEqual(calls.keysDelete, [{ name: 'session_keys', q: { number: '923001111111' } }]);
    });

    // 2) mongo-auth removeNumber fail ho to session_keys seedha saaf, ActiveNumber phir bhi delete
    await ok('deleteSession: mongo-auth fail par fallback keys delete + ActiveNumber delete', async () => {
        const { db, calls } = loadDatabase({ mongoAuth: 'throws' });
        const r = await db.deleteSessionFromMongoDB('923002222222');
        assert.strictEqual(r, true);
        assert.deepStrictEqual(calls.mongoAuthRemove, ['923002222222']);
        assert.strictEqual(calls.keysDelete.length, 1);
        assert.deepStrictEqual(calls.activeDelete, [{ number: '923002222222' }]);
        assert.deepStrictEqual(calls.sessionDelete, [{ number: '923002222222' }]);
    });

    // 3) mongo-auth theek ho to wahi use hota hai, seedha collection delete nahi
    await ok('deleteSession: mongo-auth ok par removeNumber hi chalta hai', async () => {
        const { db, calls } = loadDatabase({ mongoAuth: 'ok' });
        const r = await db.deleteSessionFromMongoDB('923003333333');
        assert.strictEqual(r, true);
        assert.deepStrictEqual(calls.mongoAuthRemove, ['923003333333']);
        assert.strictEqual(calls.keysDelete.length, 0);
        assert.strictEqual(calls.activeDelete.length, 1);
    });

    // 4) khaali number par kuch nahi
    await ok('deleteSession: khaali number false, koi delete nahi', async () => {
        const { db, calls } = loadDatabase({ mongoAuth: 'ok' });
        assert.strictEqual(await db.deleteSessionFromMongoDB(''), false);
        assert.strictEqual(calls.sessionDelete.length + calls.activeDelete.length, 0);
    });

    // 5) panel registry remove: sirf wahi number jaye, doosra bache, merge mein na aaye
    await ok('panel-users remove: entry delete, doosra user mehfooz, dobara record banta hai', async () => {
        restoreStubs();
        delete require.cache[require.resolve(path.join(ROOT, 'lib', 'panel-users.js'))];
        const PU = require(path.join(ROOT, 'lib', 'panel-users.js'));
        PU.record('923004444444', { user: { name: 'Ali' }, authState: { creds: { me: {} } } });
        PU.record('923005555555', { user: { name: 'Sara' }, authState: { creds: { me: {} } } });
        assert.strictEqual(PU.remove('923004444444'), true);
        assert.strictEqual(PU.get('923004444444'), null);
        assert.strictEqual(PU.get('923005555555').name, 'Sara');
        const items = PU.mergePanelUsers({ live: [], savedNumbers: [] });
        assert.deepStrictEqual(items.map(x => x.number), ['923005555555']);
        // pehle se ghayab number remove karna bhi ok (idempotent)
        assert.strictEqual(PU.remove('923004444444'), true);
        // dobara pair par naya entry
        PU.record('923004444444', { user: { name: 'Ali' }, authState: { creds: { me: {} } } });
        assert.strictEqual(PU.get('923004444444').name, 'Ali');
        // file par bhi delete likha gaya (Mongo mirror isi save se jata hai)
        PU.remove('923004444444');
        const onDisk = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'panel-users.json'), 'utf8'));
        assert.ok(!onDisk['923004444444'] && onDisk['923005555555']);
    });

    // 6) main.js wiring: confirmed logout par teeno delete, aam disconnect par nahi
    await ok('main: confirmed logout branch mein Mongo+panel delete, baqi disconnect mein nahi', async () => {
        const main = read('main.js');
        const start = main.indexOf('function setupAutoRestart');
        const end = main.indexOf('async function ahmadPair', start);
        assert.ok(start > 0 && end > start);
        const handler = main.slice(start, end);

        // logoutConfirmed ke BAAD wala hissa = confirmed logout end-state
        const confirmedAt = handler.indexOf('logoutConfirmed.add(sanitizedNumber)');
        assert.ok(confirmedAt > 0);
        const confirmed = handler.slice(confirmedAt, handler.indexOf('// 2) Pairing was never completed', confirmedAt));
        assert.ok(confirmed.includes('deleteSessionFromMongoDB(sanitizedNumber)'), 'Mongo session delete confirmed logout par');
        assert.ok(confirmed.includes('removePanelUser(sanitizedNumber)'), 'panel registry delete confirmed logout par');
        assert.ok(confirmed.includes('quarantineRegisteredSession'), 'local dir quarantine barkarar');

        // confirmed se PEHLE (pairing-phase / conflict / verify-401) panel delete kabhi nahi,
        // aur Mongo delete sirf adhoori pairing wali do jagah par
        const before = handler.slice(0, confirmedAt);
        assert.ok(!before.includes('removePanelUser'), 'verify/conflict/pairing-phase par panel delete nahi');
        assert.strictEqual((before.match(/deleteSessionFromMongoDB/g) || []).length, 1, 'sirf adhoori pairing (401) par Mongo delete');

        // confirmed ke BAAD (440/403/405/411/500/515/network) koi delete nahi — reconnect waisa hi
        const after = handler.slice(handler.indexOf('// 2) Pairing was never completed', confirmedAt));
        // adhoori-pairing wala ek delete is hisse mein hai (pairing-phase close)
        assert.strictEqual((after.match(/deleteSessionFromMongoDB/g) || []).length, 1, 'aam disconnect par Mongo delete nahi');
        assert.ok(!after.includes('removePanelUser'), 'aam disconnect par panel delete nahi');
        assert.ok(after.includes('scheduleReconnect'), 'reconnect rasta barkarar');
    });

    // 7) resurrection guards + reset/fresh-start panel saaf + health marker
    await ok('main: creds flush/update guard, reset/fresh-start panel remove, marker', async () => {
        const main = read('main.js');
        assert.ok(main.includes("unpairDelete: 'Unpair Delete v1'"), 'health marker');
        const flush = main.slice(main.indexOf('function flushCredsToDb'), main.indexOf('function flushCredsToDb') + 900);
        assert.ok(flush.includes('logoutConfirmed.has(n)'), 'flush guard');
        assert.ok(main.includes('if (logoutConfirmed.has(sanitizedNumber)) return;'), 'creds.update guard');
        const reset = main.slice(main.indexOf('async function resetNumberSession'), main.indexOf('async function freshStartAfterLogout'));
        assert.ok(reset.includes('removePanelUser(n)'), 'reset par panel remove');
        const fresh = main.slice(main.indexOf('async function freshStartAfterLogout'), main.indexOf('const MAX_PER_IP'));
        assert.ok(fresh.includes('removePanelUser(n)'), 'fresh-start par panel remove');
        // pair queue/retry/identity ko haath nahi laga — un ke marker/function waisay hi
        assert.ok(main.includes('function scheduleReconnect'), 'reconnect untouched');
    });

    console.log(`unpair-delete: all ${passed} tests pass`);
}
main().catch(e => { console.error(e); process.exit(1); });
