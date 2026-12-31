const mongoose = require('mongoose');
const config = require('../config');
const settingsStore = require('./settings-store');   // settings/session JSON: atomic + corrupt-recovery (lib/settings-store.js)

// ===========================================================
// CONNECTDB
// ===========================================================
let _connecting = null;   // Fast v1: ek hi connect koshish ek waqt mein (do caller = do handshake nahi)
const connectdb = async () => {
    if (mongoose.connection.readyState === 1) return true;
    if (_connecting) return _connecting;
    _connecting = _connectdbOnce().finally(() => { _connecting = null; });
    return _connecting;
};
const _connectdbOnce = async () => {
    try {
        if (mongoose.connection.readyState === 1) return true;

        const mongoUri = String(config.MONGODB_URI || '').trim();
        const isPlaceholderUri = /(?:USERNAME:PASSWORD|@CLUSTER\.mongodb\.net|\/DATABASE(?:\?|$)|<\s*(?:username|password|cluster|database)\s*>)/i.test(mongoUri);
        if (!mongoUri || isPlaceholderUri) {
            console.log("ℹ️ MongoDB not configured -> running in FAST LOCAL MODE (files in DATA_DIR). Set DATA_DIR to a Railway Volume to keep data across deploys.");
            return false;
        }
        mongoose.set('strictQuery', false);
        // Fast v1: boot par Mongo 13.3s le raha tha. family:4 = IPv6 DNS
        // ki dair khatam (Atlas SRV par aam wajah), timeout chhota taake
        // atki koshish jaldi fail ho aur retry foran ho, pool thora bara
        // taake 38 sessions ki queries line mein na lagen.
        await mongoose.connect(mongoUri, {
            maxPoolSize: 20,
            minPoolSize: 2,
            family: 4,
            serverSelectionTimeoutMS: 8000,
            socketTimeoutMS: 60000,
            bufferCommands: false,
            connectTimeoutMS: 8000
        });
        console.log("✅ Database Connected Successfully");

        mongoose.connection.on('error', (err) => console.error('❌ MongoDB error:', err.message));
        mongoose.connection.on('disconnected', () => console.warn('⚠️ MongoDB disconnected'));
        mongoose.connection.on('reconnected', () => console.log('✅ MongoDB reconnected'));
        return true;
    } catch (e) {
        console.error("❌ Database Connection Failed:", e.message);
        return false;
    }
};

const connectdbForever = async () => {
    // Fast v1: retry gap 15s -> 2s (pehli koshish fail ho to sessions
    // 15 second khaali na bethen). Kul koshishen zyada, waqt wahi.
    for (let i = 0; i < 120; i++) {
        if (await connectdb()) return true;
        const uri = String(config.MONGODB_URI || '');
        if (!uri || /USERNAME:PASSWORD|@CLUSTER\.mongodb\.net/i.test(uri)) return false;   // not configured: retrying is useless
        await new Promise(r => setTimeout(r, 2000));
    }
    return false;
};

// ===========================================================
// SCHEMAS
// ===========================================================
const sessionSchema = new mongoose.Schema({
    number: { type: String, required: true, unique: true, index: true },
    credentials: { type: Object, required: true },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

// config = Mixed: pehle strict nested schema thi, is liye PREFIX / WORK_TYPE / MENU_BOT_NAME / OWNER_NAME jaisi
// custom keys MongoDB se wapas padhte waqt gum ho jati thin (cache expire hone ke baad setting reset). Ab sab keys bachti hain.
const userConfigSchema = new mongoose.Schema({
    number: { type: String, required: true, unique: true, index: true },
    config: { type: mongoose.Schema.Types.Mixed, default: {} },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
}, { minimize: false });

const otpSchema = new mongoose.Schema({
    number: { type: String, required: true, index: true },
    otp: { type: String, required: true },
    config: { type: Object, required: true },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 5 * 60000), index: { expires: '5m' } },
    createdAt: { type: Date, default: Date.now }
});

const activeNumberSchema = new mongoose.Schema({
    number: { type: String, required: true, unique: true, index: true },
    lastConnected: { type: Date, default: Date.now },
    isActive: { type: Boolean, default: true },
    server: { type: String, index: true },         // which bot process owns this session (SERVER_ID)
    shard: { type: String, index: true }           // which LOGICAL server (1..N) on the pair site the user chose
});
// Several bot servers can share one MongoDB: each one only restores ITS OWN numbers.
const SERVER_ID = String(process.env.SERVER_ID || '1');

