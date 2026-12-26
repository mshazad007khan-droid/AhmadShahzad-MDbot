// lib/persist-set.js — chhota Set jo disk par yaad rehta hai (restart ke baad bhi).
// Use: "kis number ne kaun sa channel follow / group join kar liya" — taake har restart par WhatsApp ko dobara requests na jayein.
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');

function persistSet(name) {
    const file = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), `persist-${name}.json`);
    let set;
    try { set = new Set(settingsStore.loadJson(file, [])); } catch (_) { set = new Set(); }
    // Mongo State v1: boot sync ke baad Mongo wali value file par aa jati
    // hai — set dobara bhar lo (jo is process mein add hua wo bhi rakho).
    try {
        require('./mongo-state').onSync(() => {
            try { for (const v of settingsStore.loadJson(file, [])) set.add(v); } catch (_) {}
        });
    } catch (_) {}
    let timer = null;
    const save = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            const r = settingsStore.saveJson(file, [...set]);
            if (!r.ok) console.error('[PERSIST-SET] save failed:', r.code || '', r.message);
        }, 500);
        if (timer.unref) timer.unref();
    };
    return {
        has: (k) => set.has(k),
        add(k) { if (!set.has(k)) { set.add(k); save(); } return this; },
        delete(k) { const r = set.delete(k); if (r) save(); return r; },
        clear() { set.clear(); save(); },
        get size() { return set.size; }
    };
}
module.exports = { persistSet };
