// lib/mongo-state.js — Mongo State v1 (2026-12-26 user spec):
// "channel jo bhi admin panel waghera mein lagay ya group, aur session
// waghera sab MongoDB mein save hona chahiye."
//
// Pehle haal: sessions (creds + keys, lib/mongo-auth.js) + user config +
// panel channels/groups
// MongoDB mein thay, lekin baqi saari state (chauto/gcauto registries,
// panel queue pointers, gcstatreact, assistant, forwards registry,
// language, welcome, vip, antibot, antilink, notifications, global
// settings, shards, rotated YouTube cookies...)
// DATA_DIR ki JSON files mein thi — volume gaya / naya server laga to
// sab gaya.
//
// Ab: EK central store. Collection `bot_state` mein key/value docs
// (key = state file ka naam, masalan "chauto", "botlanguage").
//   - settings-store ke har loadJson/saveJson par hook: save hote hi
//     value MongoDB mein bhi (debounced async, reply slow nahi hota),
//     local file sirf fallback cache rehti hai.
//   - Boot par Mongo connect hote hi sync: Mongo mein value hai to
//     wahi jeetti hai aur local file par bhi likh di jati hai (jo
//     modules file se parhte hain unhe taaza value mil jati hai);
//     Mongo khaali hai aur local file mein data hai to one-time
//     import (migration) ho jata hai.
//   - Boot ke baad user ne kuch badla ho (dirty) to local nayi value
//     jeetti hai, purani Mongo value usay nahi kuchalti.
//   - Mongo down ho to bot local files se chalta rehta hai, crash
//     nahi, log mein saaf line aati hai. Mongo wapas aate hi sync.
//   - Pointer/counter ke liye atomicIncrement (findOneAndUpdate $inc)
//     — panel react queue isi se chalti hai, multi-server par bhi
//     pointer takrata nahi.
//   - Baileys key files (pre-key/session/sender-key/app-state) bhi
//     `session_keys` collection mein mirror hoti hain; local folder
//     khaali ho (naya server/volume) to Mongo se wapas aa jati hain.
//     Creds pehle ki tarah `sessions` collection mein hain (database.js).
//   - Rotated YouTube cookies blob ke tor par yahin save hoti hain
//     (value kabhi log nahi hoti).
//
// Jo cheez pehle se apni Mongo collection mein hai wo yahan dobara
// nahi aati: sessions creds, user-configs, numbers, stats, panel
// channels/groups (channels-store/groups-store apni migration khud
// karte hain), panel-react-queue (atomic pointer, alag rasta),
// status/vo/media caches (TTL/disposable — dobara ban jate hain).
'use strict';

const fs = require('fs');
const path = require('path');

const VERSION = 'Mongo State v1';

let mongoose = null;
try { mongoose = require('mongoose'); } catch (_) {}

const EXCLUDE_BASENAMES = new Set([
    'user-configs.json',      // UserConfig collection (database.js)
    'numbers.json',           // ActiveNumber collection
    'stats.json',             // Stats collection
    'channels.json',          // PanelChannel collection (channels-store)
    'groups.json',            // PanelGroup collection (groups-store)
    'panel-react-queue.json', // atomic pointer — panel-react-queue.js khud
    'yt-cookies-rotated.json',// meta only — asal cookies blob neeche
    'manifest.json',          // media pool cache (disposable)
    'chpoll-jid-cache.json',  // resolve cache (disposable)
]);
const EXCLUDE_PATH_PARTS = ['/sessions/', '/vo-cache/', '/media-cache/', '/premium-packs/', '/stickers/', '/botpics/', '/bgmusic/', '/kbgmusic/', '/menu-video/', '/menu-voice/'];

