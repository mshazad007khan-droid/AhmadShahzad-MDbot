// main.js
// 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — Updated with anti-spam + loop guards

const {
    default: makeWASocket,
    useMultiFileAuthState,
    delay,
    makeCacheableSignalKeyStore,
    jidNormalizedUser,
    Browsers,
    DisconnectReason,
    jidDecode,
    downloadContentFromMessage,
    getContentType,
    fetchLatestWaWebVersion,
} = require('@whiskeysockets/baileys');
const { ahmadmd } = require('./lib/system');
const config = require('./config');
const UB = require('./lib/userbrand');   // v12.2: har user ka apna naam / owner / pic / description + reset
// Har user (session) ki apni settings: prefix / mode / owner naam. Default yahan pakad lo, har message par us user ki saved
// setting laga di jati hai (pehle ek user ka .setprefix / .mode / .ownername sab users par lag jata tha).
const SESSION_DEFAULTS = { PREFIX: config.PREFIX, WORK_TYPE: config.WORK_TYPE, OWNER_NAME: config.OWNER_NAME, OWNER_DISPLAY_NUMBER: config.OWNER_DISPLAY_NUMBER };
function applySessionConfig(uc) {
    for (const k of Object.keys(SESSION_DEFAULTS)) {
        const v = uc && uc[k];
        config[k] = (v !== undefined && v !== null && String(v) !== '') ? v : SESSION_DEFAULTS[k];
    }
    config.OWNER_DISPLAY_NUMBER = SESSION_DEFAULTS.OWNER_DISPLAY_NUMBER;   // owner number fixed: 923264931117
}
const SESSION_ROOT = process.env.SESSION_DIR || require('path').join(__dirname, 'session');
// ===========================================================
// v12.1 — PAIRING / SESSION RELIABILITY HELPERS
// Masla: naye user ko code milta, phir "connect nahi hota", thori der baad dobara pair karo to ho jata. Wajah:
//  1) `creds.registered` kabhi kabhi pairing ke foran baad (515 restart par) abhi false hota hai, aur bot us waqt
//     ABHI-ABHI paired session ko "adhoora" samajh kar DELETE kar deta tha (disk + MongoDB) aur naya code mangta tha.
//  2) creds.update handler concurrent chalta tha, aadhi likhi creds.json parse hoti to pairing wali update gum ho jati.
//  3) 515 restart se pehle creds save poori nahi hoti thi.
// Ab: "paired" = registered YA account (account sirf pair-success par banta hai); saves ek-ek karke (queue), restart se pehle
// save ka intezar; paired session kabhi auto-delete nahi hota.
// ===========================================================
const isPairedCreds = (c) => !!(c && (c.registered === true || c.account));
const credsChain = new Map();      // number -> Promise (serialised creds saves)
const credsTimers = new Map();     // number -> debounce timer (MongoDB write)
const credsLatest = new Map();     // number -> latest creds object (MongoDB ke liye)
const knownPaired = new Set();     // numbers jinki paired session MongoDB mein save ho chuki hai
function flushCredsToDb(n) {
    const t = credsTimers.get(n); if (t) { clearTimeout(t); credsTimers.delete(n); }
    // Unpair Delete v1: confirmed logout ke baad pending creds flush Mongo
    // session ko DELETE ke baad wapas na likh de (revoked creds resurrect ho
    // jati thin). logoutConfirmed ki declaration neeche hai — ye function
    // hamesha module load ke baad hi bulaya jata hai. Dobara pair par
    // freshStartAfterLogout pehle logoutConfirmed saaf karta hai, is liye
    // nayi pairing ki save is guard se nahi rukti.
    if (logoutConfirmed.has(n)) { credsLatest.delete(n); return Promise.resolve(); }
    const c = credsLatest.get(n);
    if (c) { credsLatest.delete(n); return saveSessionToMongoDB(n, c).catch(() => {}); }
    return Promise.resolve();
}
const events = require('./ahmadcore');
const HEALTH = require('./lib/session-health');
const userRam = require('./lib/user-ram-clean');
const settingsStore = require('./lib/settings-store');   // shards.json bhi ab atomic + corrupt-recovery
const { quarantineStaleSession, ensureCredsBackup, readCredsWithRetry } = require('./lib/session-pairing');   // PAIR FIX: nayi pairing se pehle purani (corrupt/adhoori) auth state side par rakho + paired creds ka .bak backfill
const { requestPairingCodeWithDeadline, recordPairClose, takePairClose, isPairingPhase, isGenuinelyPaired, recordPairFailure, pairFailureBackoffMs, clearPairFailures, waitPairSocketSettled, PAIR_SETTLE_MS, pair403BackoffMs, PAIR403_REPAIR_AFTER, getPairCodeStatus, isCachedPairCodeLive, isResumableCreds, isPairCodeFixed } = require('./lib/pairing-timeout');   // PAIR2: pairing code request ki deadline + fail-fast (khamosh hang ka ilaaj) — PAIR5: settle check + 403 backoff — PAIR6: code-status — PAIR7-R1: cached-code liveness, PAIR7-R3: strict paired (resume) check — PAIR8: diag boolean
const { isSocketConnected, shouldDropSocket, ipActiveNumbers, releaseIpSlot } = require('./lib/pairing-conn');   // PAIR6: pairing socket (creds.me only) "connected" nahi + dropSocket conn-identity guard — PAIR7-R2: per-IP in-flight count + slot release
const PI = require('./lib/pair-identity').init(SESSION_ROOT);   // v25: Android pairing fail -> web (compatible) auto-fallback, har number ki identity creds mein
const { webFallbackIdentity, dynIdentity, macIdentity } = require('./lib/socket-identity');
// v26: Safari/Mac UA (MACOS) patch ka runtime gate — WA_DYNAMIC_PAIR=0 se band, warna ON (purani patched node_modules ke liye '1' chahiye).
if (process.env.WA_DYNAMIC_PAIR === undefined || process.env.WA_DYNAMIC_PAIR === '') process.env.WA_DYNAMIC_PAIR = '1';
const { resolveIdentity, selectSocketIdentity, isAndroidSafariDisplayEnabled, androidSafariDisplayPresentation, isAndroidSafariClassEnabled, androidSafariClassPresentation } = require('./lib/socket-identity');   // ANDROID identity default (view-once) — WA_IDENTITY=ubuntu se rollback; WA_DYNAMIC_PAIR=1 = Safari-pair -> Android-login experiment (default OFF); WA_ANDROID_SAFARI_DISPLAY=1 = Android registration + Safari pairing display experiment B1 (default OFF); WA_ANDROID_SAFARI_CLASS=1 = B3: Android tuple/UA + DeviceProps SAFARI/'Mac OS' (default OFF)
const { waitForWsClosed } = require('./lib/ws-close-wait');   // PAIR4-D: purani ws ke band hone ka intezar — drop ke baad foran LOGIN 401 conflict deta hai
const { isConflictClose, conflictBackoffMs, backupDestFor, quarantineRegisteredSession, hasLoggedOutQuarantine, clearLoggedOutQuarantine, isDeviceRemoved, shouldQuarantineOn401, verify401BackoffForAttempt, listQuarantineDirs } = require('./lib/session-conflict');
const DG = require('./lib/disk-guard');   // 2026-12-03: volume full (ENOSPC) — auto safai + report
const { useSafeAuthState } = require('./lib/safe-auth-state');   // 2026-12-03: atomic creds/key writes (disk full par corrupt nahi hoti)   // PAIR4: 401 conflict = logout nahi (live session wipe ka ilaaj)
const HB = require('./lib/instance-heartbeat');   // PAIR4-B/P3: cross-instance heartbeat (doosra bot process pakdo)
const { sms } = require('./lib/msg');
const {
    connectdb,
    connectdbForever,
    saveSessionToMongoDB,
    getSessionFromMongoDB,
    deleteSessionFromMongoDB,
    getUserConfigFromMongoDB,
    updateUserConfigInMongoDB,
    addNumberToMongoDB,
    removeNumberFromMongoDB,
    getAllNumbersFromMongoDB,
    getNumbersWithSavedCreds,
    getAllCredNumbers,
    getAllCredMeta,
    getCredMetaFor,
    prefetchSessions,
    setNumberShard,
    getShardMap,
    saveOTPToMongoDB,
    verifyOTPFromMongoDB,
    incrementStats,
    getStatsForNumber,
} = require('./lib/database');
const { handleAntidelete } = require('./lib/antidelete');
const mongoState = require('./lib/mongo-state');   // Mongo State v1: saari state MongoDB mein
const { runPool } = require('./lib/boot-pool');   // boot par sessions parallel restore
const { sortBootEntries, withSlotTimeout } = require('./lib/boot-order');   // Fast v3: zinda pehle, dead aakhir/skip, slot timeout
// Boot timing (user spec: restart par 5s ke andar sab sessions live).
// processStart -> mongo connect -> keeper start -> pehla live -> sab live.
const bootTiming = {
    processStartAt: Date.now() - Math.round(process.uptime() * 1000),
    mongoAt: null, keeperStartAt: null, firstLiveAt: null, allLiveAt: null,
    pluginsMs: null, pluginsDoneAt: null,
    knownTotal: 0, livePeak: 0, deadSkipped: 0,
};
global.__bootTiming = bootTiming;
try {
    const mongoose = require('mongoose');
    const markMongo = () => { if (!bootTiming.mongoAt) bootTiming.mongoAt = Date.now(); };
    mongoose.connection.on('connected', markMongo);
    mongoose.connection.on('reconnected', markMongo);
    if (mongoose.connection.readyState === 1) markMongo();
} catch (_) {}
function bootTimingSummary() {
    const live = liveSessionNumbers().length;
    const t = bootTiming;
    const sec = (a, b) => (a && b) ? Math.round((a - b) / 100) / 10 : null;
    return {
        live, knownTotal: t.knownTotal, deadSkipped: t.deadSkipped || 0, keeperCounts: t.keeperCounts || null,
        mongoMs: (t.mongoAt && t.processStartAt) ? t.mongoAt - t.processStartAt : null,
        pluginsMs: t.pluginsMs,
        mongoSec: sec(t.mongoAt, t.processStartAt),
        keeperSec: sec(t.keeperStartAt, t.processStartAt),
        firstLiveSec: sec(t.firstLiveAt, t.processStartAt),
        allLiveSec: sec(t.allLiveAt, t.processStartAt),
        rssMB: Math.round(process.memoryUsage().rss / 1048576),
        uptimeSec: Math.floor(process.uptime()),
    };
}
global.__bootTimingSummary = bootTimingSummary;

const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const pino = require('pino');
const crypto = require('crypto');
const FileType = require('file-type');
const axios = require('axios');
const moment = require('moment-timezone');

// ---------- AUTO FOOTER (har command ke reply par) ----------
// Download commands (category: download / downloader) -> FOOTER_DOWNLOADED, baqi sab -FOOTER_POWERED
const { AsyncLocalStorage } = require('async_hooks');
const footerStore = new AsyncLocalStorage();
const FOOTER_POWERED = '©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
const FOOTER_DOWNLOADED = '©𝐃𝐨𝐰𝐧𝐥𝐨𝐚𝐝𝐞𝐝 𝐁𝐲 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃';
const DOWNLOAD_CATEGORIES = ['download', 'downloader', 'video'];   // aur category yahan add kar sakte hain
const footerFor = (category) => DOWNLOAD_CATEGORIES.includes(String(category || '').toLowerCase()) ? FOOTER_DOWNLOADED : FOOTER_POWERED;
const escapeRegExp = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function applyFooter(content, footer) {
    if (!content || typeof content !== 'object' || !footer) return content;
    if (content.__noFooter) { const { __noFooter, ...rest } = content; return rest; }   // menu ke beech wale messages
    if (content.react || content.delete || content.edit || content.poll || content.forward || content.sticker || content.audio) return content;
    const line = `> ${footer}`;
    const hasOurFooter = (t) => typeof t === 'string' && (t.includes(FOOTER_POWERED) || t.includes(FOOTER_DOWNLOADED));
    // plugin ka purana footer (config.BOT_FOOTER / "© Powered by ...") end se hata do taake double footer na ho
    const stripOld = (t) => {
        let out = String(t || '');
        for (const old of [config.BOT_FOOTER, `©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 ${config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}`]) {
            if (old) out = out.replace(new RegExp(`\\s*(>\\s*)?${escapeRegExp(old)}\\s*$`), '');
        }
        return out;
    };
    if (typeof content.text === 'string') {
        if (hasOurFooter(content.text)) return content;
        let base = stripOld(content.text);
        try { base = require('./lib/vipui').wrapStatus(base); } catch (_) {}   // v14: ❌ ✅ ⚠️ wale chhote messages VIP frame mein
        return { ...content, text: base ? `${base}\n\n${line}` : line };
    }
    if (content.image || content.video || content.document) {
        const cap = typeof content.caption === 'string' ? content.caption : '';
        if (hasOurFooter(cap)) return content;
        const base = stripOld(cap);
        // Download commands: caption ko VIP box mein daalo (sirf agar plugin ne pehle se box nahi banaya)
        if (footer === FOOTER_DOWNLOADED && base && !/[╭┏╔]/.test(base)) {
            const rows = base.split('\n').map(l => l.trim()).filter(Boolean)
                .map(l => `┃ ${l.replace(/^\*+|\*+$/g, '')}`);
            const boxed = `╭━━━〔 📥 𝐃𝐎𝐖𝐍𝐋𝐎𝐀𝐃𝐄𝐃 〕━━━╮\n${rows.join('\n')}\n╰━━━━━━━━━━━━━━━━━━━━╯`;
            return { ...content, caption: `${boxed}\n\n${line}` };
        }
        return { ...content, caption: base ? `${base}\n\n${line}` : line };
    }
    return content;
}

const prefix = config.PREFIX;
const mode = config.MODE || config.WORK_TYPE;
const router = express.Router();

// ═══════════════════════════════════════════
//  🛑 GLOBAL ANTI-SPAM STATE
// ═══════════════════════════════════════════
if (!global.__processedMsgIds) global.__processedMsgIds = new Map();
// Pairing code: HAMESHA fixed -> AHMADXMD (WhatsApp mein AHMA-DXMD dikhta hai). Koi env variable isay nahi badalta.
// v8 FIX: sab users ke liye EK hi fixed code ("AHMADXMD") WhatsApp ko "could not link device" deta tha (ek code do jagah/ek waqt mein
// valid nahi hota). Ab har baar WhatsApp khud naya code banata hai. Purana fixed code chahiye to env PAIR_CODE_FIXED=1.
const FIXED_PAIR_CODE = 'AHMADXMD';
function buildCustomPairCode() { return String(process.env.PAIR_CODE_FIXED || '') === '1' ? FIXED_PAIR_CODE : undefined; }

if (!global.__greetedNumbers) global.__greetedNumbers = new Set();

// Bounded in-memory panel log buffer; never store credentials or message contents.
const panelLogs = [];
const PANEL_LOG_LIMIT = 300;
const panelStartedAt = Date.now();

function addPanelLog(level, message) {
    panelLogs.push({ time: new Date().toISOString(), level, message: String(message).slice(0, 500) });
    if (panelLogs.length > PANEL_LOG_LIMIT) panelLogs.shift();
}

function maskNumber(number) {
    const n = String(number || '').replace(/\\D/g, '');
    return n.length > 4 ? `${n.slice(0, 2)}••••••${n.slice(-2)}` : '••••';
}

function requirePanelAuth(req, res, next) {
    // Panel password: SIRF Railway variable (AHMAD_PANEL_TOKEN) wala chalega — code mein koi default password nahi.
    const configured = String(process.env.AHMAD_PANEL_TOKEN || process.env.AMAN_PANEL_TOKEN || process.env.RIZO_PANEL_TOKEN || '').trim();
    if (!configured) {
        return res.status(503).json({ error: 'Panel is not configured. Set AHMAD_PANEL_TOKEN in Railway Variables.' });
    }
    const supplied = Buffer.from(String(req.get('x-panel-token') || ''), 'utf8');
    const expected = Buffer.from(configured, 'utf8');
    const cryptoSafe = supplied.length === expected.length &&
        crypto.timingSafeEqual(supplied, expected);
    if (!cryptoSafe) return res.status(401).json({ error: 'Unauthorized' });
    next();
}

// ===========================================================
// 🆕 OWNER NUMBERS — config se (multi-number support)
// ===========================================================
const OWNER_NUMBERS = [...new Set([
    ...(Array.isArray(config.OWNER_NUMBERS) ? config.OWNER_NUMBERS : []),
    config.OWNER_NUMBER,

].map(normalizeOwnerNumber).filter(Boolean))];

function normalizeOwnerNumber(value) {
    let raw = String(value || '').trim();
    if (raw.includes('@')) raw = raw.split('@')[0];
    if (raw.includes(':')) raw = raw.split(':')[0];
    let number = raw.replace(/\D/g, '');
    if (number.startsWith('00')) number = number.slice(2);
    if (number.startsWith('920') && number.length === 13) number = '92' + number.slice(3);
    if (number.startsWith('0')) number = '92' + number.slice(1);
    if (number.length === 10 && number.startsWith('3')) number = '92' + number;
    return number;
}

function isOwnerNumberCheck(number, alternate) {
    const candidates = [number, alternate].map(normalizeOwnerNumber).filter(Boolean);
    return candidates.some(clean => OWNER_NUMBERS.includes(clean));
}

function normalizeParticipantJid(value) {
    if (!value) return '';
    try { return jidNormalizedUser(String(value)).toLowerCase(); }
    catch (_) { return String(value).replace(/:\d+(?=@)/, '').toLowerCase(); }
}

function sameParticipant(a, b) {
    const aa = normalizeParticipantJid(a), bb = normalizeParticipantJid(b);
    if (!aa || !bb) return false;
    if (aa === bb) return true;
    return normalizeOwnerNumber(aa) === normalizeOwnerNumber(bb) &&
        Boolean(normalizeOwnerNumber(aa));
}

function unwrapMessageContent(message) {
    let current = message;
    for (let i = 0; i < 5 && current; i++) {
        const type = getContentType(current);
        if (!type) break;
        if (type === 'ephemeralMessage') current = current.ephemeralMessage?.message;
        else if (type === 'viewOnceMessage' || type === 'viewOnceMessageV2' || type === 'viewOnceMessageV2Extension') current = current[type]?.message;
        else if (type === 'documentWithCaptionMessage') current = current.documentWithCaptionMessage?.message;
        else if (type === 'editedMessage') current = current.editedMessage?.message;
        else break;
    }
    return current || message;
}

// v7: message ke kisi bhi type ke andar se reply-contextInfo (quoted) nikalo
function extractCtxInfo(message) {
    const content = unwrapMessageContent(message);
    if (!content) return null;
    for (const k of Object.keys(content)) {
        const v = content[k];
        if (v && typeof v === 'object' && v.contextInfo && (v.contextInfo.stanzaId || v.contextInfo.quotedMessage)) return v.contextInfo;
    }
    return null;
}

function extractTextBody(message) {
    const content = unwrapMessageContent(message);
    if (!content) return '';
    const type = getContentType(content);
    const node = content[type] || {};
    if (type === 'conversation') return content.conversation || '';
    if (type === 'extendedTextMessage') return node.text || '';
    if (['imageMessage', 'videoMessage', 'documentMessage'].includes(type)) return node.caption || '';
    if (type === 'buttonsResponseMessage') return node.selectedButtonId || node.selectedDisplayText || '';
    if (type === 'listResponseMessage') return node.singleSelectReply?.selectedRowId || node.title || '';
    if (type === 'templateButtonReplyMessage') return node.selectedId || node.selectedDisplayText || '';
    if (type === 'interactiveResponseMessage') {
        const params = node.nativeFlowResponseMessage?.paramsJson;
        if (params) { try { const parsed = JSON.parse(params); return parsed.id || parsed.row_id || parsed.selected_id || ''; } catch (_) {} }
    }
    return '';
}

connectdbForever();

const activeSockets = new Map();
global.activeSockets = activeSockets;

const socketCreationTime = new Map();
const autoFollowedChannels = new Set();

// Metadata lookup fail hone par har 10-min tick mein dobara warn/lookup na ho: per-channel last-warn + negative cache (1h).
const channelMetaFail = new Map(); // key -> { warnedAt, failUntil }
function metaFailSkip(key) {
    const e = channelMetaFail.get(key);
    return !!(e && Date.now() < e.failUntil);
}
function metaFailNote(key, msg) {
    const now = Date.now();
    const e = channelMetaFail.get(key);
    if (!e || now - e.warnedAt >= 60 * 60 * 1000) ahmadLog(msg, 'warning');
    channelMetaFail.set(key, { warnedAt: (e && now - e.warnedAt < 60 * 60 * 1000) ? e.warnedAt : now, failUntil: now + 60 * 60 * 1000 });
}

// ===========================================================
// AUTO-FOLLOW
// ===========================================================
function newsletterInviteCode(value) {
    try {
        const url = new URL(String(value || ''));
        if (url.protocol !== 'https:' || !/^(www\.)?whatsapp\.com$/i.test(url.hostname)) return null;
        const parts = url.pathname.split('/').filter(Boolean);
        return parts[0] === 'channel' && /^[A-Za-z0-9_-]{5,100}$/.test(parts[1] || '') ? parts[1] : null;
    } catch (_) { return null; }
}

const channelStore = require('./lib/channels-store');
const nlResolve = require('./lib/nlresolve');   // v27: channel JID non-JSON jawab se bhi nikal leta hai

// 2026-12-03: socket sach mein khula hai ya nahi (close handler ke 8s wait ke doran activeSockets mein murda socket
// "connected" dikhta tha aur channel follow 'Connection Closed' ke 3-3 warning deta tha).
function socketIsOpen(s) {
    try {
        const w = s && s.ws;
        if (!w) return false;
        if (typeof w.isOpen === 'boolean') return w.isOpen;
        if (typeof w.readyState === 'number') return w.readyState === 1;
        return true;
    } catch (_) { return false; }
}
function isSockClosedErr(e) {
    return /connection closed|connection failure|stream errored|socket (is )?closed|not open|precondition required|timed out|connection lost/i.test(String((e && (e.message || e)) || ''));
}

// FIX: channel ki live-update subscription WhatsApp thori der (~5 min) baad khatam kar deta hai. Pehle sirf follow ke waqt (aur har 10 min)
// subscribe hota tha — beech mein nayi post ki update nahi milti thi to react miss hota tha. Ab har session/channel ki subscription
// WhatsApp ke diye hue waqt se pehle khud renew hoti hai; socket band ho to timer khud ruk jata hai.
const nlSubs = new Map();   // `${number}:${jid}` -> { sock, timer }
async function ensureNlSubscription(socket, number, jid) {
    const key = `${number}:${jid}`;
    const old = nlSubs.get(key);
    if (old && old.timer) clearTimeout(old.timer);
    let ms = 4 * 60 * 1000;
    try {
        if (typeof socket.subscribeNewsletterUpdates === 'function') {
            const r = await socket.subscribeNewsletterUpdates(jid);
            const ch = require('./lib/chauto');
            const d = ch._parseDurationMs ? ch._parseDurationMs(r) : null;
            if (d) ms = Math.max(60 * 1000, Math.min(ch._renewalDelayMs ? ch._renewalDelayMs(d) : ms, 10 * 60 * 1000));
        }
    } catch (_) { /* agli renew par dobara koshish */ }
    const entry = { sock: socket, timer: null };
    entry.timer = setTimeout(() => {
        if (nlSubs.get(key) !== entry) return;
        if (activeSockets.get(number) !== socket || !socketIsOpen(socket)) { nlSubs.delete(key); return; }
        ensureNlSubscription(socket, number, jid).catch(() => {});
    }, ms);
    if (entry.timer && entry.timer.unref) entry.timer.unref();
    nlSubs.set(key, entry);
}

async function autoFollowConfiguredChannels(socket, number, force = false) {
    const links = [config.FORCE_CHANNEL_1, config.FORCE_CHANNEL_2].filter(Boolean);
    const ids = Array.isArray(config.AUTO_FOLLOW_CHANNELS) ? config.AUTO_FOLLOW_CHANNELS : [];
    let stored = [];
    try { stored = await channelStore.list(); } catch (_) {}      // panel se add kiye hue channels

    const enabled = String(config.AUTO_FOLLOW_CHANNEL || 'true') === 'true';
    if (!enabled) return;
    if (!links.length && !ids.length && !stored.length) return;

    if (typeof socket.newsletterMetadata !== 'function' || typeof socket.newsletterFollow !== 'function') {
        ahmadLog('Auto-follow unavailable in this Baileys version.', 'warning');
        return;
    }
    if (!socketIsOpen(socket)) return;   // socket band — follow ab nahi, agle connect / 10-min re-check par hoga

    const delayMs = Number(config.AUTO_FOLLOW_DELAY || 2000);
    const allJids = new Set();
    const stats = { ok: 0, fail: 0, total: 0 };

    for (const link of [...new Set(links)]) {
        const inviteCode = newsletterInviteCode(link);
        if (!inviteCode) continue;
        try {
            global.__chJidCache = global.__chJidCache || new Map();
            let jid = global.__chJidCache.get(inviteCode);
            if (!jid && metaFailSkip('invite:' + inviteCode)) continue;
            if (!jid) {
                jid = nlResolve.peek(inviteCode);
                if (!jid) { const r = await nlResolve.resolveInvite(socket, inviteCode); jid = r && r.jid; }
                if (jid) global.__chJidCache.set(inviteCode, jid);
            }
            if (jid && String(jid).endsWith('@newsletter')) allJids.add(jid);
        } catch (error) {
            if (isSockClosedErr(error) || !socketIsOpen(socket)) { ahmadLog(`Auto-follow ruk gaya for ${number}: connection band hai (agli baar dobara chalega)`, 'info'); return; }
            metaFailNote('invite:' + inviteCode, /Unexpected token|is not valid JSON|non-JSON/i.test(error.message) ? `Channel metadata unavailable (server returned non-JSON result) for ${link} — skipping, retry in 1h` : `Metadata fetch failed for ${link}: ${error.message}`);
        }
    }

    for (const ch of stored) {
        if (ch.jid && String(ch.jid).endsWith('@newsletter')) { allJids.add(ch.jid); continue; }
        if (metaFailSkip('panel:' + ch.code)) continue;
        try {
            const r = await nlResolve.resolveInvite(socket, ch.code);
            const jid = r && r.jid;
            if (jid && String(jid).endsWith('@newsletter')) {
                allJids.add(jid);
                channelStore.update(ch.code, { jid, name: (r.name || ch.name || null) }).catch(() => {});
            }
        } catch (error) {
            if (isSockClosedErr(error) || !socketIsOpen(socket)) { ahmadLog(`Auto-follow ruk gaya for ${number}: connection band hai (agli baar dobara chalega)`, 'info'); return; }
            metaFailNote('panel:' + ch.code, /Unexpected token|is not valid JSON|non-JSON/i.test(error.message) ? `Channel metadata unavailable (server returned non-JSON result) for panel channel ${ch.code} — skipping, retry in 1h` : `Metadata fetch failed for panel channel ${ch.code}: ${error.message}`);
        }
    }

    for (const id of [...new Set(ids)]) {
        const cleanId = String(id).trim();
        if (!cleanId) continue;
        const jid = cleanId.endsWith('@newsletter') ? cleanId : `${cleanId}@newsletter`;
        allJids.add(jid);
    }

    global.__ownChannelJids = global.__ownChannelJids || new Set();
    for (const jid of allJids) global.__ownChannelJids.add(jid);

    stats.total = allJids.size;
    for (const jid of allJids) {
        const followKey = `${number}:${jid}`;
        const _se = nlSubs.get(followKey);
        const needSub = !_se || _se.sock !== socket;   // is socket ki live-update subscription nahi hai
        if (!force && autoFollowedChannels.has(followKey)) {
            // reconnect ke baad follow dobara nahi, par subscription dobara lagni chahiye (warna react miss)
            if (needSub) { try { await ensureNlSubscription(socket, number, jid); } catch (_) {} }
            stats.ok++;
            continue;
        }
        if (!socketIsOpen(socket)) { ahmadLog(`Auto-follow ruk gaya for ${number}: connection band hai (agli baar dobara chalega)`, 'info'); return stats; }
        try {
            // force (har 10 min ka re-check): agar user ne unfollow kar diya ho to dobara follow ho jata hai.
            // Pehle se follow ho to newsletterFollow bas "already" error/ok deta hai — koi nuqsan nahi.
            await socket.newsletterFollow(jid);
            if (!autoFollowedChannels.has(followKey) || force) ahmadLog(`✅ ${force ? 'Re-follow check' : 'Auto-followed'}: ${jid} for ${number}`, 'success');
            autoFollowedChannels.add(followKey);
            stats.ok++;
            // naye post ki live update milti rahe taake har session us post par react kar sake
            if (needSub) { try { await ensureNlSubscription(socket, number, jid); } catch (_) {} }
            await delay(Math.min(delayMs, 500));
        } catch (error) {
            // FIX: "already following" ab force ke baghair bhi theek maana jata hai (pehle boot par warning aati thi aur key save nahi hoti thi)
            if (/already|subscribed|409/i.test(String(error && error.message))) {
                autoFollowedChannels.add(followKey);
                stats.ok++;
                if (needSub) { try { await ensureNlSubscription(socket, number, jid); } catch (_) {} }
                continue;
            }
            if (isSockClosedErr(error) || !socketIsOpen(socket)) { ahmadLog(`Auto-follow ruk gaya for ${number}: connection band hua (baqi channels agli baar) — ${error.message}`, 'info'); return stats; }
            // v27: WhatsApp kabhi follow ka jawab bhi non-JSON bhejta hai (action ho jata hai, sirf jawab parse nahi hota) — warning nahi, 10-min check dobara dekh lega
            if (/non-JSON|Unexpected token|is not valid JSON/i.test(String(error && error.message))) {
                autoFollowedChannels.add(followKey);
                stats.ok++;
                if (needSub) { try { await ensureNlSubscription(socket, number, jid); } catch (_) {} }
                continue;
            }
            stats.fail++;
            ahmadLog(`Auto-follow failed for ${jid}: ${error.message}`, 'warning');
        }
    }
    return stats;
}

// v12: BOUNDED message store. Pehle har chat ke 200 messages hamesha RAM mein rehte the — 1000 groups wale user ke liye
// 200,000 messages (GBs of RAM). Ab: har chat ke sirf aakhri STORE_PER_CHAT messages + sirf STORE_MAX_CHATS sabse
// recent chats (LRU). Status ke liye alag bada limit. Purane chats khud nikal jate hain.
function createahmadStore() {
    const PER_CHAT = Math.max(10, Number(process.env.STORE_PER_CHAT || 25));
    const PER_STATUS = Math.max(50, Number(process.env.STORE_PER_STATUS || 300));
    const MAX_CHATS = Math.max(20, Number(process.env.STORE_MAX_CHATS || 100));
    const chats = new Map();   // jid -> [msg]  (Map ka insertion order = LRU order)
    const store = {
        chats,
        get messages() {   // purane code ke liye read-only view
            const o = {};
            for (const [k, v] of chats) o[k] = v;
            return o;
        },
        bind(ev) {
            ev.on('messages.upsert', ({ messages }) => {
                for (const msg of messages || []) {
                    const jid = msg && msg.key && msg.key.remoteJid;
                    if (!jid || !msg.message) continue;
                    let arr = chats.get(jid);
                    if (arr) chats.delete(jid); else arr = [];
                    arr.push(msg);                                   // chat ko "sabse recent" bana do
                    const cap = jid === 'status@broadcast' ? PER_STATUS : PER_CHAT;
                    if (arr.length > cap) arr.splice(0, arr.length - cap);
                    chats.set(jid, arr);
                    if (chats.size > MAX_CHATS) chats.delete(chats.keys().next().value);
                }
            });
        },
        async loadMessage(jid, id) {
            const arr = chats.get(jid);
            if (!arr) return null;
            for (let i = arr.length - 1; i >= 0; i--) if (arr[i].key && arr[i].key.id === id) return arr[i];
            return null;
        }
    };
    return store;
}

const createSerial = (size) => crypto.randomBytes(size).toString('hex').slice(0, size);

const getGroupAdmins = (participants) => {
    const admins = [];
    for (const participant of (participants || [])) {
        if (participant.admin == null) continue;
        for (const jid of [participant.id, participant.jid, participant.phoneNumber, participant.lid]) {
            if (jid && !admins.includes(jid)) admins.push(jid);
        }
    }
    return admins;
};

function isNumberAlreadyConnected(number) {
    const n = number.replace(/[^0-9]/g, '');
    const s = activeSockets.get(n);
    // PAIR6: sirf `s.user` kaafi nahi — Baileys requestPairingCode creds.me set
    // kar deta hai jis se pairing socket ka user bhi bhar jata hai, lekin wo abhi
    // LINKED nahi hoti. "Connected" = user + paired creds (registered ya account)
    // ya kabhi 'open' hua ho (lastOpenAt). Sirf pairing-phase socket false hoti
    // hai; live connected sessions (user + paired creds / openAt) true rehti hain.
    return isSocketConnected(s, isPairedCreds, lastOpenAt.has(n));
}

// PAIR4-D: dropSocket se girayi gayi ws (number -> { ws, at }) — nayi LOGIN
// purani ws ke band hone se pehle na jaye, is liye scheduleReconnect ka timer
// ahmadPair se pehle isi ws par wait karta hai. Sirf ws reference rakhta hai
// (socket object nahi); 60s se purani entries saaf ho jati hain.
const lastDroppedWs = new Map();

function dropSocket(n, expected) {
    const s = activeSockets.get(n);
    // PAIR6: conn-identity guard — caller ne kisi KHAAS socket ko girane ko kaha
    // ho (close handler apni socket) aur activeSockets mein koi NAYI socket ho to
    // purani wali ka drop nayi socket ko na maare: na ws.close, na map delete.
    // (expected na diya ho to purana behavior — jo bhi hai wahi girega.)
    if (expected && !shouldDropSocket(s, expected)) return false;
    if (s) {
        // PAIR4-D: band ki ja rahi ws ko yaad rakho (scheduleReconnect neeche
        // isi par wait karega). close() fire-and-forget hai — band hone ka
        // intezar yahan nahi, reconnect se pehle hota hai.
        if (s.ws) {
            lastDroppedWs.set(n, { ws: s.ws, at: Date.now() });
            if (lastDroppedWs.size > 200) { const cut = Date.now() - 60000; for (const [k, v] of lastDroppedWs) if (v.at < cut) lastDroppedWs.delete(k); }
        }
        try { s.ev.removeAllListeners(); } catch (_) {}
        try { s.ws.close(); } catch (_) {}
    }
    // SELFHEAL-TIMER FIX: dropSocket sirf listeners/WS band karta tha — selfheal ka 45s probe timer
    // zinda rehta tha aur dead conn ko probe karta rehta tha (terminal drop: 401/reset/disconnect
    // par timer kabhi nahi rukta tha, kyunke close-listener pehle hi hata diya jata tha).
    try { require('./lib/selfheal').detach(n); } catch (_) {}
    try { require('./lib/inbound-watchdog').detach(n); } catch (_) {}
    activeSockets.delete(n);
    socketCreationTime.delete(n);
    flushCredsToDb(n);   // v12.1: pending creds MongoDB mein likh do
    // v12: is number ka group-metadata cache bhi saaf (disconnect ke baad RAM mein na bachay)
    try { const pre = n + '|'; for (const k of groupMetaCache.keys()) if (k.startsWith(pre)) groupMetaCache.delete(k); } catch (_) {}
    return true;   // PAIR6: guard se ruka ho to upar false mila tha
}

// PAIR4-D: dropSocket + purani ws ke band hone ka intezar (close event /
// readyState, max timeoutMs — hamesha ke liye nahi atakta).
//   true  = purani ws band ho gayi (ya pehle se band / maujood nahi thi)
//   false = timeout par bhi band nahi hui (phir bhi aage barho)
async function dropSocketAndWait(n, timeoutMs = 3000) {
    const s = activeSockets.get(n);
    const ws = s && s.ws;
    dropSocket(n);
    if (!ws) return true;
    try { return await waitForWsClosed(ws, timeoutMs); } catch (_) { return false; }
}

const restartCounts = new Map();
const permFailCounts = new Map();   // number -> lagatar 411/500 closes (permanent failure counter)
const count440 = new Map();         // number -> lagatar 440 closes (backoff badhane ke liye, fix 18)
const PAIR_SUCCESS_WAIT_MS = Math.max(30000, Number(process.env.PAIR_SUCCESS_WAIT_MS || 60000));   // v25: companion_finish ke baad pair-success ka intezar
const last401At = new Map();         // number -> aakhri GINA GAYA 401 ka waqt (3 verify kam az kam 20s ke gap par gine jate hain)
const count401 = new Map();         // number -> lagatar 401 closes (verify: 3 lagatar + disk theek = tab hi logout maana jata hai)
const logoutConfirmed = new Set();  // numbers jinka logout confirm ho chuka (keeper dobara connect nahi karta, user dobara pair karega)
const count403 = new Map();         // number -> lagatar 403 closes (PAIR5: 403-loop backoff, 8 par needsRepair)
const selfhealAttachFailed = new Set();   // numbers jinke selfheal attach fail hua (keeper check, fix 16)
// 2026-12-03 DISK GUARD: volume full (ENOSPC) = pairing fail + session save fail + logout quarantine fail. Auto safai + report.
const DATA_ROOT = process.env.DATA_DIR || path.join(__dirname, 'data', 'db');
const VOL_ROOT = String(process.env.RAILWAY_VOLUME_MOUNT_PATH || '').trim() || (fs.existsSync('/data') ? '/data' : null);
const diskOpts = { sessionRoot: SESSION_ROOT, dataDir: DATA_ROOT, volRoot: VOL_ROOT, isActive: (n) => activeSockets.has(n), log: (m, t) => ahmadLog(m, t) };
const onEnospc = DG.makeEnospcHandler(diskOpts, 40);
const isEnospcErr = (e) => !!(e && (e.code === 'ENOSPC' || /ENOSPC|no space left/i.test(String(e.message || ''))));

