// Panel se add kiye gaye WhatsApp groups ka storage.
// MongoDB connected ho to wahan, warna DATA_DIR/groups.json mein (Railway Volume par rakhein).
// Panel display: naam add par resolve+store hota hai (JID-only add par bhi),
// purani entries ka naam list() par throttled backfill se bhar jata hai, aur
// last react/subscribe status (lib/panel-status) list ke saath jata hai.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const settingsStore = require('./settings-store');
const panelStatus = require('./panel-status');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'db');
const FILE = path.join(DATA_DIR, 'groups.json');

const schema = new mongoose.Schema({
    code: { type: String, required: true, unique: true, index: true },
    link: String, jid: String, name: String, react: Boolean,   // v27: react = tick mark (join + react)
    addedAt: { type: Date, default: Date.now }
});
const Model = mongoose.models.PanelGroup || mongoose.model('PanelGroup', schema);
const useMongo = () => mongoose.connection.readyState === 1;

function readFile() { return settingsStore.loadJson(FILE, []); }
function writeFile(list) {
    const r = settingsStore.saveJson(FILE, list);
    if (!r.ok) console.error('groups.json write failed:', r.code || '', r.message);
}
// Mongo State v1 migration: Mongo khaali ho aur purani local file mein
// entries hon (Mongo lagne se pehle panel mein lagaye gaye thay) to
// one-time Mongo mein import kar do — warna wo channel/group panel se
// ghayab dikhte thay. Aur Mongo wali list local file mein cache bhi
// rakho taake Mongo down ho to panel khaali na dikhe.
let migrated = false;
async function migrateFileToMongo() {
    if (migrated || !useMongo()) return;
    migrated = true;
    try {
        const count = await Model.countDocuments({});
        if (count > 0) return;
        const rows = readFile();
        for (const r of rows) {
            if (!r || !r.code) continue;
            await Model.updateOne({ code: r.code }, { $setOnInsert: r }, { upsert: true });
        }
        if (rows.length) console.log(`[MONGO-STATE] panel ${rows.length} entries local file se MongoDB mein import huin (${p.split('/')[-1]})`);
    } catch (_) { migrated = false; }
}
const clean = (c) => {
    const st = panelStatus.statusFor(c.jid);
    return {
        code: c.code, link: c.link, jid: c.jid || null,
        name: c.name || (st && st.name) || null, addedAt: c.addedAt,
        react: typeof c.react === 'boolean' ? c.react : true,   // purane groups (react field nahi) pehle ki tarah react karte rahenge
        ...(st && st.lastReact ? { lastReact: st.lastReact } : {}),
        ...(st && st.lastSubscribe ? { lastSubscribe: st.lastSubscribe } : {}),
    };
};

// Naam/JID ghayab ho to live socket se resolve karke store kar do.
// Throttled (10 min/entry) aur fire-and-forget — panel list slow nahi hoti.
function backfill(entry) {
    if (!entry || (entry.name && entry.jid)) return;
    if (!panelStatus.liveSocket()) return;   // koi session nahi — baad mein
    if (!panelStatus.shouldBackfill('group:' + entry.code)) return;
    panelStatus.resolveGroup(entry).then(async (r) => {
        const patch = {};
        if (r.name && r.name !== entry.name) patch.name = r.name;
        if (r.jid && r.jid !== entry.jid) patch.jid = r.jid;
        if (r.name && (r.jid || entry.jid)) panelStatus.setName(r.jid || entry.jid, r.name, 'group');
        if (Object.keys(patch).length) await update(entry.code, patch);
    }).catch(() => {});
}

async function list() {
    let rows;
    if (useMongo()) {
        await migrateFileToMongo();
        try { rows = (await Model.find({}).sort({ addedAt: 1 }).lean()); } catch (_) {}
        if (rows) {   // fallback cache taaza (sirf badla ho to likho)
            const plain = rows.map(({ _id, __v, ...r }) => r);
            try { if (JSON.stringify(readFile()) !== JSON.stringify(plain)) writeFile(plain); } catch (_) {}
        }
    }
    if (!rows) rows = readFile();
    for (const c of rows) backfill(c);       // purani entries ka naam khud bhar jaye
    return rows.map(clean);
}
async function add({ code, link, jid, name, react }) {
    // Add par naam resolve+store (khaas taur par JID-only channel / bina-socket
    // group add, jahan naam null aata tha). Fail ho to add phir bhi hota hai,
    // backfill baad mein naam bhar dega.
    if (!name || !jid) {
        try {
            const r = await panelStatus.resolveGroup({ code, link, jid, name });
            name = name || r.name; jid = jid || r.jid;
        } catch (_) {}
    }
    const entry = { code, link, jid: jid || null, name: name || null, react: !!react, addedAt: new Date().toISOString() };
    if (entry.name && entry.jid) panelStatus.setName(entry.jid, entry.name, 'group');
    if (useMongo()) {
        try {
            await Model.updateOne({ code }, { $setOnInsert: entry }, { upsert: true });
            // pehle se maujood entry mein ghayab naam/jid/link bhar do
            for (const k of ['name', 'jid', 'link']) {
                if (entry[k]) await Model.updateOne(
                    { code, $or: [{ [k]: null }, { [k]: '' }, { [k]: { $exists: false } }] },
                    { $set: { [k]: entry[k] } });
            }
            return entry;
        } catch (_) {}
    }
    const l = readFile();
    const existing = l.find(x => x.code === code);
    if (!existing) { l.push(entry); writeFile(l); }
    else {
        let changed = false;
        for (const k of ['name', 'jid', 'link']) if (!existing[k] && entry[k]) { existing[k] = entry[k]; changed = true; }
        if (changed) writeFile(l);
        return clean(existing);
    }
    return entry;
}
async function update(code, patch) {
    if (patch && patch.name && patch.jid) panelStatus.setName(patch.jid, patch.name, 'group');
    if (useMongo()) { try { await Model.updateOne({ code }, { $set: patch }); return; } catch (_) {} }
    const l = readFile(); const x = l.find(c => c.code === code); if (x) { Object.assign(x, patch); writeFile(l); }
}
async function remove(code) {
    if (useMongo()) { try { const r = await Model.deleteOne({ code }); return r.deletedCount > 0; } catch (_) {} }
    const l = readFile(); const n = l.filter(c => c.code !== code); writeFile(n); return n.length !== l.length;
}
module.exports = { list, add, update, remove };