function keyForFile(file) {
    if (!file || typeof file !== 'string') return null;
    const norm = file.replace(/\\/g, '/');
    const base = path.basename(norm);
    if (!base.endsWith('.json')) return null;
    if (EXCLUDE_BASENAMES.has(base)) return null;
    if (/^status-cache-\d+\.json$/.test(base)) return null;   // TTL status cache
    if (/^creds(-backup)?[.-]/.test(base)) return null;       // session creds — sessions collection
    for (const part of EXCLUDE_PATH_PARTS) if (norm.includes(part)) return null;
    return base.slice(0, -5);
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isEmptyValue = (v) => v == null
    || (Array.isArray(v) && v.length === 0)
    || (typeof v === 'object' && Object.keys(v).length === 0);

// ── models ──────────────────────────────────────────────────────────
let BotState = null, SessionKey = null;
function models() {
    if (!mongoose) return {};
    if (!BotState) {
        const schema = new mongoose.Schema({
            key: { type: String, required: true, unique: true, index: true },
            value: { type: mongoose.Schema.Types.Mixed, default: null },
            updatedAt: { type: Date, default: Date.now },
        }, { collection: 'bot_state', minimize: false });
        BotState = mongoose.models.BotState || mongoose.model('BotState', schema);
    }
    if (!SessionKey) {
        const schema = new mongoose.Schema({
            number: { type: String, required: true, index: true },
            file: { type: String, required: true },
            content: { type: String, required: true },
            updatedAt: { type: Date, default: Date.now },
        }, { collection: 'session_keys', minimize: false });
        schema.index({ number: 1, file: 1 }, { unique: true });
        SessionKey = mongoose.models.SessionKey || mongoose.model('SessionKey', schema);
    }
    return { BotState, SessionKey };
}
const mongoReady = () => !!(mongoose && mongoose.connection && mongoose.connection.readyState === 1);

// ── registry / cache ────────────────────────────────────────────────
const registry = new Map();   // key -> { file, value, dirty, synced, timer }
const syncCallbacks = [];
let syncState = { done: false, at: 0, fromMongo: [], imported: [], error: null, syncing: false };
let downLogged = false;

function log(msg) { try { console.log(`[MONGO-STATE] ${msg}`); } catch (_) {} }

function entryFor(key, file) {
    let e = registry.get(key);
    if (!e) { e = { file: file || null, value: undefined, dirty: false, synced: false, timer: null }; registry.set(key, e); }
    if (file && !e.file) e.file = file;
    return e;
}

function writeLocalFile(file, value) {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-mongo-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
        fs.renameSync(tmp, file);
        return true;
    } catch (_) { return false; }
}
function readLocalFile(file) {
    try {
        const v = JSON.parse(fs.readFileSync(file, 'utf8'));
        return (v && typeof v === 'object') ? v : undefined;
    } catch (_) { return undefined; }
}

async function upsert(key, value) {
    const { BotState: M } = models();
    if (!M || !mongoReady()) return false;
    await M.findOneAndUpdate(
        { key },
        { $set: { value: clone(value), updatedAt: new Date() } },
        { upsert: true }
    );
    return true;
}

function scheduleMirror(key) {
    const e = registry.get(key);
    if (!e || e.timer) return;
    e.timer = setTimeout(() => {
        e.timer = null;
        flushKey(key).catch(() => {});
    }, 800);
    if (e.timer.unref) e.timer.unref();
}
async function flushKey(key) {
    const e = registry.get(key);
    if (!e || !e.dirty || e.value === undefined) return false;
    if (!mongoReady()) {
        if (!downLogged) { downLogged = true; log('MongoDB down hai — state local files se chal rahi hai, Mongo aate hi sync ho jayegi'); }
        return false;
    }
    try {
        await upsert(key, e.value);
        e.dirty = false; e.synced = true;
        return true;
    } catch (err) {
        log(`"${key}" Mongo mein save nahi hua (${err.message}) — local file mein mehfooz hai, dobara koshish hogi`);
        scheduleMirror(key);
        return false;
    }
}
// Fast v1: keys ek-ek karke nahi, chhote batches mein parallel —
// boot sync par har key ek Mongo round-trip thi, 20+ keys = seconds.
async function inBatches(keys, size, fn) {
    for (let i = 0; i < keys.length; i += size) {
        await Promise.all(keys.slice(i, i + size).map(k => fn(k).catch(() => false)));
    }
}
async function flushAll() {
    const keys = [...registry.keys()];
    let ok = 0;
    await inBatches(keys, 6, async (k) => { if (await flushKey(k)) ok++; });
    return ok;
}

// ── settings-store hooks ────────────────────────────────────────────
function noteLoad(file) {
    const key = keyForFile(file);
    if (!key) return;
    const e = entryFor(key, file);
    if (e.value === undefined) {
        const local = readLocalFile(file);
        if (local !== undefined) e.value = local;
    }
    maybeSyncKey(key);
}
function noteSave(file, data) {
    const key = keyForFile(file);
    if (!key) return;
    const e = entryFor(key, file);
    e.value = clone(data);
    e.dirty = true;
    scheduleMirror(key);
}