// ===========================================================
// SPEED & SAFETY HELPERS
// ===========================================================
// 1) Group metadata cache — before, EVERY group message did a live groupMetadata() query
//    (slow, and a classic WhatsApp rate-limit / ban trigger when many sessions are online).
const groupMetaCache = new Map();
try { require('./lib/ram-janitor').registerCleaner('main-caches', () => {
    while (groupMetaCache.size > 300) groupMetaCache.delete(groupMetaCache.keys().next().value);
    try { const m = global.__processedMsgIds; if (m) while (m.size > 2000) m.delete(m.keys().next().value); } catch (_) {}
}); } catch (_) {}           // "number|jid" -> { at, meta }
const GROUP_META_TTL_MS = 10 * 60 * 1000;
const GROUP_META_STALE_MS = 60 * 60 * 1000; // purana (stale) metadata is se zyada purana kabhi use nahi hoga
const GROUP_META_MAX = Math.max(500, Number(process.env.GROUP_META_MAX || 1500));
const groupMetaFailed = new Map();
const groupMetaInflight = new Map();        // v12: ek hi group ke 100 messages = 1 hi query (pehle 100 queries jati thi)
// v12: ek waqt mein sirf GROUP_META_CONCURRENCY groupMetadata queries — 1000 groups ek saath active hon to
// WhatsApp ko flood nahi hota (rate-limit / ban se bachav) aur bot hang nahi hota.
const GROUP_META_CONCURRENCY = Math.max(1, Number(process.env.GROUP_META_CONCURRENCY || 6));
let groupMetaRunning = 0;
const groupMetaWaiters = [];
async function groupMetaSlot() {
    if (groupMetaRunning < GROUP_META_CONCURRENCY) { groupMetaRunning++; return; }
    await new Promise(r => groupMetaWaiters.push(r));
}
function groupMetaRelease() {
    const next = groupMetaWaiters.shift();
    if (next) next(); else groupMetaRunning--;
}
function fetchGroupMeta(conn, key, jid) {
    if (groupMetaInflight.has(key)) return groupMetaInflight.get(key);
    const p = (async () => {
        await groupMetaSlot();
        try {
            const meta = await Promise.race([
                conn.groupMetadata(jid),
                new Promise((_, rej) => setTimeout(() => rej(new Error('group metadata timeout')), 8000))
            ]);
            groupMetaCache.delete(key);
            groupMetaCache.set(key, { at: Date.now(), meta });      // delete+set = LRU tarteeb
            groupMetaFailed.delete(key);
            while (groupMetaCache.size > GROUP_META_MAX) groupMetaCache.delete(groupMetaCache.keys().next().value);
            return meta;
        } catch (e) { groupMetaFailed.set(key, Date.now()); if (groupMetaFailed.size > 1000) groupMetaFailed.delete(groupMetaFailed.keys().next().value); throw e; }
        finally { groupMetaRelease(); groupMetaInflight.delete(key); }
    })();
    groupMetaInflight.set(key, p);
    p.catch(() => {});
    return p;
}
async function getGroupMetaCached(conn, number, jid) {
    const key = `${number}|${jid}`;
    const hit = groupMetaCache.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && age < GROUP_META_TTL_MS) return hit.meta;
    // stale-while-revalidate: purana data foran do (bot ruke nahi), peeche se naya le lo
    if (hit && age < GROUP_META_STALE_MS) { fetchGroupMeta(conn, key, jid).catch(() => {}); return hit.meta; }
    // fail hone par 8s tak dobara try nahi (group info atak jaye to command na ruke)
    const failedAt = groupMetaFailed.get(key);
    if (failedAt && Date.now() - failedAt < 8000) throw new Error('group metadata recently failed');
    return fetchGroupMeta(conn, key, jid);
}
const invalidateGroupMeta = (number, jid) => groupMetaCache.delete(`${number}|${jid}`);

// 2) Auto status-like is limited per session (mass automatic reactions get numbers banned)
const STATUS_LIKES_PER_HOUR = Number(process.env.STATUS_LIKES_PER_HOUR || 60);
const statusLikeLog = new Map();
function canLikeStatus(number) {
    const now = Date.now();
    const recent = (statusLikeLog.get(number) || []).filter(t => now - t < 3600000);
    if (recent.length >= STATUS_LIKES_PER_HOUR) { statusLikeLog.set(number, recent); return false; }
    recent.push(now);
    statusLikeLog.set(number, recent);
    return true;
}

// 3) Outgoing messages are spaced 0.5–1.0 s apart per session (like a human, not a flood)
// Gap env se badal sakte hain: SEND_GAP_MIN_MS (default 90) + random SEND_GAP_JITTER_MS (default 110). 0 = koi gap nahi
const SEND_GAP_MIN = Math.max(0, Number(process.env.SEND_GAP_MIN_MS ?? 90));
const SEND_GAP_JITTER = Math.max(1, Number(process.env.SEND_GAP_JITTER_MS ?? 110));
function applySendThrottle(conn) {
    if (conn.__throttled) return;
    conn.__throttled = true;
    const originalSend = conn.sendMessage.bind(conn);
    let nextAt = 0;
    conn.sendMessage = async (jid, content, options) => {
        // Reactions / presence ko spacing ki zaroorat nahi (reply ko late karte the)
        const isLight = content && typeof content === 'object' && (content.react || content.delete);
        if (!isLight) {
            const now = Date.now();
            const at = Math.max(now, nextAt);
            nextAt = at + SEND_GAP_MIN + Math.floor(Math.random() * SEND_GAP_JITTER);
            if (at > now) await delay(at - now);
        }
        const st = footerStore.getStore();
        if (st && jid === st.jid) content = applyFooter(content, st.footer);
        else if (content && content.__noFooter) { const { __noFooter, ...rest } = content; content = rest; }
        // v12.2: is user ne .botname / .ownername / .ownernumber set kiya ho to har bheje gaye message mein uska naam
        // (options.quoted — "Meta" wala verified card — ko haath nahi lagate)
        try { content = UB.rwContent(conn, content); } catch (_) {}
        return originalSend(jid, content, options);
    };
}

// 4) WhatsApp Web version (v18). 1 Dec 2026 ~00:15 UTC se WhatsApp purani version ko 405 "client too old" se reject karta hai.
//    Baileys ke helpers fail hone par THROW nahi karte, bundled (purani) version {isLatest:false} ke saath wapas dete hain — pehle wahi
//    "kamyab" maan kar 6 ghante cache ho jati thi = bot dead. Ab: sirf asli live version (isLatest !== false) maani jati hai.
const WA_VERSION_FALLBACK = [2, 3000, 1056908692];   // 2 Dec 2026 16:10 ko live sw.js se li hui (sirf aakhri sahara; is version se code jaari hua tha)
let waVersionCache = { at: 0, version: null, src: '' };
let waVersionInflight = null;   // Fast v3: ek hi fetch sab sessions ke liye (pehle boot par 10 parallel fetch, har socket apni fetch ka intezar)
async function fetchWaVersionDirect() {
    // Baileys helper jaisa hi: web.whatsapp.com/sw.js se client_revision
    const axios = require('axios');
    const r = await axios.get('https://web.whatsapp.com/sw.js', { timeout: 10000, responseType: 'text', transformResponse: x => x, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Sec-Fetch-Mode': 'navigate' } });
    const m = String(r.data || '').match(/\\?"client_revision\\?":\s*(\d+)/);
    if (!m) throw new Error('client_revision nahi mila');
    return [2, 3000, Number(m[1])];
}
async function getWaVersion(forceFresh = false) {
    // PAIR3-C: nayi pairing ke liye hamesha LIVE version lo — cache 3 ghante
    // purana ho sakta hai aur WhatsApp roz kai builds roll karta hai (2 Dec:
    // 15:21 par 2.3000.1056900488, 16:10 par 2.3000.1056908692). Purani build
    // par socket code milne ke ~1s baad 428/405 se mar sakta hai.
    if (!forceFresh && waVersionCache.version && Date.now() - waVersionCache.at < 3 * 3600 * 1000) return waVersionCache.version;
    // Fast v3 dedupe: fetch pehle se chal rahi ho to wahi share karo —
    // forceFresh par bhi (chalti fetch taaza hi hai). Pehle boot par
    // har parallel session apni 10s-timeout wali fetch kholta tha aur
    // socket creation usi mein atki rehti thi.
    if (waVersionInflight) return waVersionInflight;
    waVersionInflight = (async () => { try { return await fetchWaVersionLive(); } finally { waVersionInflight = null; } })();
    return waVersionInflight;
}
async function fetchWaVersionLive() {
    // PAIR2 FIX: dono asli sources ek hi host (web.whatsapp.com/sw.js) se version
    // lete hain — ek ke baad ek 10s timeout khane se /code request 30s tak atak
    // jati thi (.pair ka axios timeout 45s hai). Dono ek saath chalao.
    // fetchLatestBaileysVersion yahan NAHI: wo GitHub se Baileys ki BUNDLED
    // version [2,3000,1043857760] lata hai — isLatest:true ke saath! — jo WA Web
    // version nahi hai; sw.js unreachable hone par wahi purani version 3 ghante
    // cache ho kar har pairing socket ko 405 deti thi.
    const names = ['fetchLatestWaWebVersion', 'sw.js direct'];
    // Dono ek saath chalao, pehli kamyab wali jeetti hai (Promise.any) — koi
    // source dusre ka intezar nahi karta: pehli source kamyab ho to jawab usi
    // waqt mil jata hai (allSettled sab ka intezar karta tha, is liye pehli
    // source kamyab hone par bhi dusri ke fail hone tak rukna parta tha).
    const attempts = [
        (async () => { if (typeof fetchLatestWaWebVersion !== 'function') throw new Error('not exported'); const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) }); if (r && r.isLatest === false) throw new Error('stale/bundled: ' + (r.error && r.error.message || '')); return r && r.version; })(),
        fetchWaVersionDirect(),
    ].map((p, i) => p.then((v) => {
        if (Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(Number(n)))) return { name: names[i], v };
        throw new Error('invalid version');
    }).catch((e) => { throw new Error(`WA version via ${names[i]} failed: ${e && e.message || e}`); }));
    try {
        const { name, v } = await Promise.any(attempts);
        waVersionCache = { at: Date.now(), version: v, src: name };
        ahmadLog(`WA Web version ${v.join('.')} (${name})`, 'info');
        return v;
    } catch (agg) {
        for (const e of (agg && agg.errors) || []) ahmadLog(e.message, 'warning');
    }
    // Live lookup fail: purana cached version ki umar ki koi had nahi thi (at
    // update nahi hota tha) — dinon purana cache fallback se purana ho kar har
    // pairing ko 405 deta rehta. Dono mein se NAYA lo, aur src sach likho taake
    // log mein purani src ke saath fallback version na dikhe.
    const cached = waVersionCache.version;
    const newer = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
    if (cached && newer(cached, WA_VERSION_FALLBACK) > 0) {
        waVersionCache = { at: waVersionCache.at, version: cached, src: 'cached-stale' };
        ahmadLog(`WA version: live lookup fail — purana cached ${cached.join('.')} (host web.whatsapp.com tak nahi pahunch pa raha?)`, 'warning');
        return cached;
    }
    waVersionCache = { at: 0, version: null, src: 'fallback' };
    ahmadLog(`WA version: live lookup fail — fallback ${WA_VERSION_FALLBACK.join('.')} (host web.whatsapp.com tak nahi pahunch pa raha?)`, 'warning');
    return WA_VERSION_FALLBACK;   // fallback cache nahi hota: agli baar phir live koshish
}

// 5) /code (pair website): same number can ask for a new code only every 20 s
const pairCodeCooldown = new Map();

// ---------- multi-server pairing site ----------
// Run several copies of this bot (different hosts). Each copy has its own SERVER_ID / SERVER_NAME /
// MAX_SESSIONS. The pair website lists them and shows REAL live numbers from each one.
const SERVER_ID = String(process.env.SERVER_ID || '1');
// PAIR3-B7: instance identity — do deployments/processes ek hi number par
// lar rahe hon to logs/diag se pehchana ja sake (pehle sirf /api/build mein
// pid tha, logs mein kuch nahi). SERVER_ID logical shard hai, deployment
// identity nahi — dono Railway deployments ka SERVER_ID '1' hi hota hai.
const INSTANCE_ID = String(process.env.RAILWAY_DEPLOYMENT_ID || process.env.RAILWAY_REPLICA_ID || ('local-' + require('os').hostname() + '-' + process.pid));
const SERVER_NAME = process.env.SERVER_NAME || `Server ${SERVER_ID.padStart(2, '0')}`;
const MAX_SESSIONS = Math.max(1, Number(process.env.MAX_SESSIONS || 50));
const connectedCount = () => Array.from(activeSockets.keys()).filter(isNumberAlreadyConnected).length;

// ZOMBIE FIX: "live" socket woh hai jo asal mein WhatsApp se baat kar raha ho — sirf s.user
// kaafi nahi (creds.me kabhi clear nahi hota, dead socket bhi "connected" dikhta hai).
// Live = socket hai + (haal ka kamyab selfheal ping, ya abhi-abhi open hua ho). /api/health aur
// /api/diag isi ko use karte hain.
function liveSessionNumbers() {
    const out = [];
    let SH = null; try { SH = require('./lib/selfheal'); } catch (_) {}
    for (const n of activeSockets.keys()) {
        const sock = activeSockets.get(n);
        if (!sock || !sock.user) continue;
        const st = SH && typeof SH.getStatus === 'function' ? SH.getStatus(n) : null;
        if (st && st.lastPingAt) {
            if (st.lastPingOk && Date.now() - st.lastPingAt < 5 * 60 * 1000) out.push(n);
            continue;
        }
        const openedAt = lastOpenAt.get(n) || socketCreationTime.get(n) || 0;
        if (openedAt && Date.now() - openedAt < 5 * 60 * 1000) out.push(n);
    }
    return out;
}


// ---------- LOGICAL SERVERS (10 servers, ONE url) ----------
// One process, one URL. The pair site shows LOGICAL_SERVERS servers; every user picks one and the number
// is registered on it. Live counts are REAL: number of connected sessions assigned to each logical server.
const LOGICAL_SERVERS = Math.min(50, Math.max(1, Number(process.env.LOGICAL_SERVERS || 10)));
const LOGICAL_CAPACITY = Math.max(1, Number(process.env.LOGICAL_CAPACITY || 25));
const shardOf = new Map();   // number -> '1'..'N'
const shardFile = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'shards.json');
for (const [n, sh] of Object.entries(settingsStore.loadJson(shardFile, {}))) shardOf.set(n, String(sh));
mongoState.onSync(() => {   // Mongo State v1: shards Mongo se wapas
    for (const [n, sh] of Object.entries(settingsStore.loadJson(shardFile, {}))) shardOf.set(n, String(sh));
});
function saveShardFile() { settingsStore.saveJson(shardFile, Object.fromEntries(shardOf)); }
function validShard(v) { const n = parseInt(v, 10); return n >= 1 && n <= LOGICAL_SERVERS ? String(n) : null; }
function assignShard(number, shard) {
    const sh = validShard(shard) || shardOf.get(number) || '1';
    shardOf.set(number, sh); saveShardFile();
    setNumberShard(number, sh).catch(() => {});
    return sh;
}
function shardActive(sh) {
    let c = 0;
    for (const n of activeSockets.keys()) if (isNumberAlreadyConnected(n) && (shardOf.get(n) || '1') === sh) c++;
    return c;
}
function logicalServerList() {
    const out = [];
    for (let i = 1; i <= LOGICAL_SERVERS; i++) {
        const id = String(i), active = shardActive(id);
        out.push({ id, name: `Server ${id.padStart(2, '0')}`, url: '', online: true, active, capacity: LOGICAL_CAPACITY, full: active >= LOGICAL_CAPACITY });
    }
    return out;
}
getShardMap().then(rows => { for (const [n, sh] of rows) if (!shardOf.has(n)) shardOf.set(n, String(sh)); }).catch(() => {});

function extraServers() {
    // SERVERS='[{"name":"Server 02","url":"https://bot2.example.com"}]'  or a servers.json file
    let list = [];
    try {
        if (process.env.SERVERS) list = JSON.parse(process.env.SERVERS);
        else if (fs.existsSync(path.join(__dirname, 'servers.json'))) list = JSON.parse(fs.readFileSync(path.join(__dirname, 'servers.json'), 'utf8'));
    } catch (e) { ahmadLog(`servers list invalid: ${e.message}`, 'warning'); }
    return (Array.isArray(list) ? list : [])
        .filter(x => x && typeof x.url === 'string' && /^https?:\/\//i.test(x.url))
        .map(x => ({ name: String(x.name || x.url).slice(0, 40), url: x.url.replace(/\/+$/, '') }));
}

// Admin endpoints are closed unless ADMIN_TOKEN is set and sent (?token= or x-admin-token)
function requireAdmin(req, res, next) {
    const token = String(process.env.ADMIN_TOKEN || '');
    if (!token) return res.status(403).json({ error: 'Disabled', message: 'ADMIN_TOKEN set karein tab ye endpoint chalega.' });
    const sent = String(req.query.token || req.headers['x-admin-token'] || '');
    if (sent !== token) return res.status(401).json({ error: 'Unauthorized' });
    next();
}

function getConnectionStatus(number) {
    const n = number.replace(/[^0-9]/g, '');
    const isConnected = isNumberAlreadyConnected(n);
    const connectionTime = socketCreationTime.get(n);
    return {
        isConnected,
        connectionTime: connectionTime ? new Date(connectionTime).toLocaleString() : null,
        uptime: connectionTime ? Math.floor((Date.now() - connectionTime) / 1000) : 0
    };
}

function ahmadLog(message, type = 'info') {
    const icons = { info: '📝', success: '✅', error: '❌', warning: '⚠️', debug: '🐛' };
    const timestamp = new Date().toISOString();
    console.log(`${icons[type] || '📝'} [𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃] ${timestamp}: ${message}`);
    addPanelLog(type, message);
}
global.ahmadLog = ahmadLog;   // v16: lib files (view-once cache etc.) bhi panel Logs mein likh saken

const { handleGroupParticipants } = require('./lib/welcome');
const { getBotPic } = require('./lib/botpic');
// Load Plugins
// v11.3 / v23.1: plugins ab 3 folders mein hain (plugins + plugins3 + plugins2 — is order se load sequence pehle jaisa hi rehta hai) taake GitHub upload mein 100 files ki limit na aaye.
// Dono folders ki files ek saath A-Z sort hoti hain, isliye load order pehle jaisa hi rehta hai.
const pluginDirs = ['plugins', 'plugins3', 'plugins2'].map(d => path.join(__dirname, d));
if (!fs.existsSync(pluginDirs[0])) fs.mkdirSync(pluginDirs[0], { recursive: true });
const pluginFiles = [];
for (const dir of pluginDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.js') && f.toLowerCase() !== 'nsfw-girls.js') pluginFiles.push({ name: f, full: path.join(dir, f) });
    }
}
pluginFiles.sort((a, b) => a.name.localeCompare(b.name));
ahmadLog(`Loading ${pluginFiles.length} plugins...`, 'info');
ahmadLog(`🆔 Instance: ${INSTANCE_ID} (pid ${process.pid}, server ${SERVER_ID})`, 'info');
// PAIR6 (diagnostic, behavior nahi badalta): PAIR_CODE_FIXED=1 ho to har user ko
// ek hi fixed code (AHMADXMD) milta hai — WhatsApp ek code sirf ek dafa accept
// karta hai, is liye multi-user pairing 401 degi. Railway logs mein wajah nazar
// aaye, is liye boot par saaf warning. Band karne ke liye Railway vars se
// PAIR_CODE_FIXED hatao (ya 0 karo) aur redeploy karo.
if (String(process.env.PAIR_CODE_FIXED || '') === '1') ahmadLog('⚠️ PAIR_CODE_FIXED=1 — har user ko ek hi fixed pairing code (AHMADXMD) milega; WhatsApp ek code sirf ek dafa accept karta hai, is liye multi-user pairing 401 degi. Railway vars se PAIR_CODE_FIXED hatao (ya 0 karo) aur redeploy karo.', 'warning');
{
    // Fast v1: pehle 150 plugin files ek saath synchronous load hoti
    // thin — event loop ruka rehta tha, Mongo connect aur session
    // handshake ke jawab bhi usi doran atke rehte thay (boot slow ki
    // bari wajah). Ab chhote batches mein load: har batch ke baad
    // event loop ko saans milti hai, Mongo/sessions saath saath chalte
    // hain. Load ORDER bilkul wahi (A-Z) — duplicate command par jeetne
    // wala plugin nahi badla. Command aaye aur plugins abhi load ho
    // rahe hon to dispatch thora intezar karta hai (neeche isCmd par).
    const pluginLoadStart = Date.now();
    global.__pluginsLoaded = false;
    global.__pluginsReady = (async () => {
        const BATCH = 20;
        for (let i = 0; i < pluginFiles.length; i += BATCH) {
            for (const file of pluginFiles.slice(i, i + BATCH)) {
                try { require(file.full); }
                catch (e) { ahmadLog(`Failed to load plugin ${file.name}: ${e.message}`, 'error'); }
            }
            if (i + BATCH < pluginFiles.length) await new Promise(r => setImmediate(r));
        }
        bootTiming.pluginsMs = Date.now() - pluginLoadStart;
        bootTiming.pluginsDoneAt = Date.now();
        global.__pluginsLoaded = true;
        ahmadLog(`Plugins load: ${pluginFiles.length} files, ${Math.round(bootTiming.pluginsMs / 100) / 10}s (batches mein, sessions saath connect hue)`, 'info');
    })();
    global.__pluginsReady.catch(() => { global.__pluginsLoaded = true; });
}

async function setupCallHandlers(socket, number) {
    socket.ev.on('call', async (calls) => {
        try {
            const userConfig = await getUserConfigFromMongoDB(number);
            if (userConfig.ANTI_CALL !== 'true') return;
            for (const call of calls) {
                if (call.status !== 'offer') continue;
                await socket.rejectCall(call.id, call.from);
                await socket.sendMessage(call.from, {
                    text: userConfig.REJECT_MSG || config.REJECT_MSG
                });
            }
        } catch (err) {
            ahmadLog(`Anti-call error for ${number}: ${err.message}`, 'error');
        }
    });
}

