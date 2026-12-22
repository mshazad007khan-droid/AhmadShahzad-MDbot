// lib/lowmem.js — chhoti RAM (Railway trial) ke liye defaults. Railway Variables mein diya hua hamesha jeetta hai.
'use strict';
const fs = require('fs');

function limitMB() {
    for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
        try {
            const n = Number(fs.readFileSync(f, 'utf8').trim());
            if (n > 0 && n < 64 * 1024 ** 3) return Math.round(n / 1048576);
        } catch (_) {}
    }
    return 512;
}

const mb = limitMB();
const def = (k, v) => { if (!process.env[k]) process.env[k] = String(v); };
def('STORE_PER_CHAT', 15);
def('STORE_MAX_CHATS', 50);
def('STORE_PER_STATUS', 60);
def('MAX_RSS_MB', Math.round(mb * 0.85));   // pehle fixed 450 tha, is liye baar baar restart
def('MALLOC_ARENA_MAX', 2);
if (!/max-old-space-size/.test(process.env.NODE_OPTIONS || '')) {
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --max-old-space-size=${Math.max(192, Math.round(mb * 0.55))}`.trim();
}

if (process.env.AHMAD_CHILD === '1') {
    try { const sharp = require('sharp'); sharp.cache(false); sharp.concurrency(1); } catch (_) {}
    console.log(`[lowmem] container RAM ${mb}MB, restart limit ${process.env.MAX_RSS_MB}MB`);
}
