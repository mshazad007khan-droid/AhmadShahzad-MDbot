// tests/antiscam.test.js — AntiScam v1 safe process
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'antiscam-'));
const assert = require('assert');
const a = require('../lib/antiscam');
const proof = { mimetype: 'image/jpeg', name: 'ss.jpg', dataB64: Buffer.from('fake-jpeg').toString('base64') };

// bina proof case nahi
assert.throws(() => a.createCase({ targetNumber: '923001234567', description: 'x' }), /proof lazmi/);
// bina target case nahi
assert.throws(() => a.createCase({ description: 'x', proof }), /number ya channel/);
// ghalat channel link
assert.throws(() => a.createCase({ channelLink: 'https://example.com/x', description: 'x', proof }), /Channel link/);

const c = a.createCase({ targetNumber: '+92 300 1234567', victimNumber: '923009999999', type: 'blackmail', description: 'Paisay mang raha hai, photo leak ki dhamki.', proof });
assert.strictEqual(c.status, 'pending');
assert.strictEqual(c.targetNumber, '923001234567');
assert.strictEqual(a.summary(c).hasProof, true);
assert.strictEqual(a.summary(c).proof, undefined); // base64 list mein nahi

const ch = a.createCase({ channelLink: 'https://whatsapp.com/channel/0029VbTest', type: 'scam', description: 'Fake investment channel.', proof });
assert.ok(ch.channelLink.includes('/channel/'));

// verify flow
assert.strictEqual(a.setStatus(c.id, 'verified').status, 'verified');
assert.throws(() => a.setStatus(c.id, 'massreport'), /Status ghalat/);

// guide: official steps, mass report warning, block
const g = a.victimGuide(c);
assert.ok(g.includes('Report') && g.includes('Block'));
assert.ok(g.includes('FIA'));
assert.ok(/mass|Dusre users se report/.test(g));
const gc = a.victimGuide(ch);
assert.ok(gc.includes('Report channel'));

// warning: hifazat, report karwana nahi
const w = a.warningText(c);
assert.ok(w.includes('+923001234567') && w.includes('blackmail'));
assert.ok(w.includes('through bot owner'));
assert.ok(!/10 report|block unblock|mass report karo/i.test(w));

a.markWarning(c.id, 34);
assert.strictEqual(a.get(c.id).warningTargets, 34);
assert.strictEqual(a.remove(ch.id), true);
assert.strictEqual(a.list().length, 1);

// wiring + marker, aur mass-report code kahin nahi
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const panel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
for (const s of ['/api/panel/antiscam', '/api/panel/antiscam/warning', '/api/panel/antiscam/guide', "antiScam: 'AntiScam v1'"]) assert.ok(main.includes(s), s);
for (const s of ['AntiScam', 'asCreate', 'data-asverify', 'data-aswarn', 'Mass report nahi hoti']) assert.ok(panel.includes(s), s);
assert.ok(!/updateBlockStatus|block.*unblock.*report/i.test(main.split('ANTISCAM v1')[1].split('/api/server-info')[0]));

console.log('antiscam.test.js ALL PASS');
