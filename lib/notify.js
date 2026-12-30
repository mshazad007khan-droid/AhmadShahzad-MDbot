// lib/notify.js — v16: admin panel ki "Notifications" ka storage (owner ka message sab paired users ke inbox mein)
// DATA_DIR/notifications.json mein (Railway Volume par rakhein to restart par bhi bacha rahe).
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');   // Mongo State v1: notifications MongoDB mein bhi

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db');
const FILE = path.join(DATA_DIR, 'notifications.json');
const MAX_KEEP = 50;

let items = null;
try { require('./mongo-state').onSync(() => { items = null; }); } catch (_) {}
function load() {
    if (items) return items;
    items = settingsStore.loadJson(FILE, []);
    if (!Array.isArray(items)) items = [];
    return items;
}
let timer = null;
function save() {
    clearTimeout(timer);
    timer = setTimeout(() => {
        const r = settingsStore.saveJson(FILE, items);
        if (!r.ok) console.error('notifications.json write failed:', r.code || '', r.message);
    }, 300);
}
const list = () => load().slice().reverse();                       // nayi pehle
const get = (id) => load().find(x => x.id === id) || null;
function create(text, targets, media, kind, meta) {
    const it = { kind: kind || 'notify', id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, createdAt: new Date().toISOString(), targets: targets.slice(), delivered: {}, failed: {},
        // Vip Notify Fix v1: photo/video attach (base64, panel se)
        ...(media && media.dataB64 ? { media: { kind: media.kind, mimetype: media.mimetype, name: media.name || '', dataB64: media.dataB64 } } : {}), ...(meta ? { meta } : {}) };
    load().push(it);
    while (items.length > MAX_KEEP) items.shift();
    save();
    return it;
}
function remove(id) { const i = load().findIndex(x => x.id === id); if (i < 0) return false; items.splice(i, 1); save(); return true; }
function markDelivered(it, number) { it.delivered[number] = Date.now(); delete it.failed[number]; save(); }
function markFailed(it, number, err) { it.failed[number] = String(err || 'error').slice(0, 80); save(); }
// Channel Group Broadcast v1: per-user channel/group counts (history report)
function markResult(it, number, stats) {
    if (!it.results) it.results = {};
    it.results[number] = {
        chOk: (stats.channels && stats.channels.ok) || 0, chFail: (stats.channels && stats.channels.fail) || 0,
        grOk: (stats.groups && stats.groups.ok) || 0, grFail: (stats.groups && stats.groups.fail) || 0,
        chFound: (stats.channels && stats.channels.found) || 0, grFound: (stats.groups && stats.groups.found) || 0,
        fails: (stats.fails || []).slice(0, 5).map(f => ({ name: f.name || f.jid, reason: f.reason }))
    };
    save();
}
function summary(it) {
    const total = it.targets.length, delivered = Object.keys(it.delivered).length;
    const out = { id: it.id, kind: it.kind || 'notify', meta: it.meta || null, text: it.text, createdAt: it.createdAt, total, delivered, failed: Object.keys(it.failed).length, pending: Math.max(0, total - delivered), media: it.media ? it.media.kind : null };
    if (it.results) {
        out.chOk = 0; out.chFail = 0; out.grOk = 0; out.grFail = 0;
        out.failReasons = [];
        for (const r of Object.values(it.results)) { out.chOk += r.chOk || 0; out.chFail += r.chFail || 0; out.grOk += r.grOk || 0; out.grFail += r.grFail || 0; for (const f of (r.fails || [])) if (out.failReasons.length < 5) out.failReasons.push(f); }
    }
    return out;
}
module.exports = { list, get, create, remove, markDelivered, markFailed, markResult, summary };
