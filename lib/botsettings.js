// lib/botsettings.js — chhoti per-bot settings (data/botsettings.json). MongoDB ki zaroorat nahi.
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');
const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'botsettings.json');   // DATA_DIR = Railway volume
const keyOf = conn => String((conn && conn.user && conn.user.id) || 'default').split(':')[0].split('@')[0];

function loadAll() { return settingsStore.loadJson(FILE, {}); }
function get(conn, name, def) {
    const v = (loadAll()[keyOf(conn)] || {})[name];
    return v === undefined ? def : v;
}
function set(conn, name, value) {
    const all = loadAll();
    const k = keyOf(conn);
    all[k] = { ...(all[k] || {}), [name]: value };
    const r = settingsStore.saveJson(FILE, all);
    if (!r.ok) console.error('[BOTSETTINGS] save failed:', r.code || '', r.message);
    return r.ok;
}
const ownerJid = conn => keyOf(conn) + '@s.whatsapp.net';
module.exports = { get, set, keyOf, ownerJid };