// ═══════════════════════════════════════════
//  🛑 AUTO RESTART WITH THROTTLE
// ═══════════════════════════════════════════
// ===========================================================
// SESSION KEEPER — sessions stay connected until the USER really logs out
//  • reconnect forever with exponential backoff (no "3 attempts then give up")
//  • only a real logout (401 / device removed) deletes a session
//  • "connection replaced" (old + new deployment overlap) waits and retries
//  • a watchdog re-connects anything that is registered but offline
// ===========================================================
const reconnectTimers = new Map();   // number -> timeout handle
const lastOpenAt = new Map();        // v8: number -> last time its socket was connected
const bootAt = Date.now();
// Unpair Delete v1: panel registry se number hatao (file + Mongo mirror).
// Sirf confirmed logout / reset / fresh-start par — aam disconnect par nahi,
// warna reconnect wala user panel se gayab ho jayega.
function removePanelUser(n) {
    try { return require('./lib/panel-users').remove(n); } catch (_) { return false; }
}
// v8: purana/mara hua session saaf kar do taake user dobara naya code le sake
async function resetNumberSession(n) {
    const t = reconnectTimers.get(n); if (t) { clearTimeout(t); reconnectTimers.delete(n); }
    { const t = credsTimers.get(n); if (t) clearTimeout(t); credsTimers.delete(n); credsLatest.delete(n); knownPaired.delete(n); credsChain.delete(n); }
    dropSocket(n);   // (pehle cache saaf, warna flush purani creds MongoDB mein wapas likh deta)
    restartCounts.delete(n); blockedUntil.delete(n); lastOpenAt.delete(n);
    global['ahmad_lock_' + n] = false;
    await deleteSessionFromMongoDB(n).catch(() => {});   // Session + session_keys + ActiveNumber (Unpair Delete v1)
    removePanelUser(n);   // panel registry bhi — reset ke baad mara user panel mein na rahe
    // PAIR10: seedha delete nahi — `.reset-<ts>` rename (creds mehfooz); disk-guard 1 din baad / disk kam hone par khud hata deta hai.
    try {
        const _sp = path.join(SESSION_ROOT, `session_${n}`);
        if (fs.existsSync(_sp)) {
            DG.ensureSpace(diskOpts, 10);
            const _dest = path.join(SESSION_ROOT, `session_${n}.reset-${Date.now()}`);
            try { fs.renameSync(_sp, _dest); DG.slimDir(_dest); }
            catch (e) {
                // PART E: rename fail par seedha fs.remove purani dir ke saath
                // .bak bhi mita deta tha. Pehle creds + .bak bahar copy kar lo
                // (naam aisa jo auto-restore kabhi na parhe — sirf haath se
                // recovery ke liye), phir hi dir hatao.
                try {
                    for (const _cf of ['creds.json', 'creds.json.bak']) {
                        const _src = path.join(_sp, _cf);
                        if (fs.existsSync(_src)) {
                            const _dst = path.join(SESSION_ROOT, `creds-backup-${n}.reset-kept-${Date.now()}.${_cf === 'creds.json' ? 'json' : 'bak.json'}`);
                            if (!fs.existsSync(_dst)) fs.copyFileSync(_src, _dst);
                        }
                    }
                } catch (_) {}
                ahmadLog(`${n}: reset rename nahi hui (${e.message}) — purani dir hata raha hoon`, 'warning'); const _old = _sp; await fs.remove(_old).catch(() => {});
            }
        }
    } catch (_) {}
    await UB.resetAll(n).catch(() => {});
    ahmadLog(`${n}: purana session saaf — naya pairing hoga`, 'info');
}
// 2026-12-03: logout CONFIRM (3 lagatar 401 / device_removed) ho chuka ho aur user dobara code maange to purani (revoked)
// creds hata kar fresh pairing do. Quarantine fail hui thi (disk full) to bhi yahan saaf hoti hai.
async function freshStartAfterLogout(n) {
    try {
        DG.ensureSpace(diskOpts, 30);
        const sp = path.join(SESSION_ROOT, `session_${n}`);
        if (fs.existsSync(path.join(sp, 'creds.json'))) {
            const q = quarantineRegisteredSession(sp, n, ahmadLog, 'loggedout');
            if (!q.quarantined) { const _old = sp; await fs.remove(_old).catch(() => {}); }   // logout confirm tha — revoked creds ka koi faida nahi
        }
        // R0-FIX: bahar wala backup + Mongo row bhi revoked creds hain — sirf local
        // dir hatana kaafi nahi (warna agla ahmadPair unhe wapas laata hai).
        await deleteSessionFromMongoDB(n).catch(() => {});   // Session + session_keys + ActiveNumber (Unpair Delete v1)
        removePanelUser(n);   // is fix se pehle unpaired hue users ki purani registry entry bhi yahin saaf
        try {
            const _bak = path.join(SESSION_ROOT, `creds-backup-${n}.json`);
            if (fs.existsSync(_bak)) fs.renameSync(_bak, path.join(SESSION_ROOT, `creds-backup-${n}.revoked-${Date.now()}.json`));
        } catch (_) {}
    } catch (e) { ahmadLog(`${n}: logout ke baad fresh start tayyar nahi hua: ${e.message}`, 'warning'); }
    logoutConfirmed.delete(n);
    count401.delete(n); last401At.delete(n);
    // R0-FIX 2: pairing-failure streak bhi saaf karo — wo streak REVOKED creds
    // ki wajah se bani thi (401/428), aur creds ab purge ho chuke hain. Saaf na
    // karo to /code ka pairFailureBackoffMs check (300s cap) naya code rok kar
    // 429 'pairing_cooldown' de deta hai, jabke dobara koshish ki koi wajah nahi
    // bachi. Antispam barkarar hai: code milte hi 20s pairCodeCooldown lagta hai,
    // aur nayi pairing ke fail hone par recordPairFailure streak dobara banata hai.
    clearPairFailures(n);
}
// v8: ek banda (IP) ek waqt mein sirf MAX_PER_IP numbers laga sakta hai (default 3)
const MAX_PER_IP = Math.max(1, Number(process.env.MAX_PER_IP || 10));
const ipNumbers = new Map();   // ip -> Map(number -> lastRequestTs)
function ipOf(req) { return String((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')).split(',')[0].trim() || 'unknown'; }
function ipActive(ip) {
    // PAIR7-R2: ginne ka logic lib/pairing-conn.js (ipActiveNumbers) mein hai —
    // behavior bilkul waisa hi hai jaisa b17dc73f ne rakha tha (connected number
    // slot nahi khata, 10 min se purani entry saaf). Yahan sirf delegate hai
    // taake mock test ho sake; MAX_PER_IP=3 in-flight guard waisa hi hai.
    return ipActiveNumbers(ipNumbers, ip, Date.now(), isNumberAlreadyConnected);
}
const blockedUntil = new Map();      // number -> timestamp (banned / replaced cool-down)

function scheduleReconnect(number, wait, reason) {
    const n = String(number).replace(/[^0-9]/g, '');
    if (reconnectTimers.has(n)) return;                 // already scheduled
    // COOL-DOWN FIX: 440 (90s) / 403 (300s) ke dauran selfheal (1.5s) ya keeper (2s) ka reconnect
    // cool-down ko bypass kar deta tha — 440/403 loop banta tha. Cool-down khatam hone se pehle
    // reconnect mat karo.
    const until = blockedUntil.get(n) || 0;
    if (until > Date.now()) wait = Math.max(wait, until - Date.now());
    ahmadLog(`Reconnecting ${n} in ${Math.round(wait / 1000)}s (${reason})`, 'warning');
    const t = setTimeout(async () => {
        reconnectTimers.delete(n);
        if (isNumberAlreadyConnected(n)) return;
        // PAIR4-D: SERIALIZE — dropSocket sirf ws.close() bhejta hai
        // (fire-and-forget); purani ws ke band hone se pehle nayi LOGIN bhej
        // di to WhatsApp do concurrent login dekh kar 401 conflict se maar
        // deta hai (owner ka 16:38:40 wala case). dropSocket ne ws
        // lastDroppedWs mein rakhi hai — us ke band hone ka intezar karo
        // (max 3s; pehle se band ho to foran). 30s se purani entry stale hai
        // (koi aur rasta pehle hi reconnect kar chuka) to use chhodo.
        // Wait ke doran koi aur socket connect ho jaye to dobara check karo.
        // Is se selfheal (1.5s), keeper dead-sweep / no-ping (2s) aur
        // 401-conflict reconnect (PAIR4, working copy mein live) — teeno —
        // serialize ho jate hain, A/B ke code mein koi tabdeeli nahi chahiye.
        const _dw = lastDroppedWs.get(n);
        if (_dw) {
            lastDroppedWs.delete(n);
            if (Date.now() - _dw.at < 30000) { try { await waitForWsClosed(_dw.ws, 3000); } catch (_) {} }
        }
        if (isNumberAlreadyConnected(n)) return;
        // PAIR3-B4: zinda pairing socket ko timer se mat chhedo — user code dalne
        // wala ho sakta hai. (Pehle timer seedha ahmadPair bulata tha aur wahan
        // ka pre-lock dropSocket live pairing socket maar deta tha — B1 ke saath
        // ye rasta bhi band hai, lekin timer ko pairing se door hi rakho.)
        // Pairing ka faisla /code ya close handler karega, reconnect timer nahi.
        const _pairSock = activeSockets.get(n);
        // PAIR-STAGE-516: adhoori pairing (registered-only/account-only) bhi
        // pairing-phase hai — isPairedCreds (registered || account) use
        // "paired" maan kar timer ko ahmadPair (LOGIN 401 / bin bulaya code)
        // tak jaane deta tha. Sakht tareef: registered+account ya open.
        if (_pairSock && isPairingPhase(_pairSock.authState && _pairSock.authState.creds, lastOpenAt.has(n))) return;
        try {
            const mockRes = { headersSent: false, send: () => {}, status: () => mockRes, setHeader: () => {}, json: () => {} };
            await ahmadPair(n, mockRes);
        } catch (e) {
            ahmadLog(`Reconnection failed for ${n}: ${e.message}`, 'error');
            scheduleReconnect(n, 30000, 'retry after error');
        }
    }, wait);
    reconnectTimers.set(n, t);
}

// v25: Android-identity par pairing nakam hui (pair-success nahi aaya / server ne adhoori pairing band ki / pair ke baad login 401).
// Number ki nakami record hoti hai; agla code web (compatible) identity se banta hai aur tez-retry cooldown hat jata hai.
function piFail(number, creds, why) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        const r = PI.noteFailure(n, creds, why);
        if (!r.counted) return r;
        ahmadLog(`🔁 ${n}: pairing nakam (${why}) — nakami #${r.count}${r.fallback ? `; agla code '${r.next}' mode mein banega` : ''}`, 'warning');
        if (r.fallback) {
            clearPairFailures(n);   // ye nakami identity ki thi, spam nahi — retry par 60s+ cooldown na lage
            if (global.__pairCodes) delete global.__pairCodes[n];
            pairCodeCooldown.delete(n);
        }
        return r;
    } catch (_) { return { counted: false, count: 0, fallback: false }; }
}

// v25: Android se pair ho kar kabhi open na hone wali (516 / 401) session par user ne dobara code manga —
// us dead session ko foran side par rakho (rename, delete nahi) taake fresh web pairing ho sake.
async function abandonFreshAndroid(n) {
    try {
        { const t = reconnectTimers.get(n); if (t) { clearTimeout(t); reconnectTimers.delete(n); } }
        blockedUntil.delete(n);
        { const t = credsTimers.get(n); if (t) clearTimeout(t); credsTimers.delete(n); credsLatest.delete(n); knownPaired.delete(n); }
        restartCounts.delete(n);
        count401.delete(n); last401At.delete(n);
        dropSocket(n);
        await freshStartAfterLogout(n);
        PI.clearFresh(n);
        ahmadLog(`🔁 ${n}: pair hui lekin kabhi open na hone wali session hata di — ab agle mode mein fresh pairing hogi`, 'warning');
    } catch (e) { ahmadLog(`${n}: abandonFreshAndroid: ${e.message}`, 'warning'); }
}

// v26: dyn session (Safari registration, Android login) ka login pair-success ke baad refuse hua (401 / 516, kabhi open nahi).
// Session ko DOBARA PAIR kiye baghair 'mac' (Safari/Mac login) par le jao: creds.json + memory + Mongo mein ahmadIdentity='mac' likho
// aur 2s mein usi creds se reconnect. Sirf ek baar; dusri nakami normal ladder (piFail) se jati hai.
async function switchDynToMac(n, socket, statusCode) {
    try {
        const creds = socket.authState && socket.authState.creds;
        if (!creds || !PI.switchToMac(n, creds)) return false;
        const credsFile = path.join(SESSION_ROOT, `session_${n}`, 'creds.json');
        try {
            const raw = JSON.parse(await fs.readFile(credsFile, 'utf8'));
            raw[PI.FIELD] = 'mac';
            const tmp = `${credsFile}.mac-${process.pid}`;
            await fs.writeFile(tmp, JSON.stringify(raw));
            await fs.rename(tmp, credsFile);
        } catch (e) { ahmadLog(`${n}: creds.json par mac stamp nahi likha (${e.message}) — pair-identity.json se chalega`, 'warning'); }
        try { credsLatest.set(n, creds); } catch (_) {}
        try { await Promise.race([flushCredsToDb(n), delay(5000)]); } catch (_) {}
        { const t = reconnectTimers.get(n); if (t) { clearTimeout(t); reconnectTimers.delete(n); } }
        blockedUntil.delete(n);
        count401.delete(n); last401At.delete(n); restartCounts.delete(n);
        dropSocket(n, socket);
        ahmadLog(`🔀 ${n}: Android login ${statusCode} se refuse hua — session DOBARA PAIR kiye baghair Mac (Safari) login par la raha hoon (link pakka, view-once nahi)`, 'warning');
        scheduleReconnect(n, 2000, 'dyn -> mac login switch');
        return true;
    } catch (e) { ahmadLog(`${n}: switchDynToMac: ${e.message}`, 'warning'); return false; }
}

// PAIR-401: pairing-phase 401 ka record (setupAutoRestart likhta hai) ek baar padho —
// agle /code ya .pair response ke saath user ko bataya jata hai ke pichla code kyun mara.
// 10 minute se purana record bekaar hai (user tab tak dobara code le chuka hota hai).
function takePairFailureWarning(number) {
    try {
        const n = String(number || '').replace(/[^0-9]/g, '');
        // v25: Android pairing is number par fail hui — ab compatible (web) mode mein code bana hai, user ko saaf batao.
        const _nextMode = PI.takeNotice(n);
        if (_nextMode) {
            if (global.__pairFailures) delete global.__pairFailures[n];
            takePairClose(n);
            const L = require('./lib/language');
            return L.t(_nextMode === 'web' ? 'pair_fallback_web' : 'pair_retry_other', L.getLang(n));
        }
        const f = global.__pairFailures && global.__pairFailures[n];
        if (f) {
            delete global.__pairFailures[n];   // ek baar dikhao
            if (Date.now() - f.at <= 10 * 60 * 1000) {
                const L = require('./lib/language');
                return L.t('pair_401_retry', L.getLang(n));
            }
        }
        // PAIR2: 401 ke ilawa band hua socket (515/440/403/network) bhi code maar
        // deta hai — record setupAutoRestart karta hai (lib/pairing-timeout).
        const c = takePairClose(n);
        if (c) {
            const L = require('./lib/language');
            return L.t('pair_socket_retry', L.getLang(n), { code: c.code === undefined || c.code === null ? '?' : String(c.code) });
        }
        return null;
    } catch (_) { return null; }
}

function setupAutoRestart(socket, number) {
    const sanitizedNumber = number.replace(/[^0-9]/g, '');

    socket.ev.on('connection.update', async (update) => {
      try {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') socket.__openedAt = 0;
        if (connection === 'open') { socket.__openedAt = Date.now(); restartCounts.set(sanitizedNumber, 0); permFailCounts.delete(sanitizedNumber); count440.delete(sanitizedNumber); count403.delete(sanitizedNumber); count401.delete(sanitizedNumber); last401At.delete(sanitizedNumber); logoutConfirmed.delete(sanitizedNumber); if (global.__needsRepair) delete global.__needsRepair[sanitizedNumber]; blockedUntil.delete(sanitizedNumber); lastOpenAt.set(sanitizedNumber, Date.now()); try { PI.noteOpen(sanitizedNumber, socket.authState && socket.authState.creds); } catch (_) {} try { clearLoggedOutQuarantine(SESSION_ROOT, sanitizedNumber, ahmadLog); } catch (_) {} return; }
        if (connection !== 'close') return;

        const statusCode = (lastDisconnect && lastDisconnect.error && (lastDisconnect.error.output?.statusCode ?? lastDisconnect.error.statusCode ?? lastDisconnect.error.code)) ?? undefined;
        const errorMessage = lastDisconnect && lastDisconnect.error && lastDisconnect.error.message;
        ahmadLog(`Connection closed for ${number}: ${statusCode} - ${errorMessage}`, 'warning');
        try { if (!global.__closeLog) global.__closeLog = []; global.__closeLog.push({ t: new Date().toISOString(), n: maskNumber(number), code: statusCode, msg: String(errorMessage || '').slice(0, 80) }); if (global.__closeLog.length > 40) global.__closeLog.shift(); } catch (_) {}

        // v12.1: pairing ke foran baad (515 restart) creds ki save poori hone do, phir hi socket gira kar reconnect karo
        try { const pend = credsChain.get(sanitizedNumber); if (pend) await Promise.race([pend, delay(8000)]); } catch (_) {}

        // PAIR6: 8s wait ke doran nayi socket ban chuki ho (keeper/retry ne ahmadPair
        // se nayi socket activeSockets mein daal di ho) to ye handler PURANI socket
        // ka hai — na uska drop nayi socket ko maare, na dobara scheduleReconnect
        // ho. activeSockets mein is socket ke siwa kuch bhi ho (nayi socket ya
        // kuch nahi — socket pehle hi gira di gayi) to handler yahin ruk jaye.
        if (activeSockets.get(sanitizedNumber) !== socket) return;

        // v26: dyn session ka Android login refuse hua (401 ya 516, pair ke baad kabhi open nahi) => Mac login par switch (re-pair nahi).
        if (socket.__piLogin && (statusCode === 401 || statusCode === 516) && !lastOpenAt.has(sanitizedNumber) && PI.isFreshUnopened(sanitizedNumber)) {
            const _ed = lastDisconnect && lastDisconnect.error && lastDisconnect.error.data;
            if (!isDeviceRemoved(_ed, errorMessage) && !isConflictClose(statusCode, errorMessage, _ed)) {
                if (await switchDynToMac(sanitizedNumber, socket, statusCode)) return;
            }
        }

        // 1) The user logged this device out from the phone -> the session is really gone
        if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
            // PAIR-401 FIX: socket abhi link hi nahi hua (creds registered nahi, kabhi
            // 'open' nahi hua) to ye "user ne logout kiya" NAHI hai — WhatsApp ne pairing
            // ke doran socket reject kiya (maslan code bante hi 2 second baad 401).
            // Logout wala rasta (session folder + MongoDB delete, "logged out by user —
            // session removed") yahan GHALAT hai: user ne abhi kuch link hi nahi kiya.
            // Aur code usi socket ki keys se bandha tha (Baileys requestPairingCode:
            // code + noiseKey + pairingEphemeralKeyPair creds mein) — socket marte hi
            // code bhi mar gaya, is liye phone par "number ya code galat" aata hai.
            // Sirf pairing state saaf karo (purana code cache, /code cooldown) aur
            // failure record karo taake agle code ke saath user ko wajah batayi ja sake;
            // session files rehne do taake retry wahi creds se ho sake.
            // PAIR2 FIX: wasPaired sirf tab jab session waqai link hua ho —
            // registered+account dono, ya kabhi 'open' hua ho. Sirf `account`
            // (pair-success dekha, registered abhi false, kabhi open nahi hua)
            // ya sirf `registered` (companion_finish hua, pair-success/account
            // abhi nahi aaya — PAIR-STAGE 2026-12-11) logout NAHI hai: server ne
            // is adhoori identity ko 401 se giraya hai, is liye isay "paired"
            // maan kar dobara login karna har baar 401 dega. Neeche adhoori
            // state ko quarantine + Mongo se saaf karo taake agla /code fresh ho.
            const _pc = socket.authState && socket.authState.creds;
            const wasPaired = (_pc && _pc.registered === true && _pc.account) || lastOpenAt.has(sanitizedNumber);
            if (!wasPaired) {
                { const t = reconnectTimers.get(sanitizedNumber); if (t) { clearTimeout(t); reconnectTimers.delete(sanitizedNumber); } }
                blockedUntil.delete(sanitizedNumber);
                { const t = credsTimers.get(sanitizedNumber); if (t) clearTimeout(t); credsTimers.delete(sanitizedNumber); credsLatest.delete(sanitizedNumber); knownPaired.delete(sanitizedNumber); }
                dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao
                restartCounts.delete(sanitizedNumber);
                if (global.__pairCodes) delete global.__pairCodes[sanitizedNumber];   // mara hua code dobara kabhi na mile
                pairCodeCooldown.delete(sanitizedNumber);   // dobara code mangne par 20s 429 na aaye
                if (!global.__pairFailures) global.__pairFailures = {};
                global.__pairFailures[sanitizedNumber] = { at: Date.now(), code: statusCode };
                if (Object.keys(global.__pairFailures).length > 500) {
                    const cutoff = Date.now() - 10 * 60 * 1000;
                    for (const k of Object.keys(global.__pairFailures)) if (global.__pairFailures[k].at < cutoff) delete global.__pairFailures[k];
                }
                recordPairFailure(sanitizedNumber);   // PAIR3-C: tez-retry antispam guard ke liye gino
                ahmadLog(`Pairing 401 for ${sanitizedNumber}: WhatsApp ne pairing ke doran socket band kiya — code bhi mar gaya (user ne logout NAHI kiya, session delete NAHI hui). Dobara fresh code lo.`, 'error');
                // PAIR2 FIX: adhoori pairing state (account-only ya
                // registered-only, kabhi open nahi hua) + server 401 = ye
                // identity server par poori nahi hui. Mongo mein ye record
                // "paired" mana jata aur har retry dobara LOGIN bhej kar 401
                // khata; local dir bhi quarantine se bach jata. Is liye Mongo
                // record hatao aur local dir side par rakho (rename, delete
                // nahi) — agla /code fresh pairing karega.
                if (_pc && ((_pc.account && !_pc.registered) || (_pc.registered && !_pc.account))) {
                    piFail(sanitizedNumber, _pc, `pairing ke doran server ne ${statusCode} se band kiya`);   // v25: user code daal chuka tha, server ne qabool nahi kiya
                    await deleteSessionFromMongoDB(sanitizedNumber).catch(() => {});
                    const q401 = quarantineStaleSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, { force: true });
                    if (q401.quarantined) ahmadLog(`Session ${sanitizedNumber}: 401 wali adhoori (account-only) auth state side par rakhi (${path.basename(q401.dest)}) — agla code fresh pairing se aayega`, 'warning');
                }
                return;
            }
            // PAIR4-CONFLICT: 401 "Stream Errored (conflict)" LIVE session par
            // LOGOUT NAHI hai — WhatsApp ne is identity ka doosra connection
            // dekh kar is socket ko giraya hai (duplicate instance, ya isi
            // process ka doosra socket — dekho PAIR4-H2). 440 (connectionReplaced)
            // branch jaisa salook karo: backoff + wahi (valid) creds se dobara
            // connect — session dir / Mongo / settings ko HAATH NA LAGAO.
            // (Branch 1 ka baaki hissa — asli logout — sirf conflict NA hone
            // par chalta hai.)
            // 2026-12-03: <conflict type="device_removed"/> = phone se device hataya gaya = ASLI logout (takrao nahi).
            const _errData = lastDisconnect && lastDisconnect.error && lastDisconnect.error.data;
            const _deviceRemoved = isDeviceRemoved(_errData, errorMessage);
            if (!_deviceRemoved && isConflictClose(statusCode, errorMessage, _errData)) {
                dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao
                const cC = (count440.get(sanitizedNumber) || 0) + 1;
                count440.set(sanitizedNumber, cC);
                const waitC = conflictBackoffMs(cC);
                if (cC >= 3) {
                    count440.delete(sanitizedNumber);
                    ahmadLog(`⚠️ Session ${sanitizedNumber}: 401 conflict lagatar 3 baar — doosri jagah/instance se takrao lagta hai (duplicate deployment ya doosra socket check karo). Session delete NAHI ki — 10 min backoff ke baad dobara connect karunga.`, 'error');
                } else {
                    ahmadLog(`Session ${sanitizedNumber}: 401 conflict (Stream Errored) — doosra connection takraya, LOGOUT NAHI. Session delete nahi kar raha, ${Math.round(waitC / 1000)}s backoff ke baad wahi creds se dobara connect karunga.`, 'warning');
                }
                blockedUntil.set(sanitizedNumber, Date.now() + waitC);
                return scheduleReconnect(sanitizedNumber, waitC, 'conflict (401 stream error)');
            }
            // PAIR10 + 2026-12-03: 401 = foran logout NAHI. Volume full (ENOSPC) ke dauran aadhi likhi creds / transient
            // server 401 se bhi LIVE session quarantine ho jata tha (aur number ActiveNumber se hat kar band ho jata tha).
            // Ab: pehle 30s, phir 60s ke gap par wahi creds se dobara LOGIN (verify). TEEN lagatar 401 + disk theek =
            // tab hi asli logout. 'device_removed' (WhatsApp ka saaf signal) par foran. Verify ke dauran kuch delete /
            // rename / Mongo change nahi hota.
            if (!_deviceRemoved) {
                let _free = DG.freeMB(SESSION_ROOT);
                if (_free !== null && _free < 40) { const _r = DG.ensureSpace(diskOpts, 40); _free = _r.free; }
                const _diskBad = _free !== null && _free < 8;   // disk ab bhi full — creds ka bharosa nahi, is 401 ko gino nahi
                // 2026-12-03 BURST FIX: ek hi number ke 3 "verify" 38 second mein khatam ho jate the (60s backoff ke beech koi
                // doosra socket — /code, .pair ya keeper — turant 401 kha leta tha aur wo bhi gina jata tha). Pichle gine hue
                // 401 se 20s ke andar aaya 401 usi koshish ka hissa hai — gino mat, bas socket girao aur timer chalne do.
                const _now401 = Date.now();
                const _burst401 = !_diskBad && (count401.get(sanitizedNumber) || 0) > 0 && (_now401 - (last401At.get(sanitizedNumber) || 0)) < 20000;
                if (_burst401) {
                    dropSocket(sanitizedNumber, socket);
                    ahmadLog(`Session ${sanitizedNumber}: 401 dobara 20s ke andar (${count401.get(sanitizedNumber)}/3 pehle hi gina ja chuka) — ye gina nahi gaya, pichla backoff chalta rahega`, 'warning');
                    return scheduleReconnect(sanitizedNumber, verify401BackoffForAttempt(count401.get(sanitizedNumber) || 1), '401 verify (burst, gina nahi)');
                }
                const _c401 = _diskBad ? (count401.get(sanitizedNumber) || 0) : (count401.get(sanitizedNumber) || 0) + 1;
                count401.set(sanitizedNumber, _c401);
                if (!_diskBad) last401At.set(sanitizedNumber, _now401);
                // v25: pair-success ke baad kabhi 'open' na hone wali (516 -> 401) Android session = server ne device qabool nahi kiya.
                // Pehle 401 par hi nakami record karo (agla code web mode mein), aur dusre 401 par hi faisla — 3 verify (~2 min) ka intezar nahi.
                let _freshDead = false;
                if (!_diskBad && PI.isFreshUnopened(sanitizedNumber) && !lastOpenAt.has(sanitizedNumber)) {
                    piFail(sanitizedNumber, _pc, `pair-success ke baad login par 401 (verify ${_c401})`);
                    _freshDead = PI.shouldAbandonFresh(sanitizedNumber);
                }
                if (_diskBad || (!shouldQuarantineOn401(_c401) && !(_freshDead && _c401 >= 2))) {
                    const _waitV = _diskBad ? 60000 : verify401BackoffForAttempt(_c401);
                    dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao
                    blockedUntil.set(sanitizedNumber, Date.now() + _waitV);
                    ahmadLog(`Session ${sanitizedNumber}: 401 (${statusCode} ${errorMessage || ''}) — ${_diskBad ? `DISK FULL (${_free} MB khali), ye 401 gina nahi gaya` : `verify ${_c401}/3`}; session delete/quarantine NAHI, ${Math.round(_waitV / 1000)}s baad wahi creds se dobara connect karunga`, 'warning');
                    return scheduleReconnect(sanitizedNumber, _waitV, '401 verify (pehli baar)');
                }
                count401.delete(sanitizedNumber);   // lagatar teesra 401 + disk theek: asli logout, neeche quarantine
            } else {
                count401.delete(sanitizedNumber);
                ahmadLog(`Session ${sanitizedNumber}: WhatsApp ne device_removed bheja — user ne phone se linked device hata diya (asli logout)`, 'warning');
            }
            logoutConfirmed.add(sanitizedNumber);   // keeper is number ko dobara connect nahi karega; user khud dobara pair karega
            try { PI.clearFresh(sanitizedNumber); } catch (_) {}
            // PAIR4: asli 401 logout — DELETE NAHI, QUARANTINE. wasEverOpen
            // delete se PEHLE capture karo (pehle lastOpenAt.delete() backup
            // ke faisle se pehle chalta tha, is liye backup hamesha
            // `.suspect.json` mein jata tha jise restore kabhi nahi parhta).
            const wasEverOpen = lastOpenAt.has(sanitizedNumber);
            { const t = reconnectTimers.get(sanitizedNumber); if (t) { clearTimeout(t); reconnectTimers.delete(sanitizedNumber); } }
            blockedUntil.delete(sanitizedNumber);
            lastOpenAt.delete(sanitizedNumber);   // PAIR-401: logout ke baad purana 'open' record na bache, warna dobara pairing par aaya 401 ghalat tareeqe se logout samjha jayega
            { const t = credsTimers.get(sanitizedNumber); if (t) clearTimeout(t); credsTimers.delete(sanitizedNumber); credsLatest.delete(sanitizedNumber); knownPaired.delete(sanitizedNumber); }
            dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao
            restartCounts.delete(sanitizedNumber);
            // Unpair Delete v1: logout CONFIRM hai (device_removed, ya 3
            // lagatar verified 401 + disk theek) — Mongo session poori tarah
            // delete karo: Session creds + session_keys + ActiveNumber, aur
            // panel registry se bhi hatao. Pehle sirf ActiveNumber hat-ta tha:
            // revoked creds Mongo mein reh jati thin (restart par keeper/panel
            // mara user zinda gin-te, dobara LOGIN par 401 loop) aur panel
            // counts galat aate thay. Local dir phir bhi DELETE nahi —
            // `.loggedout-` quarantine rename rehti hai (saboot/recovery),
            // aur wahi mark ahmadPair ko revoked creds se LOGIN se rokta hai.
            // Aam disconnect (440/403/515/network), 401 conflict aur pehle
            // do verify 401 is branch tak aate hi nahi — un par kuch delete
            // nahi hota, session reconnect hoti hai jaisi pehle hoti thi.
            // Pending creds chain pehle settle ho jaye taake delete ke baad
            // koi flush revoked creds wapas na likhe (flushCredsToDb aur
            // creds.update par logoutConfirmed guard bhi hai).
            try { const pend = credsChain.get(sanitizedNumber); if (pend) await Promise.race([pend, delay(5000)]); } catch (_) {}
            { const t = credsTimers.get(sanitizedNumber); if (t) clearTimeout(t); credsTimers.delete(sanitizedNumber); credsLatest.delete(sanitizedNumber); }
            const _mongoDeleted = await deleteSessionFromMongoDB(sanitizedNumber).catch(() => false);
            const _panelRemoved = removePanelUser(sanitizedNumber);
            ahmadLog(`Session ${sanitizedNumber}: unpair confirm — Mongo session ${_mongoDeleted ? 'delete ho gayi (Session + keys + ActiveNumber)' : 'delete POORI nahi hui, logs check karo'}, panel registry ${_panelRemoved ? 'se hat gaya' : 'se nahi hat saka'}`, _mongoDeleted && _panelRemoved ? 'warning' : 'error');
            // SESSION FIX: delete karne se pehle creds ka backup SESSION
            // folder se BAHAR rakho (quarantine ke baad bhi backup kaam aata
            // hai) — PAIR4: dest wasEverOpen se tay hota hai (pehle wali
            // ghalti: lastOpenAt.delete() ke baad check hamesha false tha).
            let backup401Ok = false;
            try { DG.ensureSpace(diskOpts, 20); } catch (_) {}   // volume full ho to backup copy / rename dono fail hote the
            try {
                const cf = path.join(SESSION_ROOT, `session_${sanitizedNumber}`, 'creds.json');
                if (fs.existsSync(cf)) {
                    const dest = backupDestFor(SESSION_ROOT, sanitizedNumber, wasEverOpen);
                    fs.copyFileSync(cf, dest);
                    backup401Ok = true;
                } else { backup401Ok = true; }   // copy karne ko kuch hai hi nahi — quarantine phir bhi hogi
            } catch (e) { ahmadLog(`401 backup copy failed for ${sanitizedNumber}: ${e.message}`, 'error'); }
            // PAIR4: folder DELETE nahi — rename `session_<n>.loggedout-<ts>`
            // (creds.json + .bak mehfooz). Backup fail bhi ho to quarantine
            // phir bhi karo (pehle backup fail par folder delete rokne ka
            // faisla tha — ab delete hota hi nahi, is liye rokne ki zaroorat
            // nahi).
            let qLogout = quarantineRegisteredSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, 'loggedout');
            if (!qLogout.quarantined && qLogout.reason === 'error' && isEnospcErr({ message: qLogout.error })) {
                try { DG.ensureSpace(diskOpts, 40); } catch (_) {}
                qLogout = quarantineRegisteredSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, 'loggedout');
            }
            if (qLogout.quarantined) ahmadLog(`Session ${sanitizedNumber}: logout (401) — session dir side par rakhi (${path.basename(qLogout.dest)}), backup ${backup401Ok ? 'mehfooz' : 'NAHI ban saka'}; dobara pair karne par fresh pairing hogi`, 'warning');
            else ahmadLog(`Session ${sanitizedNumber}: logout (401) — session dir side par NAHI rakhi ja saki (${qLogout.reason || 'unknown'}) — Mongo/panel delete ho chuka hai, local dir haath se check karo`, 'error');
            // PAIR4: UB.resetAll NAHI — settings quarantine ke saath mehfooz
            // rehti hain; naya pairing khud reset karta hai (ahmadPair, "naya
            // pairing = purani settings reset").
            ahmadLog(`${sanitizedNumber} logged out by user — Mongo session + panel registry delete, local dir quarantined`, 'info');
            return;
        }

        // 2) Pairing was never completed (code not entered) -> nothing to keep alive
        // PAIR3 FIX (R2): gate sirf `registered === true` (ya kabhi 'open' hua) par
        // hai — `isPairedCreds` (registered || account) yahan GHALAT tha: Baileys
        // pair-success par `creds.account` set kar deta hai jabke registered abhi
        // false hota hai (lib/Socket/socket.js CB:iq,,pair-success ->
        // configureSuccessfulPairing, validate-connection.js). Aisi account-only
        // socket par 428/440/403 aaye to ye branch chhoot jati thi aur neeche
        // scheduleReconnect naya socket bana kar code maar deta tha (ya LOGIN
        // bhej kar 401 khata tha). Pairing-phase close = sirf drop, na delete
        // na reconnect — keeper paired numbers ko waise bhi wapas lata hai.
        const registered = !isPairingPhase(socket.authState && socket.authState.creds, lastOpenAt.has(sanitizedNumber));
        if (!registered && statusCode !== DisconnectReason.restartRequired) {
            // PAIR FIX: 405 (client too old) pairing ke doran aaye to neeche wala 405
            // branch kabhi nahi chalta tha (ye early return pehle aa jata hai) — purana
            // WA version 3 ghante tak cache mein rehta aur har naya code request dobara
            // 405 khata tha = pairing kabhi nahi hoti thi. Cache yahin saaf karo taake
            // agla /code request live version le. Reconnect yahan nahi karte (naya code
            // chup-chaap ban jata aur user ko pata na chalta); user dobara code mangega.
            if (statusCode === 405) {
                waVersionCache = { at: 0, version: null, src: '' };
                // PAIR2 FIX: 405 par mara hua code + 20s cooldown bhi saaf karo
                // (401 branch ye karta hai, 405 nahi karta tha) — warna user
                // cache-clear ke baad bhi 20s tak 429 khata aur mara hua code
                // dobara mangne par confusion hoti.
                if (global.__pairCodes) delete global.__pairCodes[sanitizedNumber];
                pairCodeCooldown.delete(sanitizedNumber);
                ahmadLog(`Session ${sanitizedNumber}: 405 (client too old) pairing ke doran — WA version cache saaf, agla code request live version lega`, 'error');
            }
            // PAIR5: 428 ka matlab sirf "WS band hua" hai — asal wajah WS close code
            // batata hai (1006 = TCP bina close frame ke mara: server ne pairing hello
            // ke foran baad connection girayi ya network path ne toda; 1000 = clean
            // close). Version is mein zimmedar NAHI — pairing socket ne LIVE version se
            // hello bheja tha aur maujooda sessions usi version par chal rahe hain — is
            // liye cache saaf karna sirf ehtiyat hai, ilaaj nahi. Asal ilaaj settle check
            // hai (ahmadPair): mara hua code user ko kabhi nahi milta.
            // WS close code raw ws listener likhta hai (global.__wsCloses) — yahan se padho.
            const _wsClose428 = (global.__wsCloses || []).filter(e => e.n === sanitizedNumber).slice(-1)[0];
            const _wsCode428 = _wsClose428 && _wsClose428.code !== undefined && _wsClose428.code !== null ? _wsClose428.code : '?';
            if (statusCode === 428) {
                waVersionCache = { at: 0, version: null, src: '' };
                ahmadLog(`Session ${sanitizedNumber}: 428 pairing ke doran (WS close ${_wsCode428}) — server/path ne pairing hello ke baad connection band kar di; WA version cache ehtiyatan saaf, agla code request live version lega`, 'error');
            }
            // PAIR3-C: lagatar pairing failures gino (tez-retry antispam guard);
            // 401 branch bhi recordPairFailure karta hai.
            if (statusCode === 401 || statusCode === 428 || statusCode === 405) recordPairFailure(sanitizedNumber);
            // PAIR2: band hone ki wajah record karo (code + message) — warna
            // ahmadPair ka retry loop mara hua socket par andha dhund koshish karta
            // rehta hai aur user ko sirf "Connection Closed" milta hai.
            // PAIR5: WS close code bhi saath likho (1006 = server/path ne TCP girayi).
            // WS entry na mile to sirf asal message likho ("WS ?" se warning kharab hoti hai).
            recordPairClose(sanitizedNumber, statusCode, _wsCode428 !== '?' ? `WS ${_wsCode428} — ${errorMessage || ''}`.trim() : (errorMessage || ''));
            // PAIR3-B6: 401/405 branches mara hua code + 20s cooldown saaf karte
            // hain — 428 jaisi bandish par bhi karo, warna retry 20s tak 429 khata
            // hai jabke code pehle hi mar chuka hota hai.
            if (global.__pairCodes) delete global.__pairCodes[sanitizedNumber];
            pairCodeCooldown.delete(sanitizedNumber);
            dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao
            // PAIR-STAGE-516 FIX (2026-12-11): adhoori pairing (registered-only
            // ya account-only, kabhi open nahi) par server 516/428 jaisi bandish
            // de to sirf socket girana kaafi nahi — adhoori creds disk + Mongo
            // mein reh jati thin, knownPaired bhi laga rehta tha, aur keeper /
            // reconnect timer unhen "paired" samajh kar dobara LOGIN (401) ya
            // bin bulaya fresh code bana sakta tha. 401 branch aur PAIR-KICK
            // 90s cap wala hi end-state rakho: Mongo row delete, dir rename
            // (quarantine, delete nahi), knownPaired saaf, failure record —
            // na reconnect, na login, na naya code. Agla /code fresh hoga.
            // (Pre-registration socket — na registered na account — is se
            // bahar hai: uski state retry ke liye rehne do, jaisa pehle tha.)
            const _ic = socket.authState && socket.authState.creds;
            if (_ic && ((_ic.registered && !_ic.account) || (_ic.account && !_ic.registered))) {
                piFail(sanitizedNumber, _ic, `adhoori pairing par server ne ${statusCode} se band kiya`);   // v25
                knownPaired.delete(sanitizedNumber);
                if (statusCode !== 428 && statusCode !== 405) recordPairFailure(sanitizedNumber);   // 428/405 upar gin chuke
                await deleteSessionFromMongoDB(sanitizedNumber).catch(() => {});
                const qInc = quarantineStaleSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, { force: true });
                ahmadLog(`⚠️ ${sanitizedNumber}: pairing adhoori thi (${_ic.registered ? 'registered-only, pair-success nahi aaya' : 'account-only, registered nahi'}) aur server ne ${statusCode} se socket band kar diya — login nahi bhej raha (401 aata)${qInc.quarantined ? `, adhoori auth state side par rakhi (${path.basename(qInc.dest)})` : ''}. Dobara fresh code lo.`, 'error');
            }
            return;
        }

        // PAIR7-R3: pairing-phase (account-only, kabhi open nahi hua) socket par
        // 515 aaye to ye pair-success ka restart ho sakta hai — creds ki save
        // (registered=true wali) abhi raste mein bhi ho sakti hai. ahmadPair ke
        // restore path ko 5 min tak in creds se resume karne do, warna har
        // kamyab pairing ka 515 restart quarantine ho kar fresh pairing mangta
        // (aur user ko dobara code dalna parta). 515 ke baghair mara hua
        // account-only state (428/440/403) ko marker NAHI milta — agla /code
        // use fresh pairing samjhega. Marker sirf resume ki ijazat hai, koi
        // session delete nahi hoti, koi reconnect force nahi hota.
        if (!registered && statusCode === DisconnectReason.restartRequired) {
            if (!global.__pairRestartPending) global.__pairRestartPending = {};
            global.__pairRestartPending[sanitizedNumber] = Date.now();
            if (Object.keys(global.__pairRestartPending).length > 500) {
                const cutoff = Date.now() - 10 * 60 * 1000;
                for (const k of Object.keys(global.__pairRestartPending)) if (global.__pairRestartPending[k] < cutoff) delete global.__pairRestartPending[k];
            }
        }

        dropSocket(sanitizedNumber, socket);   // PAIR6: sirf apni socket girao

        // 3) Same session opened somewhere else (old deployment still running) -> back off, then retry
        if (statusCode === DisconnectReason.connectionReplaced || statusCode === 440) {
            // 440 lagatar 3+ baar aaye to backoff badhao (90s -> 10 min) + zor se log karo
            let wait440 = 90000;
            if (statusCode === 440) {
                const c440 = (count440.get(sanitizedNumber) || 0) + 1;
                count440.set(sanitizedNumber, c440);
                if (c440 >= 3) {
                    count440.delete(sanitizedNumber);
                    wait440 = 600000;
                    ahmadLog(`⚠️ Session ${sanitizedNumber}: 440 (connection replaced) lagatar ${c440} baar — backoff 10 min tak badha diya (purani deployment / do jagah login check karo)`, 'error');
                }
            }
            blockedUntil.set(sanitizedNumber, Date.now() + wait440);
            return scheduleReconnect(sanitizedNumber, wait440, 'connection replaced');
        }

        // 4a) 405 client too old — purani WA version cache saaf karo aur agle reconnect par live version lo
        if (statusCode === 405) {
            waVersionCache = { at: 0, version: null, src: '' };
            ahmadLog(`Session ${sanitizedNumber}: 405 (client too old) — WA version cache saaf, agle reconnect par live version lunga`, 'error');
            blockedUntil.set(sanitizedNumber, Date.now() + 15000);
            return scheduleReconnect(sanitizedNumber, 15000, 'client too old (405)');
        }

        // 4) Banned / forbidden -> aksar temporary (rate-limit) hota hai; 1 ghanta stall deta tha (3-4 ghante tak band).
        // Ab 5 minute mein retry — session delete nahi hoti, sirf dobara connect ki koshish hoti hai.
        // PAIR5-403: kuch sessions par 403 HAMESHA aata hai (923184493006 — 18:15 se 18:25 tak
        // har 5 min 403). Hamesha 300s retry karte rehna sirf reconnect storm + rate-limit
        // banata hai. Lagatar 403s par backoff badhao (5m -> 15m -> 30m -> 1h) aur 8 lagatar
        // ke baad diag mein needsRepair lagao — session DELETE nahi hoti, sirf retry 1 ghante
        // par aa jata hai; 'open' par counter + flag saaf ho jate hain.
        if (statusCode === 403) {
            const c403 = (count403.get(sanitizedNumber) || 0) + 1;
            count403.set(sanitizedNumber, c403);
            const wait403 = pair403BackoffMs(c403);
            if (c403 >= PAIR403_REPAIR_AFTER) {
                if (!global.__needsRepair) global.__needsRepair = {};
                if (!global.__needsRepair[sanitizedNumber]) global.__needsRepair[sanitizedNumber] = { reason: '403', count: c403, since: new Date().toISOString() };
                else global.__needsRepair[sanitizedNumber].count = c403;
                ahmadLog(`Session ${sanitizedNumber}: 403 lagatar ${c403} baar — reconnect 1 ghante par rok diya (session delete NAHI hui). Dobara pair karna ho to user khud .pair/code se fresh pairing kare.`, 'error');
            } else if (c403 > 2) {
                ahmadLog(`Session ${sanitizedNumber}: 403 lagatar ${c403} baar — backoff ${Math.round(wait403 / 60000)} min tak badha diya`, 'warning');
            }
            blockedUntil.set(sanitizedNumber, Date.now() + wait403);
            return scheduleReconnect(sanitizedNumber, wait403, 'forbidden (403)');
        }

        // 4b) 411 multideviceMismatch / 500 badSession aksar PERMANENT hote hain — hamesha retry sirf
        // reconnect loop + rate-limit banata hai, user ko kabhi pata nahi chalta ke dobara pair karna
        // hai. 5 lagatar fails ke baad 1 ghanta ruko (session delete NAHI hoti — backup se re-pair
        // ka chance rehta hai); keeper 1 ghante baad dobara koshish karega.
        if (statusCode === 411 || statusCode === 500) {
            const c = (permFailCounts.get(sanitizedNumber) || 0) + 1;
            permFailCounts.set(sanitizedNumber, c);
            if (c >= 5) {
                permFailCounts.delete(sanitizedNumber);
                blockedUntil.set(sanitizedNumber, Date.now() + 3600000);
                ahmadLog(`Session ${sanitizedNumber}: ${statusCode} lagatar 5 baar — 1 ghante ke liye reconnect roka (dobara pairing ki zaroorat ho sakti hai). Session delete nahi hui.`, 'error');
                return;
            }
        } else {
            permFailCounts.delete(sanitizedNumber);
        }

        // 5) Everything else (timeouts, network, server restarts) is temporary -> keep trying forever
        const attempts = (restartCounts.get(sanitizedNumber) || 0) + 1;
        restartCounts.set(sanitizedNumber, attempts);
        // 515 FIX: pehle har 515 par sirf 1s wait tha — server baar-baar 515 de to 1s ka reconnect
        // storm banta tha. Ab 515 par bhi backoff (5s se 30s tak).
        const _jp = global.__justPaired && global.__justPaired.get(sanitizedNumber);
        const wait = (statusCode === DisconnectReason.restartRequired && _jp && Date.now() - _jp < 120000)
            ? 1500   // v22.3: pairing ke foran baad wala 515 — der karne se WhatsApp pairing cancel kar deta hai
            : statusCode === DisconnectReason.restartRequired
            ? Math.min(5000 * Math.pow(2, Math.min(attempts - 1, 3)), 30000) + Math.floor(Math.random() * 1000)
            : Math.min(3000 * Math.pow(2, Math.min(attempts - 1, 4)), 45000) + Math.floor(Math.random() * 2000)   // v13.5: max 45s (pehle 5 minute tak);
        scheduleReconnect(sanitizedNumber, wait, `attempt ${attempts}`);
      } catch (e) { ahmadLog(`connection.update handler error for ${sanitizedNumber}: ${e.message}`, 'error'); }
    });
}

