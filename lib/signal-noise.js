// lib/signal-noise.js (v23) — libsignal ka "Session error: Bad MAC" shor kam karo + ginti rakho.
//
// libsignal (Baileys ki encryption library) har decrypt-fail message par us contact ke SAARE purane sessions
// ek ek karke try karti hai aur har fail par console.error(stack) chhapti hai. Ek message = 20-40 error blocks
// (har block 5-6 lines) — Railway logs bhar jate hain, asli errors dab jate hain, CPU / log-rate-limit bhi lagta hai.
// Yeh "Bad MAC" khud mein bot ka crash nahi hai: WhatsApp us message ka retry bhej deta hai.
//
// Yahan: in lines ko console se hata kar sirf ginte hain, aur har 60s mein EK summary line (agar kuch hua ho).
// Doosre console messages bilkul nahi chhedte.
'use strict';

const NOISY = [
    /^Session error:/i,
    /^Failed to decrypt message with any known session/i,
    /^Closing open session in favor of incoming prekey bundle/i,
    /^Closing session:/i,
    /^Opening session:/i,
    /^Removing old closed session:/i,
    /^Migrating session to:/i,
    /^Decrypted message with closed session/i,
    /^Bad MAC/i,
];
const DECRYPT_FAIL = /^Failed to decrypt message with any known session/i;
const BAD_MAC = /Bad MAC/i;

const state = { installed: false, badMacLines: 0, decryptFails: 0, suppressed: 0, failTimes: [], lastSummaryAt: 0, orig: null };

function isNoisy(args) {
    if (!args || !args.length) return false;
    const a = args[0];
    return typeof a === 'string' && NOISY.some((re) => re.test(a));
}

function note(args) {
    state.suppressed++;
    const a = args[0];
    if (BAD_MAC.test(a)) state.badMacLines++;
    if (DECRYPT_FAIL.test(a)) {
        state.decryptFails++;
        const now = Date.now();
        state.failTimes.push(now);
        if (state.failTimes.length > 2000) state.failTimes.splice(0, state.failTimes.length - 2000);
    }
}

// Pichle windowMs mein kitne messages decrypt na ho sake (log-line se ginti)
function recentDecryptFails(windowMs) {
    const cut = Date.now() - (windowMs || 300000);
    let n = 0;
    for (let i = state.failTimes.length - 1; i >= 0 && state.failTimes[i] >= cut; i--) n++;
    return n;
}

function install(opts) {
    if (state.installed) return state;
    state.installed = true;
    const o = opts || {};
    const summaryMs = o.summaryMs || 60000;
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    state.orig = orig;
    for (const k of ['log', 'info', 'warn', 'error']) {
        console[k] = function () {
            if (isNoisy(arguments)) { note(arguments); return; }
            return orig[k].apply(console, arguments);
        };
    }
    let lastSuppressed = 0, lastFails = 0;
    const t = setInterval(() => {
        const s = state.suppressed - lastSuppressed;
        const f = state.decryptFails - lastFails;
        lastSuppressed = state.suppressed; lastFails = state.decryptFails;
        if (s > 0) orig.warn(`🔐 [signal] pichle ${Math.round(summaryMs / 1000)}s mein ${f} message decrypt nahi hue (Bad MAC), ${s} libsignal lines chhupayi gayin — WhatsApp khud retry karta hai; lagatar rahe to bot khud us contact ka session reset karta hai`);
    }, summaryMs);
    if (t.unref) t.unref();
    return state;
}

function uninstall() {
    if (!state.installed || !state.orig) return;
    for (const k of ['log', 'info', 'warn', 'error']) console[k] = state.orig[k];
    state.installed = false;
}

module.exports = { install, uninstall, isNoisy, recentDecryptFails, stats: () => ({ suppressed: state.suppressed, badMacLines: state.badMacLines, decryptFails: state.decryptFails }) };
