// lib/panel-badges.js — Panel Tool v1 (CH/GR live sync)
// CH count = sirf asal Admin/Owner channels (strict: mex role / proven
// registry is user ki). Config/panel declared channels har user par
// ginay jate thay — wahi sync ghalat tha. Ab: 60s TTL, stale par
// background refresh, fail par purani sahi value bachi rehti hai
// (0 cache nahi hota), har 45s sab live users staggered sync.
'use strict';

const TTL_MS = 5 * 60 * 1000;   // Panel Tool v2: 34 users har 60s mex+groups = RAM/timeout, count stale galat; 5min TTL
const RETRY_MS = 15 * 1000;
const cache = new Map();   // number -> {ch,chCount,channels,gr,grCount,grTotal,at,syncing,error}
const inflight = new Set();

async function compute(sock, deps) {
    deps = deps || {};
    const adminChannels = deps.adminChannels || require('./chforward').adminChannels;
    const discoverGroups = deps.discoverGroups || require('./channel-group-broadcast').discoverGroups;
    const [chMap, grp] = await Promise.all([
        adminChannels(sock, { strict: true }),
        discoverGroups(sock).catch(() => ({ groups: [] }))
    ]);
    const channels = [...(chMap && typeof chMap.entries === 'function' ? chMap.entries() : [])]
        .filter(([jid]) => String(jid).endsWith('@newsletter'))
        .map(([jid, name]) => ({ jid, name: name || jid }));
    const groups = (grp && grp.groups) || [];
    const grCount = groups.filter(g => g && g.admin).length;
    const attemptChannels = (chMap && chMap.attemptChannels && typeof chMap.attemptChannels.entries === 'function')
        ? [...chMap.attemptChannels.entries()].filter(([jid]) => String(jid).endsWith('@newsletter')).map(([jid, name]) => ({ jid, name: name || jid })) : [];
    return {
        ch: channels.length > 0, chCount: channels.length, channels,
        attemptCount: attemptChannels.length, attemptChannels,
        gr: grCount > 0, grCount, grTotal: groups.length,
        at: Date.now(), syncing: false, error: null
    };
}

function refresh(number, sock, deps) {
    const key = String(number);
    if (!sock || inflight.has(key)) return Promise.resolve(cache.get(key) || null);
    inflight.add(key);
    const prev = cache.get(key);
    if (prev) cache.set(key, { ...prev, syncing: true });
    return compute(sock, deps)
        .then(b => { cache.set(key, b); return b; })
        .catch(e => {
            // Fail par 0 mat ginno — purani sahi value rakho, 15s baad retry
            const kept = prev
                ? { ...prev, syncing: false, error: String((e && e.message) || e).slice(0, 80), retryAt: Date.now() + RETRY_MS }
                : { ch: false, chCount: 0, channels: [], gr: false, grCount: 0, grTotal: 0, at: 0, syncing: false, pending: true, error: String((e && e.message) || e).slice(0, 80), retryAt: Date.now() + RETRY_MS };
            cache.set(key, kept);
            return kept;
        })
        .finally(() => inflight.delete(key));
}

function badgesFor(number, sock, deps) {
    const key = String(number);
    const hit = cache.get(key);
    const now = Date.now();
    const stale = !hit || (now - (hit.at || 0) >= TTL_MS && now >= (hit.retryAt || 0));
    if (stale && sock) refresh(key, sock, deps).catch(() => {});
    if (!hit) return { ch: false, chCount: 0, channels: [], gr: false, grCount: 0, grTotal: 0, pending: true, syncing: true };
    return { ...hit, syncing: !!(hit.syncing || inflight.has(key)) };
}

// Har 45s sab live users ka CH/GR sync, 2s gap se (RAM/rate-limit safe)
let syncTimer = null;
function startSync(getEntries, deps) {
    if (syncTimer) return syncTimer;
    const tick = async () => {
        let entries = [];
        try { entries = getEntries() || []; } catch (_) {}
        for (const [number, sock] of entries) {
            const hit = cache.get(String(number));
            if (!hit || Date.now() - (hit.at || 0) >= TTL_MS) {
                await refresh(number, sock, deps).catch(() => {});
                await new Promise(r => setTimeout(r, 2000));
            }
        }
    };
    syncTimer = setInterval(() => { tick().catch(() => {}); }, 60 * 1000);
    if (syncTimer.unref) syncTimer.unref();
    setTimeout(() => { tick().catch(() => {}); }, 8000).unref?.();
    return syncTimer;
}

module.exports = { badgesFor, compute, refresh, startSync, _cache: cache, TTL_MS };