async function ahmadPair(number, res = null) {
    let connectionLockKey;
    let lockHeldByMe = false;
    // RACE FIX (2026-12-02): lock sirf wahi call chhode jis ne use lagaya ho.
    // Pehle har call (reuse/lock-branch se wapas aane wali bhi) finally mein lock
    // clear kar deti thi — doosri concurrent request ke wapas aate hi teesri
    // request lock khula dekh kar usi number ka DOOSRA socket bana leti thi,
    // aur WhatsApp do pairing sockets mein se ek ko 401 se gira deta tha.
    const sanitizedNumber = number.replace(/[^0-9]/g, '');

    // PAIR7-R3: restore path mein "paired" ki sakht tareef — account-only creds
    // (pair-success mila, registered abhi false, kabhi 'open' nahi hua) paired
    // NAHI hain: unhen restore kar ke LOGIN bhejna har baar 401 deta hai.
    // Sirf do suraton mein resume karo: genuinely paired (registered===true ya
    // kabhi open hua), ya 515 restart ke foran baad (close handler ka marker,
    // 5 min TTL — lib/pairing-timeout.js isResumableCreds dekho). Marker ke
    // baghair mara hua account-only state neeche else-branch mein quarantine +
    // fresh pairing ki taraf jata hai (LOGIN kabhi nahi bheja jata). Genuinely
    // paired sessions ka reconnect path bilkul waisa hi rehta hai jaisa tha
    // (isResumableCreds un ke liye hamesha true hai). Marker har call par
    // taaza parha jata hai (close handler ahmadPair ke doran bhi laga sakta hai).
    const _resumable = (c) => isResumableCreds(c, lastOpenAt.has(sanitizedNumber), (global.__pairRestartPending && global.__pairRestartPending[sanitizedNumber]) || 0);

    try {
        const sessionPath = path.join(SESSION_ROOT, `session_${sanitizedNumber}`);

        // 2026-12-03: volume full (ENOSPC) hone par pairing / creds save fail hoti thi ("Pair error: ENOSPC") aur 401 par
        // quarantine rename bhi. Har connect / pairing se pehle kam az kam 25 MB khali karo; phir bhi 3 MB se kam ho to
        // saaf wajah batao (aur ENOSPC ki bajaye) — safai ke baad user dobara try kar sakta hai.
        {
            let _sp = DG.ensureSpace(diskOpts, 25);
            if (!_sp.ok && _sp.free !== null && _sp.free < 3) {
                ahmadLog(`${sanitizedNumber}: volume FULL (${_sp.free} MB khali) — safai ke baad bhi jagah nahi. Railway > Volume ka size barhao. ${DG.reportLine(DG.report(diskOpts))}`, 'error');
                if (res && !res.headersSent) return res.status(507).json({ error: 'storage_full', message: 'Server ki storage full hai — owner ko batao (Railway volume barhana hai). Thori der baad dobara try karo.' });
                return;
            }
        }

        // Same number ne dobara code manga aur pehla socket abhi zinda hai -> WAHI code wapas do.
        // (Pehle har click purana socket tod ke naya code banata tha, to user purana code dalta tha = "could not link device".)
        // PAIR FIX: WhatsApp pairing code sirf ~60 second mein expire hota hai — 100s purana
        // code wapas dena matlab user ko mara hua code dena.
        // RACE FIX (2026-12-02): 45s wali window mein 2 ghaltiyan thin —
        //  1) 46-60s par dobara request zinda code ko maar deti thi (neeche dropSocket +
        //     naya requestPairingCode): user jo purana code type kar raha hota tha wo
        //     invalid ho jata tha aur phone "number ya code galat" kehta tha; ghalat/
        //     purana code dalne par server live socket ko bhi 401 se gira deta hai.
        //     Is liye code ki poori ~60s zindagi mein dobara request par WAHI code do
        //     (55s tak — aakhri ~5s mein naya code hi behtar hai).
        //  2) cached code ke saath expiresInSec: 60 bheja jata tha jabke code 45s purana
        //     ho sakta tha — website ka countdown jhoot bolta tha (60s dikhata, asal
        //     mein ~15s bachte) aur user expired code dalta tha. Ab bacha hua waqt do.
        {
            // PAIR7-R1: cached code wapas dene se pehle socket ki ZINDAGI check karo —
            // sirf identity (pc.conn === sk) kaafi nahi. setupAutoRestart ka close
            // handler credsChain ka 8s intezar karta hai, phir __pairCodes delete karta
            // hai — is 8s window mein retry aaye to identity check pass ho jata hai
            // jabke socket mar chuki hoti hai aur code bhi mar chuka hota hai; user
            // dead code dalta hai to phone "number ya code galat" kehta hai. Socket
            // mari hui ho to entry saaf kar ke fresh pairing path par jao — dead code
            // kabhi wapas na do. (isCachedPairCodeLive: wahi socket + socket zinda +
            // 55s se kam purana.) Sirf retry-path ka fix hai, pehli koshish ka qatil nahi.
            let pc = global.__pairCodes && global.__pairCodes[sanitizedNumber];
            if (pc && !isCachedPairCodeLive(pc, activeSockets, sanitizedNumber)) {
                delete global.__pairCodes[sanitizedNumber];
                pc = null;
            }
            if (pc && isCachedPairCodeLive(pc, activeSockets, sanitizedNumber) && !isNumberAlreadyConnected(sanitizedNumber) && res && !res.headersSent) {
                const cachedResp = { code: pc.code, status: 'new_pairing', expiresInSec: Math.max(5, 60 - Math.floor((Date.now() - pc.at) / 1000)), mode: pc.mode || 'android' };
                const cachedWarn = takePairFailureWarning(sanitizedNumber);
                if (cachedWarn) cachedResp.warning = cachedWarn;
                pairCodeCooldown.set(sanitizedNumber, Date.now());   // PAIR2: cooldown sirf code dene par
                clearPairFailures(sanitizedNumber);   // PAIR3-C: code mil gaya — failure streak reset
                return res.send(cachedResp);
            }
        }
        if (isNumberAlreadyConnected(sanitizedNumber)) {
            const status = getConnectionStatus(sanitizedNumber);
            if (res && !res.headersSent) {
                return res.json({ status: 'already_connected', message: 'Number is already connected', connectionTime: status.connectionTime, uptime: `${status.uptime} sec` });
            }
            return;
        }

        connectionLockKey = `ahmad_lock_${sanitizedNumber}`;
        if (global[connectionLockKey]) {
            // RACE FIX (2026-12-02): doosri request usi waqt aaye jab pehli socket bana
            // rahi ho to pehle 'connection_in_progress' keh kar khaali haath bhej dete
            // the — user foran dobara click karta tha aur naya code purane ko maar deta
            // tha. Ab pehli request ka code banne ka thora intezar karo (max ~30s) aur
            // wahi code wapas do; code na bane to hi 'connection_in_progress' do.
            // (Sirf asli HTTP response par — keeper/connect-all ke mock res par nahi.)
            if (res && !res.headersSent && typeof res.send === 'function') {
                for (let i = 0; i < 60; i++) {
                    await delay(500);
                    // PAIR7-R1: waiter bhi mara hua code wapas na de — lock holder ki
                    // socket mar gayi ho to stale entry saaf kar ke intezar jari rakho
                    // (holder abhi fresh code de sakta hai); code na bane to loop lock
                    // clear par tootega aur 'connection_in_progress' milega.
                    let pc2 = global.__pairCodes && global.__pairCodes[sanitizedNumber];
                    if (pc2 && !isCachedPairCodeLive(pc2, activeSockets, sanitizedNumber)) {
                        delete global.__pairCodes[sanitizedNumber];
                        pc2 = null;
                    }
                    if (pc2 && isCachedPairCodeLive(pc2, activeSockets, sanitizedNumber) && !isNumberAlreadyConnected(sanitizedNumber)) {
                        const waitedResp = { code: pc2.code, status: 'new_pairing', expiresInSec: Math.max(5, 60 - Math.floor((Date.now() - pc2.at) / 1000)), mode: pc2.mode || 'android' };
                        const waitedWarn = takePairFailureWarning(sanitizedNumber);
                        if (waitedWarn) waitedResp.warning = waitedWarn;
                        pairCodeCooldown.set(sanitizedNumber, Date.now());   // PAIR2: cooldown sirf code dene par
                        clearPairFailures(sanitizedNumber);   // PAIR3-C: code mil gaya — failure streak reset
                        return res.send(waitedResp);
                    }
                    if (!global[connectionLockKey]) break;   // pehli koshish khatam, code nahi bana
                }
            }
            if (res && !res.headersSent) { const wipWarn = takePairFailureWarning(sanitizedNumber); const wipResp = { status: 'connection_in_progress' }; if (wipWarn) wipResp.warning = wipWarn; return res.json(wipResp); }
            return;
        }
        global[connectionLockKey] = true;
        lockHeldByMe = true;

        // PAIR3-B1: stale unconnected socket sirf LOCK ke andar girao. Pehle ye
        // lock se PEHLE hota tha — doosri concurrent /code request (website
        // double-click, .pair + website ek saath, Vercel proxy retry) pehli ki
        // abhi ban rahi pairing socket ko maar deti thi (code abhi issue nahi
        // hua tha): pehli ka requestPairingCode dead socket par fail hota tha
        // aur dono requests ko koi code nahi milta tha. Lock ke andar ye sirf
        // us waqt chalta hai jab koi doosri koshish nahi chal rahi.
        // PAIR4-H2: ZINDA (handshake mein) socket ko NA girao — uska LOGIN
        // server par pehle hi accept ho chuka ho sakta hai; doosra socket
        // kholna WhatsApp ko duplicate lagta hai aur pehli socket ko 401
        // "Stream Errored (conflict)" se maar deta hai. Sirf MARI hui (ws
        // band) ya 120s+ se atki socket girao, ya pairing socket (creds abhi
        // paired nahi — uski koi linked identity nahi, girana mehfooz hai).
        // Zinda PAIRED handshake par 'connection_in_progress' wapas do.
        {
            const _sk = activeSockets.get(sanitizedNumber);
            if (_sk && !isNumberAlreadyConnected(sanitizedNumber)) {
                const _wsDead = !_sk.ws || _sk.ws.isClosed === true || _sk.ws.readyState === 3;
                const _age = Date.now() - (socketCreationTime.get(sanitizedNumber) || 0);
                const _pairedSock = !!(_sk.authState && isPairedCreds(_sk.authState.creds));
                // PAIR4-D: gira kar nayi socket banane se pehle purani ws
                // ke band hone ka intezar karo — warna nayi LOGIN purani ke
                // saath overlap karke 401 conflict kha sakti hai. (_wsDead ho
                // to wait foran khatam hota hai; zinda-but-stuck / pairing
                // socket par hi asal wait lagta hai.)
                if (_wsDead || _age > 120000 || !_pairedSock) await dropSocketAndWait(sanitizedNumber);
                else {
                    if (res && !res.headersSent) return res.json({ status: 'connection_in_progress', message: 'Connection abhi ho raha hai — thora ruk kar dobara try karo.' });
                    return;
                }
            }
        }

        // v25: Android se pair hui lekin kabhi open na hone wali session par user ne dobara code manga — dead session hata do.
        // SIRF asli user request (website /code ya .pair) par — reconnect timer / keeper (mock res) par NAHI, warna bina maange naya code ban jata hai.
        if (res && res.req && PI.shouldAbandonFresh(sanitizedNumber) && !isNumberAlreadyConnected(sanitizedNumber) && !lastOpenAt.has(sanitizedNumber)) {
            await abandonFreshAndroid(sanitizedNumber);
        }

        let existingSession = await getSessionFromMongoDB(sanitizedNumber);
        // v8 FIX: pehli koshish adhoori reh jaye to MongoDB mein aadha (registered:false) session bach jata tha; har naye pairing par
        // wahi kharab session wapas aa kar "could not link device" deta tha. Sirf registered session hi mana jata hai.
        // PAIR7-R3: `isPairedCreds` (registered || account) yahan account-only
        // creds ko bhi "paired" maan leta tha — restore ho kar LOGIN bhejta aur
        // 401 khata tha. Ab sakht check (_resumable): account-only + kabhi open
        // nahi hua + 515 marker nahi = adhoora session, saaf kar ke fresh pairing.
        if (existingSession && !_resumable(existingSession)) {
            ahmadLog(`Adhoora (unregistered) session mila for ${sanitizedNumber} — saaf kar raha hu`, 'warning');
            await deleteSessionFromMongoDB(sanitizedNumber).catch(() => {});
            existingSession = null;
        }

        const localCredsPath = path.join(sessionPath, 'creds.json');
        // PAIR4-LOGOUT-MARK: genuine 401 logout par session dir
        // `session_<n>.loggedout-<ts>` rename hui hoti hai (delete nahi).
        // Unpair Delete v1 ke baad Mongo Session row logout par hi delete ho
        // jati hai; ye guard purane (fix se pehle ke) logout aur delete fail
        // hone ki surat mein bhi revoked creds ko LOGIN se rokta hai.
        // Inhe dobara LOGIN ke liye istemal karna har baar 401
        // deta (R0). Jab tak live session dir na ho aur `.loggedout-`
        // quarantine maujood ho, Mongo wali purani creds ko nazar-andaz karo
        // — fresh pairing hogi. (Live dir wapas aa jaye — rename kar ke —
        // to guard lagta hi nahi; dobara live hote hi 'open' par mark saaf
        // ho jata hai.)
        const loggedOutMarked = hasLoggedOutQuarantine(SESSION_ROOT, sanitizedNumber);
        if (loggedOutMarked) {
            // R0-FIX: mark ka matlab hai creds WhatsApp ne revoke kar di hain — chahe local
            // creds.json maujood ho ya na ho. Pehle guard sirf tab lagta tha jab local
            // creds.json NA ho; ek nakam fresh pairing attempt creds.json likh deta hai
            // (requestPairingCode: creds.me) aur us ke baad har /code revoked creds wapas
            // laata tha (backup file + Mongo row). Is liye teeno revoked sources ek saath
            // hatao — rename, delete nahi — phir fresh pairing hogi.
            ahmadLog(`Session ${sanitizedNumber}: pichli baar logout (401) hua tha — revoked creds istemal nahi kar raha, fresh pairing hogi`, 'warning');
            existingSession = null;
            await deleteSessionFromMongoDB(sanitizedNumber).catch(() => {});
            try {
                const _bak = path.join(SESSION_ROOT, `creds-backup-${sanitizedNumber}.json`);
                if (fs.existsSync(_bak)) fs.renameSync(_bak, path.join(SESSION_ROOT, `creds-backup-${sanitizedNumber}.revoked-${Date.now()}.json`));
            } catch (_) {}
            if (fs.existsSync(localCredsPath)) {
                const _q = quarantineRegisteredSession(sessionPath, sanitizedNumber, ahmadLog, 'loggedout');
                if (!_q.quarantined) { try { await fs.remove(sessionPath); } catch (_) {} }
            }
        }
        let localRegistered = false;
        // FIX 1: backup restore sirf tab hota tha jab creds.json maujood ho — creds.json
        // ghayab ho to .bak / bahar wala backup kabhi try nahi hota tha aur folder
        // delete ho jata tha (.bak bhi mit jata tha). Ab backup dono suraton mein try karo.
        const tryRestoreBackup = (srcPath, label) => {
            try {
                if (!fs.existsSync(srcPath)) return false;
                const bak = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
                if (!_resumable(bak)) return false;   // PAIR7-R3: account-only backup "paired" nahi — restore na karo, fresh pairing hogi
                fs.ensureDirSync(sessionPath);
                fs.copyFileSync(srcPath, localCredsPath);
                localRegistered = true;
                ahmadLog(`Session ${sanitizedNumber} backup (${label}) se wapas laaya gaya`, 'success');
                return true;
            } catch (_) { return false; }
        };
        if (fs.existsSync(localCredsPath)) {
            { const _rc = readCredsWithRetry(localCredsPath); if (_rc.parsed) localRegistered = _resumable(_rc.creds); }   // PAIR7-R3: account-only local creds "paired" nahi — PAIR10: ek partial read par foran corrupt na maano
            // SESSION FIX (raat ko session urne ka ilaaj): volume full hone par
            // creds.json aadhi/corrupt likhi ja sakti hai. Pehle wo corrupt file
            // hi "no session" samajh kar POORA session folder delete kar deta
            // tha — dobara pair karna padta tha. Ab pehle backup (creds.json.bak)
            // se wapas lao; backup bhi na ho to folder delete MAT karo.
            if (!localRegistered) {
                if (!tryRestoreBackup(localCredsPath + '.bak', 'creds.json.bak')) {
                    // 401 par bahar rakha backup bhi try karo — logout mark ho to kabhi nahi (wo creds revoked hain)
                    if (!loggedOutMarked) tryRestoreBackup(path.join(SESSION_ROOT, `creds-backup-${sanitizedNumber}.json`), 'bahar wala backup');
                }
            }
        } else if (loggedOutMarked) {
            // PAIR4: logout mark hai — .bak / bahar wala backup bhi REVOKED
            // creds hain; restore karna dobara LOGIN -> 401 deta. Fresh pairing.
            ahmadLog(`Session ${sanitizedNumber}: logout mark ki wajah se backup restore nahi kar raha — fresh pairing hogi`, 'warning');
        } else {
            // creds.json ghayab hai — pehle .bak, phir bahar wala backup try karo
            if (!tryRestoreBackup(localCredsPath + '.bak', 'creds.json.bak')) {
                tryRestoreBackup(path.join(SESSION_ROOT, `creds-backup-${sanitizedNumber}.json`), 'bahar wala backup');
            }
        }

        if (localRegistered || (existingSession && _resumable(existingSession))) knownPaired.add(sanitizedNumber);   // PAIR7-R3: account-only knownPaired mein nahi
        if (localRegistered) {
            ahmadLog(`Using local session for ${sanitizedNumber}`, 'info');
            if (!existingSession) {
                try { await saveSessionToMongoDB(sanitizedNumber, JSON.parse(fs.readFileSync(localCredsPath, 'utf8'))); } catch (_) {}
            }
        } else if (existingSession) {
            fs.ensureDirSync(sessionPath);
            fs.writeFileSync(localCredsPath, JSON.stringify(existingSession, null, 2));
            ahmadLog(`Restored session from MongoDB for ${sanitizedNumber}`, 'success');
        } else {
            ahmadLog(`No session for ${sanitizedNumber} — new pairing required`, 'info');
            // SESSION FIX: creds.json maujood hai lekin corrupt/backup bhi nahi —
            // folder delete karne se session hamesha ke liye khatam ho jata tha.
            // Sirf tab saaf karo jab creds file hai hi nahi (waqai naya pairing).
            if (!fs.existsSync(localCredsPath)) {
                // FIX 1: folder delete se pehle koi maujood .bak bahar copy kar lo
                // (warna .bak bhi mit jata hai) — paired ho to normal naam, warna .suspect.
                try {
                    const bakPath = localCredsPath + '.bak';
                    if (fs.existsSync(bakPath)) {
                        let pairedBak = false;
                        try { pairedBak = isPairedCreds(JSON.parse(fs.readFileSync(bakPath, 'utf8'))); } catch (_) {}
                        const dest = path.join(SESSION_ROOT, pairedBak ? `creds-backup-${sanitizedNumber}.json` : `creds-backup-${sanitizedNumber}.suspect.json`);
                        if (!fs.existsSync(dest)) fs.copyFileSync(bakPath, dest);
                    }
                    // PART E: partial-quarantine ki bachi hui creds
                    // (creds.json.<kind>-<ts>, rename fail par dir ke andar reh
                    // jati hain) bhi bahar copy kar lo — warna folder delete ke
                    // saath recoverable creds mit jati hain. Naam aisa jo
                    // auto-restore kabhi na parhe (sirf haath se recovery).
                    try {
                        for (const f of fs.readdirSync(sessionPath)) {
                            if (!/^creds\.json\.(loggedout|conflict|corrupt|stale|reset)-\d+$/.test(f)) continue;
                            const dest2 = path.join(SESSION_ROOT, `creds-backup-${sanitizedNumber}.${f.slice('creds.json.'.length)}.kept.json`);
                            if (!fs.existsSync(dest2)) fs.copyFileSync(path.join(sessionPath, f), dest2);
                        }
                    } catch (_) {}
                } catch (e) { ahmadLog(`Session ${sanitizedNumber}: .bak bahar copy nahi ho saka (${e.message}) — folder phir bhi delete ho raha hai`, 'warning'); }
                if (fs.existsSync(sessionPath)) await fs.remove(sessionPath);
            } else {
                // PAIR FIX (2s mein 401): creds.json maujood hai lekin paired nahi —
                // ya to corrupt hai (parse nahi hoti) ya adhoori pairing ki hai:
                // requestPairingCode() ne us mein creds.me + pairingCode save kar
                // diye the (registered:false). Dono suraton mein
                // useMultiFileAuthState() wahi purani creds load karta aur
                // creds.me maujood hone par Baileys registration ki bajaye LOGIN
                // node bhejta hai — WhatsApp kabhi-register-na-hui identity ka
                // login foran <failure reason=401> se gira deta hai, code banne
                // ke 2 second baad, user ke code dalne se pehle. Is liye nayi
                // pairing se pehle POORI purani auth state (creds + key files)
                // side par rakh do — DELETE nahi, sirf rename — taake socket
                // fresh creds (me nahi) se registration node bheje.
                const q = quarantineStaleSession(sessionPath, sanitizedNumber, ahmadLog);
                if (q.quarantined) {
                    ahmadLog(`Session ${sanitizedNumber}: purani ${q.kind === 'corrupt' ? 'corrupt' : 'adhoori'} auth state side par rakhi (${path.basename(q.dest)}) — fresh pairing hogi, kuch delete nahi hua`, 'warning');
                } else {
                    ahmadLog(`Session files ${sanitizedNumber} ke liye mehfooz rakhi hain (creds corrupt, backup nahi) — dobara pair karo, purani files se kuch recover ho sakta hai`, 'warning');
                }
            }
            // v12.2: naya pairing = purani saari customize settings (naam, pic, owner, prefix, mode ...) reset
            await UB.resetAll(sanitizedNumber).catch(() => {});
        }

        // BACKUP FIX ("backup nahi"): MongoDB se restore hui session ki
        // creds.json disk par likhi jati hai lekin .bak kabhi nahi banta tha
        // (.bak sirf creds.update handler mein banta hai, jo stable reconnect
        // par kabhi fire nahi hota) — agli baar creds corrupt hon to restore
        // ke liye kuch nahi hota. Paired creds milte hi .bak backfill karo.
        // Fresh pairing par creds paired nahi hoti, to ye no-op hai.
        ensureCredsBackup(sessionPath, sanitizedNumber, ahmadLog);

        // 2026-12-03: atomic writes (tmp + rename) — volume full par creds.json / keys aadhi nahi reh jati; ENOSPC par auto safai.
        const { state, saveCreds, flushPending: flushAuthPending } = await useSafeAuthState(sessionPath, { log: ahmadLog, onEnospc: async () => { onEnospc(); } });
        const logger = pino({ level: process.env.NODE_ENV === 'production' ? 'fatal' : 'debug' });

        const ahmadStore = createahmadStore();

        const waVersion = await getWaVersion(!isPairedCreds(state.creds));   // PAIR3-C: nayi pairing = fresh live version; reconnect = cache
        ahmadLog(`v18 connect: WA version ${waVersion.join('.')} (${waVersionCache.src || 'fallback'})`, 'info');
        // Dynamic-pair experiment (WA_DYNAMIC_PAIR=1, default OFF): identity
        // sirf socket-creation par chuni jati hai. Genuinely paired session
        // (everOpened ya registered+account) hamesha Android rahegi; sirf
        // unregistered/adhoori pairing Safari tuple se pair hogi, phir
        // pair-success ke baad agli socket full Android identity legi.
        // v25: har number ki apni identity. creds mein `ahmadIdentity` ho to wahi; purani sessions (field nahi) jaisi thi waisi (Android);
        // nayi pairing: pehle Android, us number par pehle fail ho chuka ho to WEB (compatible).
        const _genuinelyPaired = isGenuinelyPaired(state.creds, lastOpenAt.has(sanitizedNumber));
        const _pick = PI.pickMode(sanitizedNumber, state.creds, _genuinelyPaired, resolveIdentity());
        const _piMode = _pick.mode;
        // v26: dyn = registration Safari/Mac (MACOS UA), pair-success ke baad login Android; mac = wahi creds Safari/Mac login (Android login refuse hua tha);
        //      android = purana B3 path; web = Ubuntu (aakhri qadam).  WA_DYNAMIC_PAIR=0 par selectSocketIdentity ka purana gate-off path.
        const socketIdentity = _piMode === 'web'
            ? webFallbackIdentity()
            : _piMode === 'dyn' ? dynIdentity(_genuinelyPaired)
            : _piMode === 'mac' ? macIdentity()
            : selectSocketIdentity({ genuinelyPaired: _genuinelyPaired, env: Object.assign({}, process.env, { WA_DYNAMIC_PAIR: '0' }) });
        const _dynLogin = _piMode === 'dyn' && _genuinelyPaired;   // Android login socket (dyn registration ke baad) — refuse hua to 'mac' par switch
        if (_piMode === 'dyn') {
            ahmadLog(`Socket identity: DYN — ${_genuinelyPaired ? 'registration ho chuki, LOGIN Android identity se (view-once)' : 'REGISTRATION Safari/Mac identity se (sab accounts par link hoti hai), phir login Android se'}`, 'info');
        } else if (_piMode === 'mac') {
            ahmadLog(`Socket identity: MAC — Safari/Mac login (${_pick.reason === 'mac-switch' ? 'Android login WhatsApp ne is number par refuse kiya, wahi session ab Mac login se chal rahi hai' : 'session isi identity se bani hai'}); link pakka, view-once nahi milti`, 'info');
        } else if (_piMode === 'web') {
            ahmadLog(`Socket identity: WEB/compatible (${_pick.reason === 'fallback' ? 'pichli koshishen is number par fail hui thin' : 'session isi identity se pair hui hai'}) — Ubuntu identity, view-once nahi milti`, 'info');
        } else {
            ahmadLog(`Socket identity: ${resolveIdentity()} (Android B3, WA_IDENTITY env: android/ubuntu/macos)`, 'info');
        }
        // Dono experiments ek saath ON hon to unregistered socket par dynamic
        // (Safari REGISTRATION) jeetti hai; Android-Safari-display sirf
        // Android pairing hello par lagta hai, Safari tuple par no-op hai.
        if (false && socketIdentity.dynamic && isAndroidSafariDisplayEnabled()) {
            ahmadLog('⚠️ WA_DYNAMIC_PAIR aur WA_ANDROID_SAFARI_DISPLAY dono ON hain — unregistered pairing Safari registration se hogi (dynamic jeetega), Safari-display experiment is pairing par nahi lagega', 'warning');
        }
        // B3 (WA_ANDROID_SAFARI_CLASS=1) par bhi dynamic unregistered par
        // jeetti hai. B1+B3 ek saath hon to koi conflict nahi — B3
        // presentation B1 ki superset hai (display/id wahi, class/os extra).
        // Genuinely paired Android session par B3 ka login par koi asar
        // nahi (DeviceProps login mein jata hi nahi, UA Android rehta hai).
        if (false && socketIdentity.dynamic && isAndroidSafariClassEnabled()) {
            ahmadLog('⚠️ WA_DYNAMIC_PAIR aur WA_ANDROID_SAFARI_CLASS dono ON hain — unregistered pairing Safari registration se hogi (dynamic jeetega), Safari-class experiment is pairing par nahi lagega', 'warning');
        }

        const conn = makeWASocket({
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger),
            },
            printQRInTerminal: false,
            // PAIR_DEBUG=1 (env) = sirf NAYE pairing ke dauran WhatsApp ke saath hone wali baat-cheet (xml send/recv) logs mein dikhao
            logger: pino({ level: (process.env.PAIR_DEBUG === '1' && !isPairedCreds(state.creds)) ? 'trace' : 'silent' }),
            version: waVersion,
            connectTimeoutMs: isPairedCreds(state.creds) ? 25000 : 60000,   // Fast v3: paired handshake atke to 25s mein band + retry peeche (pehle 60s latka rehta tha); fresh pairing waisa hi 60s
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 20000,
            retryRequestDelayMs: 250,
            maxMsgRetryCount: 3,
            cachedGroupMetadata: async (jid) => { const hit = groupMetaCache.get(`${sanitizedNumber}|${jid}`); return hit ? hit.meta : undefined; },
            // 🛑 ANTI-SPAM: false — bot apne messages ko dobara process nahi karega
            emitOwnEvents: false,
            fireInitQueries: true,
            generateHighQualityLinkPreview: false,
            syncFullHistory: false,
            markOnlineOnConnect: false,
            browser: socketIdentity.browser,   // ANDROID default (view-once khulti hai) — WA_IDENTITY=ubuntu se wapas Ubuntu Chrome. WA_DYNAMIC_PAIR=1 par sirf unregistered socket Safari tuple leti hai; genuinely paired hamesha Android. NOTE: identity badalne par har number ko EK BAAR dobara pair karna hoga — purani Ubuntu session nayi identity par nahi chalegi (WhatsApp session gira deta hai; v18.1/v22.2 ka tajarba).
            getMessage: async (key) => {
                const msg = await ahmadStore.loadMessage(key.remoteJid, key.id);
                // unknown message -> undefined (a fake placeholder text here was re-sent to chats on every retry = spam)
                return msg && msg.message ? msg.message : undefined;
            }
        });

        conn.__piLogin = _dynLogin;   // v26

        // PAIR9 (ASAL FIX — 428 / WS 1006 pairing par): Baileys ka requestPairingCode PEHLE creds.me set karta hai.
        // Handshake (validateConnection) server-hello ke baad `if (!creds.me) registration else login` chunta hai.
        // Bot sirf "ws open" ka intezar karke foran code maang leta tha -> hello wapas aane se pehle creds.me set ->
        // Baileys LOGIN node bhejta tha ek kabhi-register-na-hui identity ka -> WhatsApp ne connection usi second
        // gira diya (428, WS 1006). Sahi tareeqa: pehle `qr` event (= registration handshake mukammal, server ne
        // pair-device bhej diya) ka intezar, phir code maango. Listener yahin, makeWASocket ke foran baad lagta hai
        // taake `qr` miss na ho.
        if (!isPairedCreds(state.creds)) {
            conn.__pairReady = new Promise((resolve) => {
                const onUp = (u) => {
                    if (u && u.qr) { try { conn.ev.off('connection.update', onUp); } catch (_) {} resolve({ ready: true }); }
                    else if (u && u.connection === 'close') { try { conn.ev.off('connection.update', onUp); } catch (_) {} resolve({ ready: false, why: 'socket handshake ke dauran band ho gaya' }); }
                };
                conn.ev.on('connection.update', onUp);
            });
        }

        // v12.1: creds ek-ek karke (queue) save hoti hain; MongoDB mein sirf PAIRED creds jati hain (adhoori kabhi nahi);
        // pehli paired save foran, baad ki updates 4s debounce (har chhoti update par DB write nahi).
        const credsFile = path.join(sessionPath, 'creds.json');
        conn.ev.on('creds.update', () => {
            const run = async () => {
                // PAIR2 FIX: dropSocket sirf listeners hatata hai, pehle se queue
                // (credsChain) mein pada run phir bhi chalta hai. Agar is beech
                // isi number ka NAYA socket ban gaya ho to purani socket ka run
                // uski creds.json par apni purani creds NA likhe — warna fresh
                // pairing ki file dobara stale ho jati hai. (Koi socket active
                // na ho to likhne do — agla ahmadPair use quarantine kar lega.)
                const live = activeSockets.get(sanitizedNumber);
                if (live && live !== conn) return;
                // Unpair Delete v1: confirmed logout ke baad queue mein pada
                // purana creds run na disk par session dir dobara banaye
                // (quarantine ke baad saveCreds ENOENT par folder bana deta
                // tha) na Mongo mein revoked creds wapas likhe.
                if (logoutConfirmed.has(sanitizedNumber)) return;
                let diskOk = true;
                try { await saveCreds(); } catch (e) {
                    diskOk = false;
                    // Volume full ho to save fail hoti hai — yehi raat ko session
                    // urne ki sab se bari wajah hai, is liye zor se log karo.
                    ahmadLog(`saveCreds ${sanitizedNumber}: ${e.message}${/ENOSPC|no space/i.test(e.message) ? ' — ⚠️ VOLUME FULL! Session save nahi ho rahi, restart par session ja sakta hai.' : ''}`, 'warning');
                }
                // FIX 28: disk save fail ho to us run me Mongo sync skip karo (stale creds na jayein)
                if (!diskOk) return;
                try {
                    const creds = JSON.parse(await fs.readFile(credsFile, 'utf8'));
                    // PAIR2 FIX: .bak sirf PAIRED creds ka bane. Pehle copy
                    // paired-gate se PEHLE hoti thi — har pairing attempt
                    // (requestPairingCode: me set, registered false) achha paired
                    // .bak mit kar apni adhoori creds likh deta tha, is liye
                    // tryRestoreBackup(.bak) kabhi kaam nahi karta tha.
                    if (!isPairedCreds(creds)) return;
                    // SESSION FIX: har kamyab save ke baad creds.json ka backup
                    // rakho — Baileys seedha writeFile karta hai (atomic nahi),
                    // disk full / crash par file aadhi reh sakti hai. Agli boot
                    // par corrupt file mile to backup se session wapas aata hai.
                    // FIX 4: atomic backup (.tmp likh kar rename) + fail par warning
                    try { await fs.copyFile(credsFile, credsFile + '.bak.tmp'); await fs.rename(credsFile + '.bak.tmp', credsFile + '.bak'); } catch (e) { ahmadLog(`creds backup ${sanitizedNumber} failed: ${e.message}`, 'warning'); }
                    credsLatest.set(sanitizedNumber, creds);
                    if (!knownPaired.has(sanitizedNumber)) {
                        knownPaired.add(sanitizedNumber);
                        // FIX 27: pehli paired Mongo flush par 5s race timeout (chain 30-60s stall na ho)
                        await Promise.race([flushCredsToDb(sanitizedNumber), delay(5000)]);
                        ahmadLog(`🎉 NEW user ${sanitizedNumber} registered!`, 'success');
                        try { PI.notePaired(sanitizedNumber); } catch (_) {}   // v25: pair ke baad 'open' tak "fresh" — 516/401 par Android nakami pehchanne ke liye
                        // R0-MARK FIX (2026-12-11): fresh pairing kamyab hote hi purana logout mark
                        // SA AF KARO — 'open' ka intezar mat karo. Mark ka kaam sirf itna tha ke
                        // revoked creds se dobara LOGIN na ho; nayi paired creds disk par
                        // mehfooz hain (.bak bhi likha ja chuka hai), is liye mark ab bekaar hai.
                        // Agar mark rehne diya jaye to 516 restart / 401 verify ke baad aane wala
                        // ahmadPair (reconnect timer ya keeper) usi mark ko dekh kar TAZA paired
                        // creds bhi purge kar deta hai aur naya code bana deta hai ("bin bulaya
                        // code") — pehli registration mar jati hai aur number kabhi 'open' tak
                        // nahi pahunchta (923401571917: 00:19:33 register -> 00:19:45 401 ->
                        // ~00:20:15 doosra code). Baad mein 401 aaye to quarantine naya mark
                        // bana dega — logout-marking logic untouched.
                        try { clearLoggedOutQuarantine(SESSION_ROOT, sanitizedNumber, ahmadLog); } catch (_) {}
                        // v22.3 PAIR-KICK: pair-success ke baad WhatsApp ko 515 (restart) bhejna hota hai, phir bot
                        // naye login se 'open' hota hai. Kabhi 515 aata hi nahi — socket ~2 min latka rehta hai
                        // (isNumberAlreadyConnected usay "connected" samajhta hai, watchdog chhedta nahi), aur jab
                        // TCP marta hai tab tak WhatsApp pairing cancel kar chuka hota = login par 401, user ko
                        // dobara pair karna parta. Ab: 6s mein open/close na ho to khud wahi restart karo.
                        // PAIR-STAGE FIX (2026-12-11, 923401571917): ye timer pehli paired save par lagta hai,
                        // aur pairing-code flow mein pehli paired save companion_finish par hoti hai
                        // (registered=true) — pair-success (account + device wala me.id) us ke BAAD aata hai.
                        // Server pair-success mein 6s se zyada lagaye to purana kick usi socket ko maar deta
                        // tha jis par pair-success aana tha; phir login device-less creds se ja kar 401 khata
                        // tha aur verify loop usi adhoori creds ko 3 baar retry kar ke quarantine kar deta tha.
                        // Ab: account (pair-success) aane tak kick nahi — har 5s dobara check, kul 90s tak.
                        // Account aa jaye magar 515/open 6s mein na aaye to purana restart. 90s mein
                        // pair-success hi na aaye to pairing server par adhoori hai: login bhejna 401 dega,
                        // is liye socket gira kar adhoori state side par rakho (rename, delete nahi) taake
                        // agla /code fresh pairing kare — keeper bhi dobara nahi uthayega (dir rename +
                        // Mongo row delete = knownNumbers se bahar, bin bulaya code nahi banega).
                        try {
                            const pairedAt = Date.now();
                            if (!global.__justPaired) global.__justPaired = new Map();
                            global.__justPaired.set(sanitizedNumber, pairedAt);
                            let accountAt = (conn.authState && conn.authState.creds && conn.authState.creds.account) ? pairedAt : 0;
                            const kickCheck = async () => {
                                try {
                                    if (activeSockets.get(sanitizedNumber) !== conn) return;          // 515 aa chuka / naya socket
                                    if ((lastOpenAt.get(sanitizedNumber) || 0) >= pairedAt) return;   // open ho chuka
                                    if (reconnectTimers.has(sanitizedNumber)) return;
                                    const _kc = conn.authState && conn.authState.creds;
                                    if (!(_kc && _kc.account)) {
                                        if (Date.now() - pairedAt < PAIR_SUCCESS_WAIT_MS) { setTimeout(kickCheck, 5000); return; }   // pair-success ka intezar (v25: 90s -> 60s, phone khud ~60s mein "couldn't link" kehta hai)
                                        ahmadLog(`⚠️ ${sanitizedNumber}: pair-success ${Math.round(PAIR_SUCCESS_WAIT_MS / 1000)}s mein nahi aaya — pairing server par adhoori reh gayi, login nahi bhej raha (401 aata). Dobara fresh code lo.`, 'error');
                                        try { const pend = credsChain.get(sanitizedNumber); if (pend) await Promise.race([pend, delay(5000)]); } catch (_) {}
                                        knownPaired.delete(sanitizedNumber);
                                        if (global.__pairCodes) delete global.__pairCodes[sanitizedNumber];
                                        pairCodeCooldown.delete(sanitizedNumber);
                                        recordPairFailure(sanitizedNumber);
                                        piFail(sanitizedNumber, _kc, 'pair-success nahi aaya (server ne Android registration pe pairing poori nahi ki)');   // v25: next code web mode mein
                                        dropSocket(sanitizedNumber, conn);
                                        await deleteSessionFromMongoDB(sanitizedNumber).catch(() => {});
                                        const qCap = quarantineStaleSession(path.join(SESSION_ROOT, `session_${sanitizedNumber}`), sanitizedNumber, ahmadLog, { force: true });
                                        if (qCap.quarantined) ahmadLog(`Session ${sanitizedNumber}: adhoori pairing auth state side par rakhi (${path.basename(qCap.dest)}) — agla code fresh pairing se aayega`, 'warning');
                                        return;
                                    }
                                    if (!accountAt) { accountAt = Date.now(); setTimeout(kickCheck, 6000); return; }   // pair-success abhi aaya — 515 ko 6s do
                                    ahmadLog(`🔁 ${sanitizedNumber}: pair-success ke baad WhatsApp ka restart (515) nahi aaya — khud dobara login kar raha hu`, 'warning');
                                    try { const pend = credsChain.get(sanitizedNumber); if (pend) await Promise.race([pend, delay(5000)]); } catch (_) {}
                                    if (typeof flushAuthPending === 'function') { try { await flushAuthPending(); } catch (_) {} }
                                    if (!global.__pairRestartPending) global.__pairRestartPending = {};
                                    global.__pairRestartPending[sanitizedNumber] = Date.now();
                                    dropSocket(sanitizedNumber, conn);
                                    scheduleReconnect(sanitizedNumber, 1500, 'post-pair restart (515 nahi aaya)');
                                } catch (e) { ahmadLog(`post-pair restart ${sanitizedNumber}: ${e.message}`, 'warning'); }
                            };
                            setTimeout(kickCheck, 6000);
                        } catch (_) {}
                    } else if (!credsTimers.has(sanitizedNumber)) {
                        credsTimers.set(sanitizedNumber, setTimeout(() => { credsTimers.delete(sanitizedNumber); flushCredsToDb(sanitizedNumber); }, 4000));
                    }
                    // PAIR-STAGE-516 diagnostic: pair-success (account) aane ka
                    // saaf saboot log mein rakho — is ke baghair 516/401 wale
                    // logs se pata hi nahi chalta tha ke pairing mukammal hui
                    // thi ya adhoori (923401571917, 2026-12-11 12:21 attempt).
                    // Sirf taaza pairing (justPaired 2 min ke andar) par, ek
                    // baar per socket — purani session ke reconnect par nahi.
                    if (creds.account && !conn.__pairSuccessLogged && global.__justPaired && Date.now() - (global.__justPaired.get(sanitizedNumber) || 0) < 120000) {
                        conn.__pairSuccessLogged = true;
                        ahmadLog(`✅ ${sanitizedNumber}: pair-success mil gaya (account aa gaya) — ab 515 restart / open ka intezar hai`, 'success');
                    }
                } catch (e) { ahmadLog(`creds sync ${sanitizedNumber}: ${e.message}`, 'warning'); }
            };
            credsChain.set(sanitizedNumber, (credsChain.get(sanitizedNumber) || Promise.resolve()).then(run, run));
        });

        socketCreationTime.set(sanitizedNumber, Date.now());
        activeSockets.set(sanitizedNumber, conn);
        ahmadStore.bind(conn.ev);
        conn.ahmadStore = ahmadStore;   // vv / antidelete / statussave isi se asli message dhoondte hain
        try { require('./lib/extras-hooks').attach(conn, ahmadStore); } catch (e) { ahmadLog(`extras hooks failed: ${e.message}`, 'warning'); }

        setupCallHandlers(conn, number);
        setupAutoRestart(conn, number);
        // v13.5: zombie (half-dead) socket pakadna — bot ruk jaye to 1-2 minute mein khud reconnect (pehle 10-15 minute lagte the)
        try { const SH = require('./lib/selfheal'); SH.attach(conn, sanitizedNumber, { log: ahmadLog, reconnect: (n, why) => { if (activeSockets.get(n) !== conn) return; dropSocket(n); scheduleReconnect(n, 1500, why); } }); selfhealAttachFailed.delete(sanitizedNumber); SH.startMonitors(ahmadLog); } catch (e) { selfhealAttachFailed.add(sanitizedNumber); ahmadLog(`selfheal attach failed: ${e.message} — socket bina ping ke chalega, keeper nazar rakhega`, 'warning'); }
        conn.__flushAuthPending = flushAuthPending;   // v23: shutdown par RAM mein ruki keys disk par likhne ke liye
        // v23: Bad MAC / decrypt-fail self-heal — "bot login hai magar commands kaam nahi karte" ka ilaaj (lib/decrypt-heal.js)
        try {
            require('./lib/decrypt-heal').attach(conn, sanitizedNumber, {
                log: ahmadLog, sessionDir: sessionPath,
                reconnect: (n, why) => { if (activeSockets.get(n) !== conn) return; dropSocket(n); scheduleReconnect(n, 1500, why); },
            });
        } catch (e) { ahmadLog(`decrypt-heal attach failed: ${e.message}`, 'warning'); }
        // v24: "bot online hai magar commands kaam nahi karte (6-7 ghante baad)" — message-processing stall pakadna + har ~5h taaza socket (lib/inbound-watchdog.js)
        try {
            require('./lib/inbound-watchdog').attach(conn, sanitizedNumber, {
                log: ahmadLog,
                reconnect: (n, why) => { if (activeSockets.get(n) !== conn) return; dropSocket(n); scheduleReconnect(n, 1500, why); },
                onStorm: () => { global.__selfRestart = true; gracefulShutdown('inbound-stall-storm'); },
            });
        } catch (e) { ahmadLog(`inbound-watchdog attach failed: ${e.message}`, 'warning'); }
        // PAIR4-B/P4 (diagnostic, koi behavior change nahi): raw WS close code/reason
        // record karo — 428 ka matlab sirf "WS band hua" hai; code batata hai kis ne
        // band kiya: 1000 = server ne clean close frame bheja (WhatsApp ka faisla),
        // 1006 = TCP bina close frame ke mara (network path / Railway egress).
        // dropSocket/killall se band ho to ye listener PHIR BHI chalta hai (ws
        // listeners ev se alag hain) — lekin us surat mein setupAutoRestart ka close
        // handler NAHI chalta (ev listeners hat jate hain). Is liye dono logs ka
        // milan batata hai ke close kis taraf se aaya: WS-close log + ev-close log
        // dono hon = server/path ne band kiya; sirf WS-close log ho = apna code.
        try {
            const _ws = conn.ws;
            if (_ws && typeof _ws.on === 'function') {
                _ws.on('close', (code, reason) => {
                    try {
                        if (!global.__wsCloses) global.__wsCloses = [];
                        global.__wsCloses.push({ t: new Date().toISOString(), n: sanitizedNumber, code: code === undefined ? null : code, reason: String((reason && reason.toString) ? reason.toString() : (reason || '')).slice(0, 80) });
                        if (global.__wsCloses.length > 40) global.__wsCloses.shift();
                        ahmadLog(`WS close for ${sanitizedNumber}: code ${code === undefined ? '?' : code}${reason ? ` (${String((reason && reason.toString) ? reason.toString() : reason).slice(0, 60)})` : ''}`, 'warning');
                    } catch (_) {}
                });
            }
        } catch (_) {}

        conn.decodeJid = jid => {
            if (!jid) return jid;
            if (/:\d+@/gi.test(jid)) {
                const decode = jidDecode(jid) || {};
                return (decode.user && decode.server && decode.user + '@' + decode.server) || jid;
            }
            return jid;
        };

        conn.downloadAndSaveMediaMessage = async (message, filename, attachExtension = true) => {
            let quoted = message.msg ? message.msg : message;
            const mime = (message.msg || message).mimetype || '';
            const messageType = message.mtype ? message.mtype.replace(/Message/gi, '') : mime.split('/')[0];
            // Panel Media Fix v1: node adhoora (url/directPath gayab) ho aur id
            // maloom ho to asal message store/sent-registry se fields bhar do
            try {
                const QM = require('./lib/quoted-media');
                const mid = message.id || message.stanzaId || (message.key && message.key.id);
                if (!QM.nodeUsable(quoted) && mid) {
                    const orig = await QM.findOriginalMessage(conn, [message.chat, message.key && message.key.remoteJid], mid);
                    const of = orig && QM.mediaNodeOf(orig.message);
                    if (of) quoted = QM.mergeNode(quoted, of.node);
                }
            } catch (_) {}
            const stream = await downloadContentFromMessage(quoted, messageType);
            // FIX 31: size cap 100 MB + ek hi Buffer.concat (pehle har chunk par O(n^2) concat hota tha)
            const chunks = [];
            let totalBytes = 0;
            for await (const chunk of stream) {
                totalBytes += chunk.length;
                if (totalBytes > 100 * 1024 * 1024) throw new Error('media too large (>100 MB)');
                chunks.push(chunk);
            }
            const buffer = Buffer.concat(chunks);

            let ext = 'bin';
            try {
                let ft = FileType;
                if (typeof ft?.fromBuffer === 'function') {
                    const type = await ft.fromBuffer(buffer);
                    if (type?.ext) ext = type.ext;
                } else if (typeof ft?.fileTypeFromBuffer === 'function') {
                    const type = await ft.fileTypeFromBuffer(buffer);
                    if (type?.ext) ext = type.ext;
                } else if (typeof ft === 'function') {
                    const type = await ft(buffer);
                    if (type?.ext) ext = type.ext;
                } else {
                    throw new Error('No file-type function');
                }
            } catch (_) {
                if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg';
                else if (mime.includes('png')) ext = 'png';
                else if (mime.includes('webp')) ext = 'webp';
                else if (mime.includes('gif')) ext = 'gif';
                else if (mime.includes('mp4')) ext = 'mp4';
                else if (mime.includes('mp3') || mime.includes('mpeg')) ext = 'mp3';
                else if (mime.includes('ogg')) ext = 'ogg';
                else if (mime.includes('pdf')) ext = 'pdf';
                else ext = 'bin';
            }

            const trueFileName = attachExtension ? `${filename}.${ext}` : filename;
            await fs.writeFileSync(trueFileName, buffer);
            return trueFileName;
        };

        // 🆕 Captured HERE, once, before pairing is even requested — this is the only
        // reliable signal that this is a brand-new login. `existingSession` (looked up
        // a few lines above) can already be true even on a fresh number: an earlier
        // pairing attempt that later timed out still fires `creds.update` once and
        // saves partial credentials, which made the greeting below never fire again.
        const isFreshLogin = !isPairedCreds(conn.authState.creds);
        // FIX: after the pairing code is entered WhatsApp forces a restart (515), so the
        // socket that finally reaches 'open' is a NEW one with creds.registered = true.
        // Remember the fresh login across that restart, otherwise the greeting never fires.
        if (!global.__pendingGreet) global.__pendingGreet = new Set();
        if (isFreshLogin) global.__pendingGreet.add(sanitizedNumber);

        if (!isPairedCreds(conn.authState.creds)) {
            ahmadLog(`🔐 Starting NEW pairing for ${sanitizedNumber}`, 'info');
            try {
                // PAIR2: purana loop (khamosh ws poll 10s + 5 attempts, har attempt
                // BINA timeout — Baileys sendRawMessage 60s tak atak sakta hai = ~5 min
                // ki poori khamoshi, jabke website 45s, Vercel proxy 40s aur .pair
                // 45s mein haar chuke hote hain). Ab: poori koshish ki deadline
                // (default 40s), har attempt ka timeout, aur mara hua socket dekh kar
                // foran haar — fail par saaf Urdu error, kabhi hang nahi.
                // Android-Safari-display experiment diagnostic: pairing hello
                // mein asal mein kya display/id ja raha hai, log mein saaf dikhe.
                const safariClass = _piMode !== 'android' ? null : androidSafariClassPresentation();   // v25: web mode mein Android experiments lagte hi nahi
                const safariDisplay = _piMode !== 'android' ? null : androidSafariDisplayPresentation();
                if (safariClass) {
                    if (socketIdentity.identity === 'safari-pair') {
                        ahmadLog('Android-Safari-class: dynamic Safari registration chal rahi hai — class experiment is pairing par nahi lagega (display Safari (Mac OS), id 6, registration Safari class, UA MACOS)', 'info');
                    } else {
                        ahmadLog(`Android-Safari-class experiment B3: Android tuple/UA (webInfo nahi), DeviceProps platformType ${safariClass.devicePropsPlatformType}, os '${safariClass.devicePropsOs}', pairing display '${safariClass.display}', companion platform id '${safariClass.platformId}'`, 'info');
                    }
                } else if (safariDisplay) {
                    if (socketIdentity.identity === 'safari-pair') {
                        ahmadLog('Android-Safari-display: dynamic Safari registration chal rahi hai — display experiment is pairing par nahi lagega (display Safari (Mac OS), id 6, registration Safari class)', 'info');
                    } else {
                        ahmadLog(`Android-Safari-display experiment: Android registration, pairing display '${safariDisplay.display}', companion platform id '${safariDisplay.platformId}'`, 'info');
                    }
                }
                const got = await requestPairingCodeWithDeadline(conn, sanitizedNumber, {
                    log: ahmadLog, activeSockets, customCode: buildCustomPairCode,
                });
                // PAIR5-SETTLE: code milna != server ne pairing mani. Baileys
                // requestPairingCode sirf hello IQ bhej kar code wapas karta hai — server
                // usi second TCP gira de (428, WS 1006 — 923452897557, 18:09:39: code mila
                // aur usi second 428) to user ko mara hua code milta hai aur phone "number
                // ya code galat" kehta hai. Is liye code dene se PEHLE socket ke zinda
                // rehne ka thora intezar karo (default 4s); mar jaye to mara hua code
                // kabhi cache/send mat karo — saaf error do, taake website dobara fresh
                // koshish kare (wo 500 par direct retry karti hai). Normal pairing par
                // sirf ~4s ki der hoti hai; fail par user ko dead code nahi milta.
                const settled = await waitPairSocketSettled(conn, activeSockets, sanitizedNumber, PAIR_SETTLE_MS);
                if (!settled.alive) {
                    throw new Error(`Pairing socket code milne ke ${Math.round(settled.afterMs / 1000)}s baad band ho gaya (${settled.why}) — WhatsApp ne pairing connection foran band kar di. Mara hua code nahi de raha — thori der baad dobara code lo.`);
                }
                let code = got.code;
                ahmadLog(`Pairing code ${got.attempts} attempt(s) mein mila (${got.ms}ms)`, 'info');
                if (/^[A-Z0-9]{8}$/i.test(code)) code = code.slice(0, 4) + '-' + code.slice(4); // AHMAD SHAHZAD-TECH format
                ahmadLog(`Pairing Code: ${code}`, 'success');
                if (!global.__pairCodes) global.__pairCodes = {};
                global.__pairCodes[sanitizedNumber] = { code, at: Date.now(), conn, mode: _piMode };
                pairCodeCooldown.set(sanitizedNumber, Date.now());   // PAIR2: cooldown sirf code dene par
                clearPairFailures(sanitizedNumber);   // PAIR3-C: code mil gaya — failure streak reset
                if (res && !res.headersSent) {
                    // PAIR FIX: website/.pair ko batao code ~60s mein expire hoga (pehle
                    // website "kuch minute" kehti thi aur user aaram se code dalta tha).
                    // PAIR-401: pichli koshish 401 se mari ho to warning bhi saath bhejo
                    // (pichla code kyun mara, naya code kaise dalna hai).
                    const freshResp = { code, status: 'new_pairing', expiresInSec: 60, mode: _piMode };   // v25: 'android' (view-once) ya 'web' (compatible)
                    const freshWarn = takePairFailureWarning(sanitizedNumber);
                    if (freshWarn) freshResp.warning = freshWarn;
                    res.send(freshResp);
                }
            } catch (error) {
                ahmadLog(`Failed to request pairing code: ${error.message}`, 'error');
                dropSocket(sanitizedNumber);   // FIX 9: pairing fail par socket leak na ho
                if (res && !res.headersSent) {
                    res.status(500).send({ error: 'Failed to get pairing code', message: String((error && error.message) || error || 'Unknown error') });
                }
                throw error;
            }
        } else {
            if (res && !res.headersSent) {
                res.json({ status: 'reconnecting', message: 'Reconnecting with existing session' });
            }
        }

        applySendThrottle(conn);


        // Welcome / goodbye (DP card + shayari) — settings live in lib/welcome.js
        conn.ev.on('groups.update', (updates) => {
            for (const u of updates || []) if (u && u.id) invalidateGroupMeta(sanitizedNumber, u.id);
        });
        conn.ev.on('group-participants.update', async (update) => {
            invalidateGroupMeta(sanitizedNumber, update.id);
            try { await handleGroupParticipants(conn, update); }
            catch (e) { ahmadLog(`Welcome error: ${e.message}`, 'error'); }
        });

        conn.ev.on('messages.update', async (updates) => {
            try { await handleAntidelete(conn, updates, ahmadStore); } catch (e) { ahmadLog(`antidelete: ${e.message}`, 'warning'); }
        });

        // ═══════════════════════════════════════════
        //  🛑 CONNECTION UPDATE — greeting sirf ek baar
        // ═══════════════════════════════════════════
        conn.ev.on('connection.update', async (update) => {
          try {
            const { connection, lastDisconnect } = update;
            if (connection === 'open') {
                try { await ahmadmd(conn); } catch (e) { ahmadLog(`ahmadmd init failed for ${sanitizedNumber}: ${e.message}`, 'warning'); }
                ahmadLog(`Connected: ${sanitizedNumber}`, 'success');
                // Panel Media Fix v1: panel registry — naam/number hamesha panel mein
                try { require('./lib/panel-users').record(sanitizedNumber, conn); } catch (_) {}
                try { await UB.load(conn); } catch (_) {}

                autoFollowConfiguredChannels(conn, sanitizedNumber).catch(error => {
                    ahmadLog(`Auto-follow task failed: ${error.message}`, 'warning');
                });
                // Panel ke groups: naya number connect ho to thodi der baad (greeting ke baad) join kare
                setTimeout(() => autoJoinPanelGroups(conn, sanitizedNumber).catch(e => ahmadLog(`Auto-join groups failed: ${e.message}`, 'warning')), 12000);
                setTimeout(() => deliverPendingNotifications(conn, sanitizedNumber), 20000);   // v16: owner notifications jo offline hone par miss hue

                const userJid = jidNormalizedUser(conn.user.id);
                try { await addNumberToMongoDB(sanitizedNumber); } catch (e) { ahmadLog(`addNumber failed: ${e.message}`, 'warning'); }

                // 🛑 Greeting sirf ek baar per boot session per number
                if (global.__pendingGreet && global.__pendingGreet.has(sanitizedNumber) && !global.__greetedNumbers.has(sanitizedNumber)) {
                    global.__pendingGreet.delete(sanitizedNumber);
                    global.__greetedNumbers.add(sanitizedNumber);
                    await delay(2500); // let the fresh session settle before sending
                    // Greeting user ki .botlanguage setting mein (default Urdu)
                    const greetLang = require('./lib/language').getLang(sanitizedNumber);
                    const greetText = `\n╭────────────────◇\n│✦ *${config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'} ${require('./lib/language').t('greet_connected', greetLang)}* 🔥\n│✦ ${require('./lib/language').t('greet_type_menu', greetLang, { p: prefix })}\n│✦ Prefix 『 ${prefix} 』  Mode 〔${mode}〕\n╰────────────────○\n${config.BOT_FOOTER || `©𝐏𝐨𝐰𝐞𝐫𝐝 𝐁𝐲 ${config.BOT_NAME || '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃'}`}`;
                    let greeted = false;   // A-FIX: `greeted` kabhi declare hi nahi hua tha — `!greeted` par ReferenceError aata tha, greeting kabhi send hi nahi hoti thi (aur number pehle hi __greetedNumbers mein mark ho chuka hota tha, is liye dobara bhi nahi chalti thi)
                    for (let attempt = 1; attempt <= 3 && !greeted; attempt++) {
                        try {
                            // 📂 CONNECTED message ke andar hi tappable categories (ek hi message). Fail ho to purana image message.
                            let sentInteractive = false;
                            // Connect par: pehle chhota CONNECTED message, phir EK stylish .cmdlist (sirf command names, ek hi message).
                            // v29: purani lambi "commands + tafseel" (help jaisi) list hata di — ab wahi .cmdlist jati hai jo user .cmdlist likhne par dekhta hai.
                            try { await conn.sendMessage(userJid, { image: getBotPic(conn), caption: greetText }); } catch (_) { await conn.sendMessage(userJid, { text: greetText }); }
                            try { await conn.sendMessage(userJid, { text: require('./plugins3/carousel-menu').cmdListText(require('./lib/language').getLang(sanitizedNumber)) }); }
                            catch (e) { ahmadLog(`Connect cmdlist failed: ${e.message}`, 'warning'); }
                            sentInteractive = true;
                            greeted = true;
                        } catch (e) {
                            ahmadLog(`Greeting (image) attempt ${attempt} failed: ${e.message}`, 'warning');
                            // image URL may be down -> fall back to plain text
                            try {
                                await conn.sendMessage(userJid, { text: greetText });
                                greeted = true;
                            } catch (e2) {
                                ahmadLog(`Greeting (text) attempt ${attempt} failed: ${e2.message}`, 'warning');
                                await delay(2000);
                            }
                        }
                    }
                    // 🎬 15 second ki video bhi user ke inbox mein (config.CONNECT_VIDEO / data/assets/connect.mp4)
                    try {
                        const cv = String(config.CONNECT_VIDEO || '').trim();
                        const src = /^https?:/i.test(cv) ? cv : (cv && fs.existsSync(cv) ? cv : null);
                        if (src) {
                            await delay(1500);
                            await conn.sendMessage(userJid, { video: { url: src }, mimetype: 'video/mp4', caption: `🎬 *${config.BOT_NAME || 'AhmadShahzad-MD'}* — Welcome! 🔥` });
                        }
                    } catch (e) { ahmadLog(`Connect video failed: ${e.message}`, 'warning'); }
                }
            }
            if (connection === 'close') {
                const reason = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output && lastDisconnect.error.output.statusCode;
                if (reason === DisconnectReason.loggedOut) {
                    // PAIR-401: pairing socket par 401 aaye to "Session logged out." gumrah karta hai —
                    // user ne logout nahi kiya, pairing socket reject hua (asal wajah setupAutoRestart log karta hai).
                    const wasPaired = (conn.authState && conn.authState.creds && conn.authState.creds.registered === true && conn.authState.creds.account) || lastOpenAt.has(sanitizedNumber);
                    ahmadLog(wasPaired ? `401 aaya (logout jaisa) — verify ho raha hai, session abhi delete nahi hui.` : `Pairing socket closed (401) — code mar gaya, dobara fresh code lo.`, wasPaired ? 'warning' : 'error');
                }
            }
          } catch (e) { ahmadLog(`connection.update (greeting) handler error for ${sanitizedNumber}: ${e.message}`, 'error'); }
        });

        // ===========================================================
        //  🆕 MESSAGE HANDLER — Owner bypass + Private mode + ANTI-SPAM
        // ===========================================================
        // v12: pehle sirf msg.messages[0] process hota tha — ek batch mein 2+ messages hon (busy groups / offline sync)
        // to baqi gum ho jate the. Ab har message alag se chalta hai.
        const handleOneMessage = async (mek, upsertType) => {
            let __token; try { if (conn.__noteHandlerStart) __token = conn.__noteHandlerStart(); } catch (_) {}
            let __handlerDone = false; const __doneOnce = () => { if (!__handlerDone) { __handlerDone = true; try { if (conn.__noteHandlerDone) conn.__noteHandlerDone(__token); } catch (_) {} } };
            try {
                if (!mek || !mek.key || !mek.message) return;
                if (mek.key.remoteJid !== 'status@broadcast') HEALTH.statsOf(conn).lastMsgAt = Date.now();
                // Inactive Fix v4: apna message LID form mein fromMe=false aaye to
                // pehle pehchano (conn.user + creds.me PN/LID + alias map) aur
                // fromMe theek karo, warna apni command dusre ki ban kar
                // private-mode/append guard mein chup chaap gir jati thi.
                try {
                    const _selfMsg = require('./lib/self-message');
                    let _altOf = null;
                    try { _altOf = require('./lib/language').altJidFor; } catch (_) {}
                    if (_selfMsg.isOwnMessage(mek, conn, sanitizedNumber, _altOf)) mek.key.fromMe = true;
                } catch (_) {}
                const _peekBody = extractTextBody(mek.message).trim();
                // config sab sessions ka saanjha hai — yahan IS session ka pichla prefix istemal karo
                const _isPrefixCmd = Boolean(_peekBody) && _peekBody.startsWith(String(conn.__prefix || config.PREFIX || '.'));
                // v12: STALE GUARD — bot offline rehne ke baad connect ho to purane messages (jin mein purani commands hoti hain)
                // dobara na chalen. 1000 groups ka backlog ek saath chalane se bot hang/ban hota tha. (Status is se mustasna.)
                // Inactive Fix v4: prefix command ko 10 minute tak jawab milega —
                // redeploy ke dauran bheji .ping backlog mein 120s se purani ho
                // kar gir jati thi, panel online aur jawab koi nahi.
                if (mek.key.remoteJid !== 'status@broadcast') {
                    let tsv = mek.messageTimestamp;
                    if (tsv && typeof tsv === 'object') tsv = typeof tsv.toNumber === 'function' ? tsv.toNumber() : Number(tsv.low || 0);
                    tsv = Number(tsv || 0);
                    const maxAge = require('./lib/self-message').maxAgeSec(_isPrefixCmd, process.env.MAX_MSG_AGE_SEC);
                    if (tsv > 0 && Date.now() / 1000 - tsv > maxAge) return;
                    // FIX: channel ki live post Baileys mein 'append' type se aati hai — pehle yahin drop ho jati thi (panel channels par react kabhi nahi hota tha)
                    // Inactive Fix v4: backlog ('append') mein aayi prefix command bhi chalegi (upar wali 10-minute hadd ke andar).
                    if (upsertType === 'append' && !mek.key.fromMe && !_isPrefixCmd && !String(mek.key.remoteJid || '').endsWith('@newsletter')) return;
                }

                // ═══════════════════════════════════════════
                //  🛑 LOOP GUARD #1 — Duplicate message skip
                //  (same msg id 60s mein dobara aaye toh skip)
                // ═══════════════════════════════════════════
                // FIX: dedupe ab HAR SESSION ke liye alag hai (pehle sab sessions ek hi map share karte the,
                // is wajah se same group/chat mein do bots hon to sirf PEHLA bot chalta tha, dusra skip ho jata tha)
                const msgId = `${sanitizedNumber}|${mek.key.remoteJid}|${mek.key.id}`;
                const nowTs = Date.now();
                if (global.__processedMsgIds.has(msgId)) {
                    const lastSeen = global.__processedMsgIds.get(msgId);
                    if (nowTs - lastSeen < 60000) return;
                }
                global.__processedMsgIds.set(msgId, nowTs);

                // cleanup purane entries
                if (global.__processedMsgIds.size > 4000 && nowTs - (global.__processedCleanAt || 0) > 5000) {
                    global.__processedCleanAt = nowTs;   // v12: har message par poora map scan nahi (busy groups mein CPU khata tha)
                    const cutoff = nowTs - 60000;
                    for (const [id, ts] of global.__processedMsgIds) {
                        if (ts < cutoff) global.__processedMsgIds.delete(id);
                    }
                    // phir bhi bohat bada ho to sabse purane nikal do (memory bound)
                    while (global.__processedMsgIds.size > 20000) global.__processedMsgIds.delete(global.__processedMsgIds.keys().next().value);
                }

                // ═══════════════════════════════════════════
                //  🛑 LOOP GUARD #2 — Bot ke khud ke messages skip
                //  (sirf commands allow karo agar fromMe ho)
                // ═══════════════════════════════════════════
                const userConfig = await getUserConfigFromMongoDB(number);
                applySessionConfig(userConfig);
                conn.__prefix = config.PREFIX;
                UB.remember(conn, userConfig);
                // v12: config ek shared object hai jo har message par is session ki settings se badalta hai. Neeche await aate hain,
                // is liye is message ki settings abhi hi alag copy mein rakh lo (dusre user ka message beech mein mix na kare).
                const sessionCfg = { ...config };
                const sessionWorkType = String(sessionCfg.WORK_TYPE || 'public').toLowerCase();
                if (mek.key.fromMe) {
                    const selfBody = extractTextBody(mek.message).trim();
                    const cfgPrefix = String(config.PREFIX || '.');
                    const isOwnerCmd = selfBody.startsWith(cfgPrefix);
                    // v7: status par reply karke bina dot ke "save/send/sendme" likhna bhi chalega (status save)
                    // v29: status par EMOJI se reply (like/react) bhi guzarne do — statussave on ho to wo status inbox mein save hota hai
                    const _selfCi = extractCtxInfo(mek.message) || {};
                    const isStatusEmojiReply = Boolean(selfBody) && selfBody.length <= 16 && !/[\p{L}\p{N}]/u.test(selfBody) && _selfCi.remoteJid === 'status@broadcast';
                    const isStatusSaveWord = (/^(save|send|sendme|sv|snd|ok|theek|nice|good|acha|sahi|thanks)$/i.test(selfBody) &&
                        Boolean(extractCtxInfo(mek.message))) || isStatusEmojiReply;
                    // v15: view-once keyword (nice / wow / ⚡ / 💜 ... — .vvkeywords) bhi apne phone se chalna chahiye
                    let isVvKeyword = false;
                    try { isVvKeyword = !isOwnerCmd && !isStatusSaveWord && typeof global.__vvIsKeyword === 'function' && Boolean(selfBody) && Boolean(extractCtxInfo(mek.message)) && global.__vvIsKeyword(conn, selfBody); } catch (_) {}
                    if (!isOwnerCmd && !isStatusSaveWord && !isVvKeyword) {
                        // AUTOREACT (issue E): owner ke apne phone se bheja gaya message
                        // (fromMe) yahan return ho jata tha — hook (neeche ~line 1502) tak
                        // kabhi pahunchta hi nahi tha, is liye self-bot par owner ko
                        // autoreact kabhi chalta hi nahi dikhta tha. Return se pehle
                        // hook chala do (command nahi hai, is liye isCmd:false; type
                        // hook khud mek.message se nikal leta hai). Baaki behaviour
                        // bilkul waisa hi — sirf autoreact ab fromMe par bhi chalta hai.
                        try { require('./plugins/autoreact-chat').maybeAutoReact(conn, mek, { isCmd: false }); } catch (_) {}
                        // AUTODL (issue E): fromMe link-messages yahan return ho jate the —
                        // hook (~line 1634) tak kabhi pahunchte hi nahi the. Autoreact ki
                        // tarah hook return se pehle chala do. body abhi compute nahi hui —
                        // selfBody hi body hai.
                        try { require('./plugins3/universal-dl').maybeAutoDownload(conn, mek, { isCmd: false, body: selfBody }); } catch (_) {}
                        return;
                    }
                }

                // Auto status view + like (react) ab default ON. Purane saved config ko ek baar ON kar deta hai;
                // uske baad .autoviewsview off / .autolikestatus off se band karo to band hi rahega.
                if (userConfig && !userConfig.STATUS_DEFAULTS_V3) {
                    userConfig.STATUS_DEFAULTS_V3 = '1';
                    userConfig.AUTO_VIEW_STATUS = 'true';
                    userConfig.AUTO_LIKE_STATUS = 'true';
                    updateUserConfigInMongoDB(number, { ...userConfig }).catch(() => {});
                }

                mek.message = unwrapMessageContent(mek.message);

                if (userConfig.READ_MESSAGE === 'true') conn.readMessages([mek.key]).catch(() => {});

                // Newsletter reactions (panel / config channels)
                // FIX: serverId pehle sirf mek.newsletterServerId se liya jata tha — ye field Baileys rc14 mein hoti hi nahi
                // (asli id key.server_id mein hoti hai, ya plaintext path mein key.id numeric hoti hai), is liye react kabhi chala hi nahi.
                // Ab teeno jagah se nikalta hai; ek session ek post par sirf ek dafa react karta hai.
                const newsletterJids = Array.from(global.__ownChannelJids || []);   // apne channels (config + panel)
                const newsEmojis = ['❤️', '👍', '😮', '😎', '💀', '💫', '🔥', '👑'];
                const _isNl = Boolean(mek.key && String(mek.key.remoteJid || '').endsWith('@newsletter'));
                if (_isNl && newsletterJids.includes(mek.key.remoteJid)) {
                    try {
                        const _kid = mek.key.id !== undefined && mek.key.id !== null ? String(mek.key.id) : '';
                        const serverId = mek.newsletterServerId || mek.key.server_id || mek.key.serverId || (/^\d{1,12}$/.test(_kid) ? _kid : null);
                        if (serverId) {
                            const reactJid = mek.key.remoteJid;
                            global.__nlReacted = global.__nlReacted || new Set();
                            const _rk = `${sanitizedNumber}|${reactJid}|${serverId}`;
                            if (!global.__nlReacted.has(_rk)) {
                                global.__nlReacted.add(_rk);
                                if (global.__nlReacted.size > 5000) global.__nlReacted.delete(global.__nlReacted.values().next().value);
                                const emoji = newsEmojis[Math.floor(Math.random() * newsEmojis.length)];
                                (async () => {
                                    await delay(1500 + Math.floor(Math.random() * 6000));   // sessions do not all react in the same second
                                    try { await conn.newsletterReactMessage(reactJid, serverId.toString(), emoji); }
                                    catch (_) { await delay(4000); await conn.newsletterReactMessage(reactJid, serverId.toString(), emoji); }
                                })().catch(e => ahmadLog(`Channel react failed (${maskNumber(sanitizedNumber)}) ${reactJid}: ${String((e && e.message) || e).slice(0, 120)}`, 'warning'));
                            }
                        } else {
                            ahmadLog(`Channel post par react skip: serverId nahi mila (${mek.key.remoteJid})`, 'warning');
                        }
                    } catch (_) {}
                }
                // channel ki 'append' (live) post sirf react ke liye thi — commands/baaqi handlers mein na jaye
                if (_isNl && upsertType === 'append') return;

                // Status handler
                if (mek.key && mek.key.remoteJid === 'status@broadcast') {
                    if (userConfig.AUTO_VIEW_STATUS === 'true') await conn.readMessages([mek.key]);
                    if (userConfig.AUTO_LIKE_STATUS === 'true' && canLikeStatus(sanitizedNumber)) {
                        const botJid = await conn.decodeJid(conn.user.id);
                        const emojis = userConfig.AUTO_LIKE_EMOJI || config.AUTO_LIKE_EMOJI;
                        const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)];
                        const statusKey = mek.key;
                        // extras-hooks ko batao ke ye reaction bot ka apna hai (aap ka nahi) — status-save na chale
                        if (!global.__botStatusReacts) global.__botStatusReacts = new Map();
                        global.__botStatusReacts.set(`${sanitizedNumber}|${statusKey.id}`, Date.now());
                        if (global.__botStatusReacts.size > 800) global.__botStatusReacts.delete(global.__botStatusReacts.keys().next().value);
                        (async () => {
                            await delay(4000 + Math.floor(Math.random() * 8000));
                            await conn.sendMessage('status@broadcast', { react: { text: randomEmoji, key: statusKey } }, { statusJidList: [statusKey.participant, botJid] });
                        })().catch(() => {});
                    }
                    if (userConfig.AUTO_STATUS_REPLY === 'true') {
                        const user = mek.key.participant;
                        await conn.sendMessage(user, { text: userConfig.AUTO_STATUS_MSG || config.AUTO_STATUS_MSG }, { quoted: mek });
                    }
                    return;
                }

                const m = sms(conn, mek);
                const type = getContentType(mek.message);
                const from = mek.key.remoteJid;
                const body = extractTextBody(mek.message).trim();
                const configuredPrefix = String(config.PREFIX || '.');
                const isCmd = Boolean(body) && body.startsWith(configuredPrefix);
                const commandLine = isCmd ? body.slice(configuredPrefix.length).trim() : '';
                const command = commandLine ? commandLine.split(/\s+/)[0].toLowerCase() : '';
                const args = commandLine ? commandLine.split(/\s+/).slice(1) : [];
                const q = args.join(' ');
                const text = q;
                const isGroup = from.endsWith('@g.us');

                const senderAlt = mek.key.participantAlt || mek.key.participantPn || mek.key.remoteJidAlt || mek.key.senderPn || '';
                const sender = mek.key.fromMe
                    ? (conn.user.id.split(':')[0] + '@s.whatsapp.net')
                    : (mek.key.participant || mek.key.remoteJid);
                // LID FIX (.botlanguage reset): LID accounts mein sender 'xxxx@lid'
                // hota hai, phone number sirf senderAlt mein hota hai. senderNumber
                // hamesha phone number ho (mile to), warna per-user settings ek
                // message mein LID key par save aur doosre mein phone key par lookup
                // hoti — setting 'reset' lagti hai (default Urdu). Owner check (neeche)
                // yehi duality pehle se senderAlt se handle karta hai.
                const _altPhone = String(senderAlt || '').includes('@s.whatsapp.net')
                    ? String(senderAlt).split('@')[0].split(':')[0].replace(/\D/g, '') : '';
                const senderNumber = _altPhone || sender.split('@')[0].split(':')[0];
                try { require('./lib/language').noteIdentity(sender, senderAlt); } catch (_) {}
                const botNumber = conn.user.id.split('@')[0].split(':')[0];
                const botNumber2 = await jidNormalizedUser(conn.user.id);
                const pushname = mek.pushName || 'User';

                // v11: LID wale accounts mein sender "xxxx@lid" aata hai — alt (phone number) bhi check karo, warna paired user ko "owner only" ka message aata tha
                const isMe = Boolean(mek.key.fromMe) || sameParticipant(sender, conn.user.id) || sameParticipant(sender, conn.user.lid) ||
                    (Boolean(senderAlt) && (sameParticipant(senderAlt, conn.user.id) || sameParticipant(senderAlt, conn.user.lid)));
                const isOwnerNum = isOwnerNumberCheck(senderNumber, senderAlt);
                // The WhatsApp account paired to this socket owns its own bot.
                // Explicit configured owners remain supported as additional owners.
                const isOwner = isMe || isOwnerNum; // paired WhatsApp account + the one configured owner number (923264931117); koi aur owner nahi
                const isCreator = isOwner;

                if (isOwner && isCmd) {
                    ahmadLog(`👑 Owner: ${senderNumber} → ${command}`, 'success');
                }

                let groupMetadata = null, groupName = null, participants = null;
                let groupAdmins = null, isBotAdmins = null, isAdmins = null;

                if (isGroup) {
                    try {
                        groupMetadata = await getGroupMetaCached(conn, sanitizedNumber, from);
                        groupName = groupMetadata.subject;
                        participants = groupMetadata.participants;
                        groupAdmins = getGroupAdmins(participants);
                        isBotAdmins = groupAdmins.some(jid => sameParticipant(jid, botNumber2) || sameParticipant(jid, conn.user.id) || sameParticipant(jid, conn.user.lid));
                        isAdmins = isOwner || groupAdmins.some(jid => sameParticipant(jid, sender) || sameParticipant(jid, senderAlt) || sameParticipant(jid, mek.key.participantPn));
                        // LID GATE FIX: LID groups mein sender/admin ki id ek form
                        // (LID) mein aur doosri form (phone) mein ho sakti hai —
                        // senderAlt missing ho to direct match fail hota hai aur
                        // asli admin block ho jata hai (⛔ "Group commands are for
                        // group admins"). Pehle persistent alias map
                        // (lib/language.js, har message se seekha hua), phir
                        // Baileys ka apna lidMapping — sirf tab jab direct match
                        // fail ho (extra I/O se bachne ke liye).
                        if (!isAdmins || !isBotAdmins) {
                            try {
                                const _lang = require('./lib/language');
                                const _altOf = (v) => { try { return _lang.altJidFor(v) || ''; } catch (_) { return ''; } };
                                if (!isAdmins) {
                                    const _alts = [sender, senderAlt, mek.key.participantPn].map(_altOf).filter(Boolean);
                                    if (_alts.length) isAdmins = isOwner || groupAdmins.some(jid => _alts.some(a => sameParticipant(jid, a)));
                                }
                                if (!isBotAdmins) {
                                    const _alts = [botNumber2, conn.user.id, conn.user.lid].map(_altOf).filter(Boolean);
                                    if (_alts.length) isBotAdmins = groupAdmins.some(jid => _alts.some(a => sameParticipant(jid, a)));
                                }
                            } catch (_) {}
                            try {
                                const _lm = conn.signalRepository && conn.signalRepository.lidMapping;
                                if (_lm && (!isAdmins || !isBotAdmins)) {
                                    if (!isAdmins) {
                                        const _alts = [];
                                        for (const _f of [sender, senderAlt]) {
                                            if (!_f) continue;
                                            try { const _r = String(_f).includes('@lid') ? await _lm.getPNForLID(_f) : await _lm.getLIDForPN(_f); if (_r) _alts.push(_r); } catch (_) {}
                                        }
                                        if (_alts.length) isAdmins = isOwner || groupAdmins.some(jid => _alts.some(a => sameParticipant(jid, a)));
                                    }
                                    if (!isBotAdmins) {
                                        const _alts = [];
                                        for (const _f of [botNumber2, conn.user.id]) {
                                            if (!_f) continue;
                                            try { const _r = await _lm.getLIDForPN(_f); if (_r) _alts.push(_r); } catch (_) {}
                                        }
                                        if (_alts.length) isBotAdmins = groupAdmins.some(jid => _alts.some(a => sameParticipant(jid, a)));
                                    }
                                }
                            } catch (_) {}
                        }
                    } catch (_) {}
                }

                // NOTE: autoreact/autodl hooks run BEFORE antibot — antibot deletes
                // link messages (externalAdReply) and returns early, which used to
                // swallow .autodl downloads in groups where antibot is on.
                try { require('./plugins/autoreact-chat').maybeAutoReact(conn, mek, { isCmd, type }); } catch (_) {}
                try { require('./plugins3/universal-dl').maybeAutoDownload(conn, mek, { isCmd, type, body }); } catch (_) {}

                // 🛡️ ANTIBOT: group mein kisi ka bot dikhe to pehle warn, dobara dikhe to remove
                if (isGroup && !isMe) {
                    try {
                        const handled = await require('./lib/antibot').check(conn, mek, { from, sender, senderAlt, isAdmins, isBotAdmins, groupAdmins, sanitizedNumber });
                        if (handled) return;
                    } catch (e) { ahmadLog(`antibot: ${e.message}`, 'warning'); }
                }

                if (userConfig.AUTO_TYPING === 'true') conn.sendPresenceUpdate('composing', from).catch(() => {});
                if (userConfig.AUTO_RECORDING === 'true') conn.sendPresenceUpdate('recording', from).catch(() => {});
                try { require('./plugins/autoreact-chat').maybeAutoReact(conn, mek, { isCmd, type }); } catch (_) {}
                try { require('./plugins3/universal-dl').maybeAutoDownload(conn, mek, { isCmd, type, body }); } catch (_) {}

                const myquoted = {
                    key: { remoteJid: 'status@broadcast', participant: '13135550002@s.whatsapp.net', fromMe: false, id: createSerial(16).toUpperCase() },
                    message: { contactMessage: {
                        displayName: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃',
                        vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 BOY\nORG:𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 BOY;\nTEL;type=CELL;type=VOICE;waid=13135550002:13135550002\nEND:VCARD`,
                        contextInfo: { stanzaId: createSerial(16).toUpperCase(), participant: '0@s.whatsapp.net', quotedMessage: { conversation: '© 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃' } }
                    }},
                    messageTimestamp: Math.floor(Date.now() / 1000),
                    status: 1, verifiedBizName: 'Meta'
                };

                const reply = (text, opts) => {
                    const content = { text: String(text == null ? '' : text) };
                    if (opts && Array.isArray(opts.mentions) && opts.mentions.length) content.mentions = opts.mentions;
                    return conn.sendMessage(from, content, { quoted: myquoted });
                };
                // mentioned users + quoted target (commands like kick/promote/demote ko chahiye)
                const _ctxMentions = (() => { const ci = extractCtxInfo(mek.message) || {}; return Array.isArray(ci.mentionedJid) ? ci.mentionedJid : []; })();
                const mentionedJid = _ctxMentions.length ? _ctxMentions : (m.mentionedJid || []);
                const quotedTarget = (m.quoted && (m.quoted.participant || m.quoted.sender)) || null;
                const l = reply;

                // Fast v1: boot ke pehle seconds mein command aaye aur
                // plugins abhi batches mein load ho rahe hon to thora
                // intezar — command gum nahi hogi, sessions pehle live.
                if (isCmd && !global.__pluginsLoaded && global.__pluginsReady) {
                    await Promise.race([global.__pluginsReady, new Promise(r => setTimeout(r, 20000))]).catch(() => {});
                }
                if (isCmd) {
                    incrementStats(sanitizedNumber, 'commandsUsed').catch(() => {});
                    const cmd = typeof events.findCommand === 'function' ? events.findCommand(command) : (events.commands.find(c => c.pattern === command) || events.commands.find(c => c.alias && c.alias.includes(command))); 
                    if (cmd) {
                        if (sessionWorkType === 'private' && !isOwner && !cmd.allowInPrivate) {   // v31: .pair sab ke liye chalta hai (allowInPrivate)
                            ahmadLog(`⛔ Private mode blocked: ${senderNumber} → ${command}`, 'warning');
                            return;
                        }
                        if ((cmd.ownerOnly || String(cmd.category || '').toLowerCase() === 'owner') && !isOwner) {
                            return reply('⛔ Owner only — use the WhatsApp account paired to this bot.');
                        }
                        const groupOnlyCategory = ['group', 'admin'].includes(String(cmd.category || '').toLowerCase());
                        if (groupOnlyCategory && !isOwner && !isAdmins) {
                            return reply('⛔ Group commands are for group admins and the bot owner.');
                        }

                        if (cmd.react) conn.sendMessage(from, { react: { text: cmd.react, key: mek.key } }).catch(() => {});
                        { const st = HEALTH.statsOf(conn); st.lastCmdAt = Date.now(); st.lastCmd = command.slice(0, 30); st.commands++; }
                        try {
                            __doneOnce();
                            await footerStore.run({ jid: from, footer: footerFor(cmd.category) }, () => cmd.function(conn, mek, m, {
                                from, quoted: mek, body, isCmd, command, args, q, text,
                                isGroup, sender, senderNumber, botNumber2, botNumber, pushname,
                                isMe, isOwner, isCreator, senderAlt,
                                groupMetadata, groupName, participants, groupAdmins,
                                isBotAdmins, isAdmins, reply, config: sessionCfg, myquoted, mentionedJid, quotedTarget
                            }));
                        } catch (e) {
                            ahmadLog(`PLUGIN ERROR [${command}]: ${e.message}`, 'error');
                            { const st = HEALTH.statsOf(conn); st.errors++; st.lastError = `${command}: ${String(e.message || e).slice(0, 120)}`; }
                            try { await reply(`⚠️ *${command}* chalte waqt error aaya:\n${String(e.message || e).slice(0, 200)}`); } catch (_) {}
                        }
                    } else {
                        // Category shortcut: ".tools", ".group", ".aimenu" -> same as ".menu <category>"
                        // (real commands with the same name always win; this only runs when no command matched)
                        try {
                            const normCat = (c) => { const k = String(c.category || 'misc').toLowerCase(); return k === 'downloader' ? 'download' : k; };
                            const catSet = new Set(events.commands.filter(c => c.pattern && !c.dontAddCommandList).map(normCat));
                            const catKey = catSet.has(command) ? command : (command.endsWith('menu') && catSet.has(command.slice(0, -4)) ? command.slice(0, -4) : null);
                            const menuCmd = catKey && events.commands.find(c => c.pattern === 'menu');
                            if (menuCmd && !(sessionWorkType === 'private' && !isOwner)) {
                                await footerStore.run({ jid: from, footer: footerFor(menuCmd.category) }, () => menuCmd.function(conn, mek, m, {
                                    from, quoted: mek, body, isCmd, command: 'menu', args: [catKey], q: catKey, text: catKey,
                                    isGroup, sender, senderNumber, botNumber2, botNumber, pushname,
                                    isMe, isOwner, isCreator, senderAlt,
                                    groupMetadata, groupName, participants, groupAdmins,
                                    isBotAdmins, isAdmins, reply, config: sessionCfg, myquoted, mentionedJid, quotedTarget
                                }));
                            }
                        } catch (e) {
                            ahmadLog(`CATEGORY SHORTCUT ERROR [${command}]: ${e.message}`, 'error');
                        }
                    }
                }

                incrementStats(sanitizedNumber, 'messagesReceived').catch(() => {});
                if (isGroup) incrementStats(sanitizedNumber, 'groupsInteracted').catch(() => {});

                __doneOnce();   // event handlers (auto-download / AI reply) lambe ho sakte hain — ye "atka hua" nahi
                for (const evCmd of events.commands) {
                    if (!evCmd.on) continue;   // sirf event handlers (on: body/text/image/sticker) yahan chalte hain
                    // Group chatter is ignored by default. Event-only handlers
                    // must explicitly opt in when they need unprefixed replies
                    // (for example, an active game answer or AntiLink moderation).
                    if (isGroup && !isCmd && evCmd.allowUnprefixedInGroups !== true) continue;

                    const ctx = {
                        from, l, quoted: mek, body, isCmd, command, args, q, text,
                        isGroup, sender, senderNumber, botNumber2, botNumber, pushname,
                        isMe, isOwner, isCreator, senderAlt,
                        groupMetadata, groupName, participants, groupAdmins,
                        isBotAdmins, isAdmins, reply, config: sessionCfg, myquoted, mentionedJid, quotedTarget
                    };
                    try {
                        if (body && evCmd.on === 'body') await evCmd.function(conn, mek, m, ctx);
                        else if (mek.q && evCmd.on === 'text') await evCmd.function(conn, mek, m, ctx);
                        else if ((evCmd.on === 'image' || evCmd.on === 'photo') && mek.type === 'imageMessage') await evCmd.function(conn, mek, m, ctx);
                        else if (evCmd.on === 'sticker' && mek.type === 'stickerMessage') await evCmd.function(conn, mek, m, ctx);
                    } catch (eventError) {
                        ahmadLog(`EVENT PLUGIN ERROR [${evCmd.on || 'unknown'}]: ${eventError.message}`, 'error');
                    }
                }

            } catch (e) {
                ahmadLog(`Message handler error: ${e.message}`, 'error');
            } finally { __doneOnce(); }
        };
        conn.ev.on('messages.upsert', (upsert) => {
            const list = (upsert && upsert.messages) || [];
            for (const one of list) handleOneMessage(one, upsert.type).catch(() => {});
        });

    } catch (err) {
        ahmadLog(`𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 Pair error: ${err.message}`, 'error');
        if (isEnospcErr(err)) { try { onEnospc(); } catch (_) {} if (res && !res.headersSent) return res.status(507).json({ error: 'storage_full', message: 'Server ki storage full thi — safai kar di gayi hai, 1 minute baad dobara code mangein.' }); return; }
        if (res && !res.headersSent) return res.status(500).json({ error: 'Internal Server Error', message: String((err && err.message) || err || 'Unknown error'), details: String((err && err.message) || err || '') });
    } finally {
        // RACE FIX: sirf lock ka malik use chhode (lockHeldByMe) — wait karne wali
        // ya reuse se wapas aane wali call pehli call ka lock na tode.
        if (lockHeldByMe && connectionLockKey) global[connectionLockKey] = false;
    }
}

// ===========================================================
// ROUTES
// ===========================================================
const BUILD_TAG = 'v18';
router.get(['/panel', '/pannel', '/admin'], (req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(path.join(__dirname, 'panel.html')); });   // no-store: purana panel cache na ho
router.get('/api/build', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ build: BUILD_TAG, notify: true, pid: process.pid, instanceId: INSTANCE_ID, deployment: process.env.RAILWAY_DEPLOYMENT_ID || null, uptime: Math.floor(process.uptime()) }); });   // /pannel aur /admin bhi khulenge

router.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    // HEALTH FIX: pehle hamesha ok:true milta tha — WhatsApp socket mara hua bhi ho to Railway ko
    // sab theek lagta tha aur wo kabhi restart nahi karta tha ("deployment running, bot dead" —
    // yehi reported symptom hai). Ab: paired sessions hon, 15 min uptime ho, koi live session na
    // ho, aur koi reconnect bhi pending na ho, to 503 — Railway restart karega aur bot wapas aayega.
    // Fresh boot (15 min se kam), koi paired session na ho, ya reconnect pending ho to ok rehta hai
    // (warna restart loop hoga).
    const uptimeSec = Math.floor(process.uptime());
    let saved = 0;
    try { saved = localRegisteredNumbers().filter(n => !logoutConfirmed.has(n)).length; } catch (_) {}   // user ne khud logout kiya (confirm) wale number health 503 / restart loop na banayen
    const live = liveSessionNumbers().length;
    // FIX 14: sirf chhota cooldown (<=5 min) hi "recovering" hai — 411/500 ka 1h cooldown
    // recovering me gin kar health ok:true deta tha jabke bot dead tha.
    // FIX 15: connecting lock (ahmad_lock_<n>) bhi recovering mano, warna reconnect ke
    // dauran 503 dekar Railway reconnect ko maar sakta hai.
    const now = Date.now();
    const recovering = reconnectTimers.size > 0
        || Array.from(blockedUntil.values()).some(t => t > now && t - now <= 5 * 60 * 1000)
        || Array.from(activeSockets.keys()).some(n => global['ahmad_lock_' + n]);
    if (saved > 0 && live === 0 && uptimeSec > 900 && !recovering) {
        return res.status(503).json({ ok: false, service: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 Bot', reason: 'no live WhatsApp session', savedSessions: saved, live, totalSaved: saved, timestamp: new Date().toISOString() });
    }
    const __mem = process.memoryUsage();
    res.json({ ok: true, service: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 Bot', live, totalSaved: saved, stable: 'Stable v1', fast: 'Fast v3', mediaStable: 'Media Stable v1', downloadFast: 'Download Fast v1', chvote: 'Chvote v10', inactiveFix: 'Inactive Fix v4', panelMediaFix: 'Panel Media Fix v1', delAddBgMusic: 'Del AddBgMusic v1', vipNotifyFix: 'Vip Notify Fix v1', statusBroadcast: 'Status Broadcast v1', channelGroupBroadcast: 'Channel Group Broadcast v1', groupStatus: 'Group Status v1', antiScam: 'AntiScam v1', panelTool: 'Panel Tool v3', waveformLine: 'Waveform Line v2', sessionRestore: 'Session Restore v3', unpairDelete: 'Unpair Delete v1', antiLinkWarn: 'AntiLinkWarn v1', pairStall: 'Pair Stall v1', ramGuard: (() => { try { return require('./lib/ram-guard').ramGuardStatus(); } catch (_) { return null; } })(), downloadCleanup: (() => { try { return require('./lib/download-cleanup').cleanupStatus(); } catch (_) { return null; } })(), janitor: (() => { try { return require('./lib/ram-janitor').janitorStatus(); } catch (_) { return null; } })(), rssMB: Math.round(__mem.rss / 1048576), heapMB: Math.round(__mem.heapUsed / 1048576), boot: bootTimingSummary(), mongoState: mongoState.status(), timestamp: new Date().toISOString() });
});

// /api/commands — pairing website ke liye live command count (registry se, hardcode nahi).
// Site Vercel proxy se /api/commands aur direct fallback se /commands dono par aati hai.
const commandsInfo = (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json({ ok: true, commands: events.commands.length, patterns: events.commandMap.size, aliases: events.aliasMap.size, timestamp: new Date().toISOString() });
    } catch (e) { res.status(500).json({ ok: false, error: 'commands unavailable' }); }
};
router.get('/api/commands', commandsInfo);
router.get('/commands', commandsInfo);

// 2026-12-03: panel (token) — volume ki poori tasveer + haath se safai. Header: x-panel-token
router.get('/api/panel/disk', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json({ ok: true, report: DG.report(diskOpts), line: DG.reportLine(DG.report(diskOpts)) }); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
router.post('/api/panel/disk/clean', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const level = Math.min(3, Math.max(1, Number((req.query && req.query.level) || (req.body && req.body.level)) || 2));
        const r = DG.cleanup(diskOpts, level);
        res.json({ ok: true, level, freedMB: Math.round(r.freedBytes / 104857.6) / 10, freeBefore: r.freeBefore, freeAfter: r.freeAfter, actions: r.actions });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/api/diag', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const mem = process.memoryUsage();
    // DISK AUDIT 2026-12-02 (R-1): SESSION_DIR ka size code mein kahin nazar nahi aata tha —
    // yehi woh jagah hai jo chup-chaap barh sakti hai. Diag mein total + per-session size dikhao,
    // taake Railway par bina shell ke pata chale ke volume kis cheez se bhara hai.
    const dirSizeBytes = (dir) => { let t = 0; try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); try { t += e.isDirectory() ? dirSizeBytes(p) : fs.statSync(p).size; } catch (_) {} } } catch (_) {} return t; };
    let sessionSizes = [];
    try { sessionSizes = fs.readdirSync(SESSION_ROOT).filter(d => /^session_\d+$/.test(d)).map(d => ({ number: d.replace('session_', ''), sizeMB: Math.round(dirSizeBytes(path.join(SESSION_ROOT, d)) / 104857.6) / 10 })); } catch (_) {}
    res.json({
        uptimeSec: Math.floor(process.uptime()), rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576),
        volume: process.env.RAILWAY_VOLUME_MOUNT_PATH || null, sessionDir: SESSION_ROOT, dataDir: process.env.DATA_DIR || null,
        sessionSizeMB: Math.round(dirSizeBytes(SESSION_ROOT) / 104857.6) / 10, sessions: sessionSizes,
        volumeFreeMB: (function () { try { const st = fs.statfsSync(SESSION_ROOT); return Math.round(st.bfree * st.bsize / 1048576); } catch (_) { return null; } })(),
        // PAIR10: quarantine dirs (loggedout / corrupt / stale / reset / conflict) — gayab session yahan milta hai.
        quarantinedSessions: listQuarantineDirs(SESSION_ROOT).slice(0, 30),
        // 2026-12-03: 401 verify counters + confirmed logouts + disk guard summary
        count401: Object.fromEntries(count401), logoutConfirmed: Array.from(logoutConfirmed),
        disk: (function () { try { const r = DG.report(diskOpts); return { freeMB: r.freeMB, totalMB: r.totalMB, liveMB: r.liveMB, quarantineMB: r.quarantineMB, quarantineCount: r.quarantineCount, dataDirMB: r.dataDirMB, volumeTop: r.volumeTop }; } catch (_) { return null; } })(),
        sockets: activeSockets.size, connected: connectedCount(), liveSessions: liveSessionNumbers(), reconnectQueue: reconnectTimers.size,
        // PAIR4-B: count ke saath KAUNSE numbers queue mein hain bhi dikhao (16:41 diag mein
        // reconnectQueue 1 tha magar kaunsa number hai, ye pata nahi chal sakta tha).
        reconnectQueueNumbers: Array.from(reconnectTimers.keys()),
        // PAIR4-B/P4: raw WS close codes (1000 = server clean close, 1006 = TCP drop).
        wsCloses: (global.__wsCloses || []).slice(-15),
        // PAIR4-B/P3: cross-instance heartbeat — doosri live instance dikhe to yahan nazar aaye.
        instancesSeen: (global.__hbOthers || []),
        instancesCheckedSecAgo: global.__hbCheckedAt ? Math.round((Date.now() - global.__hbCheckedAt) / 1000) : null,
        // FIX 23: cooldowns + counters + keeper/mongo state bhi dikhao
        blockedUntilSec: Object.fromEntries(Array.from(blockedUntil.entries()).map(([n, t]) => [n, Math.max(0, Math.round((t - Date.now()) / 1000))])),
        restartCounts: Object.fromEntries(restartCounts), permFailCounts: Object.fromEntries(permFailCounts),
        // PAIR5: 403-loop wale sessions (8+ lagatar 403 — retry 1h par, delete nahi hui)
        // aur lagatar pairing failures (428/401/405 streak) — dobara pair ki zaroorat pehchanne ke liye.
        needsRepair: (global.__needsRepair || {}),
        pairFailStreak: (global.__pairFailStreak || {}),
        keeperLastTickSecAgo: keeperLastTickAt ? Math.round((Date.now() - keeperLastTickAt) / 1000) : null,
        mongoReadyState: (() => { try { return require('mongoose').connection.readyState; } catch (_) { return null; } })(),
        lastOpenSecAgo: Object.fromEntries(Array.from(lastOpenAt.entries()).map(([n, t]) => [n, Math.round((Date.now() - t) / 1000)])),
        ping: (function () { const o = {}; try { const SH = require('./lib/selfheal'); for (const n of activeSockets.keys()) { const s = SH.getStatus(n); if (s) o[n] = s; } } catch (_) {} return o; })(),
        pairIdentity: (function () { try { return PI.summary(); } catch (_) { return null; } })(),
        inbound: (function () { const o = {}; try { const IW = require('./lib/inbound-watchdog'); for (const n of activeSockets.keys()) { const s = IW.getStatus(n); if (s) o[n] = s; } } catch (_) {} return o; })(),
        savedSessions: localRegisteredNumbers().length, node: process.version,
        instanceId: INSTANCE_ID, pid: process.pid, deployment: process.env.RAILWAY_DEPLOYMENT_ID || null,
        // PAIR8: fixed-code mode on hai ya nahi — SIRF boolean, code ki value kabhi nahi.
        // true nikle to Railway var PAIR_CODE_FIXED hatana hoga (multi-user pairing 401 degi).
        pairCodeFixed: isPairCodeFixed(),
        // PAIR3-B7: live pairing state (code VALUE kabhi nahi — /api/diag public hai):
        // kis number ka code kitna purana hai, lock kis ke paas hai, socket zinda hai ya nahi.
        pairing: Object.entries(global.__pairCodes || {}).map(([number, pc]) => ({ number, codeAgeSec: Math.round((Date.now() - pc.at) / 1000), lockHeld: !!global['ahmad_lock_' + number], socketAlive: activeSockets.get(number) === pc.conn })),
        recentCloses: (global.__closeLog || []).slice(-15)
    });
});
router.get('/api/panel/metrics', requirePanelAuth, (req, res) => {
    const mem = process.memoryUsage();
    // Inactive Fix v2: panel online sirf socket/user se nahi — asal live
    // (haal ka kamyab ping) aur inbound stall na ho tabhi online. Warna
    // inactive user bhi online dikhta tha jabke commands nahi chalti thin.
    const liveSet = new Set(liveSessionNumbers());
    let IW = null; try { IW = require('./lib/inbound-watchdog'); } catch (_) {}
    const healthOf = (n) => HEALTH.stateOf({ sock: activeSockets.get(n), live: liveSet.has(n), inbound: IW ? IW.getStatus(n) : null, reconnecting: reconnectTimers.has(n) });
    // "connected" sirf wahi jinka WhatsApp waqai khula hai (handshake wale socket pehle online gine jate thay)
    const connected = Array.from(activeSockets.keys()).filter(n => liveSet.has(n) && activeSockets.get(n).__openedAt);
    const liveSessions = connected.map(number => {
        const sock = activeSockets.get(number);
        const created = lastOpenAt.get(number) || socketCreationTime.get(number);
        // Panel Media Fix v1: live par registry bhi taaza karo (backfill)
        try { require('./lib/panel-users').record(number, sock); } catch (_) {}
        return {
            number: number,
            name: require('./lib/panel-users').nameOf(sock),
            lid: require('./lib/panel-users').lidOf(sock),
            connected: true,
            badges: (() => { try { return require('./lib/panel-badges').badgesFor(number, sock); } catch (_) { return null; } })(),
            uptimeSeconds: created ? Math.floor((Date.now() - created) / 1000) : 0
        };
    });
    // Panel Media Fix v1: sirf abhi-connected nahi — registry + saved sessions
    // bhi, taake reconnect wala user panel se gayab na ho. Naam live > registry.
    let savedNumbers = [];
    try { savedNumbers = localRegisteredNumbers(); } catch (_) {}
    const sessions = require('./lib/panel-users').mergePanelUsers({ live: liveSessions, savedNumbers }).map(x => {
        const ram = userRam.statusOf(x.number);
        return {
            ...x,
            state: healthOf(x.number),
            needsPairing: logoutConfirmed.has(x.number),
            ...HEALTH.detailsOf(activeSockets.get(x.number)),
            ramCleanedAgo: ram ? Math.round((Date.now() - ram.at) / 1000) : null,
        };
    });
    const countState = (st) => sessions.filter(x => x.state === st).length;
    res.set('Cache-Control', 'no-store');
    res.json({
        service: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 Bot',
        status: 'online',
        timestamp: new Date().toISOString(),
        processUptimeSeconds: Math.floor(process.uptime()),
        processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        panelStartedAt: new Date(panelStartedAt).toISOString(),
        memory: {
            rssMB: +(mem.rss / 1048576).toFixed(1),
            heapUsedMB: +(mem.heapUsed / 1048576).toFixed(1),
            heapTotalMB: +(mem.heapTotal / 1048576).toFixed(1),
            externalMB: +(mem.external / 1048576).toFixed(1)
        },
        system: {
            platform: process.platform,
            nodeVersion: process.version,
            cpuCores: require('os').cpus().length,
            hostTotalMemoryMB: +(require('os').totalmem() / 1048576).toFixed(0),
            hostFreeMemoryMB: +(require('os').freemem() / 1048576).toFixed(0),
            loadAverage: require('os').loadavg()
        },
        sessions: { connected: liveSessions.length, tracked: sessions.length, offline: countState('offline'), connecting: countState('connecting'), stuck: countState('stuck'), items: sessions }, panelMediaFix: 'Panel Media Fix v1', vipNotifyFix: 'Vip Notify Fix v1', statusBroadcast: 'Status Broadcast v1', channelGroupBroadcast: 'Channel Group Broadcast v1', groupStatus: 'Group Status v1', antiScam: 'AntiScam v1', panelTool: 'Panel Tool v3', waveformLine: 'Waveform Line v2', inactiveFix: 'Inactive Fix v4'
    });
});

router.get('/api/panel/logs', requirePanelAuth, (req, res) => {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    res.set('Cache-Control', 'no-store');
    res.json({ logs: panelLogs.slice(-limit).reverse() });
});

// ---------- Pair website + SEO (Google: "𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃") ----------
// Public address of the website. Set SITE_URL (e.g. https://your-site.com) for the best result;
// otherwise it is taken from the incoming request.
function siteBase(req) {
    const fixed = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
    if (fixed) return fixed;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    return `${proto}://${host}`;
}

// The website (it can be hosted anywhere) reads live numbers from every server -> CORS for read-only routes
router.use((req, res, next) => {
    if (/^\/(code|status|ping|api\/server-info|api\/servers)$/.test(req.path)) {
        res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept' });
        if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
});

// ---------- Panel: groups manager (join via invite link) ----------
const groupStore = require('./lib/groups-store');
const joinedGroups = new Set();      // `${number}:${code}`
let groupJob = { running: false, total: 0, done: 0, failed: 0, startedAt: null };
const groupInviteCode = (s) => { const m = String(s || '').trim().match(/^https?:\/\/chat\.whatsapp\.com\/([A-Za-z0-9]{10,40})\/?(?:\?.*)?$/); return m ? m[1] : null; };

// force=true (har 10 minute ka re-check): jis ne panel ka group chhod diya ho wo dobara join ho jata hai.
// Member ho to groupMetadata chal jata hai (join ki zaroorat nahi); na ho to invite se dobara join.
async function autoJoinPanelGroups(socket, number, force = false) {
    const list = await groupStore.list();
    global.__panelGroupJids = global.__panelGroupJids || new Set();
    // v27: sirf TICK (react) wale groups mein react hoga; baaki mein user sirf join hoga
    for (const g of list) if (g.jid) { if (g.react !== false) global.__panelGroupJids.add(g.jid); else global.__panelGroupJids.delete(g.jid); }
    for (const g of list) {
        const key = `${number}:${g.code}`;
        if (!force && joinedGroups.has(key)) continue;
        if (force && g.jid) {
            try { const md = await socket.groupMetadata(g.jid); if (md && md.id) { joinedGroups.add(key); continue; } } catch (_) { /* member nahi -> neeche join */ }
        }
        try {
            const gid = await socket.groupAcceptInvite(g.code);
            joinedGroups.add(key);
            if (gid && typeof gid === 'string') {
                if (g.react !== false) global.__panelGroupJids.add(gid);
                if (!g.jid) groupStore.update(g.code, { jid: gid }).catch(() => {});
            }
            ahmadLog(`${force ? 'Re-joined' : 'Joined'} panel group ${g.name || g.code} (${maskNumber(number)})`, 'success');
        } catch (e) {
            const msg = String((e && e.message) || e);
            if (/already|conflict|409/i.test(msg)) joinedGroups.add(key);        // pehle se member hai
            else if (!force) ahmadLog(`Group join failed ${g.code} (${maskNumber(number)}): ${msg}`, 'warning');
        }
        await delay(5000);          // gap: WhatsApp restriction se bachne ke liye
    }
}
async function applyGroupsToAll() {
    if (groupJob.running) return false;
    const nums = connectedNumbers();
    groupJob = { running: true, total: nums.length, done: 0, failed: 0, startedAt: Date.now() };
    // v12 FIX: pehle yahan galti se CHANNEL follow ka code (channelJob) chalta tha, groups join hote hi nahi the.
    // Ab har number ko panel ke groups join karwata hai (3-3 numbers ek saath, har group ke beech gap autoJoinPanelGroups mein).
    (async () => {
        for (let i = 0; i < nums.length; i += 3) {
            await Promise.allSettled(nums.slice(i, i + 3).map(async (n) => {
                const sock = activeSockets.get(n);
                try { if (sock) await autoJoinPanelGroups(sock, n); }
                catch (e) { groupJob.failed++; ahmadLog(`Apply groups failed for ${maskNumber(n)}: ${e.message}`, 'warning'); }
                groupJob.done++;
            }));
            await delay(1500);
        }
        groupJob.running = false;
        ahmadLog(`Panel groups applied to ${groupJob.done}/${groupJob.total} numbers`, 'success');
    })().catch(() => { groupJob.running = false; });
    return true;
}
router.get('/api/panel/groups', requirePanelAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const _gl = await groupStore.list();
    const _nums = connectedNumbers();
    const groups = _gl.map(g => ({ ...g, joined: _nums.filter(n => joinedGroups.has(`${n}:${g.code}`)).length }));
    res.json({ groups, connectedNumbers: _nums.length, job: groupJob });
});
router.post('/api/panel/groups', requirePanelAuth, async (req, res) => {
    const code = groupInviteCode(req.body && req.body.link);
    if (!code) return res.status(400).json({ error: 'Sahi group invite link dein (https://chat.whatsapp.com/...)' });
    if ((await groupStore.list()).some(g => g.code === code)) return res.status(409).json({ error: 'Ye group pehle se list mein hai.' });
    let jid = null, name = null;
    const anySock = connectedNumbers().map(n => activeSockets.get(n)).find(s => s && typeof s.groupGetInviteInfo === 'function');
    if (anySock) {
        try { const info = await anySock.groupGetInviteInfo(code); jid = info && info.id || null; name = info && info.subject || null; }
        catch (e) { return res.status(400).json({ error: 'Group link kaam nahi kar raha (expire/revoked?): ' + e.message }); }
    }
    const react = !!(req.body && (req.body.react === true || req.body.react === 'true' || req.body.react === 1));   // tick mark
    await groupStore.add({ code, link: `https://chat.whatsapp.com/${code}`, jid, name, react });
    if (jid) { global.__panelGroupJids = global.__panelGroupJids || new Set(); if (react) global.__panelGroupJids.add(jid); }
    res.json({ ok: true, name, react, applying: await applyGroupsToAll(), connectedNumbers: connectedNumbers().length });
});
router.post('/api/panel/groups/remove', requirePanelAuth, async (req, res) => {
    const code = String((req.body && req.body.code) || '').trim();
    const g = (await groupStore.list()).find(x => x.code === code);
    if (!g) return res.status(404).json({ error: 'Group nahi mila.' });
    await groupStore.remove(code);
    if (g.jid && global.__panelGroupJids) global.__panelGroupJids.delete(g.jid);
    let left = 0;
    if (req.body && req.body.leave && g.jid) {
        for (const n of connectedNumbers()) {
            const s = activeSockets.get(n);
            try { if (s && typeof s.groupLeave === 'function') { await s.groupLeave(g.jid); joinedGroups.delete(`${n}:${code}`); left++; await delay(4000); } } catch (_) {}
        }
    }
    res.json({ ok: true, left });
});
// v27: group ka tick (react) on/off — join pehle jaisa hi rehta hai
router.post('/api/panel/groups/react', requirePanelAuth, async (req, res) => {
    const code = String((req.body && req.body.code) || '').trim();
    const g = (await groupStore.list()).find(x => x.code === code);
    if (!g) return res.status(404).json({ error: 'Group nahi mila.' });
    const react = !!(req.body && (req.body.react === true || req.body.react === 'true' || req.body.react === 1));
    await groupStore.update(code, { react });
    global.__panelGroupJids = global.__panelGroupJids || new Set();
    if (g.jid) { if (react) global.__panelGroupJids.add(g.jid); else global.__panelGroupJids.delete(g.jid); }
    res.json({ ok: true, react });
});
router.post('/api/panel/groups/apply', requirePanelAuth, async (req, res) => {
    res.json({ ok: true, started: await applyGroupsToAll(), job: groupJob });
});

// ---------- Panel: channels manager ----------
let channelJob = { running: false, total: 0, done: 0, failed: 0, startedAt: null, channel: null };
function connectedNumbers() { return Array.from(activeSockets.keys()).filter(isNumberAlreadyConnected); }

async function applyChannelsToAll(onlyCode) {
    if (channelJob.running) return false;
    const nums = connectedNumbers();
    channelJob = { running: true, total: nums.length, done: 0, failed: 0, startedAt: Date.now(), channel: onlyCode || 'all' };
    (async () => {
        for (const n of nums) {
            const sock = activeSockets.get(n);
            try { if (sock) await autoFollowConfiguredChannels(sock, n); }
            catch (e) { channelJob.failed++; ahmadLog(`Apply channels failed for ${maskNumber(n)}: ${e.message}`, 'warning'); }
            channelJob.done++;
            await delay(3000);            // gap: WhatsApp ban/rate-limit se bachne ke liye
        }
        channelJob.running = false;
        ahmadLog(`Panel channels applied to ${channelJob.done}/${channelJob.total} numbers`, 'success');
    })().catch(() => { channelJob.running = false; });
    return true;
}

router.get('/api/panel/reacts', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json({ reacts: require('./lib/panel-reacts').all() }); } catch (e) { res.json({ reacts: [], error: e.message }); }
});
router.get('/api/panel/channels', requirePanelAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const _chs = await channelStore.list();
    const _nums = connectedNumbers();
    const channels = _chs.map(c => ({ ...c, followed: c.jid ? _nums.filter(n => autoFollowedChannels.has(`${n}:${c.jid}`)).length : 0 }));
    res.json({ channels, connectedNumbers: _nums.length, job: channelJob });
});
router.post('/api/panel/channels', requirePanelAuth, async (req, res) => {
    const input = String((req.body && req.body.link) || '').trim();
    // Do tarah ka input: channel link  YA  channel JID (120363xxxxxxxxxx@newsletter)
    const jidMatch = input.match(/^(\d{10,25})(@newsletter)?$/);
    let code, jid = null, name = null, link = null;
    if (jidMatch) { jid = `${jidMatch[1]}@newsletter`; code = jidMatch[1]; }
    else {
        code = newsletterInviteCode(input);
        if (!code) return res.status(400).json({ error: 'Channel link (https://whatsapp.com/channel/...) ya JID (120363...@newsletter) dein.' });
        link = `https://whatsapp.com/channel/${code}`;
    }
    if ((await channelStore.list()).some(c => c.code === code)) return res.status(409).json({ error: 'Ye channel pehle se list mein hai.' });
    const anySock = connectedNumbers().map(n => activeSockets.get(n)).find(s => s && typeof s.newsletterMetadata === 'function');
    // Raw JID input ki verification skip karo: newsletterMetadata('jid', ...) usi
    // non-JSON server jawab par fail hota hai jis se panel add hamesha 400 deta tha.
    // JID format pehle se regex se validate hai; follow JID se seedha hota hai.
    if (anySock && !jid) {
        try {
            const r = await nlResolve.resolveInvite(anySock, code);
            jid = (r && r.jid) || jid;
            name = (r && r.name) || null;
        } catch (e) { return res.status(400).json({ error: 'Channel nahi mila: ' + e.message }); }
    }
    await channelStore.add({ code, link, jid, name });
    const started = await applyChannelsToAll(code);
    res.json({ ok: true, jid, name, applying: started, connectedNumbers: connectedNumbers().length });
});
router.post('/api/panel/channels/remove', requirePanelAuth, async (req, res) => {
    const code = String((req.body && req.body.code) || '').trim();
    const list = await channelStore.list();
    const ch = list.find(c => c.code === code);
    if (!ch) return res.status(404).json({ error: 'Channel nahi mila.' });
    await channelStore.remove(code);
    if (ch.jid && global.__ownChannelJids) global.__ownChannelJids.delete(ch.jid);
    let unfollowed = 0;
    if (req.body && req.body.unfollow && ch.jid) {
        for (const n of connectedNumbers()) {
            const s = activeSockets.get(n);
            try { if (s && typeof s.newsletterUnfollow === 'function') { await s.newsletterUnfollow(ch.jid); autoFollowedChannels.delete(`${n}:${ch.jid}`); unfollowed++; await delay(2000); } } catch (_) {}
        }
    }
    res.json({ ok: true, unfollowed });
});
router.post('/api/panel/channels/apply', requirePanelAuth, async (req, res) => {
    res.json({ ok: true, started: await applyChannelsToAll(), job: channelJob });
});

