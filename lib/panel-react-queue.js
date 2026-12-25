// lib/panel-react-queue.js — React v2: admin-panel channel/group auto-react
// emoji queue (2026-12-25 user spec).
//  - SIRF ye emoji admin-panel wale channels/groups par jate hain, isi order
//    mein. 👀 user ki list mein 2 dafa tha — dono slots rakhe hain, jaisa
//    diya waisa queue (kul 66 slots, 65 unique types).
//  - Har target (channel/group) ki apni queue/pointer hai: ek channel ki
//    post dusre channel ki queue nahi khaati. Pointer data file mein save
//    hota hai, restart/redeploy ke baad bhi wahi se aage chalta hai.
//  - Har nayi post/message par jitne live bot users hain, queue se agle
//    utne emoji, har user ko 1. Bache hue emoji agli post par; list khatam
//    ho to shuru se cycle. Users emoji se zyada hon (100 user, 66 emoji)
//    to list cycle karke divide ho jati hai — har user phir bhi 1 react.
const path = require('path');
const settingsStore = require('./settings-store');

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
    const raw = settingsStore.loadJson(FILE, {});
    cache = (raw && typeof raw === 'object' && raw.targets && typeof raw.targets === 'object')
        ? raw : { targets: {} };
    cacheAt = Date.now();
    return cache;
}
function save(obj) {
    const r = settingsStore.saveJson(FILE, obj);
    if (r.ok) { cache = obj; cacheAt = Date.now(); return true; }
    console.error('[PANELREACT] queue save failed:', r.code || '', r.message);
    // save fail ho to bhi is process mein pointer yaad rakho — react rukna nahi chahiye
    cache = obj; cacheAt = Date.now();
    return false;
}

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
    return t ? (t.offset | 0) : 0;
}

// Agli post ke assignments + pointer foran aage badha kar save.
// Pointer pehle save hota hai taake crash/restart par wahi emoji dobara
// na aayein aur bache hue emoji agli post par hi aayein.
function nextAssignments(jid, count) {
    const state = load();
    const p = plan(count, state.targets[jid] ? state.targets[jid].offset : 0);
    const next = { targets: { ...state.targets, [jid]: { offset: p.nextOffset, at: Date.now() } } };
    save(next);
    return p;
}

module.exports = {
    VERSION, EMOJIS, plan, offsetFor, nextAssignments,
    _resetForTest() { cache = null; cacheAt = 0; },
};
