// node scripts/v25-fallback.test.js — lib/pair-identity.js (Android fail -> web fallback) ka test. Koi WhatsApp/network nahi.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.WA_DYNAMIC_PAIR = '0';   // v26: ye test purane (v25) android -> web ladder ka hai; v26 ka test scripts/v26-dyn.test.js
const PI = require('../lib/pair-identity');

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; } };
const fresh = () => { PI._reset(); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-')); PI.init(d); return d; };

t('nayi pairing default Android, creds par stamp', () => {
    fresh(); const creds = {};
    const p = PI.pickMode('923001112222', creds, false, 'android');
    assert.strictEqual(p.mode, 'android'); assert.strictEqual(creds.ahmadIdentity, 'android');
});

t('purani (field-less) paired session: Android, stamp NAHI (koi identity switch nahi)', () => {
    fresh(); const creds = { registered: true, account: {} };
    const p = PI.pickMode('923001112222', creds, true, 'android');
    assert.strictEqual(p.mode, 'android'); assert.strictEqual(creds.ahmadIdentity, undefined);
});

t('creds mein web ho to hamesha web (restart / reconnect par bhi)', () => {
    fresh(); const creds = { ahmadIdentity: 'web', registered: true, account: {} };
    assert.strictEqual(PI.pickMode('923001112222', creds, true, 'android').mode, 'web');
    // nakamiyon ka record kuch bhi kahe, stamped session ki identity nahi badalti
    assert.strictEqual(PI.pickMode('923001112222', { ahmadIdentity: 'android' }, true, 'android').mode, 'android');
});

t('ek Android nakami -> agli pairing web', () => {
    fresh(); const n = '923336896451';
    const c1 = {}; PI.pickMode(n, c1, false, 'android');
    PI.notePaired(n);
    const r = PI.noteFailure(n, c1, 'pair-success nahi aaya');
    assert.ok(r.counted && r.fallback && r.count === 1);
    const c2 = {}; const p = PI.pickMode(n, c2, false, 'android');
    assert.strictEqual(p.mode, 'web'); assert.strictEqual(c2.ahmadIdentity, 'web'); assert.strictEqual(p.reason, 'fallback');
});

t('doosre numbers par asar nahi', () => {
    fresh(); const c = {}; PI.noteFailure('923336896451', c, 'x');
    assert.strictEqual(PI.pickMode('923149003042', {}, false, 'android').mode, 'android');
});

t('web identity wali session ki nakami Android nakami nahi gini jati', () => {
    fresh(); const r = PI.noteFailure('923001112222', { ahmadIdentity: 'web' }, 'x');
    assert.strictEqual(r.counted, false);
    assert.strictEqual(PI.chooseMode('923001112222', 'android'), 'android');
});

t('ek hi nakami (90s timer + close event) do baar nahi ginti', () => {
    fresh(); const c = {};
    assert.ok(PI.noteFailure('923001112222', c, 'a').counted);
    assert.strictEqual(PI.noteFailure('923001112222', c, 'b').counted, false);
    assert.strictEqual(PI.summary().androidFailedNumbers, 1);
});

t('PAIR_ANDROID_TRIES=2: pehli nakami par abhi bhi Android, doosri par web', () => {
    fresh(); process.env.PAIR_ANDROID_TRIES = '2';
    try {
        const n = '923001112222';
        PI.noteFailure(n, {}, 'a');
        assert.strictEqual(PI.chooseMode(n, 'android'), 'android');
        assert.strictEqual(PI.noteFailure(n, {}, 'dup').counted, false);   // dedup window
        PI._reset(); PI.init(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-')));
        PI.noteFailure(n, {}, 'a');
        const db = JSON.parse(JSON.stringify(PI.summary()));
        assert.strictEqual(db.tries, 2);
    } finally { delete process.env.PAIR_ANDROID_TRIES; }
});

t('PAIR_FALLBACK=0 ya default identity ubuntu: fallback band, stamp nahi', () => {
    fresh(); process.env.PAIR_FALLBACK = '0';
    try {
        const c = {}; PI.noteFailure('923001112222', c, 'x');
        assert.strictEqual(PI.chooseMode('923001112222', 'android'), 'android');
        assert.strictEqual(PI.pickMode('923001112222', c, false, 'android').stamped, false);
    } finally { delete process.env.PAIR_FALLBACK; }
    fresh();
    assert.strictEqual(PI.fallbackEnabled('ubuntu'), false);
});

t('fresh-unopened: pair ke baad nakami -> abandon flag; open par saaf', () => {
    fresh(); const n = '923149003042'; const c = {};
    PI.notePaired(n);
    assert.ok(PI.isFreshUnopened(n)); assert.strictEqual(PI.shouldAbandonFresh(n), false);
    PI.noteFailure(n, c, '401 login');
    assert.ok(PI.shouldAbandonFresh(n));
    PI.noteOpen(n, c);
    assert.strictEqual(PI.isFreshUnopened(n), false); assert.strictEqual(PI.shouldAbandonFresh(n), false);
    assert.strictEqual(PI.chooseMode(n, 'android'), 'android');   // Android chal gaya = purani nakami bekaar
});

t('web par kamyab number ka flag open ke baad bhi rehta hai', () => {
    fresh(); const n = '923001112222';
    PI.noteFailure(n, {}, 'x');
    PI.noteOpen(n, { ahmadIdentity: 'web' });
    assert.strictEqual(PI.chooseMode(n, 'android'), 'web');
});

t('peekNotice consume nahi karta', () => {
    fresh(); const n = '923001112222';
    PI.noteFailure(n, {}, 'x');
    assert.strictEqual(PI.peekNotice(n), true); assert.strictEqual(PI.peekNotice(n), true);
    assert.strictEqual(PI.takeNotice(n), 'web'); assert.strictEqual(PI.peekNotice(n), false);
});

t('notice ek baar milta hai', () => {
    fresh(); const n = '923001112222';
    PI.noteFailure(n, {}, 'x');
    assert.strictEqual(PI.takeNotice(n), 'web'); assert.strictEqual(PI.takeNotice(n), false);
});

t('restart ke baad (file se) flag wapas aata hai', () => {
    const d = fresh(); const n = '923001112222';
    PI.noteFailure(n, {}, 'x');
    // save debounce — seedha file likhwane ke liye thori der
    return new Promise((res) => setTimeout(() => {
        const j = JSON.parse(fs.readFileSync(path.join(d, 'pair-identity.json'), 'utf8'));
        assert.ok(j.fails[n] && j.fails[n].count === 1);
        PI._reset(); PI.init(d);
        assert.strictEqual(PI.chooseMode(n, 'android'), 'web');
        res();
    }, 700));
});

setTimeout(() => { console.log(`\n${process.exitCode ? 'FAILED' : 'ALL PASSED'} (${pass} ok)`); }, 1000);