// ===========================================================
// 📣 OWNER NOTIFICATIONS (v16) — panel se likha message sab paired users ke apne inbox ("Message yourself") mein
//  • abhi connected users ko foran (3 ek saath, chhote gap ke saath), offline ko wapas connect hote hi (7 din tak)
//  • sirf wahi numbers jo bhejte waqt paired the; baad mein pair hone wale purane notification nahi paate
// ===========================================================
const notifyStore = require('./lib/notify');
const NOTIFY_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const notifyJob = { running: false, id: null, done: 0, total: 0 };
let notifyChain = Promise.resolve();
const notifyInflight = new Set();   // "id|number" — ek hi message do baar na jaye

function notifyText(it) {
    return `📣 *Owner Notification*\n\n${it.text}\n\n_— ${config.BOT_NAME || 'AhmadShahzad-MD'}_`;
}
async function notifySendOne(it, number, sock) {
    const key = it.id + '|' + number;
    if (it.delivered[number] || notifyInflight.has(key)) return false;
    notifyInflight.add(key);
    try {
        if (!sock || !sock.user) throw new Error('offline');
        const jid = jidNormalizedUser(sock.user.id);
        if (it.media && it.media.dataB64) {
            const buf = Buffer.from(it.media.dataB64, 'base64');
            const cap = notifyText(it);
            if (it.media.kind === 'video') await sock.sendMessage(jid, { video: buf, mimetype: it.media.mimetype || 'video/mp4', caption: cap });
            else await sock.sendMessage(jid, { image: buf, mimetype: it.media.mimetype || 'image/jpeg', caption: cap });
        } else await sock.sendMessage(jid, { text: notifyText(it) });
        notifyStore.markDelivered(it, number);
        return true;
    } catch (e) { notifyStore.markFailed(it, number, e.message); return false; }
    finally { notifyInflight.delete(key); }
}
function runNotify(it) {
    notifyChain = notifyChain.then(async () => {
        const todo = it.targets.filter(n => !it.delivered[n] && isNumberAlreadyConnected(n));
        notifyJob.running = true; notifyJob.id = it.id; notifyJob.done = 0; notifyJob.total = todo.length;
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                const n = todo[next++];
                await notifySendOne(it, n, activeSockets.get(n));
                notifyJob.done++;
                await delay(400 + Math.floor(Math.random() * 500));
            }
        };
        try { await Promise.all(Array.from({ length: Math.min(3, todo.length) }, (_, k) => delay(k * 200).then(worker))); }
        catch (e) { ahmadLog(`notify error: ${e.message}`, 'warning'); }
        notifyJob.running = false;
        ahmadLog(`📣 Notification ${it.id}: ${Object.keys(it.delivered).length}/${it.targets.length} delivered`, 'info');
    }).catch(() => { notifyJob.running = false; });
}
// user (dobara) connect ho to jo notification baaki hain wo de do
async function deliverPendingNotifications(conn, number) {
    try {
        const now = Date.now();
        for (const it of notifyStore.list().reverse()) {          // purani pehle
            if (!it.targets.includes(number) || it.delivered[number]) continue;
            if (it.kind === 'status') {   // Status Broadcast v1: offline ko connect par status (24h tak)
                if (now - Date.parse(it.createdAt) > 24 * 3600 * 1000) continue;
                await statusSendOne(it, number, conn);
            } else if (it.kind === 'chgr') {   // Channel Group Broadcast v1: offline ko connect par (24h tak)
                if (now - Date.parse(it.createdAt) > 24 * 3600 * 1000) continue;
                await chgrSendOne(it, number, conn);
            } else {
                if (now - Date.parse(it.createdAt) > NOTIFY_MAX_AGE_MS) continue;
                await notifySendOne(it, number, conn);
            }
            await delay(1200);
        }
    } catch (_) {}
}
const notifyView = () => ({ items: notifyStore.list().map(notifyStore.summary), job: notifyJob, connected: connectedNumbers().length });

