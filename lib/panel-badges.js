// lib/panel-badges.js — Group Status v1 (panel CH/GR badge)
// Panel user ke paas "CH" badge: ye user kisi channel mein Admin/Owner
// hai. "GR" badge: kisi group mein admin hai. Check mehnga hai (mex /
// group list), is liye cache + background refresh — metrics kabhi rukti
// nahi, pehli dafa badge na ho to agli refresh mein aa jata hai.
'use strict';

const TTL_MS = 10 * 60 * 1000;
const cache = new Map();   // number -> { ch, chCount, gr, grCount, at }
const inflight = new Set();

async function compute(sock, deps) {
    deps = deps || {};
    const adminChannels = deps.adminChannels || require('./chforward').adminChannels;
    const discoverGroups = deps.discoverGroups || require('./channel-group-broadcast').discoverGroups;
    const [chMap, grp] = await Promise.all([
        Promise.resolve().then(() => adminChannels(sock)).catch(() => new Map()),
        Promise.resolve().then(() => discoverGroups(sock)).catch(() => ({ groups: [] }))
    ]);
    const chCount = chMap && typeof chMap.size === 'number' ? chMap.size : 0;
    const grCount = ((grp && grp.groups) || []).filter(g => g && g.admin).length;
    return { ch: chCount > 0, chCount, gr: grCount > 0, grCount, at: Date.now() };
}

function badgesFor(number, sock, deps) {
    const hit = cache.get(String(number));
    const fresh = hit && (Date.now() - hit.at < TTL_MS);
    if (!fresh && sock && !inflight.has(String(number))) {
        inflight.add(String(number));
        compute(sock, deps)
            .then(b => cache.set(String(number), b))
            .catch(() => {})
            .finally(() => inflight.delete(String(number)));
    }
    return hit || { ch: false, chCount: 0, gr: false, grCount: 0, pending: true };
}

module.exports = { badgesFor, compute, _cache: cache, TTL_MS };
