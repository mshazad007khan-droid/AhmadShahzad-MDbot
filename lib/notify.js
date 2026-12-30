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
function create(text, targets, media, kind) {
    const it = { kind: kind || 'notify', id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, createdAt: new Date().toISOString(), targets: targets.slice(), delivered: {}, failed: {},
        // Vip Notify Fix v1: photo/video attach (base64, panel se)
        ...(media && media.dataB64 ? { media: { kind: media.kind, mimetype: media.mimetype, name: media.name || '', dataB64: media.dataB64 } } : {}) };
    load().push(it);
    while (items.length > MAX_KEEP) items.shift();
    save();
    return it;
}
function remove(id) { const i = load().findIndex(x => x.id === id); if (i < 0) return false; items.splice(i, 1); save(); return true; }
function markDelivered(it, number) { it.delivered[number] = Date.now(); delete it.failed[number]; save(); }
function markFailed(it, number, err) { it.failed[number] = String(err || 'error').slice(0, 80); save(); }
function summary(it) {
    const total = it.targets.length, delivered = Object.keys(it.delivered).length;
    return { id: it.id, kind: it.kind || 'notify', text: it.text, createdAt: it.createdAt, total, delivered, failed: Object.keys(it.failed).length, pending: Math.max(0, total - delivered), media: it.media ? it.media.kind : null };
}
module.exports = { list, get, create, remove, markDelivered, markFailed, summary };