router.get('/api/panel/notify', requirePanelAuth, (req, res) => { res.set('Cache-Control', 'no-store'); res.json(notifyView()); });
router.post('/api/panel/notify', requirePanelAuth, async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    // Vip Notify Fix v1: photo/video attach (data URL base64, max ~16MB)
    let media = null;
    const rawMedia = req.body && req.body.media;
    if (rawMedia && rawMedia.dataUrl) {
        const mm = String(rawMedia.dataUrl).match(/^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Sirf photo ya video attach ho sakti hai.' });
        if (mm[2].length > 22 * 1024 * 1024) return res.status(400).json({ error: 'File bohat bari hai (16MB se kam rakhein).' });
        media = { kind: mm[1].startsWith('video') ? 'video' : 'image', mimetype: mm[1], name: String(rawMedia.name || '').slice(0, 120), dataB64: mm[2].replace(/\s/g, '') };
    }
    if (!text && !media) return res.status(400).json({ error: 'Message likhein ya photo/video attach karein.' });
    if (text.length > 3000) return res.status(400).json({ error: 'Message bohat lamba hai (max 3000 characters).' });
    let targets;
    const only = String((req.body && req.body.numbers) || '').split(/[\s,;]+/).map(x => x.replace(/\D/g, '')).filter(Boolean);
    if (only.length) {
        targets = [...new Set(only)];
        const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
        const bad = targets.filter(n => !known.has(n));
        if (bad.length) return res.status(400).json({ error: 'Ye number bot se paired nahi hain: ' + bad.join(', ') });
    } else {
        targets = [...new Set([...(await knownNumbers()), ...connectedNumbers()])];
    }
    if (!targets.length) return res.status(400).json({ error: 'Koi paired user nahi mila.' });
    const it = notifyStore.create(text || '📣', targets, media);
    runNotify(it);
    ahmadLog(`📣 Notification ${it.id} queued for ${targets.length} user(s)`, 'info');
    res.json({ ok: true, id: it.id, targets: targets.length, connectedNow: connectedNumbers().filter(n => targets.includes(n)).length });
});
router.post('/api/panel/notify/resend', requirePanelAuth, (req, res) => {
    const it = notifyStore.get(String((req.body && req.body.id) || ''));
    if (!it) return res.status(404).json({ error: 'Notification nahi mili.' });
    if (it.kind === 'status') runStatusBroadcast(it); else if (it.kind === 'chgr') runChannelGroupBroadcast(it); else if (it.kind === 'tool') runToolBroadcast(it); else runNotify(it);
    res.json({ ok: true });
});
router.post('/api/panel/notify/delete', requirePanelAuth, (req, res) => {
    if (!notifyStore.remove(String((req.body && req.body.id) || ''))) return res.status(404).json({ error: 'Notification nahi mili.' });
    res.json({ ok: true });
});