const statsSchema = new mongoose.Schema({
    number: { type: String, required: true },
    date: { type: String, required: true },
    commandsUsed: { type: Number, default: 0 },
    messagesReceived: { type: Number, default: 0 },
    messagesSent: { type: Number, default: 0 },
    groupsInteracted: { type: Number, default: 0 }
});

// Premium promo codes grant a fixed number of access days.
const promoCodeSchema = new mongoose.Schema({
    code: { type: String, required: true, unique: true, index: true },
    maxUses: { type: Number, default: 3 },
    usedBy: [{ type: String }],
    usedCount: { type: Number, default: 0 },
    premiumDays: { type: Number, default: 30 },
    createdBy: { type: String, required: true },
    expiresAt: { type: Date, default: null },
    active: { type: Boolean, default: true },
    createdAt: { type: Date, default: Date.now }
});

const promoPremiumSchema = new mongoose.Schema({
    number: { type: String, required: true, unique: true, index: true },
    code: { type: String, required: true },
    unlockedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }
});

// ===========================================================
// MODELS
// ===========================================================
const Session = mongoose.model('Session', sessionSchema);
const UserConfig = mongoose.model('UserConfig', userConfigSchema);
const OTP = mongoose.model('OTP', otpSchema);
const ActiveNumber = mongoose.model('ActiveNumber', activeNumberSchema);
const Stats = mongoose.model('Stats', statsSchema);
const PromoCode = mongoose.model('PromoCode', promoCodeSchema);
const PromoPremium = mongoose.model('PromoPremium', promoPremiumSchema);

// ===========================================================
// STATS QUEUE
// ===========================================================
const pendingStats = new Map();
let statsFlushTimer = null;

function scheduleStatsFlush() {
    if (statsFlushTimer) return;
    statsFlushTimer = setTimeout(() => {
        statsFlushTimer = null;
        flushStats().catch(e => console.error('Stats flush error:', e.message));
    }, 2000);
    if (statsFlushTimer.unref) statsFlushTimer.unref();
}

function cleanNumber(number) {
    let value = String(number || '').replace(/\D/g, '');
    if (value.startsWith('0')) value = `${config.DEFAULT_COUNTRY_CODE}${value.slice(1)}`;
    return value;
}

// ===========================================================
// SESSION
// ===========================================================
async function saveSessionToMongoDB(number, credentials) {
    if (!dbReady()) return settingsStore.saveJson(sessFile(String(number).replace(/\D/g, '')), credentials).ok;
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        await Session.findOneAndUpdate(
            { number: sanitized },
            { credentials, updatedAt: new Date() },
            { upsert: true, new: true }
        );
        return true;
    } catch (e) { console.error('saveSession error:', e.message); return false; }
}

// Fast v3: boot par saari creds EK batch query mein pehle se le aao.
// Pehle har session pool slot ke andar apni alag Mongo query karta tha
// (44 number = 44 round-trip, slot roke hue). Keeper prefetch karta hai,
// ahmadPair ka getSessionFromMongoDB cache se foran jawab deta hai.
// Cache sirf 60s, aur istemal par entry khatam (stale creds kabhi nahi).
const _credsPrefetch = new Map(); // number -> { at, creds }
async function prefetchSessions(numbers) {
    const wanted = [...new Set((numbers || []).map(n => String(n).replace(/\D/g, '')).filter(Boolean))];
    if (!wanted.length || !dbReady()) return 0;
    let got = 0;
    try {
        for (let i = 0; i < wanted.length; i += 25) {
            const batch = wanted.slice(i, i + 25);
            const rows = await Session.find({ number: { $in: batch } }).lean();
            const byNum = new Map(rows.map(r => [String(r.number).replace(/\D/g, ''), r.credentials]));
            for (const n of batch) {
                _credsPrefetch.set(n, { at: Date.now(), creds: byNum.has(n) ? byNum.get(n) : null });
                if (byNum.has(n)) got++;
            }
        }
    } catch (e) { console.error('prefetchSessions error:', e.message); }
    return got;
}

