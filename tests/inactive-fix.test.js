// tests/inactive-fix.test.js — Inactive Fix v1: ek atki command bhi stall
const assert = require('assert');
const { EventEmitter } = require('events');
const watchdog = require('../lib/inbound-watchdog');

let now = 1000000;
const ev = new EventEmitter();
const ws = new EventEmitter();
const conn = { ev, ws, user: { id: '923001@s.whatsapp.net' } };
let reconnects = 0;
const { tick } = watchdog.attach(conn, '923001', {
    now: () => now,
    reconnect: () => { reconnects++; },
});
ev.emit('connection.update', { connection: 'open' });
now += 100000; // open grace guzar gaya
ws.emit('CB:message'); // sirf EK command aayi, upsert kabhi nahi
now += 61000;
tick();
assert.strictEqual(reconnects, 1, 'ek atki command par reconnect hona chahiye');
watchdog.detach('923001');
console.log('ok - Inactive Fix v1 ek atki command par reconnect');
