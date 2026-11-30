// lib/notify.js — v16: admin panel ki "Notifications" ka storage (owner ka message sab paired users ke inbox mein)
// DATA_DIR/notifications.json mein (Railway Volume par rakhein to restart par bhi bacha rahe).
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db');
const FILE = path.join(DATA_DIR, 'notifications.json');
const MAX_KEEP = 50;

let items = null;
function load() {
    if (items) return items;
    try { items = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!Array.isArray(items)) items = []; } catch (_) { items = []; }
    return items;
}
let timer = null;
function save() {
    clearTimeout(timer);
    timer = setTimeout(() => {
        try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(items)); fs.renameSync(FILE + '.tmp', FILE); }
        catch (e) { console.error('notifications.json write failed:', e.message); }
    }, 300);
}
const list = () => load().slice().reverse();                       // nayi pehle
const get = (id) => load().find(x => x.id === id) || null;
function create(text, targets) {
    const it = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, createdAt: new Date().toISOString(), targets: targets.slice(), delivered: {}, failed: {} };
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
    return { id: it.id, text: it.text, createdAt: it.createdAt, total, delivered, failed: Object.keys(it.failed).length, pending: Math.max(0, total - delivered) };
}
module.exports = { list, get, create, remove, markDelivered, markFailed, summary };