// Direct value set (cookies blob waghera — file ke baghair ya file ke saath)
function setValue(key, value, file) {
    const e = entryFor(key, file || null);
    e.value = clone(value);
    e.dirty = true;
    scheduleMirror(key);
}
function getValue(key) {
    const e = registry.get(key);
    return e ? clone(e.value) : undefined;
}
function registerKey(key, file) {
    const e = entryFor(key, file || null);
    if (e.value === undefined && file) {
        const local = readLocalFile(file);
        if (local !== undefined) e.value = local;
    }
    maybeSyncKey(key);
    return e;
}

// ── boot sync / migration ───────────────────────────────────────────
async function syncKey(key) {
    const e = registry.get(key);
    if (!e || e.synced || !mongoReady()) return false;
    const { BotState: M } = models();
    const doc = await M.findOne({ key }).lean();
    if (doc && doc.value !== undefined && doc.value !== null) {
        if (e.dirty) {
            // Boot ke baad user ne badla — nayi local value jeetti hai.
            await flushKey(key);
        } else {
            e.value = clone(doc.value);
            e.synced = true;
            if (e.file) writeLocalFile(e.file, e.value);
            if (!syncState.fromMongo.includes(key)) syncState.fromMongo.push(key);
        }
        return true;
    }
    // Mongo khaali — local data hai to one-time import (migration).
    const local = e.value !== undefined ? e.value : (e.file ? readLocalFile(e.file) : undefined);
    if (local !== undefined && !isEmptyValue(local)) {
        e.value = clone(local);
        e.dirty = true;
        const ok = await flushKey(key);
        if (ok && !syncState.imported.includes(key)) syncState.imported.push(key);
        return ok;
    }
    e.synced = true;   // dono khaali — kuch karna nahi, agli save mirror hogi
    return true;
}
function maybeSyncKey(key) {
    const e = registry.get(key);
    if (!e || e.synced || !mongoReady()) return;
    syncKey(key).then(() => fireSyncCallbacks()).catch(() => {});
}

let initDone = false;
async function init() {
    if (!mongoReady()) return false;
    if (syncState.syncing) return true;
    syncState.syncing = true;
    try {
        downLogged = false;
        const keys = [...registry.keys()];
        await inBatches(keys, 6, (k) => syncKey(k));   // Fast v1: parallel boot sync
        syncState.done = true;
        syncState.at = Date.now();
        syncState.error = null;
        log(`${VERSION}: ${syncState.fromMongo.length} cheezen Mongo se load, ${syncState.imported.length} local se import (migration), kul registered ${registry.size}`);
        fireSyncCallbacks();
        return true;
    } catch (err) {
        syncState.error = String(err && err.message || err);
        log(`sync fail (${syncState.error}) — local files se chal raha hai`);
        return false;
    } finally {
        syncState.syncing = false;
    }
}
function fireSyncCallbacks() {
    for (const cb of syncCallbacks) { try { cb(); } catch (_) {} }
}
function onSync(cb) {
    if (typeof cb === 'function') syncCallbacks.push(cb);
    if (syncState.done) { try { cb(); } catch (_) {} }
}

// Mongo connect/reconnect par khud sync — database.js ko kuch karna nahi.
if (mongoose && mongoose.connection && typeof mongoose.connection.on === 'function' && !initDone) {
    initDone = true;
    mongoose.connection.on('connected', () => { init().catch(() => {}); });
    mongoose.connection.on('reconnected', () => { init().catch(() => {}); });
    if (mongoReady()) init().catch(() => {});
}

// ── atomic pointer/counter ──────────────────────────────────────────
// value ke andar nested field ko $inc karo (masalan
// "targets.123@newsletter.offset"). Doc na ho to seedValue se banao.
// Return: increment ke BAAD ki field value, ya null (Mongo down —
// caller local fallback use kare).
async function atomicIncrement(key, fieldPath, delta, seedValue) {
    if (!mongoReady()) return null;
    const { BotState: M } = models();
    if (!M) return null;
    const e = entryFor(key, null);
    try {
        // Pehle doc ensure karo (seed ke saath, sirf insert par).
        await M.updateOne(
            { key },
            { $setOnInsert: { key, value: clone(seedValue !== undefined ? seedValue : (e.value !== undefined ? e.value : {})), updatedAt: new Date() } },
            { upsert: true }
        );
        const q = M.findOneAndUpdate(
            { key },
            { $inc: { [`value.${fieldPath}`]: delta }, $set: { updatedAt: new Date() } },
            { new: true }
        );
        const doc = await (q && typeof q.lean === 'function' ? q.lean() : q);
        if (!doc) return null;
        e.value = clone(doc.value);
        e.synced = true;
        e.dirty = false;
        let cur = doc.value;
        for (const part of fieldPath.split('.')) cur = cur && cur[part];
        return typeof cur === 'number' ? cur : null;
    } catch (err) {
        log(`atomicIncrement "${key}" fail (${err.message}) — local pointer use hoga`);
        return null;
    }
}