async function getSessionFromMongoDB(number) {
    const _pn = String(number).replace(/\D/g, '');
    const _hit = _credsPrefetch.get(_pn);
    if (_hit) {
        _credsPrefetch.delete(_pn);
        if (Date.now() - _hit.at < 60000) return _hit.creds;
    }
    // boot par Mongo connect hone se pehle "session nahi hai" na samjho
    const uri = String(config.MONGODB_URI || '');
    if (!dbReady() && uri && !/USERNAME:PASSWORD|@CLUSTER\.mongodb\.net/i.test(uri)) {
        connectdb().catch(() => {});
        for (let i = 0; i < 80 && !dbReady(); i++) await new Promise(r => setTimeout(r, 250));
    }
    if (!dbReady()) { try { return JSON.parse(fs.readFileSync(sessFile(String(number).replace(/\D/g, '')), 'utf8')); } catch (_) { return null; } }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        const session = await Session.findOne({ number: sanitized });
        return session ? session.credentials : null;
    } catch (e) { console.error('getSession error:', e.message); return null; }
}

async function getNumbersWithSavedCreds(numbers) {
    const wanted = [...new Set((numbers || []).map(n => String(n).replace(/\D/g, '')).filter(Boolean))];
    if (!wanted.length) return new Set();
    if (!dbReady()) {
        return new Set(wanted.filter(n => { try { return fs.existsSync(sessFile(n)); } catch (_) { return false; } }));
    }
    try {
        const rows = await Session.find({ number: { $in: wanted } }, { number: 1 }).lean();
        return new Set(rows.map(r => r.number));
    } catch (e) { console.error('getNumbersWithSavedCreds error:', e.message); return new Set(); }
}

// Fast v1: creds wale SAARE numbers ek query mein — keeper isay
// getAllNumbersFromMongoDB ke SAATH parallel chala sakta hai (pehle
// pehli query ke jawab ke baad dusri shuru hoti thi = do round-trip
// ek ke baad ek, boot par har second qeemti hai).
async function getAllCredNumbers() {
    if (!dbReady()) return null;   // null = Mongo nahi, caller purana rasta le
    try {
        const rows = await Session.find({}, { number: 1 }).lean();
        return new Set(rows.map(r => String(r.number).replace(/\D/g, '')).filter(Boolean));
    } catch (e) { console.error('getAllCredNumbers error:', e.message); return null; }
}

// Fast v3: creds wale numbers + halki meta (registered? kab update hua?)
// ek query mein, poori creds load kiye baghair. Keeper is se zinda
// (registered) pehle aur adhoori/mari pairing aakhir mein rakhta hai —
// pehle dead number queue ke aage khare hokar zinda users rokte thay.
async function getAllCredMeta() {
    if (!dbReady()) return null;
    try {
        const rows = await Session.find({}, { number: 1, updatedAt: 1, 'credentials.registered': 1 }).lean();
        const out = new Map();
        for (const r of rows) {
            const n = String(r.number).replace(/\D/g, '');
            if (!n) continue;
            const reg = r.credentials && typeof r.credentials.registered === 'boolean' ? r.credentials.registered : null;
            out.set(n, { registered: reg, updatedAt: r.updatedAt ? new Date(r.updatedAt).getTime() : 0 });
        }
        return out;
    } catch (e) { console.error('getAllCredMeta error:', e.message); return null; }
}

// Session Restore v2: sirf ActiveNumber wale numbers ki meta — poori
// Session collection (183 purane docs) scan 600ms race haar jati thi,
// keeper ko 0 numbers milte aur sessions 2 minute late uthte thay.
async function getCredMetaFor(numbers) {
    if (!dbReady()) return null;
    const wanted = [...new Set((numbers || []).map(n => String(n).replace(/\D/g, '')).filter(Boolean))];
    if (!wanted.length) return new Map();
    try {
        const rows = await Session.find({ number: { $in: wanted } }, { number: 1, updatedAt: 1, 'credentials.registered': 1 }).lean();
        const out = new Map();
        for (const r of rows) {
            const n = String(r.number).replace(/\D/g, '');
            if (!n) continue;
            const reg = r.credentials && typeof r.credentials.registered === 'boolean' ? r.credentials.registered : null;
            out.set(n, { registered: reg, updatedAt: r.updatedAt ? new Date(r.updatedAt).getTime() : 0 });
        }
        return out;
    } catch (e) { console.error('getCredMetaFor error:', e.message); return null; }
}

