// lib/panel-react-queue.js — React v2: admin-panel channel/group auto-react
// emoji queue (2026-12-25 user spec).
//  - SIRF ye emoji admin-panel wale channels/groups par jate hain, isi order
//    mein. 👀 user ki list mein 2 dafa tha — dono slots rakhe hain, jaisa
//    diya waisa queue (kul 66 slots, 65 unique types).
//  - Har target (channel/group) ki apni queue/pointer hai: ek channel ki
//    post dusre channel ki queue nahi khaati. Pointer MongoDB (bot_state
//    key "panel-react-queue") mein atomic $inc se badhta hai — restart/
//    redeploy/naya server, wahi se aage; local file sirf fallback cache.
//  - Har nayi post/message par jitne live bot users hain, queue se agle
//    utne emoji, har user ko 1. Bache hue emoji agli post par; list khatam
//    ho to shuru se cycle. Users emoji se zyada hon (100 user, 66 emoji)
//    to list cycle karke divide ho jati hai — har user phir bhi 1 react.
const path = require('path');
const settingsStore = require('./settings-store');
const mongoState = require('./mongo-state');   // Mongo State v1: pointer MongoDB mein, atomic

const VERSION = 'React v2';
const EMOJIS = [
    '🥂', '💍', '💫', '👀', '🎀', '🫠', '❤️', '😍', '👍🏻', '👻',
    '💥', '💞', '👀', '🫀', '♣️', '🥀', '🌸', '🍁', '🩵', '💐',
    '🍃', '🐼', '🪽', '💛', '🐣', '🦋', '🍒', '🍬', '💜', '🕋',
    '⚽', '🎲', '📯', '🔱', '🚩', '🎶', '🥰', '💚', '⚜️', '⏳',
    '🧬', '🏓', '🤎', '🎱', '🎯', '🎗️', '🎉', '🎈', '🍸', '🫒',
    '😘', '🕊️', '🐥', '🐍', '🐱', '🌚', '⚡', '🌝', '🔥', '☘️',
    '🫶🏻', '❤️‍🔥', '💖', '🤍', '💯', '💀',
];

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'panel-react-queue.json');

let cache = null, cacheAt = 0;
function load() {
    if (cache && Date.now() - cacheAt < 5000) return cache;
    // Mongo se sync hui value jeetti hai; na ho to local file (fallback).
    const fromMongo = mongoState.getValue('panel-react-queue');
    const raw = (fromMongo && typeof fromMongo === 'object') ? fromMongo : settingsStore.loadJson(FILE, {});
    cache = (raw && typeof raw === 'object' && raw.targets && typeof raw.targets === 'object')
        ? raw : { targets: {} };
    cacheAt = Date.now();
    return cache;
}
function saveLocal(obj) {
    const r = settingsStore.saveJson(FILE, obj);
    cache = obj; cacheAt = Date.now();
    return r.ok;
}
// Boot par Mongo sync ke baad cache taaza karo.
mongoState.onSync(() => { cache = null; cacheAt = 0; });
mongoState.registerKey('panel-react-queue', FILE);

// Pure plan (tests): offset se count emoji, cycle ke saath.
function plan(count, offset = 0) {
    const n = Math.max(0, count | 0);
    const start = ((offset | 0) % EMOJIS.length + EMOJIS.length) % EMOJIS.length;
    const assignments = [];
    for (let i = 0; i < n; i++) assignments.push(EMOJIS[(start + i) % EMOJIS.length]);
    return { assignments, offset: start, nextOffset: (start + n) % EMOJIS.length };
}

function offsetFor(jid) {
    const t = load().targets[jid];
    return t ? (((t.offset | 0) % EMOJIS.length) + EMOJIS.length) % EMOJIS.length : 0;
}

// Agli post ke assignments + pointer aage badha kar save.
// MongoDB ho to pointer atomic $inc se badhta hai (multi-server par bhi
// do post ek hi emoji set nahi le sakti); Mongo down ho to local file
// wala purana rasta — react kabhi rukta nahi.
async function nextAssignments(jid, count) {
    const n = Math.max(0, count | 0);
    const state = load();
    if (n > 0 && mongoState.mongoReady()) {
        const after = await mongoState.atomicIncrement(
            'panel-react-queue', `targets.${jid}.offset`, n, state);
        if (typeof after === 'number') {
            const p = plan(n, after - n);
            const next = mongoState.getValue('panel-react-queue') || { targets: {} };
            if (!next.targets) next.targets = {};
            next.targets[jid] = { offset: after, at: Date.now() };
            saveLocal(next);
            return p;
        }
    }
    const p = plan(n, state.targets[jid] ? state.targets[jid].offset : 0);
    const next = { targets: { ...state.targets, [jid]: { offset: p.nextOffset, at: Date.now() } } };
    saveLocal(next);
    // Mongo wapas aaye to pointer wahan bhi pahunche (whole-value mirror).
    mongoState.setValue('panel-react-queue', next, FILE);
    return p;
}

module.exports = {
    VERSION, EMOJIS, plan, offsetFor, nextAssignments,
    _resetForTest() { cache = null; cacheAt = 0; try { mongoState._clearKeyForTest('panel-react-queue'); } catch (_) {} },
};
