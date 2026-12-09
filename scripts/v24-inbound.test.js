// node scripts/v24-inbound.test.js — v24 tests: inbound-watchdog (stall + rolling refresh + storm)
'use strict';
const EventEmitter = require('events');
const assert = require('assert');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '\n     ', e && e.stack || e); } };

function mk(number, opts) {
    delete require.cache[require.resolve('../lib/inbound-watchdog')];
    const IW = require('../lib/inbound-watchdog');
    const conn = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: number + ':1@s.whatsapp.net' } };
    let clock = 1000000;
    const calls = [], logs = [];
    const h = IW.attach(conn, number, Object.assign({ now: () => clock, log: (m, l) => logs.push(l + ': ' + m), reconnect: (n, why) => calls.push([n, why]) }, opts || {}));
    const adv = (ms) => { clock += ms; h.tick(); };
    conn.ev.emit('connection.update', { connection: 'open' });
    return { IW, conn, calls, logs, adv, h, set: (ms) => { clock += ms; } };
}

(async () => {
    console.log('inbound-watchdog');
    await t('messages aate rahen aur upsert fire ho => koi reconnect nahi', async () => {
        const x = mk('923000000001');
        x.adv(100000);
        for (let i = 0; i < 10; i++) { x.conn.ws.emit('CB:message', {}); x.adv(1000); x.conn.ev.emit('messages.upsert', { messages: [] }); }
        x.adv(120000);
        assert.strictEqual(x.calls.length, 0);
    });
    await t('raw messages aaye magar upsert nahi (60s+) => reconnect', async () => {
        const x = mk('923000000002');
        x.adv(100000);
        for (let i = 0; i < 4; i++) x.conn.ws.emit('CB:message', {});
        x.adv(30000); assert.strictEqual(x.calls.length, 0);
        x.adv(40000); assert.strictEqual(x.calls.length, 1);
        assert.match(x.calls[0][1], /inbound stall/);
    });
    await t('naye connect ke 90s grace mein stall nahi maana jata', async () => {
        const x = mk('923000000003');
        for (let i = 0; i < 5; i++) x.conn.ws.emit('CB:message', {});
        x.adv(70000); assert.strictEqual(x.calls.length, 0);
    });
    await t('sirf 1-2 raw node (peer/protocol message) => reconnect nahi', async () => {
        const x = mk('923000000004');
        x.adv(100000);
        x.conn.ws.emit('CB:message', {}); x.conn.ws.emit('CB:message', {});
        x.adv(300000); assert.strictEqual(x.calls.length, 0);
    });
    await t('rolling refresh: purana + idle socket => reconnect, aur busy ho to ruk kar', async () => {
        const x = mk('923000000005', { maxAgeMs: 3600000 });
        x.h._st.maxAge = 3600000;
        x.adv(3600000 - 1000); assert.strictEqual(x.calls.length, 0);
        x.conn.ws.emit('CB:message', {}); x.conn.ev.emit('messages.upsert', {});   // abhi busy
        x.adv(2000); assert.strictEqual(x.calls.length, 0);
        x.adv(40000); assert.strictEqual(x.calls.length, 1);
        assert.strictEqual(x.calls[0][1], 'rolling refresh');
    });
    await t('rolling refresh: hamesha busy ho to bhi 30 min baad force', async () => {
        const x = mk('923000000006', { maxAgeMs: 3600000 });
        x.h._st.maxAge = 3600000;
        let fired = 0;
        for (let i = 0; i < 600 && !x.calls.length; i++) { x.conn.ws.emit('CB:message', {}); x.conn.ev.emit('messages.upsert', {}); x.adv(15000); fired++; }
        assert.strictEqual(x.calls.length, 1);
    });
    await t('socket close par timer ruk jata hai, dobara fire nahi hota', async () => {
        const x = mk('923000000007');
        x.adv(100000);
        for (let i = 0; i < 4; i++) x.conn.ws.emit('CB:message', {});
        x.conn.ev.emit('connection.update', { connection: 'close' });
        x.adv(100000); assert.strictEqual(x.calls.length, 0);
    });
    await t('storm: 3 alag sessions stall => onStorm (process restart), reconnect nahi', async () => {
        delete require.cache[require.resolve('../lib/inbound-watchdog')];
        const IW = require('../lib/inbound-watchdog');
        const realNow = Date.now; let clock = realNow() + 20 * 60 * 1000;   // boot ke 10 min baad
        Date.now = () => clock;
        try {
            let storm = 0, rec = 0; const hs = [];
            for (const n of ['923111', '923222', '923333']) {
                const conn = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: n } };
                const h = IW.attach(conn, n, { log() {}, reconnect: () => rec++, onStorm: () => storm++ });
                conn.ev.emit('connection.update', { connection: 'open' });
                hs.push([conn, h]);
            }
            clock += 100000;
            for (const [c] of hs) for (let i = 0; i < 4; i++) c.ws.emit('CB:message', {});
            clock += 70000;
            for (const [, h] of hs) h.tick();
            assert.strictEqual(storm, 1); assert.strictEqual(rec, 2);   // pehle do alag reconnect, teesre par storm
        } finally { Date.now = realNow; }
    });
    console.log(`\n${pass} pass, ${fail} fail`);
    process.exit(fail ? 1 : 0);
})();
