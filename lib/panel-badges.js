// lib/panel-badges.js — Panel Tool v3 (CH/GR strict verified counts)
// CH count = sirf asal verified Admin/Owner channels (mex role /
// metadata role / is session ki proven registry). Role maloom na ho to
// attemptCount alag, count mein nahi. GR count = verified admin groups,
// grTotal = kul participating groups (announce-skip samait).
// Fail par 0 cache NAHI hota: purani sahi value rehti hai, pehli dafa
// fail ho to pending/syncing dikhta hai aur jaldi retry hota hai —
// adhoori discovery (attempt/unresolved/unknown-self) bhi 5 minute ke
// liye pakki nahi ginni jati, 2 minute mein dobara sync hoti hai.
'use strict';

const TTL_MS = 5 * 60 * 1000;
const RETRY_MS = 15 * 1000;
const PARTIAL_RETRY_MS = 2 * 60 * 1000;
const cache = new Map();   // number -> badge
const inflight = new Set();

async function compute(sock, deps) {
    deps = deps || {};
    const adminChannels = deps.adminChannels || require('./chforward').adminChannels;
    const discoverGroups = deps.discoverGroups || require('./channel-group-broadcast').discoverGroups;
    const [chRes, grRes] = await Promise.allSettled([
        Promise.resolve().then(() => adminChannels(sock, { strict: true })),
        Promise.resolve().then(() => discoverGroups(sock))
    ]);
    const errors = {};
    let channels = [], attemptChannels = [], chVerified = false;
    if (chRes.status === 'fulfilled') {
        const chMap = chRes.value;
        channels = [...(chMap && typeof chMap.entries === 'function' ? chMap.entries() : [])]
            .filter(([jid]) => String(jid).endsWith('@newsletter'))
            .map(([jid, name]) => ({ jid, name: name || jid }));
        attemptChannels = (chMap && chMap.attemptChannels && typeof chMap.attemptChannels.entries === 'function')
            ? [...chMap.attemptChannels.entries()].filter(([jid]) => String(jid).endsWith('@newsletter')).map(([jid, name]) => ({ jid, name: name || jid })) : [];
        // Mock/ purane map par discoveryComplete na ho to attempt hi signal hai
        chVerified = chMap && chMap.discoveryComplete != null
            ? !!chMap.discoveryComplete
            : attemptChannels.length === 0;
    } else errors.ch = String((chRes.reason && chRes.reason.message) || chRes.reason).slice(0, 80);

    let grCount = 0, grTotal = 0, grUnknown = 0, grVerified = false;
    if (grRes.status === 'fulfilled') {
        const grp = grRes.value || {};
        const groups = grp.groups || [];
        grCount = groups.filter(g => g && g.admin).length;
        grTotal = grp.totalGroups != null ? grp.totalGroups : groups.length + (grp.skippedAnnounce || 0);
        grUnknown = grp.unknownSelf || 0;
        grVerified = grUnknown === 0;
    } else errors.gr = String((grRes.reason && grRes.reason.message) || grRes.reason).slice(0, 80);

    const now = Date.now();
    const complete = !errors.ch && !errors.gr && chVerified && grVerified;
    return {
        ch: channels.length > 0, chCount: channels.length, channels,
        attemptCount: attemptChannels.length, attemptChannels,
        gr: grCount > 0, grCount, grTotal, grUnknown,
        chVerified, grVerified, verified: complete,
        errors: Object.keys(errors).length ? errors : null,
        at: now, syncing: false, pending: false,
        nextSyncAt: now + (complete ? TTL_MS : PARTIAL_RETRY_MS),
        retryAt: now + (complete ? TTL_MS : PARTIAL_RETRY_MS),
        error: errors.ch || errors.gr || null
    };
}

function refresh(number, sock, deps) {
    const key = String(number);
    if (!sock || inflight.has(key)) return Promise.resolve(cache.get(key) || null);
    inflight.add(key);
    const prev = cache.get(key);
    if (prev) cache.set(key, { ...prev, syncing: true });
    return compute(sock, deps)
        .then(b => {
            // Ek hissa fail ho to us hissa ki purani sahi value rakho,
            // fail wala 0 kabhi cache na karo.
            if (b.errors && prev && !prev.pending) {
                if (b.errors.ch) {
                    b.ch = prev.ch; b.chCount = prev.chCount; b.channels = prev.channels;
                    b.attemptCount = prev.attemptCount; b.attemptChannels = prev.attemptChannels;
                    b.chVerified = prev.chVerified;
                }
                if (b.errors.gr) {
                    b.gr = prev.gr; b.grCount = prev.grCount; b.grTotal = prev.grTotal;
                    b.grUnknown = prev.grUnknown; b.grVerified = prev.grVerified;
                }
                b.nextSyncAt = Date.now() + RETRY_MS; b.retryAt = b.nextSyncAt;
            } else if (b.errors && !prev) {
                // Pehli dafa hi fail: 0 ko pakka count mat banao
                b.pending = true;
                b.at = 0;
                b.nextSyncAt = Date.now() + RETRY_MS; b.retryAt = b.nextSyncAt;
            }
            cache.set(key, b);
            return b;
        })
        .catch(e => {
            const kept = prev && !prev.pending
                ? { ...prev, syncing: false, error: String((e && e.message) || e).slice(0, 80), nextSyncAt: Date.now() + RETRY_MS, retryAt: Date.now() + RETRY_MS }
                : { ch: false, chCount: 0, channels: [], attemptCount: 0, attemptChannels: [], gr: false, grCount: 0, grTotal: 0, grUnknown: 0, chVerified: false, grVerified: false, verified: false, at: 0, syncing: false, pending: true, error: String((e && e.message) || e).slice(0, 80), nextSyncAt: Date.now() + RETRY_MS, retryAt: Date.now() + RETRY_MS };
            cache.set(key, kept);
            return kept;
        })
        .finally(() => inflight.delete(key));
}

function badgesFor(number, sock, deps) {
    const key = String(number);
    const hit = cache.get(key);
    const now = Date.now();
    const stale = !hit || now >= (hit.nextSyncAt || ((hit.at || 0) + TTL_MS));
    if (stale && sock) refresh(key, sock, deps).catch(() => {});
    if (!hit) return { ch: false, chCount: 0, channels: [], attemptCount: 0, attemptChannels: [], gr: false, grCount: 0, grTotal: 0, pending: true, syncing: true, verified: false };
    return { ...hit, syncing: !!(hit.syncing || inflight.has(key)) };
}

// Sab live users ka CH/GR sync, 2s gap se (RAM/rate-limit safe)
let syncTimer = null;
function startSync(getEntries, deps) {
    if (syncTimer) return syncTimer;
    const tick = async () => {
        let entries = [];
        try { entries = getEntries() || []; } catch (_) {}
        for (const [number, sock] of entries) {
            const hit = cache.get(String(number));
            if (!hit || Date.now() >= (hit.nextSyncAt || ((hit.at || 0) + TTL_MS))) {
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
