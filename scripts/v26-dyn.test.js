// node scripts/v26-dyn.test.js — v26 ladder: dyn (Safari registration -> Android login) -> mac (same creds) / android -> web. Koi WhatsApp/network nahi.
delete process.env.WA_DYNAMIC_PAIR; delete process.env.PAIR_DYNAMIC;
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const PI = require('../lib/pair-identity');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; } };
const fresh = () => { PI._reset(); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pi26-')); PI.init(d); return d; };
const N = '923401571917';

t('nayi pairing default dyn + creds stamp', () => {
    fresh(); const c = {}; const p = PI.pickMode(N, c, false, 'android');
    assert.strictEqual(p.mode, 'dyn'); assert.strictEqual(c.ahmadIdentity, 'dyn');
});
t('purani field-less paired session: android, stamp nahi', () => {
    fresh(); const c = { registered: true, account: {} }; const p = PI.pickMode(N, c, true, 'android');
    assert.strictEqual(p.mode, 'android'); assert.strictEqual(c.ahmadIdentity, undefined);
});
t('WA_IDENTITY=ubuntu (default android nahi) => fallback band, android', () => {
    fresh(); const c = {}; assert.strictEqual(PI.pickMode(N, c, false, 'ubuntu').mode, 'android'); assert.strictEqual(c.ahmadIdentity, undefined);
});
t('ladder: dyn -> android -> web', () => {
    fresh(); const c1 = {}; PI.pickMode(N, c1, false, 'android'); PI.notePaired(N);
    let r = PI.noteFailure(N, c1, 'pair-success nahi aaya'); assert.ok(r.counted && r.fallback && r.next === 'android');
    const c2 = {}; assert.strictEqual(PI.pickMode(N, c2, false, 'android').mode, 'android');
    PI.notePaired(N); r = PI.noteFailure(N, c2, 'x'); // dedup window mein hai -> gina nahi
    assert.strictEqual(r.counted, false);
});
t('ladder: dusri nakami (dedup ke baad) -> web, web par nakami gini nahi jati', () => {
    fresh(); const origNow = Date.now; let now = origNow();
    Date.now = () => now;
    try {
        const c1 = {}; PI.pickMode(N, c1, false, 'android'); PI.noteFailure(N, c1, 'a');
        now += 20000;
        const c2 = {}; assert.strictEqual(PI.pickMode(N, c2, false, 'android').mode, 'android');
        const r = PI.noteFailure(N, c2, 'b'); assert.ok(r.counted && r.count === 2 && r.next === 'web');
        const c3 = {}; assert.strictEqual(PI.pickMode(N, c3, false, 'android').mode, 'web');
        assert.strictEqual(PI.noteFailure(N, c3, 'c').counted, false);
    } finally { Date.now = origNow; }
});
t('switchToMac: sirf dyn + fresh + ek baar', () => {
    fresh(); const c = { ahmadIdentity: 'dyn', registered: true, account: {} };
    assert.strictEqual(PI.switchToMac(N, c), false);            // notePaired nahi hua
    PI.notePaired(N);
    assert.strictEqual(PI.switchToMac(N, { ahmadIdentity: 'android' }), false);
    assert.strictEqual(PI.switchToMac(N, c), true); assert.strictEqual(c.ahmadIdentity, 'mac');
    assert.strictEqual(PI.switchToMac(N, { ahmadIdentity: 'dyn' }), false);   // dobara nahi
});
t('switch ke baad creds.json stamp fail bhi ho to pickMode dyn creds ko mac banata hai', () => {
    fresh(); PI.notePaired(N); const c = { ahmadIdentity: 'dyn' }; PI.switchToMac(N, c);
    const stale = { ahmadIdentity: 'dyn' };   // purani in-memory/restore copy
    const p = PI.pickMode(N, stale, true, 'android'); assert.strictEqual(p.mode, 'mac'); assert.strictEqual(stale.ahmadIdentity, 'mac');
});
t('nayi pairing mac flag saaf karti hai', () => {
    fresh(); PI.notePaired(N); PI.switchToMac(N, { ahmadIdentity: 'dyn' });
    PI.pickMode(N, {}, false, 'android');
    assert.strictEqual(PI.pickMode(N, { ahmadIdentity: 'dyn' }, true, 'android').mode, 'dyn');
});
t('mac session par nakami gini jati hai aur agla mode android', () => {
    fresh(); PI.notePaired(N);
    const r = PI.noteFailure(N, { ahmadIdentity: 'mac' }, '401'); assert.ok(r.counted && r.next === 'android');
    assert.ok(PI.shouldAbandonFresh(N));
});
t('dyn session open ho to purani nakamiyan saaf; android par aaye number ka record rehta hai', () => {
    fresh(); PI.noteFailure(N, {}, 'x'); PI.noteOpen(N, { ahmadIdentity: 'dyn' });
    assert.strictEqual(PI.pickMode(N, {}, false, 'android').mode, 'dyn');
    fresh(); PI.noteFailure(N, {}, 'x'); PI.noteOpen(N, { ahmadIdentity: 'android' });
    assert.strictEqual(PI.pickMode(N, {}, false, 'android').mode, 'android');
});
t('notice: agla mode wapas milta hai (ek baar)', () => {
    fresh(); PI.noteFailure(N, {}, 'x');
    assert.strictEqual(PI.peekNotice(N), true); assert.strictEqual(PI.takeNotice(N), 'android'); assert.strictEqual(PI.takeNotice(N), false);
});
t('kill-switch WA_DYNAMIC_PAIR=0 => purana android -> web', () => {
    process.env.WA_DYNAMIC_PAIR = '0';
    try {
        fresh(); const c = {}; assert.strictEqual(PI.pickMode(N, c, false, 'android').mode, 'android');
        PI.noteFailure(N, c, 'x'); assert.strictEqual(PI.pickMode(N, {}, false, 'android').mode, 'web');
    } finally { delete process.env.WA_DYNAMIC_PAIR; }
});
t('socket-identity: dyn/mac tuples', () => {
    const SI = require('../lib/socket-identity');
    const a = SI.dynIdentity(false), b = SI.dynIdentity(true), m = SI.macIdentity();
    assert.deepStrictEqual(a.browser.slice(0, 2), ['Mac OS', 'Safari']); assert.strictEqual(a.identity, 'safari-pair');
    assert.strictEqual(b.browser[1], 'Android'); assert.strictEqual(b.identity, 'android');
    assert.deepStrictEqual(m.browser.slice(0, 2), ['Mac OS', 'Safari']);
});

const restartTest = () => {
    const d = fresh(); PI.notePaired(N); PI.switchToMac(N, { ahmadIdentity: 'dyn' });
    return new Promise((res) => setTimeout(res, 700)).then(() => {
        PI._reset(); PI.init(d);
        assert.strictEqual(PI.pickMode(N, { ahmadIdentity: 'dyn' }, true, 'android').mode, 'mac');
    });
};

restartTest().then(() => { pass++; console.log('  ok  mac switch ka flag restart ke baad (file se) bhi rehta hai'); }, (e) => { process.exitCode = 1; console.error('FAIL  restart: ' + e.message); })
  .then(() => { console.log(process.exitCode ? '\nFAILED' : `\nALL OK (${pass})`); });