// ── binary blob dirs (bot pic / owner pic) ──────────────────────────
// Chhoti per-user photos bhi MongoDB mein: bot_state key ke andar
// { filename: base64 }. Boot sync par ghayab files wapas, local nayi
// files upload. 2MB se bari file skip (Mongo doc limit ki hifazat).
const blobDirs = new Map();   // key -> dir
function registerBlobDir(key, dir) {
    blobDirs.set(key, dir);
    registerKey(key, null);
}
function scanBlobDir(key) {
    const dir = blobDirs.get(key);
    const out = {};
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!/\.(jpg|jpeg|png|off)$/i.test(f)) continue;
            try {
                const full = path.join(dir, f);
                const st = fs.statSync(full);
                if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
                out[f] = fs.readFileSync(full).toString('base64');
            } catch (_) {}
        }
    } catch (_) {}
    return out;
}
function noteBlobDir(key) {
    if (!blobDirs.has(key)) return;
    setValue(key, scanBlobDir(key));
}
function restoreBlobDirs() {
    for (const [key, dir] of blobDirs) {
        const blob = getValue(key);
        let changed = false;
        if (blob && typeof blob === 'object') {
            try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
            for (const [f, b64] of Object.entries(blob)) {
                if (f.includes('/') || f.includes('\\')) continue;
                const full = path.join(dir, f);
                if (fs.existsSync(full)) continue;
                try { fs.writeFileSync(full, Buffer.from(String(b64), 'base64')); changed = true; } catch (_) {}
            }
        }
        // Local files jo Mongo mein nahi, wo upload (migration / nayi pic)
        const local = scanBlobDir(key);
        const merged = { ...(blob && typeof blob === 'object' ? blob : {}), ...local };
        if (JSON.stringify(merged) !== JSON.stringify(blob || {})) setValue(key, merged);
        if (changed) log(`"${key}" photos MongoDB se restore huin`);
    }
}
onSync(() => restoreBlobDirs());

// ── status / marker ─────────────────────────────────────────────────
function status() {
    return {
        version: VERSION,
        mongo: mongoReady(),
        synced: syncState.done,
        registered: registry.size,
        fromMongo: [...syncState.fromMongo],
        imported: [...syncState.imported],
        pending: [...registry.entries()].filter(([, e]) => e.dirty).map(([k]) => k),
        lastSyncAt: syncState.at || null,
        error: syncState.error,
    };
}
function statusLine() {
    const s = status();
    if (!s.mongo) return `🗄️ *${VERSION}*: MongoDB connect nahi — state local files se chal rahi hai`;
    const loaded = s.fromMongo.length + s.imported.length;
    return `🗄️ *${VERSION}*: ${loaded} cheezen MongoDB se (${s.fromMongo.length} load, ${s.imported.length} import), kul ${s.registered} registered${s.pending.length ? `, ${s.pending.length} save hona baqi` : ''}`;
}

// ── tests ───────────────────────────────────────────────────────────
function _clearKeyForTest(key) {
    const e = registry.get(key);
    if (e) { if (e.timer) clearTimeout(e.timer); registry.delete(key); }
}
function _resetForTest(mockModel, mockSessionKeyModel) {
    registry.clear();
    syncCallbacks.length = 0;
    syncState = { done: false, at: 0, fromMongo: [], imported: [], error: null, syncing: false };
    downLogged = false;
    if (mockModel !== undefined) BotState = mockModel;
    if (mockSessionKeyModel !== undefined) SessionKey = mockSessionKeyModel;
}

module.exports = {
    VERSION, keyForFile, noteLoad, noteSave, setValue, getValue, registerKey,
    init, onSync, status, statusLine, flushAll, flushKey, atomicIncrement,
    mongoReady,
    registerBlobDir, noteBlobDir,
    _resetForTest, _clearKeyForTest,
};