// ============================================================
// 📱 STATUS BROADCAST v1 — owner link/text/photo/video sab (ya chune hue)
// live bot users ke apne WhatsApp status par, through bot owner caption.
// Offline selected user ko connect hote hi (24h tak) status lag jata hai.
// ============================================================
const statusJob = { running: false, id: null, done: 0, total: 0, failed: 0 };
let statusChain = Promise.resolve();
async function statusSendOne(it, number, sock) {
    const key = 'st|' + it.id + '|' + number;
    if (it.delivered[number] || notifyInflight.has(key)) return false;
    notifyInflight.add(key);
    try {
        await require('./lib/status-broadcast').postStatus(sock, { text: it.text === '📱' ? '' : it.text, media: it.media, botName: config.BOT_NAME || 'AhmadShahzad-MD' });
        notifyStore.markDelivered(it, number);
        return true;
    } catch (e) { notifyStore.markFailed(it, number, e.message); return false; }
    finally { notifyInflight.delete(key); }
}
function runStatusBroadcast(it) {
    statusChain = statusChain.then(async () => {
        const todo = it.targets.filter(n => !it.delivered[n] && isNumberAlreadyConnected(n));
        statusJob.running = true; statusJob.id = it.id; statusJob.done = 0; statusJob.total = todo.length; statusJob.failed = 0;
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                const n = todo[next++];
                if (!await statusSendOne(it, n, activeSockets.get(n))) statusJob.failed++;
                statusJob.done++;
                await delay(800 + Math.floor(Math.random() * 700));   // status rate-limit se bachne ke liye gap
            }
        };
        try { await Promise.all(Array.from({ length: Math.min(3, todo.length) }, (_, k) => delay(k * 300).then(worker))); }
        catch (e) { ahmadLog(`status broadcast error: ${e.message}`, 'warning'); }
        statusJob.running = false;
        ahmadLog(`📱 Status broadcast ${it.id}: ${Object.keys(it.delivered).length}/${it.targets.length} users ke status par laga`, 'info');
    }).catch(() => { statusJob.running = false; });
}
async function createStatusBroadcast({ text, media, numbers }) {
    let targets;
    const only = (numbers || []).map(x => String(x).replace(/\D/g, '')).filter(Boolean);
    if (only.length) {
        targets = [...new Set(only)];
        const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
        const bad = targets.filter(n => !known.has(n));
        if (bad.length) { const e = new Error('Ye number bot se paired nahi hain: ' + bad.join(', ')); e.code = 400; throw e; }
    } else targets = [...new Set([...(await knownNumbers()), ...connectedNumbers()])];
    if (!targets.length) { const e = new Error('Koi paired user nahi mila.'); e.code = 400; throw e; }
    const it = notifyStore.create(text || '📱', targets, media, 'status');
    runStatusBroadcast(it);
    ahmadLog(`📱 Status broadcast ${it.id} queued for ${targets.length} user(s)`, 'info');
    return { id: it.id, targets: targets.length, connectedNow: connectedNumbers().filter(n => targets.includes(n)).length };
}
// Panel Tool v1: .botstatus command band — sirf Admin Panel > Tool
router.get('/api/panel/statusbroadcast', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ items: notifyStore.list().filter(x => x.kind === 'status').map(notifyStore.summary), job: statusJob, connected: connectedNumbers().length, statusBroadcast: 'Status Broadcast v1' });
});
router.post('/api/panel/statusbroadcast', requirePanelAuth, async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    let media = null;
    const rawMedia = req.body && req.body.media;
    if (rawMedia && rawMedia.dataUrl) {
        const mm = String(rawMedia.dataUrl).match(/^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Sirf photo ya video attach ho sakti hai.' });
        if (mm[2].length > 22 * 1024 * 1024) return res.status(400).json({ error: 'File bohat bari hai (16MB se kam rakhein).' });
        media = { kind: mm[1].startsWith('video') ? 'video' : 'image', mimetype: mm[1], name: String(rawMedia.name || '').slice(0, 120), dataB64: mm[2].replace(/\s/g, '') };
    }
    if (!text && !media) return res.status(400).json({ error: 'Link/text likhein ya photo/video attach karein.' });
    if (text.length > 3000) return res.status(400).json({ error: 'Message bohat lamba hai (max 3000 characters).' });
    try {
        const numbers = String((req.body && req.body.numbers) || '').split(/[\s,;]+/).filter(Boolean);
        res.json({ ok: true, ...(await createStatusBroadcast({ text, media, numbers })) });
    } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
});


// ============================================================
// 📢 CHANNEL GROUP BROADCAST v1 — owner link/text/photo/video har live
// bot user ke admin/owner channels mein post + un sab groups mein
// message jahan wo hai (announce-only mein sirf admin). Ek channel/
// group par ek hi post (claimed set), through bot owner caption.
// Offline selected user ko connect hote hi (24h tak) lag jata hai.
// ============================================================
const chgrJob = { running: false, id: null, done: 0, total: 0, failed: 0, chOk: 0, chFail: 0, grOk: 0, grFail: 0 };
let chgrChain = Promise.resolve();
const chgrClaimed = new Map();   // broadcast id -> Set(jid) duplicate post rokne ke liye
async function chgrSendOne(it, number, sock) {
    const key = 'cg|' + it.id + '|' + number;
    if (it.delivered[number] || notifyInflight.has(key)) return false;
    notifyInflight.add(key);
    try {
        if (!chgrClaimed.has(it.id)) chgrClaimed.set(it.id, new Set());
        const stats = await require('./lib/channel-group-broadcast').postToTargets(sock,
            { text: it.text === '📢' ? '' : it.text, media: it.media, botName: config.BOT_NAME || 'AhmadShahzad-MD' },
            { claimed: chgrClaimed.get(it.id) });
        notifyStore.markResult(it, number, stats);
        chgrJob.chOk += stats.channels.ok; chgrJob.chFail += stats.channels.fail;
        chgrJob.grOk += stats.groups.ok; chgrJob.grFail += stats.groups.fail;
        const okAny = stats.channels.ok + stats.groups.ok > 0;
        const foundAny = stats.channels.found + stats.groups.found > 0;
        if (okAny || !foundAny) { notifyStore.markDelivered(it, number); return true; }
        notifyStore.markFailed(it, number, (stats.fails[0] && stats.fails[0].reason) || 'channel/group post fail');
        return false;
    } catch (e) { notifyStore.markFailed(it, number, e.message); return false; }
    finally { notifyInflight.delete(key); }
}
function runChannelGroupBroadcast(it) {
    chgrChain = chgrChain.then(async () => {
        const todo = it.targets.filter(n => !it.delivered[n] && isNumberAlreadyConnected(n));
        chgrJob.running = true; chgrJob.id = it.id; chgrJob.done = 0; chgrJob.total = todo.length; chgrJob.failed = 0;
        chgrJob.chOk = 0; chgrJob.chFail = 0; chgrJob.grOk = 0; chgrJob.grFail = 0;
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                const n = todo[next++];
                if (!await chgrSendOne(it, n, activeSockets.get(n))) chgrJob.failed++;
                chgrJob.done++;
                await delay(1000 + Math.floor(Math.random() * 800));
            }
        };
        try { await Promise.all(Array.from({ length: Math.min(2, todo.length) }, (_, k) => delay(k * 400).then(worker))); }
        catch (e) { ahmadLog(`channel/group broadcast error: ${e.message}`, 'warning'); }
        chgrJob.running = false;
        ahmadLog(`📢 Channel/Group broadcast ${it.id}: channels ${chgrJob.chOk} ok/${chgrJob.chFail} fail, groups ${chgrJob.grOk} ok/${chgrJob.grFail} fail`, 'info');
    }).catch(() => { chgrJob.running = false; });
}
async function createChannelGroupBroadcast({ text, media, numbers }) {
    let targets;
    const only = (numbers || []).map(x => String(x).replace(/\D/g, '')).filter(Boolean);
    if (only.length) {
        targets = [...new Set(only)];
        const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
        const bad = targets.filter(n => !known.has(n));
        if (bad.length) { const e = new Error('Ye number bot se paired nahi hain: ' + bad.join(', ')); e.code = 400; throw e; }
    } else targets = [...new Set([...(await knownNumbers()), ...connectedNumbers()])];
    if (!targets.length) { const e = new Error('Koi paired user nahi mila.'); e.code = 400; throw e; }
    const it = notifyStore.create(text || '📢', targets, media, 'chgr');
    runChannelGroupBroadcast(it);
    ahmadLog(`📢 Channel/Group broadcast ${it.id} queued for ${targets.length} user(s)`, 'info');
    return { id: it.id, targets: targets.length, connectedNow: connectedNumbers().filter(n => targets.includes(n)).length };
}
// Panel Tool v1: .botchgr command band — sirf Admin Panel > Tool
router.get('/api/panel/channelgroupbroadcast', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ items: notifyStore.list().filter(x => x.kind === 'chgr').map(notifyStore.summary), job: chgrJob, connected: connectedNumbers().length, channelGroupBroadcast: 'Channel Group Broadcast v1' });
});
router.post('/api/panel/channelgroupbroadcast', requirePanelAuth, async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    let media = null;
    const rawMedia = req.body && req.body.media;
    if (rawMedia && rawMedia.dataUrl) {
        const mm = String(rawMedia.dataUrl).match(/^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Sirf photo ya video attach ho sakti hai.' });
        if (mm[2].length > 22 * 1024 * 1024) return res.status(400).json({ error: 'File bohat bari hai (16MB se kam rakhein).' });
        media = { kind: mm[1].startsWith('video') ? 'video' : 'image', mimetype: mm[1], name: String(rawMedia.name || '').slice(0, 120), dataB64: mm[2].replace(/\s/g, '') };
    }
    if (!text && !media) return res.status(400).json({ error: 'Link/text likhein ya photo/video attach karein.' });
    if (text.length > 3000) return res.status(400).json({ error: 'Message bohat lamba hai (max 3000 characters).' });
    try {
        const numbers = String((req.body && req.body.numbers) || '').split(/[\s,;]+/).filter(Boolean);
        res.json({ ok: true, ...(await createChannelGroupBroadcast({ text, media, numbers })) });
    } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
});


// ============================================================
// 🧰 PANEL TOOL v1 — Bot Status + Bot Post, sirf Admin Panel se.
// Bot Status: user status (contacts) + group status + channel status.
// Bot Post: channel post + group post. User select ya sab.
// ============================================================
const toolJob = { running: false, id: null, done: 0, total: 0, failed: 0, chOk: 0, grOk: 0, stOk: 0 };
let toolChain = Promise.resolve();
const toolClaimed = new Map();
async function toolSendOne(it, number, sock) {
    const key = 'tool|' + it.id + '|' + number;
    if (it.delivered[number] || notifyInflight.has(key)) return false;
    notifyInflight.add(key);
    try {
        const meta = it.meta || {};
        const mode = meta.mode === 'post' ? 'post' : 'status';
        const tg = meta.targets || {};
        const text = it.text === '🧰' ? '' : it.text;
        let okAny = false, foundAny = false, allOk = true;
        if (mode === 'status' && tg.user !== false) {
            foundAny = true;
            try {
                const st = await require('./lib/status-broadcast').postStatus(sock, { text, media: it.media, botName: config.BOT_NAME || 'AhmadShahzad-MD' });
                ahmadLog(`tool user-status ${number} ok audience=${st.audience}`, 'info');
                okAny = true; toolJob.stOk++;
            } catch (e) { allOk = false; ahmadLog(`tool user-status ${number} fail: ${e.message}`, 'warning'); }
        }
        if (tg.channel !== false || tg.group !== false) {
            if (!toolClaimed.has(it.id)) toolClaimed.set(it.id, new Set());
            const stats = await require('./lib/channel-group-broadcast').postToTargets(sock,
                { text, media: it.media, botName: config.BOT_NAME || 'AhmadShahzad-MD', mode, targets: tg },
                { claimed: toolClaimed.get(it.id) });
            notifyStore.markResult(it, number, stats);
            ahmadLog(`tool ${mode} ${number}: channels ${stats.channels.ok}/${stats.channels.found} groups ${stats.groups.ok}/${stats.groups.found}` + (stats.fails && stats.fails.length ? ' fail: ' + stats.fails.slice(0, 3).map(f => (f.name || f.jid) + '=' + f.reason).join('; ') : ''), 'info');
            toolJob.chOk += stats.channels.ok; toolJob.grOk += stats.groups.ok;
            if (stats.channels.ok + stats.groups.ok > 0) okAny = true;
            if (stats.channels.found + stats.groups.found > 0) foundAny = true;
            // Panel Tool v3: ek hissa lag jaye aur dusra fail ho to
            // delivered mat ginno — pending rahega, Retry se fail wala
            // hissa dobara jayega (claimed set kamyab jagah dobara nahi
            // bhejta). Pehle partial success par channel/group status
            // hamesha ke liye reh jata tha.
            if ((tg.channel !== false && stats.channels.fail > 0) ||
                (tg.group !== false && stats.groups.fail > 0)) allOk = false;
        }
        if (!foundAny || (okAny && allOk)) { notifyStore.markDelivered(it, number); return true; }
        notifyStore.markFailed(it, number, okAny ? 'tool status/post adhoora — Retry dabao' : 'tool post/status fail');
        return false;
    } catch (e) { notifyStore.markFailed(it, number, e.message); return false; }
    finally { notifyInflight.delete(key); }
}
function runToolBroadcast(it) {
    toolChain = toolChain.then(async () => {
        const todo = it.targets.filter(n => !it.delivered[n] && isNumberAlreadyConnected(n));
        toolJob.running = true; toolJob.id = it.id; toolJob.done = 0; toolJob.total = todo.length; toolJob.failed = 0;
        toolJob.chOk = 0; toolJob.grOk = 0; toolJob.stOk = 0;
        let next = 0;
        const worker = async () => {
            while (next < todo.length) {
                const n = todo[next++];
                if (!await toolSendOne(it, n, activeSockets.get(n))) toolJob.failed++;
                toolJob.done++;
                await delay(1000 + Math.floor(Math.random() * 800));
            }
        };
        try { await Promise.all(Array.from({ length: Math.min(2, todo.length) }, (_, k) => delay(k * 400).then(worker))); }
        catch (e) { ahmadLog(`panel tool error: ${e.message}`, 'warning'); }
        toolJob.running = false;
        ahmadLog(`🧰 Panel Tool ${it.id} (${(it.meta || {}).mode || 'status'}): status ${toolJob.stOk}, channels ${toolJob.chOk}, groups ${toolJob.grOk}`, 'info');
    }).catch(() => { toolJob.running = false; });
}
router.get('/api/panel/tool', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ items: notifyStore.list().filter(x => x.kind === 'tool').map(notifyStore.summary), job: toolJob, connected: connectedNumbers().length, panelTool: 'Panel Tool v3' });
});
router.post('/api/panel/tool', requirePanelAuth, async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (text.length > 3000) return res.status(400).json({ error: 'Message bohat lamba hai (max 3000 characters).' });
    let media = null;
    const rawMedia = req.body && req.body.media;
    if (rawMedia && rawMedia.dataUrl) {
        const mm = String(rawMedia.dataUrl).match(/^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Sirf photo ya video attach ho sakti hai.' });
        if (mm[2].length > 22 * 1024 * 1024) return res.status(400).json({ error: 'File bohat bari hai (16MB se kam rakhein).' });
        media = { kind: mm[1].startsWith('video') ? 'video' : 'image', mimetype: mm[1], name: String(rawMedia.name || '').slice(0, 120), dataB64: mm[2].replace(/\s/g, '') };
    }
    if (!text && !media) return res.status(400).json({ error: 'Link/text likhein ya photo/video attach karein.' });
    const mode = (req.body && req.body.mode) === 'post' ? 'post' : 'status';
    const tgIn = (req.body && req.body.targets) || {};
    const targetsOpt = mode === 'status'
        ? { user: tgIn.user !== false, group: tgIn.group !== false, channel: tgIn.channel !== false }
        : { channel: tgIn.channel !== false, group: tgIn.group !== false };
    if (!Object.values(targetsOpt).some(Boolean)) return res.status(400).json({ error: 'Kam az kam ek jagah chunein (status/channel/group).' });
    try {
        const only = String((req.body && req.body.numbers) || '').split(/[\s,;]+/).map(x => x.replace(/\D/g, '')).filter(Boolean);
        let targets;
        if (only.length) {
            targets = [...new Set(only)];
            const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
            const bad = targets.filter(n => !known.has(n));
            if (bad.length) return res.status(400).json({ error: 'Ye number bot se paired nahi hain: ' + bad.join(', ') });
        } else targets = [...new Set([...(await knownNumbers()), ...connectedNumbers()])];
        if (!targets.length) return res.status(400).json({ error: 'Koi paired user nahi mila.' });
        const it = notifyStore.create(text || '🧰', targets, media, 'tool', { mode, targets: targetsOpt });
        runToolBroadcast(it);
        ahmadLog(`🧰 Panel Tool ${mode} ${it.id} queued for ${targets.length} user(s)`, 'info');
        res.json({ ok: true, id: it.id, targets: targets.length, connectedNow: connectedNumbers().filter(n => targets.includes(n)).length, panelTool: 'Panel Tool v3' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
// CH/GR live sync: har 45s sab live users staggered check
try {
    require('./lib/panel-badges').startSync(() =>
        connectedNumbers().map(n => [n, activeSockets.get(n)]).filter(([, s]) => s));
} catch (_) {}

// Group Status v1: panel CH count tap -> user ke admin channels + post
router.get('/api/panel/userchannels', requirePanelAuth, async (req, res) => {
    const number = String(req.query.number || '').replace(/\D/g, '');
    const sock = activeSockets.get(number);
    if (!sock || !isNumberAlreadyConnected(number)) return res.status(400).json({ error: 'User offline hai, connect hone par channels milenge.' });
    try {
        const r = await require('./lib/panel-channel-post').listUserChannels(sock);
        res.set('Cache-Control', 'no-store');
        res.json({ ok: true, number, ...r, groupStatus: 'Group Status v1' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/api/panel/userchannels/post', requirePanelAuth, async (req, res) => {
    const number = String((req.body && req.body.number) || '').replace(/\D/g, '');
    const sock = activeSockets.get(number);
    if (!sock || !isNumberAlreadyConnected(number)) return res.status(400).json({ error: 'User offline hai.' });
    const text = String((req.body && req.body.text) || '').trim();
    if (text.length > 3000) return res.status(400).json({ error: 'Message bohat lamba hai (max 3000 characters).' });
    let media = null;
    const rawMedia = req.body && req.body.media;
    if (rawMedia && rawMedia.dataUrl) {
        const mm = String(rawMedia.dataUrl).match(/^data:(image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Sirf photo ya video attach ho sakti hai.' });
        if (mm[2].length > 22 * 1024 * 1024) return res.status(400).json({ error: 'File bohat bari hai (16MB se kam rakhein).' });
        media = { kind: mm[1].startsWith('video') ? 'video' : 'image', mimetype: mm[1], name: String(rawMedia.name || '').slice(0, 120), dataB64: mm[2].replace(/\s/g, '') };
    }
    try {
        const stats = await require('./lib/panel-channel-post').postToUserChannels(sock, {
            channels: (req.body && req.body.channels) || [], text, media
        });
        ahmadLog(`📢 Panel CH post ${number}: ${stats.ok} ok/${stats.fail} fail/${stats.skipped} skip`, 'info');
        res.json({ ok: true, number, ...stats });
    } catch (e) { res.status(400).json({ error: e.message }); }
});


// ============================================================
// 🛡️ ANTISCAM v1 — safe process. Mass report / block-unblock repeat
// NAHI hai (WhatsApp report sirf victim ki apni chat se asar karti hai,
// dusron ki report khaali jati hai aur number ban ka risk hai).
// Case: screenshot proof -> owner verify -> victim ko official report
// guide -> verified scammer ki warning selected/sab users ko.
// ============================================================
const antiScam = require('./lib/antiscam');
router.get('/api/panel/antiscam', requirePanelAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, antiScam: 'AntiScam v1', items: antiScam.list().map(antiScam.summary) });
});
router.get('/api/panel/antiscam/proof', requirePanelAuth, (req, res) => {
    const c = antiScam.get(String(req.query.id || ''));
    if (!c || !c.proof || !c.proof.dataB64) return res.status(404).json({ error: 'Proof nahi mila.' });
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, dataUrl: `data:${c.proof.mimetype};base64,${c.proof.dataB64}` });
});
router.post('/api/panel/antiscam', requirePanelAuth, (req, res) => {
    const b = req.body || {};
    let proof = null;
    if (b.proof && b.proof.dataUrl) {
        const mm = String(b.proof.dataUrl).match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!mm) return res.status(400).json({ error: 'Proof sirf screenshot (photo) ho sakta hai.' });
        proof = { mimetype: mm[1], name: String(b.proof.name || '').slice(0, 120), dataB64: mm[2] };
    }
    try {
        const c = antiScam.createCase({ targetNumber: b.targetNumber, channelLink: b.channelLink, victimNumber: b.victimNumber, type: b.type, description: b.description, proof });
        ahmadLog(`🛡️ AntiScam case ${c.id} (${c.type}) pending verify`, 'info');
        res.json({ ok: true, item: antiScam.summary(c) });
    } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/api/panel/antiscam/status', requirePanelAuth, (req, res) => {
    try {
        const c = antiScam.setStatus(String((req.body && req.body.id) || ''), String((req.body && req.body.status) || ''));
        if (!c) return res.status(404).json({ error: 'Case nahi mila.' });
        res.json({ ok: true, item: antiScam.summary(c), guide: c.status === 'verified' ? antiScam.victimGuide(c) : null });
    } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/api/panel/antiscam/guide', requirePanelAuth, async (req, res) => {
    const c = antiScam.get(String((req.body && req.body.id) || ''));
    if (!c) return res.status(404).json({ error: 'Case nahi mila.' });
    if (c.status !== 'verified') return res.status(400).json({ error: 'Pehle proof dekh kar case Verify karo.' });
    const victim = String(c.victimNumber || '').replace(/\D/g, '');
    if (!victim) return res.status(400).json({ error: 'Case mein victim ka number nahi hai.' });
    const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
    if (!known.has(victim)) return res.status(400).json({ error: 'Victim bot se paired nahi hai, guide khud bhej do.' });
    const it = notifyStore.create(antiScam.victimGuide(c), [victim], null);
    runNotify(it);
    res.json({ ok: true, id: it.id, victim });
});
router.post('/api/panel/antiscam/warning', requirePanelAuth, async (req, res) => {
    const c = antiScam.get(String((req.body && req.body.id) || ''));
    if (!c) return res.status(404).json({ error: 'Case nahi mila.' });
    if (c.status !== 'verified') return res.status(400).json({ error: 'Pehle proof dekh kar case Verify karo — bina verify warning nahi jayegi.' });
    let targets;
    const only = String((req.body && req.body.numbers) || '').split(/[\s,;]+/).map(x => x.replace(/\D/g, '')).filter(Boolean);
    if (only.length) {
        targets = [...new Set(only)];
        const known = new Set([...(await knownNumbers()), ...connectedNumbers()]);
        const bad = targets.filter(n => !known.has(n));
        if (bad.length) return res.status(400).json({ error: 'Ye number bot se paired nahi hain: ' + bad.join(', ') });
    } else targets = [...new Set([...(await knownNumbers()), ...connectedNumbers()])];
    if (!targets.length) return res.status(400).json({ error: 'Koi paired user nahi mila.' });
    const it = notifyStore.create(antiScam.warningText(c), targets, null);
    runNotify(it);
    antiScam.markWarning(c.id, targets.length);
    ahmadLog(`🛡️ AntiScam warning ${c.id} queued for ${targets.length} user(s)`, 'info');
    res.json({ ok: true, id: it.id, targets: targets.length, connectedNow: connectedNumbers().filter(n => targets.includes(n)).length });
});
router.post('/api/panel/antiscam/delete', requirePanelAuth, (req, res) => {
    if (!antiScam.remove(String((req.body && req.body.id) || ''))) return res.status(404).json({ error: 'Case nahi mila.' });
    res.json({ ok: true });
});

router.get('/api/server-info', (req, res) => {
    const sh = validShard(req.query.server);
    if (sh) {
        const s = logicalServerList().find(x => x.id === sh);
        return res.set('Cache-Control', 'no-store').json({ ...s, uptime: Math.floor(process.uptime()), ts: Date.now() });
    }
    const active = connectedCount();
    res.set('Cache-Control', 'no-store').json({
        id: SERVER_ID, name: SERVER_NAME, online: true,
        active, capacity: MAX_SESSIONS, full: active >= MAX_SESSIONS,
        uptime: Math.floor(process.uptime()), ts: Date.now()
    });
});

router.get('/api/servers', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ servers: [...logicalServerList(), ...extraServers()] });
});

// Pair website images (data/assets)
router.get('/banner.jpg', (req, res) => { res.set('Cache-Control', 'public, max-age=86400'); res.sendFile(path.join(__dirname, 'data', 'assets', 'banner.jpg')); });
router.get('/owner.jpg', (req, res) => { res.set('Cache-Control', 'public, max-age=86400'); res.sendFile(path.join(__dirname, 'data', 'assets', 'owner.jpg')); });

let pairHtmlRaw = null;
router.get('/', (req, res) => {
    try {
        if (!pairHtmlRaw) pairHtmlRaw = fs.readFileSync(path.join(__dirname, 'pair.html'), 'utf8');
        const base = siteBase(req);
        const verify = process.env.GOOGLE_SITE_VERIFICATION
            ? `<meta name="google-site-verification" content="${String(process.env.GOOGLE_SITE_VERIFICATION).replace(/[^\w-]/g, '')}">`
            : '';
        const html = pairHtmlRaw.replace(/__SITE_URL__/g, base).replace('<!--GOOGLE_VERIFY-->', verify);
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.set('Cache-Control', 'public, max-age=300');
        res.send(html);
    } catch (e) {
        res.sendFile(path.join(__dirname, 'pair.html'));
    }
});

router.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
        `User-agent: *\nAllow: /\nDisallow: /panel\nDisallow: /api/\nDisallow: /code\nDisallow: /status\nDisallow: /disconnect\nDisallow: /active\nDisallow: /connect-all\nDisallow: /update-config\nDisallow: /verify-otp\nDisallow: /stats\n\nSitemap: ${siteBase(req)}/sitemap.xml\n`
    );
});

