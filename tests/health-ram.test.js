const assert = require('assert');
const { EventEmitter } = require('events');
const ram = require('../lib/user-ram-clean');
const H = require('../lib/session-health');
const W = require('../lib/inbound-watchdog');

// RAM safai: 30 min se pehle kuch nahi, baad mein sirf purane messages
const t0 = 1_800_000_000_000, sec = t0 / 1000;
const old = (i) => ({ key: { id: 'o' + i }, messageTimestamp: sec - 7200 });
const store = { chats: new Map([['a@g.us', Array.from({ length: 12 }, (_, i) => old(i))], ['status@broadcast', [{ messageTimestamp: sec }]]]) };
const socks = new Map([['1', { ahmadStore: store }]]);
assert.strictEqual(ram.tick(socks, null, t0), 0);
assert.strictEqual(ram.tick(socks, null, t0 + 29 * 60000), 0);
assert.strictEqual(ram.tick(socks, null, t0 + 31 * 60000), 1);
assert.strictEqual(store.chats.get('a@g.us').length, 5);
assert.strictEqual(store.chats.get('status@broadcast').length, 1);

// panel halat
assert.strictEqual(H.stateOf({ sock: null }), 'offline');
assert.strictEqual(H.stateOf({ sock: {}, live: true }), 'connecting');
assert.strictEqual(H.stateOf({ sock: { __openedAt: 1 }, live: true, inbound: { inactive: true } }), 'stuck');
assert.strictEqual(H.stateOf({ sock: { __openedAt: 1 }, live: true }), 'online');

// watchdog: overlap wale handlers aur Meta AI (msmsg) nodes se reconnect nahi
let now = 1000000, rec = 0;
const conn = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: '9@s.whatsapp.net' } };
const h = W.attach(conn, '9', { now: () => now, reconnect: () => rec++ });
conn.ev.emit('connection.update', { connection: 'open' }); now += 100000;
let prev = conn.__noteHandlerStart();
for (let i = 0; i < 20; i++) { now += 10000; const next = conn.__noteHandlerStart(); conn.__noteHandlerDone(prev); prev = next; h.tick(); }
conn.__noteHandlerDone(prev);
conn.ws.emit('CB:message', { content: [{ tag: 'enc', attrs: { type: 'msmsg' } }] });
conn.ws.emit('CB:message', { content: [{ tag: 'unavailable', attrs: {} }] });
now += 120000; h.tick();
assert.strictEqual(rec, 0);
W.detach('9');
console.log('health-ram ALL PASS');
process.exit(0);
