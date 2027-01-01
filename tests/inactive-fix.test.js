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

// v2: status/newsletter upsert pending clear nahi karega
let now2 = 5000000; const ev2 = new EventEmitter(); const ws2 = new EventEmitter();
const conn2 = { ev: ev2, ws: ws2, user: { id: '923002@s.whatsapp.net' } };
let rec2 = 0;
const h2 = watchdog.attach(conn2, '923002', { now: () => now2, reconnect: () => { rec2++; } });
ev2.emit('connection.update', { connection: 'open' }); now2 += 100000;
ws2.emit('CB:message'); ws2.emit('CB:message'); ws2.emit('CB:message');
ev2.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: 'status@broadcast' }, message: {} }] });
ev2.emit('messages.upsert', { type: 'append', messages: [{ key: { remoteJid: '123@newsletter' }, message: {} }] });
now2 += 46000; h2.tick();
assert.strictEqual(rec2, 1, 'status/newsletter upsert stall ko chhupa nahi sakta');
watchdog.detach('923002');
// v2 handler stuck
let now3 = 9000000; const ev3 = new EventEmitter(); const ws3 = new EventEmitter();
const conn3 = { ev: ev3, ws: ws3, user: { id: '923003@s.whatsapp.net' } };
let rec3 = 0;
const h3 = watchdog.attach(conn3, '923003', { now: () => now3, reconnect: () => { rec3++; } });
ev3.emit('connection.update', { connection: 'open' }); now3 += 100000;
conn3.__noteHandlerStart(); now3 += 91000; h3.tick();
assert.strictEqual(rec3, 1, 'handler stuck par reconnect');
watchdog.detach('923003');
console.log('ok - Inactive Fix v2 status-upsert + handler stuck');

// v3: connect ke baad sync backlog healthy session ko inactive na bole
let now4 = 20000000; const ev4 = new EventEmitter(); const ws4 = new EventEmitter();
const conn4 = { ev: ev4, ws: ws4, user: { id: '923004@s.whatsapp.net' } };
let rec4 = 0; const h4 = watchdog.attach(conn4, '923004', { now: () => now4, reconnect: () => { rec4++; } });
ev4.emit('connection.update', { connection: 'open' });
for (let i=0;i<50;i++) ws4.emit('CB:message');
now4 += 100000; h4.tick();
assert.strictEqual(rec4, 0, 'sync backlog par reconnect nahi');
assert.strictEqual(watchdog.getStatus('923004').inactive, false);
ws4.emit('CB:message'); ws4.emit('CB:message');
ev4.emit('messages.upsert', { type:'append', messages:[{key:{remoteJid:'1@s.whatsapp.net'},message:{}},{key:{remoteJid:'2@s.whatsapp.net'},message:{}}] });
now4 += 46000; h4.tick(); assert.strictEqual(rec4, 0, 'append upsert pending saaf kare');
watchdog.detach('923004');
console.log('ok - Inactive Fix v3 sync backlog false inactive nahi');

// v4: apna message LID form mein fromMe=false aaye to pehchano
const selfMsg = require('../lib/self-message');
const conn5 = { user: { id: '923558153786:12@s.whatsapp.net' }, // user.lid ghayab
    authState: { creds: { me: { id: '923558153786@s.whatsapp.net', lid: '777888999@lid' } } } };
assert.strictEqual(selfMsg.isOwnMessage(
    { key: { remoteJid: '923001234567@s.whatsapp.net', participant: '777888999:3@lid', fromMe: false } },
    conn5, '923558153786'), true, 'creds.me.lid se apna message pehchano');
assert.strictEqual(selfMsg.isOwnMessage(
    { key: { remoteJid: '923001234567@lid', remoteJidAlt: '923001234567@s.whatsapp.net', participant: '111222333@lid', participantAlt: '923558153786@s.whatsapp.net', fromMe: false } },
    conn5, '923558153786'), true, 'participantAlt PN se apna message pehchano');
assert.strictEqual(selfMsg.isOwnMessage(
    { key: { remoteJid: '923001234567@s.whatsapp.net', participant: '111222333@lid', fromMe: false } },
    conn5, '923558153786', (v) => v === '111222333@lid' ? '923558153786@s.whatsapp.net' : ''), true, 'alias map se apna message pehchano');
assert.strictEqual(selfMsg.isOwnMessage(
    { key: { remoteJid: '923001234567@s.whatsapp.net', participant: '923001234567@s.whatsapp.net', fromMe: false } },
    conn5, '923558153786'), false, 'dusre ka message apna nahi');
assert.strictEqual(selfMsg.isOwnMessage(
    { key: { remoteJid: '777888999@lid', fromMe: false } },
    conn5, '923558153786'), true, 'self-chat LID apna hai');
// v4: redeploy backlog command ki umar hadd
assert.strictEqual(selfMsg.maxAgeSec(true), 600, 'prefix command 10 minute');
assert.strictEqual(selfMsg.maxAgeSec(false), 120, 'aam message purani hadd');
console.log('ok - Inactive Fix v4 LID self-message + backlog command');
