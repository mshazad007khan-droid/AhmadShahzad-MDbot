// lib/user-antivv.js — .antivv PER-USER toggle (har user ki apni setting)
//   .antivv on  -> is user ko har view-once (photo / video / voice) uske APNE DM mein
//   .antivv off -> band
// Setting DATA_DIR/antivv-users.json mein save hoti hai (har user ki apni,
// key = lib/language.js keyOf() — phone digits, LID-alias resolved — wahi
// pattern jo .botlanguage use karta hai).
// Owner ka GLOBAL .antivv (botsettings 'antivv' -> owner ke DM) alag rehta hai
// aur is file se chhoota nahi — ye sirf non-owner users ke liye per-user
// forward jodta hai (lib/extras-hooks.js autoForwardViewOnce).
'use strict';
const path = require('path');
const settingsStore = require('./settings-store');
const lang = require('./language');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'antivv-users.json');

function loadAll() { return settingsStore.loadJson(FILE, {}); }
function saveAll(all) {
    const r = settingsStore.saveJson(FILE, all);
    if (!r.ok) console.error('[ANTIVV-USER] save failed:', r.code || '', r.message);
    return r.ok;
}

// sender: number string, JID, ya ctx object ({ senderNumber, sender, senderAlt })
// keyOf() is se EK hi stable key banata hai (LID vs phone mismatch nahi hota).
function isOn(sender) {
    const k = lang.keyOf(sender);
    if (!k) return false;
    return loadAll()[k] === true;
}
function set(sender, on) {
    const k = lang.keyOf(sender);
    if (!k) return false;
    const all = loadAll();
    if (on) all[k] = true;
    else delete all[k];
    return saveAll(all);
}
// on karne walon ki list (canonical phone digits) — extras-hooks har ek ko forward karta hai
function list() {
    const all = loadAll();
    return Object.keys(all || {}).filter(k => all[k] === true);
}
module.exports = { isOn, set, list };