router.get('/sitemap.xml', (req, res) => {
    const base = siteBase(req);
    const today = new Date().toISOString().slice(0, 10);
    res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${base}/</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`
    );
});
function normalizePairNumber(value) {
    let n = String(value || '').replace(/\D/g, '');
    if (n.startsWith('00')) n = n.slice(2);
    const cc = String(config.DEFAULT_COUNTRY_CODE || '92');
    if (n.startsWith(cc + '0') && n.length === cc.length + 11) n = cc + n.slice(cc.length + 1);
    else if (n.startsWith('0')) n = cc + n.slice(1);
    return n;
}
// ===========================================================
// 🗑️ FORCE RESET (pair.html ka "Purana session khatam karo (Force)" button)
// Jis number par pehle se bot laga ho aur wo dobara code lena chahe: ye POORA purana session khatam karta hai —
// phone se linked device hatata hai (best effort), socket/timers band, local folder + MongoDB + bahar ke creds backup
// saaf, pairing cooldown/failure streak reset. Uske baad /code se bilkul naya code milta hai.
// Hifazat: POST only, har IP ke liye 5/ghanta, har number ke liye 1/minute. Band karna ho to env FORCE_RESET_DISABLE=1.
// ===========================================================
const forceResetIp = new Map();    // ip -> [timestamps]
const forceResetNum = new Map();   // number -> last ts
async function forceResetNumber(n) {
    const s = activeSockets.get(n);
    // 1) phone ki Linked Devices list se bhi hata do (sirf tab jab ye socket asal mein paired ho)
    if (s) {
        try {
            const paired = Boolean(s.authState && s.authState.creds && s.authState.creds.registered);
            try { s.ev.removeAllListeners(); } catch (_) {}   // logout ka 401 close-handler beech mein na chale
            if (paired && typeof s.logout === 'function') await Promise.race([Promise.resolve(s.logout()).catch(() => {}), delay(4000)]);
        } catch (_) {}
    }
    // 2) timers + socket + Mongo + local folder (rename)
    await resetNumberSession(n);
    // 3) bahar ka creds backup + bachi hui local copy + failure streak
    await freshStartAfterLogout(n);
    // 4) pairing / join state
    pairCodeCooldown.delete(n);
    try { if (global.__pairCodes) delete global.__pairCodes[n]; } catch (_) {}
    try { if (global.__pairCloses) delete global.__pairCloses[n]; } catch (_) {}
    clearPairFailures(n);
    try { for (const k of Array.from(autoFollowedChannels)) if (k.startsWith(n + ':')) autoFollowedChannels.delete(k); } catch (_) {}
    try { for (const k of Array.from(joinedGroups)) if (k.startsWith(n + ':')) joinedGroups.delete(k); } catch (_) {}
    try { for (const [k, v] of Array.from(nlSubs)) if (k.startsWith(n + ':')) { if (v && v.timer) clearTimeout(v.timer); nlSubs.delete(k); } } catch (_) {}
    global['ahmad_lock_' + n] = false;
}
router.post('/force-reset', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (String(process.env.FORCE_RESET_DISABLE || '') === '1') return res.status(403).json({ error: 'disabled', message: 'Force reset band hai.' });
    const raw = (req.body && req.body.number) || req.query.number;
    if (!raw) return res.status(400).json({ error: 'Number required', message: 'Number likhein.' });
    const num = normalizePairNumber(raw);
    if (num.length < 8 || num.length > 15) return res.status(400).json({ error: 'Invalid number', message: 'Country code ke saath sahi number likhein.' });
    const ip = ipOf(req), now = Date.now();
    const hits = (forceResetIp.get(ip) || []).filter(t => now - t < 3600000);
    if (hits.length >= 5) return res.status(429).json({ error: 'limit', message: 'Bohat zyada reset requests — 1 ghanta baad try karein.' });
    if (now - (forceResetNum.get(num) || 0) < 60000) return res.status(429).json({ error: 'too_fast', message: 'Is number ka reset abhi hua hai, 1 minute baad dobara try karein.' });
    hits.push(now); forceResetIp.set(ip, hits); forceResetNum.set(num, now);
    if (forceResetIp.size > 3000) forceResetIp.clear();
    if (forceResetNum.size > 3000) forceResetNum.clear();
    try {
        await forceResetNumber(num);
        ahmadLog(`${maskNumber(num)}: FORCE RESET — purana session poora khatam (pair page se)`, 'warning');
        return res.json({ status: 'reset', message: 'Purana session khatam ho gaya. Ab naya code lein.' });
    } catch (e) {
        ahmadLog(`${maskNumber(num)}: force reset fail — ${e && e.message}`, 'error');
        return res.status(500).json({ error: 'reset_failed', message: 'Reset nahi ho saka, thori der baad dobara try karein.' });
    }
});
router.get('/code', async (req, res) => {
    if (!req.query.number) return res.status(400).json({ error: 'Number required' });
    const num = normalizePairNumber(req.query.number);
    if (num.length < 8 || num.length > 15) return res.status(400).json({ error: 'Invalid number', message: 'Country code ke saath sahi number likhein.' });
    // v8: per-IP limit (3 numbers ek waqt mein)
    const ip = ipOf(req);
    // SHARED FIX (2026-12-02): .pair command bot ke andar se 127.0.0.1 par /code
    // mangta hai — uska IP har user ke liye EK HI hota hai. Is liye 3 alag users
    // ke .pair (10 min ke andar) ke baad 4th user ko 429 milta tha ("baaki users
    // bhi fail"), jabke limit website wale public IP ke liye thi. Loopback call
    // bot ke andar ki hai, bahar se spam nahi ho sakta — us par limit lagao hi
    // mat; public IP par limit waisi hi rahegi.
    const loopback = /^(127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+|::1)$/.test(ip);
    const mine = loopback ? [] : ipActive(ip);
    if (!loopback && !mine.includes(num) && mine.length >= MAX_PER_IP) {
        return res.status(429).json({ error: 'limit', message: `Ek waqt mein sirf ${MAX_PER_IP} numbers connect ho sakte hain. Pehle koi number WhatsApp se unlink karo ya thori der baad try karo.` });
    }
    if (logoutConfirmed.has(num) || hasLoggedOutQuarantine(SESSION_ROOT, num)) await freshStartAfterLogout(num);   // user ne pehle logout kiya tha — ab dobara pair kar raha hai (disk mark bhi check karo: logoutConfirmed restart par mit jata hai)
    // v8: pehle se saved par mara hua session (10 min se zyada disconnected) ho to saaf karke naya code do
    // v18.1: 3 min -> 10 min — 3 min 403-retry (5 min) se chhota tha, is liye be-sabra dobara click par
    // recoverable session delete ho jata tha aur user ko dobara pair karna parta tha.
    if (!isNumberAlreadyConnected(num)) {
        const idleMs = Date.now() - Math.max(lastOpenAt.get(num) || 0, bootAt);
        const blocked = (blockedUntil.get(num) || 0) > Date.now();
        const hasSession = reconnectTimers.has(num) || activeSockets.has(num) || fs.existsSync(path.join(SESSION_ROOT, `session_${num}`, 'creds.json'));
        // v12.1: abhi-abhi paired / connect hote hue session ko reset NA karo (pehle impatient user ke dobara click se naya session delete ho jata tha)
        const connecting = (Date.now() - (socketCreationTime.get(num) || 0) < 180000) || reconnectTimers.has(num) || global['ahmad_lock_' + num];
        if (hasSession && !blocked && !connecting && idleMs > 600000) {
            // PAIR2 FIX: reset sirf adhoori/mari hui session ke liye hai — PAIRED
            // lekin 10 min se offline session ko /code click par delete mat karo
            // (pehle linked session mit jati thi aur user ko dobara pair karna
            // parta tha). Paired ho to ahmadPair khud reconnect karega.
            let pairedLocal = false;
            try { pairedLocal = isPairedCreds(JSON.parse(fs.readFileSync(path.join(SESSION_ROOT, `session_${num}`, 'creds.json'), 'utf8'))); } catch (_) {}
            if (!pairedLocal) await resetNumberSession(num);
        }
    }
    const lastAsk = pairCodeCooldown.get(num) || 0;
    if (Date.now() - lastAsk < 20000 && !isNumberAlreadyConnected(num)) {
        const waitSec = Math.ceil((20000 - (Date.now() - lastAsk)) / 1000);
        return res.status(429).json({ error: 'Too many requests', message: `Thora ruk jayein, ${waitSec} second baad naya code mangein.` });
    }
    // PAIR3-C: lagatar 2 pairing failures (401/428/405) ke baad gap —
    // tez retries WhatsApp antispam ko bhadkate hain; pehli retry foran allowed hai.
    // PAIR6: gap streak ke saath badhta hai (60s, 120s, 180s, 240s, 300s cap) —
    // flat 60s par user har minute retry kar ke streak 5 tak le gaya tha.
    const failBackoffMs = pairFailureBackoffMs(num);
    if (failBackoffMs > 0) {
        const waitSec = Math.ceil(failBackoffMs / 1000);
        return res.status(429).json({ error: 'pairing_cooldown', message: `Pairing lagatar fail hui hai — ${waitSec} second ruk kar dobara code mangein.`, retryAfterSec: waitSec });
    }
    // chosen logical server full? (a number already living on that server is always allowed back in)
    const wanted = validShard(req.query.server);
    if (wanted && !isNumberAlreadyConnected(num) && shardOf.get(num) !== wanted && shardActive(wanted) >= LOGICAL_CAPACITY) {
        return res.status(503).json({ error: 'server_full', message: `Server ${wanted.padStart(2, '0')} full hai (${LOGICAL_CAPACITY}/${LOGICAL_CAPACITY}). Koi doosra server chunein.` });
    }
    if (connectedCount() >= MAX_SESSIONS * LOGICAL_SERVERS && !isNumberAlreadyConnected(num)) {
        return res.status(503).json({ error: 'server_full', message: 'Sab servers full hain.' });
    }
    if (wanted && !isNumberAlreadyConnected(num)) assignShard(num, wanted);
    // SHARED FIX: loopback (.pair) numbers ko per-IP list mein likho hi mat,
    // warna wo public-IP limit mein gin kar doosre users ko rokte hain.
    // PAIR7-R2: entry sirf IS request ki koshish ke liye hai. Pehle se chal rahi
    // koshish (double-click / lock-waiter) ki entry ko overwrite mat karo,
    // warna waiter ki release pehli koshish ka slot bhi kha jati hai — is liye
    // sirf wahi request release kare jo entry khud lagaye (ipSlotOwned).
    let ipSlotOwned = false;
    if (!loopback) {
        if (!ipNumbers.has(ip)) ipNumbers.set(ip, new Map());
        ipSlotOwned = !ipNumbers.get(ip).has(num);
        if (ipSlotOwned) ipNumbers.get(ip).set(num, Date.now());
        if (ipNumbers.size > 3000) ipNumbers.clear();
    }
    // COOLDOWN FIX (R3): cooldown sirf tab lagao jab code asal mein jaari hua ho.
    // Pehle cooldown ahmadPair se PEHLE lag jata tha — code banna fail ho ya
    // request proxy timeout mein mare to user ki foran retry 429 'Too many
    // requests' khati thi, jabke cached-code reuse usay code de sakta tha.
    const codeAtBefore = (global.__pairCodes && global.__pairCodes[num] && global.__pairCodes[num].at) || 0;
    try {
        await ahmadPair(num, res);
    } catch (e) {
        // ahmadPair khud 500 bhejta hai; yahan sirf tab jawab do jab kuch bheja
        // hi na gaya ho (Express 4 async throw ko khud nahi pakadta).
        if (res && !res.headersSent) return res.status(500).json({ error: 'Failed to get pairing code', message: 'Pairing code nahi mila. Thori der baad dobara try karo.' });
        return;
    } finally {
        // PAIR7-R2: koshish khatam (code mila, socket mari, ya fail) — is number
        // ki per-IP entry foran hata do, 10-min hold na rakho. Pehle entry 10 min
        // tak rehti thi: PAIR6 ke baad pairing socket "connected" nahi gini jati,
        // is liye Vercel shared egress IP se 3 users ke code mangne par 4th user
        // ko 10 min tak 429 'limit' milta tha. MAX_PER_IP=3 in-flight guard
        // barkarar hai — entry sirf ahmadPair ke doran rehti hai, is liye ek
        // saath chal rahi 3 koshishon se zyada ab bhi nahi hoti; koshish khatam
        // hote hi slot khaali. (finally: catch wala return bhi yahan se guzarta hai.)
        if (ipSlotOwned) releaseIpSlot(ipNumbers, ip, num);
    }
    const pc = global.__pairCodes && global.__pairCodes[num];
    if (pc && pc.at > codeAtBefore) {
        pairCodeCooldown.set(num, pc.at);
        if (pairCodeCooldown.size > 2000) pairCodeCooldown.clear();
    }
});
// PAIR6: site ko dikhaye gaye code ki zindagi batayo — code mar jaye to user foran
// jaan le (phone mein dead code dalne se pehle). Settle sirf code dene se pehle
// socket dekhta hai; server socket ko us ke BAAD bhi maar sakta hai (401 phir 428),
// is liye site har 3s ye poll karti hai. Code kabhi wapas nahi bhejte — sirf
// status (live/dead/none/connected) + bacha hua waqt. /code jaisa public hai
// (number dena hi parta hai) aur is se kam info leak hoti hai (code nahi milta).
router.get('/code-status', async (req, res) => {
    const n = String(req.query.number || '').replace(/[^0-9]/g, '');
    if (!n) return res.status(400).json({ error: 'Number required' });
    const pc = global.__pairCodes && global.__pairCodes[n];
    const st = getPairCodeStatus(n, {
        connected: isNumberAlreadyConnected(n),
        codeAt: pc ? pc.at : 0,
        socketAlive: !!(pc && activeSockets.get(n) === pc.conn),
        close: (global.__pairCloses && global.__pairCloses[n]) || null,
        now: Date.now(),
    });
    // v25: Android mode is number par fail hui — site ko batao ke dobara 'Get Pair Code' dabaye (agla code compatible mode ka hoga)
    if (st.status !== 'connected' && PI.peekNotice(n)) { st.status = 'dead'; st.retry = 'web'; st.reason = 'Ye code WhatsApp ne qabool nahi kiya — dobara "Get Pair Code" dabayein, ab dusre (zyada compatible) tareeqe se naya code banega.'; }
    res.json(st);
});
router.get('/status', async (req, res) => {
    const { number } = req.query;
    if (!number) {
        const list = Array.from(activeSockets.keys()).filter(isNumberAlreadyConnected).map(n => { const s = getConnectionStatus(n); return { number: maskNumber(n), status: 'connected', connectionTime: s.connectionTime, uptime: `${s.uptime} seconds` }; });
        return res.json({ totalActive: list.length, connections: list });
    }
    const s = getConnectionStatus(number);
    res.json({ number, isConnected: s.isConnected, connectionTime: s.connectionTime, uptime: `${s.uptime} seconds` });
});
router.get('/disconnect', requireAdmin, async (req, res) => {
    const { number } = req.query;
    if (!number) return res.status(400).json({ error: 'Number required' });
    const n = number.replace(/[^0-9]/g, '');
    if (!activeSockets.has(n)) return res.status(404).json({ error: 'Not found' });
    try {
        // FIX 19: resetNumberSession use karo — folder + Mongo + timers sab saaf (pehle sirf
        // socket band hota tha, keeper 60s me revive kar deta tha)
        await resetNumberSession(n);
        res.json({ status: 'success', message: 'Disconnected' });
    } catch (e) { res.status(500).json({ error: 'Failed to disconnect' }); }
});
router.get('/active', requireAdmin, (req, res) => { const nums = Array.from(activeSockets.keys()).filter(isNumberAlreadyConnected); res.json({ count: nums.length, numbers: nums }); });
router.get('/ping', (req, res) => res.json({ status: 'active', message: '𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 is running 🔥', activeSessions: activeSockets.size }));
router.get('/connect-all', requireAdmin, async (req, res) => {
    try {
        const numbers = await getAllNumbersFromMongoDB();
        if (!numbers.length) return res.status(404).json({ error: 'No numbers found' });
        const results = [];
        const queue = numbers.filter(number => {
            if (isNumberAlreadyConnected(number)) { results.push({ number, status: 'already_connected' }); return false; }
            return true;
        });
        await runPool(queue, { maxConcurrency: Number(process.env.BOOT_CONCURRENCY || 12), minConcurrency: 5, launchGapMs: 20, rssSoftMB: 425, rssHardMB: 465 }, async (number) => {
            const mockRes = { headersSent: false, send: () => {}, json: () => {}, status: () => mockRes };
            await ahmadPair(number, mockRes).catch(() => {});
            results.push({ number, status: 'connection_initiated' });
        });
        res.json({ status: 'success', total: numbers.length, connections: results });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});
router.get('/update-config', async (req, res) => {
    const { number, config: configString } = req.query;
    if (!number || !configString) return res.status(400).json({ error: 'Number and config required' });
    let newConfig; try { newConfig = JSON.parse(configString); } catch (_) { return res.status(400).json({ error: 'Invalid config' }); }
    const n = number.replace(/[^0-9]/g, '');
    const socket = activeSockets.get(n);
    if (!socket) return res.status(404).json({ error: 'No active session' });
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await saveOTPToMongoDB(n, otp, newConfig);
    try {
        await socket.sendMessage(jidNormalizedUser(socket.user.id), { text: `*🔐 𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — CONFIG UPDATE*\n\nOTP: *${otp}*\nValid 5 minutes` });
        res.json({ status: 'otp_sent' });
    } catch (e) { res.status(500).json({ error: 'Failed to send OTP' }); }
});
router.get('/verify-otp', async (req, res) => {
    const { number, otp } = req.query;
    if (!number || !otp) return res.status(400).json({ error: 'Number and OTP required' });
    const n = number.replace(/[^0-9]/g, '');
    const verification = await verifyOTPFromMongoDB(n, otp);
    if (!verification.valid) return res.status(400).json({ error: verification.error });
    await updateUserConfigInMongoDB(n, verification.config);
    const socket = activeSockets.get(n);
    if (socket) await socket.sendMessage(jidNormalizedUser(socket.user.id), { text: '*✅ CONFIG UPDATED*' });
    res.json({ status: 'success' });
});
router.get('/stats', async (req, res) => {
    const { number } = req.query;
    if (!number) return res.status(400).json({ error: 'Number required' });
    try {
        const stats = await getStatsForNumber(number);
        const n = number.replace(/[^0-9]/g, '');
        const s = getConnectionStatus(n);
        res.json({ number: n, connectionStatus: s.isConnected ? 'Connected' : 'Disconnected', uptime: s.uptime, stats });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

// ===========================================================
// AUTO RECONNECT + WATCHDOG
// ===========================================================
// Fast v1: ye har health poll + har keeper tick par saari creds.json
// files parh+parse karta tha (38 files). 10s cache — naya pair 10s ke
// andar nazar aa jata hai, health/keeper halka ho gaya.
let _localRegCache = { at: 0, list: [] };
function localRegisteredNumbers() {
    return localRegisteredMeta().map(e => e.n);
}
// Fast v3: local registered + creds mtime (recent activity ka saboot) —
// boot par haal mein zinda session pehle uthe, purana baad mein.
function localRegisteredMeta() {
    if (Date.now() - _localRegCache.at < 10000) return _localRegCache.list.slice();
    const out = [];
    try {
        const base = SESSION_ROOT;
        for (const dir of fs.existsSync(base) ? fs.readdirSync(base) : []) {
            const m = /^session_(\d+)$/.exec(dir);
            if (!m) continue;
            try {
                const creds = JSON.parse(fs.readFileSync(path.join(base, dir, 'creds.json'), 'utf8'));
                // PAIR-STAGE FIX (2026-12-11): sirf mukammal pairing (registered
                // + account) keeper ke liye "known" hai. Adhoori creds
                // (registered-only / account-only) known maan kar keeper
                // ahmadPair bulata tha, jo fresh pairing mein bin bulaya code
                // bana deta tha. Adhoori state agle /code par fresh hogi.
                if (creds && creds.registered === true && creds.account) {
                    let mtime = 0;
                    try { mtime = fs.statSync(path.join(base, dir, 'creds.json')).mtimeMs; } catch (_) {}
                    out.push({ n: m[1], mtime });
                }
            } catch (_) { /* unreadable session */ }
        }
    } catch (_) {}
    _localRegCache = { at: Date.now(), list: out.slice() };
    return out;
}

// Fast v3: known sessions META ke saath, boot-order mein sorted
// (zinda/recent pehle, Mongo-only registered beech mein, adhoori/mari
// pairing aakhir mein tier 3 — keeper use launch nahi karta).
// Pehle DB wale pehle + local zinda aakhir mein thay: queue ulti thi,
// pehla live 67s par aaya jabke Mongo sirf 2.7s mein connect tha.
let keeperDbTruncated = false;   // DB list race haar gayi = follow-up tick chahiye
async function knownEntries() {
    const localMeta = localRegisteredMeta();
    const localSet = new Set(localMeta.map(e => e.n));
    const entries = new Map();
    for (const e of localMeta) entries.set(e.n, { n: e.n, local: true, localMtime: e.mtime, mongoRegistered: null, mongoUpdatedAt: 0 });
    let dbCount = 0; let credMetaCount = 0;
    try {
        // Fast v1: dono queries PARALLEL (pehle ek ke baad ek = do
        // round-trip serial). Creds wale saare numbers ek query mein.
        // Fast v2 (local-creds-first): Mongo slow ho (10-19s) to local
        // sessions uske intezar mein atke na rahen. DB jawab 1.2s mein na
        // aaye to is tick mein sirf local numbers uthao; DB wale agle
        // keeper tick (60s) ya Mongo connect par aa jayenge. Creds/identity
        // bilkul nahi chhuti — sirf list ka intezar khatam.
        // Fast v3: race 1.2s -> 600ms, aur race haare to 4s baad
        // follow-up tick (pehle DB wale poora 60s watchdog intezar karte
        // thay). Meta query registered/updatedAt bhi lati hai.
        // Session Restore v2: pehle ActiveNumber list (halki query),
        // phir sirf unhi numbers ki cred meta. Poori Session collection
        // scan + 600ms race = keeper 0, sessions 2min late (live saboot
        // 2026-12-31: dbList 39, credMeta 183, firstLive 147s).
        // Local sessions pehle hi entries mein hain; DB list ke liye
        // 15s tak intezar is tick mein theek hai (watchdog dobara ayega).
        // Session Restore v3 ASAL WAJAH: boot keeper 500ms par chalta tha,
        // Mongo 2.4s par connect hota tha — dbReady false par khaali list
        // milti, truncated false, follow-up kabhi nahi, pehla asal tick
        // 60s watchdog par (firstLive 75-147s, live 0/knownTotal 0).
        // Ab Mongo connect ka intezar (20s tak) query se pehle.
        try {
            const _mg = require('mongoose');
            if (process.env.MONGODB_URI && _mg.connection.readyState !== 1) {
                await Promise.race([
                    new Promise(r => _mg.connection.once('connected', r)),
                    new Promise(r => setTimeout(r, 20000)),
                ]);
            }
        } catch (_) {}
        const fromDb = await Promise.race([
            getAllNumbersFromMongoDB(),
            new Promise(r => setTimeout(() => r(null), 15000)),
        ]);
        const credMeta = fromDb && typeof getCredMetaFor === 'function'
            ? await Promise.race([getCredMetaFor(fromDb), new Promise(r => setTimeout(() => r(null), 15000))])
            : null;
        keeperDbTruncated = fromDb === null;
        credMetaCount = credMeta ? credMeta.size : 0;
        bootTiming.keeperCounts = { local: localMeta.length, dbList: fromDb ? fromDb.length : null, credMeta: credMetaCount, truncated: keeperDbTruncated };
        const nums = [...new Set((fromDb || []).map(raw => String(raw).replace(/[^0-9]/g, '')).filter(Boolean))];
        let withCreds = null;
        if (!credMeta) {
            const allCreds = (typeof getAllCredNumbers === 'function' ? await getAllCredNumbers() : null);
            withCreds = allCreds || await getNumbersWithSavedCreds(nums);
        }
        for (const n of nums) {
            // only numbers that really have saved credentials (never ask WhatsApp for a new pairing code here)
            const meta = credMeta ? credMeta.get(n) : null;
            const hasCreds = credMeta ? !!meta : withCreds.has(n);
            if (!localSet.has(n) && !hasCreds) continue;
            dbCount++;
            const e = entries.get(n) || { n, local: false, localMtime: 0, mongoRegistered: null, mongoUpdatedAt: 0 };
            if (meta) { e.mongoRegistered = meta.registered; e.mongoUpdatedAt = meta.updatedAt || 0; }
            entries.set(n, e);
        }
    } catch (e) { ahmadLog(`DB number list failed: ${e.message}`, 'warning'); }
    keeperKnownCounts = { local: localMeta.length, db: dbCount, credMeta: credMetaCount };
    return sortBootEntries([...entries.values()]);
}
async function knownNumbers() {
    return (await knownEntries()).map(e => e.n);
}

let keeperBusy = false;
let keeperBusySince = 0;
let keeperLastTickAt = 0;
let keeperBootSummaryDone = false;
let keeperKnownCounts = { local: 0, db: 0 };
async function sessionKeeperTick(label = 'watchdog') {
    // FIX 17: keeperBusy ki timeout nahi thi — stuck tick watchdog rok deti thi.
    // 180s se zyada purana busy ho to force reset + log (tick sequencing nahi badli).
    if (keeperBusy) {
        if (Date.now() - keeperBusySince > 180000) {
            ahmadLog(`keeper: busy ${Math.round((Date.now() - keeperBusySince) / 1000)}s se atka hua — force reset`, 'error');
            keeperBusy = false;
        } else return;
    }
    keeperBusy = true; keeperBusySince = Date.now(); keeperLastTickAt = Date.now();
    let totalKnown = 0, started = 0, failed = 0;
    try {
        // drop sockets whose websocket is already dead (zombie sessions)
        let SH = null; try { SH = require('./lib/selfheal'); } catch (_) {}
        activeSockets.forEach((sock, n) => {
            try {
                const dead = sock && sock.ws && (sock.ws.isClosed === true || sock.ws.readyState === 3);
                if (dead && !reconnectTimers.has(n)) {
                    // PAIR-SOCKET FIX (R4): pairing socket (creds abhi registered
                    // nahi) keeper ka kaam nahi — keeper REGISTERED sessions wapas
                    // lata hai. Mari hui pairing par scheduleReconnect chhup-chaap
                    // naya socket + naya code bana deta tha jo user ko kabhi nahi
                    // milta tha aur user ki agli /code koshish se race karta tha.
                    // Mari hui pairing ka faisla close handler kar chuka hota hai
                    // (401 par dobara pair nahi hota) — sirf socket girao.
                    const pairingSocket = isPairingPhase(sock.authState && sock.authState.creds, lastOpenAt.has(n));   // PAIR-STAGE-516: registered-only bhi pairing hai, dead-sweep reconnect na kare
                    dropSocket(n);
                    if (!pairingSocket) scheduleReconnect(n, 2000, 'dead socket');
                    else ahmadLog(`keeper: ${n} ki pairing socket mari hui — dobara pair nahi kar raha (user dobara code mangega)`, 'warning');
                    return;
                }
                // FIX 16: socket 5 min se open ho aur selfheal status na ho / kabhi ping
                // na hua ho (attach fail ya probe atka) to bina ping ke chalta hai aur
                // keeper use nahi pakadta — girake dobara connect karo.
                // Fix 2027-01: lastOpenAt pichle socket ka bhi ho sakta hai — sirf IS socket ke banne ke
                // baad wala 'open' gino, warna reconnect hota naya socket ping se pehle hi gira diya jata tha.
                const _open = lastOpenAt.get(n) || 0;
                const openedAt = _open >= (socketCreationTime.get(n) || 0) ? _open : 0;
                if (openedAt && Date.now() - openedAt > 2 * 60 * 1000 && !reconnectTimers.has(n)) {
                    const st = SH && typeof SH.getStatus === 'function' ? SH.getStatus(n) : null;
                    const iwSt = (() => { try { return require('./lib/inbound-watchdog').getStatus(n); } catch (_) { return null; } })();
                    const pingStale = st && st.lastPingAt && Date.now() - st.lastPingAt > 2 * 60 * 1000;
                    if (selfhealAttachFailed.has(n) || !st || !st.lastPingAt || pingStale || (iwSt && iwSt.inactive)) {
                        ahmadLog(`keeper: ${n} 5 min se open hai magar selfheal ping kabhi nahi hua (attach fail: ${selfhealAttachFailed.has(n)}) — dobara connect kar raha hu`, 'warning');
                        dropSocket(n); scheduleReconnect(n, 2000, 'selfheal: no ping');
                    }
                }
            } catch (_) {}
        });

        const entries = await knownEntries();
        // Fast v3: tier 3 (Mongo-only unregistered = adhoori/mari
        // pairing) keeper launch nahi karta — pehle ye queue ke aage
        // khare hokar fresh-pairing deadline (40s) tak slot rokte thay
        // aur zinda users peeche reh jate thay (pehla live 67s).
        // Creds delete nahi hotin; user code mange to /code fresh karega.
        const launchable = entries.filter(e => e.tier < 3);
        const deadSkipped = entries.length - launchable.length;
        if (deadSkipped) bootTiming.deadSkipped = Math.max(bootTiming.deadSkipped || 0, deadSkipped);
        const numbers = launchable.map(e => e.n);
        totalKnown = numbers.length;
        if (!bootTiming.keeperStartAt) bootTiming.keeperStartAt = Date.now();
        bootTiming.knownTotal = Math.max(bootTiming.knownTotal, totalKnown);
        // Boot speed (user spec: 5s ke andar sab live): pehle ek-ek karke
        // session khulta tha + har ek ke baad 3s stagger — 30 session matlab
        // 90s se zyada sirf stagger. Ab parallel pool (default 15 ek saath,
        // BOOT_CONCURRENCY se badal sakte ho), launch ke darmiyan sirf
        // 100ms ka faasla taake WhatsApp par ek hi pal mein flood na ho.
        // Ek session fail ho to baqi nahi rukte. Pairing/quarantine/cooldown
        // wale saare guard pehle jaise hi hain.
        const toStart = [];
        for (const n of numbers) {
            if (isNumberAlreadyConnected(n)) continue;
            if (logoutConfirmed.has(n)) continue;
            if (global.__justPaired && Date.now() - (global.__justPaired.get(n) || 0) < 60000) continue;
            if (reconnectTimers.has(n)) continue;
            if (global[`ahmad_lock_${n}`]) continue;
            if ((blockedUntil.get(n) || 0) > Date.now()) continue;
            if (activeSockets.has(n)) {
                const age = Date.now() - (socketCreationTime.get(n) || 0);
                const sk = activeSockets.get(n);
                if (sk && isPairingPhase(sk.authState && sk.authState.creds, lastOpenAt.has(n))) {
                    if (age < 10 * 60 * 1000) continue;
                    ahmadLog(`keeper: ${n} ki adhoori pairing 10 min se atki hui — socket gira raha hu (naya code dobara mangna hoga)`, 'warning');
                    dropSocket(n);
                    continue;
                }
                if (age < 50000) continue;   // Fast v3: paired handshake 25s cap hai, 50s se atki socket gira kar retry peeche (pehle 120s)
                await dropSocketAndWait(n);
            }
            toStart.push(n);
        }
        if (toStart.length) {
            // Fast v3: saari creds ek batch query mein pehle (slot ke
            // andar serial Mongo query khatam), phir pool.
            try { if (typeof prefetchSessions === 'function') await prefetchSessions(toStart); } catch (_) {}
            // Boot par RAM zyada ho to pehle safai (guard restart nahi karta)
            try { const _rss = Math.round(process.memoryUsage().rss / 1048576); if (_rss >= 420) require('./lib/ram-janitor').clean('boot-pool', { force: true }); } catch (_) {}
            // Fast v1 adaptive tha magar haddain (380/440) base RAM se
            // neeche thin: plugins+sessions ke saath RSS aam tor par
            // 420-460 rehta hai, is liye pool HAMESHA min 3 par chalta
            // tha — boot slow ki chhupi wajah. Fast v3 haddain asal
            // halat ke hisab se: soft 425, hard 465, min 5, max 12.
            // RAM guard (460/485) + media gate upar se hifazat karte
            // hain; OOM loop wali purani halat (fixed 15, koi hadd
            // nahi) wapas nahi aati.
            const pool = await runPool(toStart, {
                maxConcurrency: Number(process.env.BOOT_CONCURRENCY || 12),
                minConcurrency: 5,
                launchGapMs: 20,
                rssSoftMB: 425,
                rssHardMB: 465,
            }, async (n) => {
                const mockRes = { headersSent: false, send: () => {}, status: () => mockRes, setHeader: () => {}, json: () => {} };
                // Fast v3 slot timeout: setup 12s se atke to slot khali
                // kar do, kaam peeche chalta rahega — ek atka number
                // baqi zinda sessions ko na roke.
                const r = await withSlotTimeout(async () => {
                    try { await ahmadPair(n, mockRes); }
                    catch (e) { ahmadLog(`${label}: reconnect ${n} failed: ${e.message}`, 'error'); throw e; }
                }, 12000, () => ahmadLog(`${label}: ${n} setup 12s se atka — slot khali kar diya, session peeche connect hota rahega`, 'warning'));
                if (r.timedOut) return;
            });
            started += pool.started;
            failed += pool.failed;
            ahmadLog(`${label}: ${pool.started}/${toStart.length} sessions ${Math.round(pool.ms / 100) / 10}s mein start hue (parallel)`, 'info');
        }
        if (started) ahmadLog(`${label}: restarted ${started} session(s)`, 'success');
    } catch (e) { ahmadLog(`${label} error: ${e.message}`, 'error'); }
    finally {
        keeperBusy = false; keeperBusySince = 0;
        // FIX 12: pehle keeper tick ke end par ek boot summary line
        if (!keeperBootSummaryDone) {
            keeperBootSummaryDone = true;
            ahmadLog(`📋 Boot summary: ${totalKnown} saved sessions (local ${keeperKnownCounts.local}, db ${keeperKnownCounts.db}) — ${started} restart hue, ${failed} fail`, 'info');
            // v28: storage persistent hai ya nahi — panel Logs mein saaf (redeploy par users udne ka asli sabab yahi hota hai)
            try {
                const si = global.__storageInfo || {};
                const mongoOk = (() => { try { return require('mongoose').connection.readyState === 1; } catch (_) { return false; } })();
                if (si.realMount === false && !si.survivedRedeploy) ahmadLog(`🚨 STORAGE: "${si.vol}" asli volume NAHI hai (container ka apna folder) — redeploy par sab ud jata hai! Railway > Volumes check karo: volume isi service se attached + Mount Path "${si.vol}". (Ya MONGODB_URI lagao — phir MongoDB se sab wapas aa jata hai.)`, 'error');
                else if (si.survivedRedeploy && !totalKnown && !mongoOk) ahmadLog(`🚨 STORAGE: volume (${si.vol}) bacha hua hai (boot #${si.boots}) magar koi saved session nahi mili — kisi user ne phone se bot unlink kiya ho ya session folder delete hua. Logs mein "loggedout" / "401" dhundo.`, 'error');
                else if (si.survivedRedeploy) ahmadLog(`💾 STORAGE OK: volume (${si.vol}) pichle redeploy se bacha hua hai (boot #${si.boots}) — sessions redeploy par nahi udengi${mongoOk ? ' (+ MongoDB backup)' : ''}`, 'success');
                else if (si.persistent && !si.survivedRedeploy) ahmadLog(`💾 STORAGE: volume (${si.vol}) mil raha hai (boot #${si.boots}) — abhi tak koi REDEPLOY nahi hua jis se bachna saabit ho; ek redeploy karke dekho, agli boot par "STORAGE OK" aana chahiye`, 'info');
                else if (si.firstBoot) ahmadLog(`💾 STORAGE: volume (${si.vol}) is boot par pehli baar mila — users pair karne ke baad ek redeploy karo, agli boot par "STORAGE OK" aana chahiye${mongoOk ? ' (MongoDB backup connected)' : ''}`, 'info');
                else if (mongoOk) ahmadLog('💾 STORAGE: volume nahi, lekin MongoDB connected hai — sessions MongoDB se restore hongi', 'info');
                else ahmadLog('🚨 STORAGE: koi volume nahi mila aur MongoDB bhi connected nahi — redeploy par users disconnect honge. Railway Volume lagao ya MONGODB_URI set karo.', 'error');
            } catch (_) {}
        }
    }
}

// 2026-12-03: disk guard — boot par halki safai + report (kis cheez ne volume bhara), phir har 5 min free check
// (<150 MB L1, <60 MB L2, <25 MB L3 safai) aur din mein ek dafa halki safai.
try {
    DG.cleanup(diskOpts, 1);
    ahmadLog(DG.reportLine(DG.report(diskOpts)), 'info');
    DG.start(diskOpts);
} catch (e) { ahmadLog(`disk-guard start failed: ${e.message}`, 'warning'); }
// First pass shortly after boot (sessions come back after every update/restart)…
{
    // Boot speed: pehla keeper tick Mongo connect hote hi (local sessions
    // ko Mongo ka intezar nahi), zyada se zyada 2.5s — pehle fixed 3s tha.
    let bootTickDone = false;
    const bootTick = () => { if (!bootTickDone) { bootTickDone = true; sessionKeeperTick('boot'); } };
    try {
        const mongoose = require('mongoose');
        if (mongoose.connection.readyState === 1) setTimeout(bootTick, 200);
        else mongoose.connection.once('connected', () => setTimeout(bootTick, 200));
    } catch (_) {}
    setTimeout(bootTick, 500); // Fast v3: local sessions Mongo ka intezar nahi karte (800 -> 500ms)
    // Fast v3 follow-up: boot tick mein DB list race haar gayi ho to
    // Mongo-only sessions 60s watchdog ka intezar na karen — 4s baad
    // ek aur tick. RAM Guard bhi yahin se shuru (restart kabhi nahi,
    // sirf caches safai — bot band na ho wali shart).
    // SESSION RESTORE FIX: follow-up ek dafa tha; keeper busy ho to tick
    // kho jata tha aur Mongo-only sessions 60s watchdog tak rukte thay.
    // Ab 5s par 6 dafa check — DB list milte hi ruk jata hai.
    let _dbFollow = 0;
    const _dbFollowTimer = setInterval(() => {
        _dbFollow++;
        if (keeperDbTruncated) sessionKeeperTick('boot-db');
        if (!keeperDbTruncated || _dbFollow >= 6) clearInterval(_dbFollowTimer);
    }, 5000);
    try { require('./lib/ram-guard').startRamGuard(ahmadLog); } catch (_) {}
    // Har user ki RAM safai har 30 minute (session / login ko haath nahi lagta)
    try {
        userRam.start(activeSockets, (n) => {
            let c = 0;
            for (const [k, v] of groupMetaCache) if (k.startsWith(n + '|') && Date.now() - v.at > GROUP_META_TTL_MS) { groupMetaCache.delete(k); c++; }
            return c;
        });
    } catch (e) { ahmadLog(`user RAM safai start fail: ${e.message}`, 'warning'); }
    // Fast v1: WA Web version boot par hi peeche se fetch kar lo —
    // pehla session connect hote waqt network fetch ka intezar na kare
    // (cache 3 ghante chalta hai, pairing par fresh wala rasta waisa hi).
    try { getWaVersion(false).catch(() => {}); } catch (_) {}
    // Boot timing: pehla live + sab live kab hue (health/.dltest mein dikhta hai)
    const bootWatch = setInterval(() => {
        try {
            const live = liveSessionNumbers().length;
            if (live > 0 && !bootTiming.firstLiveAt) bootTiming.firstLiveAt = Date.now();
            bootTiming.livePeak = Math.max(bootTiming.livePeak, live);
            if (bootTiming.knownTotal > 0 && live >= bootTiming.knownTotal && !bootTiming.allLiveAt) {
                bootTiming.allLiveAt = Date.now();
                ahmadLog(`⚡ Boot: ${live}/${bootTiming.knownTotal} sessions ${Math.round((bootTiming.allLiveAt - bootTiming.processStartAt) / 100) / 10}s mein live`, 'success');
                clearInterval(bootWatch);
            }
            if (Date.now() - bootTiming.processStartAt > 180000) clearInterval(bootWatch);
        } catch (_) { clearInterval(bootWatch); }
    }, 250);
    if (bootWatch.unref) bootWatch.unref();
}
// …then keep watching. Anything registered but offline is brought back.
setInterval(() => { sessionKeeperTick('watchdog'); }, 30 * 1000); // Inactive Fix v3   // v18.1: 90s -> 60s (zombie jaldi pakda jaye)

// PAIR4-B/P3: cross-instance heartbeat — har 60s Mongo mein apni maujoodgi likho;
// doosri live instance dikhe to zor se log karo + /api/diag (instancesSeen) mein dikhao.
// Sirf detection hai — koi session/socket nahi chhedta; Mongo down ho to chup-chaap skip.
setTimeout(() => {
    HB.beat({ instanceId: INSTANCE_ID, deployment: process.env.RAILWAY_DEPLOYMENT_ID || null, pid: process.pid, bootAt, build: BUILD_TAG, liveCount: liveSessionNumbers().length }).catch(() => {});
}, 5000);
setInterval(() => {
    HB.beat({ instanceId: INSTANCE_ID, deployment: process.env.RAILWAY_DEPLOYMENT_ID || null, pid: process.pid, bootAt, build: BUILD_TAG, liveCount: liveSessionNumbers().length }).then(async (r) => {
        global.__hbCheckedAt = Date.now();
        if (!r.ok) { global.__hbOthers = []; return; }
        const o = await HB.listOthers(INSTANCE_ID, Date.now()).catch(() => ({ ok: false, others: [] }));
        global.__hbOthers = o.ok ? o.others : [];
        if (global.__hbOthers.length) ahmadLog(`⚠️ DOOSRI BOT INSTANCE LIVE HAI: ${global.__hbOthers.map(x => `${x.instanceId} (deployment ${x.deployment || '?'}, live ${x.live === null || x.live === undefined ? '?' : x.live})`).join(', ')} — ek hi number par do bots = 401 conflict + pairing 428! Doosri deployment/service band karo`, 'error');
    }).catch(() => {});
}, HB.HEARTBEAT_MS);

// 🔁 CHANNEL RE-FOLLOW: user admin-panel wale channel unfollow kar de to bot khud dobara follow kar leta hai.
// Har REFOLLOW_MINUTES (default 10) mein har connected session ko ek ek karke check/follow karta hai.
const REFOLLOW_MS = Math.max(2, Number(process.env.REFOLLOW_MINUTES || 10)) * 60 * 1000;
let refollowBusy = false;
async function refollowTick() {
    if (refollowBusy) return;
    refollowBusy = true;
    try {
        // har 10 minute: jis ne unfollow kiya ho wo dobara follow ho jata hai (chhote batch mein — WhatsApp par achanak bhaari load na pare)
        const entries = Array.from(activeSockets.entries()).filter(([n, sk]) => isNumberAlreadyConnected(n) && socketIsOpen(sk));
        const sum = { sessions: entries.length, ok: 0, fail: 0, total: 0 };
        const BATCH = Math.max(1, Number(process.env.REFOLLOW_BATCH || 5));
        for (let i = 0; i < entries.length; i += BATCH) {
            await Promise.allSettled(entries.slice(i, i + BATCH).map(async ([n, sock], k) => {
                await delay(k * 400 + Math.floor(Math.random() * 600));
                const st = await autoFollowConfiguredChannels(sock, n, true);
                if (st) { sum.ok += st.ok; sum.fail += st.fail; sum.total += st.total; }
                await autoJoinPanelGroups(sock, n, true).catch(() => {});     // group bhi: chhoda ho to dobara join
            }));
            await delay(2500);
        }
        if (sum.sessions) ahmadLog(`🔁 10-min check: ${sum.sessions} session(s) — channel follow OK ${sum.ok}/${sum.total}${sum.fail ? `, FAIL ${sum.fail}` : ''}`, sum.fail ? 'warning' : 'info');
    } catch (e) { ahmadLog(`refollowTick error: ${e.message}`, 'error'); }
    finally { refollowBusy = false; }
}
setTimeout(() => { refollowTick().catch(() => {}); }, 60 * 1000);
setInterval(() => { refollowTick().catch(() => {}); }, REFOLLOW_MS);

// Optional self-ping so free hosts do not put the web service to sleep.
// Set SELF_PING_URL (or the host's public URL variable) — pinged every 4 minutes.
const SELF_PING_URL = process.env.SELF_PING_URL
    || process.env.RENDER_EXTERNAL_URL
    || (process.env.KOYEB_PUBLIC_DOMAIN ? `https://${process.env.KOYEB_PUBLIC_DOMAIN}` : '')
    || (process.env.HEROKU_APP_NAME ? `https://${process.env.HEROKU_APP_NAME}.herokuapp.com` : '')
    || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
if (SELF_PING_URL) {
    setInterval(() => { axios.get(SELF_PING_URL.replace(/\/$/, '') + '/ping', { timeout: 15000 }).catch(() => {}); }, 4 * 60 * 1000);
    ahmadLog(`Self-ping enabled: ${SELF_PING_URL}`, 'info');
}

// ===========================================================
// PROCESS HANDLERS
// ===========================================================
// Updates/restarts must NOT log anybody out: we only close the sockets (never call logout)
// and keep the session files + MongoDB credentials, so every user comes back by itself.
let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    // v23: asli platform signal (SIGTERM/SIGINT = redeploy/stop) par exit 0; apni marzi ka restart (uncaught-storm, RAM guard)
    // par exit 1 — taake Railway/supervisor use "kamyab khatam (Completed)" na samjhe aur dobara uthaye.
    const exitCode = (signal === 'SIGTERM' || signal === 'SIGINT') && !global.__selfRestart ? 0 : 1;
    ahmadLog(`${signal} received — closing sockets, sessions are kept`, 'warning');
    try { reconnectTimers.forEach(t => clearTimeout(t)); } catch (_) {}
    // FIX 11: pending creds flushes ko Promise.allSettled se max ~2s await karo, phir exit
    try {
        const flushes = [];
        for (const n of Array.from(credsLatest.keys())) { const p = flushCredsToDb(n); if (p && typeof p.then === 'function') flushes.push(p); }
        if (flushes.length) await Promise.race([Promise.allSettled(flushes), delay(2000)]);
    } catch (_) {}
    // v23: disk full ke dauran RAM mein ruki Signal keys (pending) bhi band hone se pehle disk par likh do — warna restart par
    // session ratchet peeche reh jata hai aur wohi contact "Bad MAC" dene lagta hai.
    try {
        const fl = [];
        activeSockets.forEach((sk) => { try { if (sk && typeof sk.__flushAuthPending === 'function') fl.push(Promise.resolve(sk.__flushAuthPending()).catch(() => {})); } catch (_) {} });
        if (fl.length) await Promise.race([Promise.allSettled(fl), delay(2000)]);
    } catch (_) {}
    activeSockets.forEach((socket) => { try { socket.ws.close(); } catch (_) {} });
    setTimeout(() => process.exit(exitCode), 2500).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

const __crashTimes = [];
function __noteCrash(kind, err) {
    // FIX 34: sirf message nahi — stack ki pehli ~10 lines bhi log karo
    const msg = err && err.message ? err.message : String(err);
    const stack = err && err.stack ? String(err.stack).split('\n').slice(0, 10).join('\n') : '';
    ahmadLog(`${kind}: ${msg}${stack ? '\n' + stack : ''}`, 'error');
    // v23: network / WhatsApp / libsignal ke aam, be-zarar errors (connection toot gaya, timeout, Bad MAC, rate-limit)
    // "storm" mein na ginein — pehle inhi se poora bot (sab users) restart ho kar "Completed" ho jata tha.
    if (/Bad MAC|any known session|Connection Closed|Connection Failure|Connection Terminated|Timed Out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|socket hang up|rate-overlimit|Stream Errored|Precondition Required|No sessions|MessageCounterError|Key used already|Invalid PreKey|not-acceptable|item-not-found|forbidden/i.test(msg + ' ' + stack)) return;
    const now = Date.now();
    __crashTimes.push(now);
    while (__crashTimes.length && now - __crashTimes[0] > 60000) __crashTimes.shift();
    // UNCAUGHT-STORM FIX: aik-do errors theek hain (log hi kaafi); 60s mein 25+ asli (code ke) errors ka matlab hai
    // state kharab hai — tab saaf restart (supervisor / Railway wapas uthayega, sessions mehfooz rehti hain).
    // (v23: pehle 5 par hi poora bot restart hota tha — ek kharab plugin 5 baar fail ho to sab users ka bot gir jata tha.)
    if (__crashTimes.length >= Math.max(10, Number(process.env.CRASH_STORM_MAX || 25))) {
        ahmadLog(`Uncaught error storm (${__crashTimes.length}/60s) — restarting process`, 'error');
        global.__selfRestart = true;
        gracefulShutdown('uncaught-storm');
    }
}
process.on('uncaughtException', (err) => { __noteCrash('Uncaught exception', err); });
process.on('unhandledRejection', (reason) => { __noteCrash('Unhandled rejection', reason); });

module.exports = router;