// Unpair Delete v1: confirmed loggedOut/401 (ya reset/adhoori pairing) par
// Mongo session POORI tarah jaye — Session creds + session_keys + ActiveNumber.
// Pehle teeno ek hi try mein ek ke baad ek the: mongo-auth ka require/removeNumber
// fail ho jaye (module ghayab / transient error) to ActiveNumber delete kabhi
// chalta hi nahi tha — keeper/panel mara hua number zinda samajhte rehte thay.
// Ab har delete alag try mein hai; ek fail ho to baqi phir bhi hote hain, aur
// session_keys seedha collection se bhi saaf hoti hain (mongo-auth na ho tab bhi).
// Prefetch cache bhi saaf — warna boot-prefetch ki revoked creds 60s ke andar
// getSessionFromMongoDB se wapas mil sakti thin.
async function deleteSessionFromMongoDB(number) {
    const sanitized = String(number || '').replace(/[^0-9]/g, '');
    if (!sanitized) return false;
    _credsPrefetch.delete(sanitized);
    if (!dbReady()) { try { fs.unlinkSync(sessFile(sanitized)); } catch (_) {} delete L.numbers[sanitized]; jsonSave('numbers.json', L.numbers); return true; }
    let ok = true;
    try { await Session.deleteOne({ number: sanitized }); }
    catch (e) { ok = false; console.error('deleteSession (Session) error:', e.message); }
    let keysDone = false;
    try {
        const mongoAuth = require('./mongo-auth');
        if (mongoAuth && typeof mongoAuth.removeNumber === 'function') {
            await mongoAuth.removeNumber(sanitized);
            keysDone = true;
        }
    } catch (e) {
        if (!e || e.code !== 'MODULE_NOT_FOUND') console.error('deleteSession (mongo-auth) error:', e.message);
    }
    if (!keysDone) {
        try { await mongoose.connection.collection('session_keys').deleteMany({ number: sanitized }); }
        catch (e) { ok = false; console.error('deleteSession (session_keys) error:', e.message); }
    }
    try { await ActiveNumber.deleteOne({ number: sanitized }); }
    catch (e) { ok = false; console.error('deleteSession (ActiveNumber) error:', e.message); }
    return ok;
}

// ===========================================================
// USER CONFIG
// ===========================================================
// Every incoming message asks for the user's config. Without a cache that is one MongoDB
// round-trip per message (and per status!) for every session — the main reason for slowness.
const fs = require('fs');
const pathMod = require('path');
const dbReady = () => mongoose.connection.readyState === 1;
const localCfgFile = pathMod.join(process.env.DATA_DIR || pathMod.join(__dirname, '..', 'data', 'db'), 'user-configs.json');
let localCfg = settingsStore.loadJson(localCfgFile, {});
const saveLocalCfg = () => { settingsStore.saveJson(localCfgFile, localCfg); };

// ===========================================================
// LOCAL MODE (no MongoDB needed) - plain JSON files, in-memory first = very fast
// ===========================================================
const DATA_DIR = process.env.DATA_DIR || pathMod.join(__dirname, '..', 'data', 'db');
try { fs.mkdirSync(pathMod.join(DATA_DIR, 'sessions'), { recursive: true }); } catch (_) {}
const jsonLoad = (name, def) => settingsStore.loadJson(pathMod.join(DATA_DIR, name), def);
const writers = {};
const jsonSave = (name, obj) => {            // debounced, so heavy traffic never blocks on disk
    clearTimeout(writers[name]);
    writers[name] = setTimeout(() => { settingsStore.saveJson(pathMod.join(DATA_DIR, name), obj); }, 500);
    if (writers[name].unref) writers[name].unref();
};
const L = { numbers: jsonLoad('numbers.json', {}), stats: jsonLoad('stats.json', {}), otps: new Map() };

// FIX 36: local OTP entries ki expiry sweep — 10 min purani entries delete karo
// (entry par createdAt store hota hai). Har access par + har 5 min interval par.
const sweepOtps = () => {
    const now = Date.now();
    for (const [k, v] of L.otps) {
        if (!v || (v.createdAt && now - v.createdAt > 10 * 60 * 1000) || (v.exp && v.exp <= now)) L.otps.delete(k);
    }
};
{ const t = setInterval(sweepOtps, 5 * 60 * 1000); if (t.unref) t.unref(); }

