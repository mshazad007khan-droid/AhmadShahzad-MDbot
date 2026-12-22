// lib/safe-auth-state.js — Baileys useMultiFileAuthState ka ENOSPC-safe (volume full) version.
//
// Baileys ka asli useMultiFileAuthState `writeFile(path, json)` karta hai — file pehle TRUNCATE hoti hai,
// phir likhi jati hai. Volume full ho to truncate ho chuki file khaali/aadhi reh jati hai:
//   * creds.json corrupt -> restart par session "mar" jata hai (naya pairing),
//   * key files (pre-key / session / sender-key) corrupt -> messages decrypt nahi hote.
//
// Yahan:
//   1) Har write ATOMIC: tmp file likho -> rename. Purani file tab tak salamat jab tak nayi poori na likhi jaye.
//   2) ENOSPC par disk-guard se foran safai (onEnospc) aur ek dafa retry.
//   3) Phir bhi na likhi jaye to key RAM mein (pending) rakho aur har 20s dobara likhne ki koshish — socket
//      chalta rehta hai, throw nahi hota (pehle throw se pura connection/decrypt toot jata tha).
//   4) creds.json par fsync (power/crash se bachao) — saveCreds fail ho to throw (main.js log karta hai).
// Return shape Baileys wali hi hai: { state: { creds, keys }, saveCreds } (+ flushPending, stats).
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const isFull = (e) => !!(e && (e.code === 'ENOSPC' || e.code === 'EDQUOT' || /no space left|disk quota/i.test(String(e.message || ''))));
const fixFileName = (file) => String(file).replace(/\//g, '__').replace(/:/g, '-');

async function atomicWrite(file, text, doFsync) {
    if (typeof text !== 'string' || text.length === 0) throw new Error('empty write refused: ' + path.basename(file));
    const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    let fh = null;
    try {
        fh = await fsp.open(tmp, 'w');
        await fh.writeFile(text);
        if (doFsync) { try { await fh.sync(); } catch (_) {} }
        await fh.close(); fh = null;
        await fsp.rename(tmp, file);
    } catch (e) {
        try { if (fh) await fh.close(); } catch (_) {}
        try { await fsp.unlink(tmp); } catch (_) {}
        throw e;
    }
}

// opts: { log(msg, level), onEnospc(): sync/async safai, baileys (test ke liye) }
async function useSafeAuthState(folder, opts) {
    opts = opts || {};
    const log = typeof opts.log === 'function' ? opts.log : () => {};
    const onEnospc = typeof opts.onEnospc === 'function' ? opts.onEnospc : () => {};
    const baileys = opts.baileys || require('@whiskeysockets/baileys');
    const { useMultiFileAuthState, BufferJSON, proto } = baileys;

    const mirror = require('./mongo-auth').forFolder(folder, log);
    if (mirror) await mirror.restore();

    // Folder banana bhi ENOSPC se fail ho sakta hai — safai ke baad ek retry.
    let base;
    try { base = await useMultiFileAuthState(folder); }
    catch (e) {
        if (!isFull(e)) throw e;
        try { await onEnospc(); } catch (_) {}
        base = await useMultiFileAuthState(folder);
    }

    const pending = new Map();          // file -> { value, text }
    let credsPending = false;
    const chains = new Map();           // file -> Promise (ek file ki writes ek-ek karke)
    let lastWarn = 0;
    const stats = { writes: 0, enospc: 0, deferred: 0, flushed: 0 };

    const warnFull = (what) => {
        const now = Date.now();
        if (now - lastWarn < 60000) return;
        lastWarn = now;
        log(`${path.basename(folder)}: ${what} save nahi ho saki — volume full (RAM mein rakhi, safai ke baad khud likh dunga)`, 'warning');
    };

    async function writeWithRetry(file, text, doFsync) {
        try { await atomicWrite(file, text, doFsync); stats.writes++; return; }
        catch (e) {
            if (!isFull(e)) {
                // folder gayab ho gaya ho (quarantine/rename) to dobara banao aur ek baar phir likho
                if (e && e.code === 'ENOENT') { await fsp.mkdir(path.dirname(file), { recursive: true }); await atomicWrite(file, text, doFsync); stats.writes++; return; }
                throw e;
            }
            stats.enospc++;
            try { await onEnospc(); } catch (_) {}
            await atomicWrite(file, text, doFsync);   // doosri fail par throw — caller handle karega
            stats.writes++;
        }
    }

    function serial(file, fn) {
        const prev = chains.get(file) || Promise.resolve();
        const next = prev.then(fn, fn);
        chains.set(file, next.catch(() => {}));
        return next;
    }

    const convert = (type, value) => {
        if (type === 'app-state-sync-key' && value && proto && proto.Message && proto.Message.AppStateSyncKeyData) {
            const K = proto.Message.AppStateSyncKeyData;
            try { return typeof K.create === 'function' ? K.create(value) : K.fromObject(value); } catch (_) { return value; }
        }
        return value;
    };

    const keys = {
        get: async (type, ids) => {
            const data = await base.state.keys.get(type, ids);
            if (pending.size) {
                for (const id of ids) {
                    const p = pending.get(fixFileName(`${type}-${id}.json`));
                    if (p) data[id] = convert(type, p.value);
                }
            }
            return data;
        },
        set: async (data) => {
            const tasks = [];
            for (const category in data) {
                for (const id in data[category]) {
                    const value = data[category][id];
                    const file = fixFileName(`${category}-${id}.json`);
                    const full = path.join(folder, file);
                    if (value) {
                        let text;
                        try { text = JSON.stringify(value, BufferJSON.replacer); } catch (e) { log(`${file}: serialize fail ${e.message}`, 'warning'); continue; }
                        if (mirror) mirror.put(file, base.state.creds.registrationId, text);
                        tasks.push(serial(file, async () => {
                            try { await writeWithRetry(full, text, false); pending.delete(file); }
                            catch (e) {
                                pending.set(file, { value, text });
                                stats.deferred++;
                                if (isFull(e)) warnFull(`key ${category}`);
                                else log(`${file}: key save fail (${e.message}) — RAM mein rakhi`, 'warning');
                                scheduleFlush();
                            }
                        }));
                    } else {
                        if (mirror) mirror.put(file, base.state.creds.registrationId, null);
                        tasks.push(serial(file, async () => {
                            pending.delete(file);
                            try { await fsp.unlink(full); } catch (_) {}
                        }));
                    }
                }
            }
            await Promise.all(tasks);
        },
    };

    async function saveCreds() {
        const text = JSON.stringify(base.state.creds, BufferJSON.replacer);
        const full = path.join(folder, 'creds.json');
        if (mirror) mirror.put('creds.json', base.state.creds.registrationId, text);
        await serial('creds.json', async () => {
            try { await writeWithRetry(full, text, true); credsPending = false; }
            catch (e) { credsPending = true; scheduleFlush(); throw e; }
        });
    }

    let flushTimer = null;
    function scheduleFlush() {
        if (flushTimer) return;
        flushTimer = setTimeout(async () => { flushTimer = null; await flushPending(); }, 20000);
        if (flushTimer.unref) flushTimer.unref();
    }
    async function flushPending() {
        if (!pending.size && !credsPending) return 0;
        let ok = 0;
        if (credsPending) { try { await saveCreds(); ok++; } catch (_) {} }
        for (const [file, p] of [...pending.entries()]) {
            try { await serial(file, () => writeWithRetry(path.join(folder, file), p.text, false)); pending.delete(file); ok++; stats.flushed++; } catch (_) {}
        }
        if (pending.size || credsPending) scheduleFlush();
        else log(`${path.basename(folder)}: RAM mein ruki saari keys/creds disk par likh di gayin`, 'success');
        return ok;
    }

    return { state: { creds: base.state.creds, keys }, saveCreds, flushPending, stats, pendingCount: () => pending.size + (credsPending ? 1 : 0) };
}

module.exports = { useSafeAuthState, atomicWrite, isFull, fixFileName };
