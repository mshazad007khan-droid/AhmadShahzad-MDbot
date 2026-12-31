// lib/panel-users.js — Panel Media Fix v1
// Panel mein kuch connected users ka name/number nahi aata tha: panel sirf
// usi pal connected socket dikhata tha — reconnect/keeper ke darmiyan wala
// user gayab, aur sock.user.name khaali ho to "Unknown". Ab har connect par
// number + naam registry mein save hota hai (DATA_DIR/panel-users.json,
// settings-store se MongoDB mirror), panel live + registry + saved sessions
// teeno merge karke dikhata hai. Naam creds.me / sock.user ke har roop se.
'use strict';
const path = require('path');
const settingsStore = require('./settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'panel-users.json');

let cache = null, cacheAt = 0;
function load() {
    if (cache && Date.now() - cacheAt < 10000) return cache;
    const raw = settingsStore.loadJson(FILE, {});
    cache = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    cacheAt = Date.now();
    return cache;
}
function save() {
    const r = settingsStore.saveJson(FILE, cache || {});
    if (r.ok) { cacheAt = Date.now(); return true; }
    return false;
}

const digits = (v) => String(v || '').replace(/[^0-9]/g, '');

// Naam har jagah se: sock.user.name/verifiedName/notify, creds.me.name.
// LID id ho to number id ke digits nahi — asal number alag se diya jata hai.
function nameOf(sock) {
    const u = (sock && sock.user) || {};
    const me = (sock && sock.authState && sock.authState.creds && sock.authState.creds.me) || {};
    for (const v of [u.name, u.verifiedName, u.notify, me.name, me.verifiedName, me.notify]) {
        const s = String(v || '').trim();
        if (s) return s;
    }
    return '';
}
function lidOf(sock) {
    const u = (sock && sock.user) || {};
    const me = (sock && sock.authState && sock.authState.creds && sock.authState.creds.me) || {};
    for (const v of [u.lid, me.lid, u.id, me.id]) {
        if (v && String(v).endsWith('@lid')) return String(v);
    }
    return null;
}

// Connect par bulao: number hamesha registry mein, naam mile to update.
function record(number, sock, extra = {}) {
    const n = digits(number);
    if (!n) return false;
    try {
        const all = load();
        const prev = all[n] || {};
        const name = nameOf(sock) || extra.name || prev.name || '';
        const lid = lidOf(sock) || prev.lid || null;
        const next = {
            number: n,
            name,
            lid,
            firstSeenAt: prev.firstSeenAt || Date.now(),
            lastConnectedAt: Date.now(),
        };
        const changed = prev.name !== next.name || prev.lid !== next.lid ||
            !prev.lastConnectedAt || Date.now() - prev.lastConnectedAt > 60000;
        all[n] = next;
        if (changed) save();
        return true;
    } catch (_) { return false; }
}

// Sirf number maloom ho (saved session backfill) — naam khaali rehne do,
// purana naam kabhi mat mitao.
function recordNumber(number) {
    const n = digits(number);
    if (!n) return false;
    try {
        const all = load();
        if (all[n]) return true;
        all[n] = { number: n, name: '', lid: null, firstSeenAt: Date.now(), lastConnectedAt: 0 };
        return save();
    } catch (_) { return false; }
}

function all() { return load(); }
function get(number) { return load()[digits(number)] || null; }

// Unpair Delete v1: user ne phone se linked device hata diya (confirmed
// loggedOut/401) ya session reset hua — registry se bhi hatao, warna panel
// mein mara hua user hamesha "offline (saved)" gin-ta rehta hai aur counts
// galat aate hain. saveJson poori file + Mongo mirror likhta hai, is liye
// delete dono jagah se hota hai. Dobara pair par record() naya entry banata
// hai. Aam disconnect (440/403/515/network) par ye NAHI bulaya jata.
function remove(number) {
    const n = digits(number);
    if (!n) return false;
    try {
        const allUsers = load();
        if (!allUsers[n]) return true;   // pehle se nahi hai — kaam ho gaya
        delete allUsers[n];
        return save();
    } catch (_) { return false; }
}

// Panel list banao: live sockets + registry + saved numbers merge.
// live: [{number, name, uptimeSeconds}] connected wale
// savedNumbers: local/Mongo registered numbers (backfill)
// Har user ek hi baar, connected pehle, naam live > registry > 'Unknown'.
function mergePanelUsers({ live = [], savedNumbers = [] } = {}) {
    const reg = load();
    const byNumber = new Map();
    const put = (number, patch) => {
        const n = digits(number);
        if (!n) return;
        const cur = byNumber.get(n) || {
            number: n, name: '', connected: false, uptimeSeconds: 0,
            lid: null, lastConnectedAt: 0,
        };
        byNumber.set(n, { ...cur, ...patch, number: n });
    };
    for (const [n, e] of Object.entries(reg)) {
        put(n, { name: e.name || '', lid: e.lid || null, lastConnectedAt: e.lastConnectedAt || 0, firstSeenAt: e.firstSeenAt || 0 });
    }
    for (const n of savedNumbers || []) put(n, {});
    for (const s of live || []) {
        const cur = byNumber.get(digits(s.number)) || {};
        put(s.number, {
            connected: true,
            name: String(s.name || '').trim() || cur.name || '',
            uptimeSeconds: s.uptimeSeconds || 0,
            lid: s.lid || cur.lid || null,
            badges: s.badges || cur.badges || null,
            lastConnectedAt: Date.now(),
        });
    }
    const items = [...byNumber.values()].map(x => ({
        ...x,
        name: x.name || 'Unknown',
    }));
    items.sort((a, b) =>
        (b.connected - a.connected) ||
        ((b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)) ||
        a.number.localeCompare(b.number));
    return items;
}

module.exports = { record, recordNumber, remove, all, get, mergePanelUsers, nameOf, lidOf, MARKER: 'Panel Media Fix v1', UNPAIR_MARKER: 'Unpair Delete v1' };