// ---- Global settings (ported commands ke liye) ----
// Loader (zzz-ported-commands-loader.js) inhe realDb se leta hai, lekin ye
// functions maujood hi nahi thin — .unban jaisi commands har baar
// "database.getGlobalSetting is not a function" se crash hoti thin.
// File-backed (DATA_DIR/global-settings.json, volume par mehfooz) aur SYNC,
// kyunke ported commands inhe bina await ke bulate hain.
const GLOBAL_SETTINGS_FILE = pathMod.join(DATA_DIR, 'global-settings.json');
let globalSettings = settingsStore.loadJson(GLOBAL_SETTINGS_FILE, {});
// Mongo State v1: global settings ab bot_state mein bhi save hoti hain
// (settings-store hook); boot sync ke baad taaza value dobara parh lo.
try {
    require('./mongo-state').onSync(() => {
        const v = settingsStore.loadJson(GLOBAL_SETTINGS_FILE, {});
        if (v && typeof v === 'object' && !Array.isArray(v)) globalSettings = v;
    });
} catch (_) {}
function getGlobalSetting(key, def) {
    const v = globalSettings[key];
    return v === undefined ? def : v;
}
function setGlobalSetting(key, value) {
    globalSettings[key] = value;
    const r = settingsStore.saveJson(GLOBAL_SETTINGS_FILE, globalSettings);
    if (!r.ok) console.error('[GLOBAL-SETTINGS] save failed:', r.code || '', r.message);
    return r.ok;
}
const sessFile = (n) => pathMod.join(DATA_DIR, 'sessions', `${n}.json`);
const userConfigCache = new Map();          // number -> { at, config }
const USER_CONFIG_TTL_MS = 5 * 60 * 1000;   // updates refresh the cache instantly, so a long TTL is safe

async function getUserConfigFromMongoDB(number) {
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        const hit = userConfigCache.get(sanitized);
        if (hit && Date.now() - hit.at < USER_CONFIG_TTL_MS) return hit.config;
        if (!dbReady()) return (hit && hit.config) || localCfg[sanitized] || {};   // Mongo down: never block the bot
        // v13.5: Mongo (Atlas free cluster) kabhi 10-60s atak jata hai — pehle HAR message us dauran ruk jata tha ("bot kaam nahi kar raha").
        // Ab: purani (stale) config foran milti hai aur naya data peeche se aata hai; pehli baar sirf 3 second tak intezar.
        const fetchFresh = async () => {
            const doc = await UserConfig.findOne({ number: sanitized });
            if (doc) userConfigCache.set(sanitized, { at: Date.now(), config: doc.config });
            return doc;
        };
        if (hit) {
            if (!hit.refreshing) { hit.refreshing = true; fetchFresh().catch(() => {}).finally(() => { hit.refreshing = false; }); }
            return hit.config;
        }
        let configDoc = null;
        try {
            configDoc = await Promise.race([fetchFresh(), new Promise((_, rej) => setTimeout(() => rej(new Error('config timeout')), 3000))]);
        } catch (e) {
            if (/config timeout/.test(e.message)) return localCfg[sanitized] || {};   // Mongo slow: bot chalta rahe, agle message par dobara koshish
            throw e;
        }
        if (configDoc) return configDoc.config;

        const defaultConfig = {
            AUTO_RECORDING: 'false',
            AUTO_TYPING: 'false',
            ANTI_CALL: 'false',
            REJECT_MSG: '*🔕 ʏᴏᴜʀ ᴄᴀʟʟ ᴡᴀs ᴀᴜᴛᴏᴍᴀᴛɪᴄᴀʟʟʏ ʀᴇᴊᴇᴄᴛᴇᴅ..!*',
            READ_MESSAGE: 'false',
            AUTO_VIEW_STATUS: 'true',
            AUTO_LIKE_STATUS: 'true',
            STATUS_DEFAULTS_V3: '1',
            AUTO_STATUS_REPLY: 'false',
            AUTO_STATUS_MSG: 'Hello from black popkid!',
            AUTO_LIKE_EMOJI: ['❤️', '👍', '😮', '😎'],
            OWNER_DISPLAY_NUMBER: ''
        };
        await UserConfig.create({ number: sanitized, config: defaultConfig });
        userConfigCache.set(sanitized, { at: Date.now(), config: defaultConfig });
        return defaultConfig;
    } catch (e) { console.error('getUserConfig error:', e.message); return {}; }
}

