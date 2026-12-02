// lib/instance-heartbeat.js — cross-instance detection (PAIR4-B/P3). No WhatsApp, no network pairing.
//
// Masla: ek hi MongoDB + ek hi numbers par do bot processes (do Railway
// deployments/services, ya doosra project) chal rahe hon to WhatsApp dono ko
// ek hi identity samajhta hai — ek ki LOGIN doosre ko 401 "Stream Errored
// (conflict)" se gira deti hai, aur pairing sockets <1s mein 428 khate hain.
// Aik process doosre ko dekh nahi sakta (INSTANCE_ID sirf apna dikhta hai),
// is liye shared store (MongoDB) mein heartbeat chahiye: har instance har
// 60s apna {instanceId, deployment, pid, bootAt, lastSeen, live} likhta hai;
// /api/diag 5 min mein dikhi doosri instances dikhata hai. Mongo down ho to
// heartbeat chup-chaap skip karta hai (diag mongoReadyState 0 batata rehta hai).
// Sirf detection hai — koi session delete nahi hoti, koi socket nahi giraya
// jata. Default language Urdu hi rehti hai (log lines Roman Urdu mein hain).
'use strict';

const HEARTBEAT_MS = 60 * 1000;
const STALE_MS = 5 * 60 * 1000;
const COLLECTION = 'bot_instances';

// Docs mein se apne ilawa taaza instances (5 min ke andar heartbeat aaya ho).
function findOtherInstances(docs, selfId, nowMs) {
    const now = Number(nowMs) || Date.now();
    const out = [];
    for (const d of (docs || [])) {
        if (!d || d.instanceId === selfId) continue;
        const last = Number(d.lastSeen) || 0;
        if (!last || now - last > STALE_MS) continue;
        out.push({
            instanceId: String(d.instanceId),
            deployment: d.deployment || null,
            pid: d.pid === undefined || d.pid === null ? null : d.pid,
            bootAt: d.bootAt === undefined || d.bootAt === null ? null : d.bootAt,
            lastSeenSecAgo: Math.round((now - last) / 1000),
            live: d.live === undefined || d.live === null ? null : d.live,
        });
    }
    return out;
}

// Ek heartbeat likho. opts._mongo sirf tests ke liye seam hai — production mein
// mongoose lazily require hota hai. Kabhi throw nahi karta.
async function beat(opts) {
    const o = opts || {};
    try {
        let mongo = o._mongo || null;
        if (!mongo) {
            try { mongo = require('mongoose'); } catch (_) { return { ok: false, reason: 'no-mongoose' }; }
        }
        const conn = mongo.connection || mongo;
        if (!conn || conn.readyState !== 1 || !conn.db) return { ok: false, reason: 'mongo-down' };
        await conn.db.collection(COLLECTION).updateOne(
            { instanceId: o.instanceId },
            { $set: { instanceId: o.instanceId, deployment: o.deployment || null, pid: o.pid === undefined ? null : o.pid, bootAt: o.bootAt === undefined ? null : o.bootAt, build: o.build || null, live: typeof o.liveCount === 'number' ? o.liveCount : null, lastSeen: Date.now() } },
            { upsert: true }
        );
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: String((e && e.message) || e || 'beat-failed') };
    }
}

// Taaza doosri instances parho (diag cache ke liye). Kabhi throw nahi karta.
async function listOthers(selfId, nowMs, mongoOverride) {
    try {
        let mongo = mongoOverride || null;
        if (!mongo) {
            try { mongo = require('mongoose'); } catch (_) { return { ok: false, reason: 'no-mongoose', others: [] }; }
        }
        const conn = mongo.connection || mongo;
        if (!conn || conn.readyState !== 1 || !conn.db) return { ok: false, reason: 'mongo-down', others: [] };
        const docs = await conn.db.collection(COLLECTION).find({}).toArray();
        return { ok: true, others: findOtherInstances(docs, selfId, nowMs) };
    } catch (e) {
        return { ok: false, reason: String((e && e.message) || e || 'list-failed'), others: [] };
    }
}

module.exports = { HEARTBEAT_MS, STALE_MS, COLLECTION, findOtherInstances, beat, listOthers };
