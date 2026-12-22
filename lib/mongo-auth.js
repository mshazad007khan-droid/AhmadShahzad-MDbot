// lib/mongo-auth.js — poora WhatsApp session (creds + saari keys) MongoDB mein mirror.
// Disk khali ho (redeploy / bina volume) to session yahin se wapas aata hai.
'use strict';
const fs = require('fs');
const path = require('path');

let deps = null;   // test ke liye
function load() {
    if (deps) return deps;
    const mongoose = require('mongoose');
    const config = require('../config');
    const uri = String(config.MONGODB_URI || '').trim();
    const enabled = !!uri && !/USERNAME:PASSWORD|@CLUSTER\.mongodb\.net/i.test(uri);
    const schema = new mongoose.Schema({ number: String, name: String, reg: Number, data: String });
    schema.index({ number: 1, name: 1 }, { unique: true });
    const Model = mongoose.models.AuthFile || mongoose.model('AuthFile', schema);
    const ready = async () => {
        if (!enabled) return false;
        if (mongoose.connection.readyState !== 1) require('./database').connectdb().catch(() => {});
        for (let i = 0; i < 80 && mongoose.connection.readyState !== 1; i++) await new Promise(r => setTimeout(r, 250));
        return mongoose.connection.readyState === 1;
    };
    deps = { enabled, Model, ready };
    return deps;
}

const queue = new Map();   // "number|name" -> { number, name, reg, data } (data null = delete)
const seeded = new Set();
let timer = null, running = null, hooked = false;

function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, 2000);
    if (timer.unref) timer.unref();
}
function push(number, name, reg, data) {
    queue.set(`${number}|${name}`, { number, name, reg, data });
    schedule();
}
function flush() {
    if (running) return running;
    running = (async () => {
        const { Model, ready } = load();
        if (!queue.size || !(await ready())) return;
        while (queue.size) {
            const batch = [...queue.entries()].slice(0, 200);
            batch.forEach(([k]) => queue.delete(k));
            try {
                await Model.bulkWrite(batch.map(([, v]) => v.data === null
                    ? { deleteOne: { filter: { number: v.number, name: v.name } } }
                    : { updateOne: { filter: { number: v.number, name: v.name }, update: { $set: { reg: v.reg, data: v.data } }, upsert: true } }
                ), { ordered: false });
            } catch (e) {
                for (const [k, v] of batch) if (!queue.has(k)) queue.set(k, v);
                console.log('[mongo-auth] save fail, dobara koshish hogi:', e.message);
                break;
            }
        }
    })().catch(e => console.log('[mongo-auth]', e.message)).finally(() => { running = null; if (queue.size) schedule(); });
    return running;
}

async function removeNumber(number) {
    const { enabled, Model, ready } = load();
    if (!enabled) return;
    for (const k of queue.keys()) if (k.startsWith(number + '|')) queue.delete(k);
    seeded.delete(number);
    if (running) await running;
    if (await ready()) await Model.deleteMany({ number });
}

const readCreds = (folder) => { try { return JSON.parse(fs.readFileSync(path.join(folder, 'creds.json'), 'utf8')); } catch (_) { return null; } };
const listJson = (folder) => { try { return fs.readdirSync(folder).filter(f => f.endsWith('.json')); } catch (_) { return []; } };

// disk par sirf creds.json ho (naya disk) to Mongo se baqi keys wapas; keys maujood hon to unka backup.
async function sync(folder, number, log) {
    const { Model, ready } = load();
    const creds = readCreds(folder);
    if (!creds || !(creds.registered || creds.account)) return;
    const files = listJson(folder);
    if (files.some(f => f !== 'creds.json')) {
        if (seeded.has(number)) return;
        seeded.add(number);
        for (const f of files) {
            try { push(number, f, creds.registrationId, fs.readFileSync(path.join(folder, f), 'utf8')); } catch (_) {}
        }
        return;
    }
    if (!(await ready())) return log('MongoDB connect nahi hua — keys restore nahi ho sakin', 'warning');
    const docs = await Model.find({ number, reg: creds.registrationId }).lean();
    for (const d of docs) {
        if (d.data && path.basename(d.name) === d.name) fs.writeFileSync(path.join(folder, d.name), d.data);
    }
    seeded.add(number);
    if (docs.length) log(`Session ${number}: MongoDB se ${docs.length} session files wapas aayin`, 'success');
}

function forFolder(folder, log) {
    const m = /^session_(\d+)$/.exec(path.basename(folder));
    if (!m || !load().enabled) return null;
    const number = m[1];
    if (!hooked) {
        hooked = true;
        for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { flush(); });
    }
    return {
        restore: () => sync(folder, number, log).catch(e => log(`Mongo session restore fail: ${e.message}`, 'warning')),
        put: (name, reg, data) => push(number, name, reg, data),
    };
}

module.exports = { forFolder, removeNumber, flush, _setDeps: (d) => { deps = d; } };