// Naya pairing / logout par is user ki saari saved settings saaf (branding, prefix, mode, auto-status ... sab default)
async function deleteUserConfig(number) {
    const sanitized = String(number || '').replace(/\D/g, '');
    if (!sanitized) return false;
    userConfigCache.delete(sanitized);
    delete localCfg[sanitized]; saveLocalCfg();
    if (!dbReady()) return true;
    try { await UserConfig.deleteOne({ number: sanitized }); return true; }
    catch (e) { console.error('deleteUserConfig error:', e.message); return false; }
}

async function updateUserConfigInMongoDB(number, newConfig) {
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        // apply instantly (cache + local file), then persist to Mongo when it is reachable
        userConfigCache.set(sanitized, { at: Date.now(), config: newConfig });
        localCfg[sanitized] = newConfig; saveLocalCfg();
        if (!dbReady()) return true;   // local mode: already saved above
        await UserConfig.findOneAndUpdate(
            { number: sanitized },
            { config: newConfig, updatedAt: new Date() },
            { upsert: true, new: true }
        );
        return true;
    } catch (e) { console.error('updateUserConfig error:', e.message); return true; }
}

// ===========================================================
// OTP
// ===========================================================
async function saveOTPToMongoDB(number, otp, config) {
    if (!dbReady()) { sweepOtps(); L.otps.set(String(number).replace(/\D/g, '') + ':' + otp, { config, exp: Date.now() + 10 * 60000, createdAt: Date.now() }); return true; }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        await OTP.create({ number: sanitized, otp, config });
        return true;
    } catch (e) { console.error('saveOTP error:', e.message); return false; }
}

async function verifyOTPFromMongoDB(number, otp) {
    if (!dbReady()) { sweepOtps(); const k = String(number).replace(/\D/g, '') + ':' + otp; const r = L.otps.get(k); L.otps.delete(k); return r && r.exp > Date.now() ? { valid: true, config: r.config } : { valid: false, error: 'Invalid or expired OTP' }; }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        const otpRecord = await OTP.findOne({
            number: sanitized,
            otp,
            expiresAt: { $gt: new Date() }
        });
        if (!otpRecord) return { valid: false, error: 'Invalid or expired OTP' };
        await OTP.deleteOne({ _id: otpRecord._id });
        return { valid: true, config: otpRecord.config };
    } catch (e) { console.error('verifyOTP error:', e.message); return { valid: false, error: 'Verification error' }; }
}

// ===========================================================
// ACTIVE NUMBERS
// ===========================================================
async function addNumberToMongoDB(number) {
    if (!dbReady()) { const n = String(number).replace(/\D/g, ''); L.numbers[n] = { ...(L.numbers[n] || {}), isActive: true, server: SERVER_ID, lastConnected: Date.now() }; jsonSave('numbers.json', L.numbers); return true; }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        await ActiveNumber.findOneAndUpdate(
            { number: sanitized },
            { lastConnected: new Date(), isActive: true, server: SERVER_ID },
            { upsert: true, new: true }
        );
        return true;
    } catch (e) { console.error('addNumber error:', e.message); return false; }
}

async function setNumberShard(number, shard) {
    if (!dbReady()) { const n = String(number).replace(/\D/g, ''); if (L.numbers[n]) { L.numbers[n].shard = String(shard); jsonSave('numbers.json', L.numbers); } return true; }
    try {
        const sanitized = String(number).replace(/[^0-9]/g, '');
        await ActiveNumber.findOneAndUpdate({ number: sanitized }, { shard: String(shard) }, { upsert: false });
        return true;
    } catch (e) { return false; }
}

async function getShardMap() {
    if (!dbReady()) return Object.entries(L.numbers).filter(([, v]) => v.isActive && v.shard).map(([n, v]) => [n, v.shard]);
    try {
        const rows = await ActiveNumber.find({ isActive: true, shard: { $exists: true, $ne: null } }, { number: 1, shard: 1 }).lean();
        return rows.map(r => [r.number, r.shard]);
    } catch (e) { return []; }
}

async function removeNumberFromMongoDB(number) {
    if (!dbReady()) { delete L.numbers[String(number).replace(/\D/g, '')]; jsonSave('numbers.json', L.numbers); return true; }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        await ActiveNumber.deleteOne({ number: sanitized });
        return true;
    } catch (e) { console.error('removeNumber error:', e.message); return false; }
}

async function getAllNumbersFromMongoDB() {
    if (!dbReady()) return Object.entries(L.numbers).filter(([, v]) => v.isActive && (v.server || '1') === SERVER_ID).map(([n]) => n);
    try {
        const filter = SERVER_ID === '1'
            ? { isActive: true, $or: [{ server: '1' }, { server: { $exists: false } }, { server: null }] }
            : { isActive: true, server: SERVER_ID };
        const activeNumbers = await ActiveNumber.find(filter);
        return activeNumbers.map(num => num.number);
    } catch (e) { console.error('getAllNumbers error:', e.message); return []; }
}

// ===========================================================
// STATS
// ===========================================================
async function incrementStats(number, field) {
    const allowedFields = new Set(['commandsUsed', 'messagesReceived', 'messagesSent', 'groupsInteracted']);
    const normalized = cleanNumber(number);
    if (!normalized || !allowedFields.has(field)) return;

    const date = new Date().toISOString().split('T')[0];
    const key = `${normalized}:${date}`;
    const item = pendingStats.get(key) || { number: normalized, date, increments: {} };
    item.increments[field] = (item.increments[field] || 0) + 1;
    pendingStats.set(key, item);
    scheduleStatsFlush();
}

async function flushStats() {
    if (!dbReady()) { for (const it of pendingStats.values()) { const k = it.number + ':' + it.date; const row = L.stats[k] || (L.stats[k] = { number: it.number, date: it.date }); for (const [f, v] of Object.entries(it.increments)) row[f] = (row[f] || 0) + v; } pendingStats.clear();
        // DISK AUDIT 2026-12-02 (R-3): stats.json kabhi prune nahi hota tha (key = number:date, har din nayi).
        // getStatsForNumber() sirf aakhri 30 rows deta hai, is liye 90 din se purani keys hata do.
        try { const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]; for (const k of Object.keys(L.stats)) { const d = String(k).split(':')[1]; if (d && d < cutoff) delete L.stats[k]; } } catch (_) {}
        jsonSave('stats.json', L.stats); return; }
    if (!pendingStats.size) return;
    const batch = [...pendingStats.values()];
    pendingStats.clear();
    try {
        await Stats.bulkWrite(batch.map(item => ({
            updateOne: {
                filter: { number: item.number, date: item.date },
                update: { $inc: item.increments },
                upsert: true
            }
        })), { ordered: false });
    } catch (e) { console.error('flushStats error:', e.message); throw e; }
}

async function getStatsForNumber(number) {
    if (!dbReady()) { const n = String(number).replace(/\D/g, ''); return Object.values(L.stats).filter(r => r.number === n).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30); }
    try {
        const sanitized = number.replace(/[^0-9]/g, '');
        return await Stats.find({ number: sanitized }).sort({ date: -1 }).limit(30);
    } catch (e) { console.error('getStats error:', e.message); return []; }
}

// ===========================================================
// PROMO CODES
// ===========================================================
async function createPromoCode(code, maxUses, createdBy, expiresInHours = 24, premiumDays = 30) {
    const cleanCode = String(code || '').toUpperCase().trim();
    if (!/^[A-Z0-9_-]{4,24}$/.test(cleanCode)) throw new Error('Code 4-24 letters/numbers ka hona chahiye');
    maxUses = Number(maxUses || 100);
    premiumDays = Number(premiumDays || 30);
    expiresInHours = Number(expiresInHours || 24);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000) throw new Error('Max uses 1-100000 hona chahiye');
    if (!Number.isInteger(premiumDays) || premiumDays < 1 || premiumDays > 3650) throw new Error('Premium days 1-3650 honay chahiye');
    if (!Number.isFinite(expiresInHours) || expiresInHours < 1 || expiresInHours > 8760) throw new Error('Expiry 1-8760 hours honi chahiye');
    const existing = await PromoCode.findOne({ code: cleanCode });
    if (existing) throw new Error('Ye code already exist karta hai');
    return PromoCode.create({ code: cleanCode, maxUses, premiumDays, createdBy: cleanNumber(createdBy), expiresAt: new Date(Date.now() + expiresInHours * 3600000) });
}

async function redeemPromoCode(code, userNumber) {
    const cleanCode = String(code || '').toUpperCase().trim();
    const user = cleanNumber(userNumber);
    if (!user) return { success: false, reason: 'invalid_user' };
    const now = new Date();
    // Atomic conditional update prevents concurrent redeems exceeding maxUses.
    const promo = await PromoCode.findOneAndUpdate(
        { code: cleanCode, active: true, $and: [ { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }, { $expr: { $lt: ['$usedCount', '$maxUses'] } }, { usedBy: { $ne: user } } ] },
        { $addToSet: { usedBy: user }, $inc: { usedCount: 1 } },
        { new: true }
    );
    if (!promo) {
        const existing = await PromoCode.findOne({ code: cleanCode });
        if (!existing) return { success: false, reason: 'invalid_code' };
        if (!existing.active) return { success: false, reason: 'inactive' };
        if (existing.expiresAt && existing.expiresAt <= now) return { success: false, reason: 'expired' };
        if ((existing.usedBy || []).includes(user)) return { success: false, reason: 'already_used_by_you' };
        if (existing.usedCount >= existing.maxUses) return { success: false, reason: 'limit_reached' };
        return { success: false, reason: 'try_again' };
    }
    try {
        await grantPromoPremium(user, promo.code, Math.max(1, Number(promo.premiumDays) || 30));
    } catch (e) {
        await PromoCode.updateOne(
            { code: cleanCode, usedBy: user },
            { $pull: { usedBy: user }, $inc: { usedCount: -1 } }
        ).catch(() => {});
        throw e;
    }
    return {
        success: true,
        remaining: Math.max(0, promo.maxUses - promo.usedCount),
        total: promo.maxUses,
        premiumDays: Math.max(1, Number(promo.premiumDays) || 30)
    };
}

async function listPromoCodes(ownerNumber) {
    return await PromoCode.find({ createdBy: cleanNumber(ownerNumber) })
        .sort({ createdAt: -1 }).limit(20).lean();
}

async function deletePromoCode(code, ownerNumber) {
    const cleanCode = String(code || '').toUpperCase().trim();
    const result = await PromoCode.deleteOne({ code: cleanCode, createdBy: cleanNumber(ownerNumber) });
    return result.deletedCount === 1;
}

async function grantPromoPremium(number, code, days = 30) {
    const cleanNum = cleanNumber(number);
    const durationDays = Number(days);
    if (!cleanNum || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
        throw new Error('Invalid premium grant');
    }
    const current = await PromoPremium.findOne({ number: cleanNum }).lean();
    const now = new Date();
    const base = current?.expiresAt && current.expiresAt > now ? current.expiresAt : now;
    const expiresAt = new Date(base.getTime() + durationDays * 24 * 60 * 60 * 1000);
    await PromoPremium.findOneAndUpdate(
        { number: cleanNum },
        { $set: { code: String(code).toUpperCase(), unlockedAt: now, expiresAt } },
        { upsert: true, new: true }
    );
    return true;
}

async function hasPromoPremium(number) {
    const cleanNum = cleanNumber(number);
    try {
        const record = await PromoPremium.findOne({ number: cleanNum });
        if (!record) return false;
        if (record.expiresAt && record.expiresAt < new Date()) {
            await PromoPremium.deleteOne({ number: cleanNum });
            return false;
        }
        return true;
    } catch (e) { return false; }
}

// ===========================================================
// EXPORTS
// ===========================================================
// promo features need MongoDB; in local mode they simply report "no premium" instead of crashing
const PromoPremiumSafe = {
    findOne: (q) => {
        if (dbReady()) return PromoPremium.findOne(q);
        const r = Promise.resolve(null); r.lean = () => Promise.resolve(null); return r;
    },
    deleteOne: (q) => dbReady() ? PromoPremium.deleteOne(q) : Promise.resolve({ deletedCount: 0 })
};

module.exports = {
    connectdbForever,
    connectdb,
    Session, UserConfig, OTP, ActiveNumber, Stats, PromoCode, PromoPremium: PromoPremiumSafe,
    saveSessionToMongoDB, getSessionFromMongoDB, deleteSessionFromMongoDB, getNumbersWithSavedCreds, getAllCredNumbers, getAllCredMeta, getCredMetaFor, prefetchSessions,
    getUserConfigFromMongoDB, updateUserConfigInMongoDB, deleteUserConfig,
    saveOTPToMongoDB, verifyOTPFromMongoDB,
    addNumberToMongoDB, removeNumberFromMongoDB, getAllNumbersFromMongoDB, setNumberShard, getShardMap,
    incrementStats, getStatsForNumber, flushStats,
    createPromoCode, redeemPromoCode, listPromoCodes, deletePromoCode, grantPromoPremium, hasPromoPremium,
    getGlobalSetting, setGlobalSetting
};

// ᴘᴏᴡᴇʀᴇᴅ ʙʏ 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