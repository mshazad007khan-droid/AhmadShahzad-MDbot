'use strict';
// tests/premiumsticker.test.js — .premiumsticker content + proto patch anchors.
// Dummy data only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { premiumContent } = require('../plugins/premiumsticker');
const { GROUPS } = require('../scripts/patch-baileys');
const { findCommand } = require('../ahmadcore');

test('premiumContent: sticker buffer + premium flag 1', () => {
    const buf = Buffer.from('webp');
    const c = premiumContent(buf);
    assert.equal(c.sticker, buf);
    assert.equal(c.premium, 1);
});

test('sticker-premium patch group: WAProto/index.js, field 24 encode/decode', () => {
    const g = GROUPS.find(x => x.id === 'sticker-premium');
    assert.ok(g, 'patch group missing');
    assert.equal(g.file, 'WAProto/index.js');
    const all = g.edits.map(([, to]) => to).join('\n');
    assert.match(all, /w\.uint32\(192\)\.int32\(m\.premium\)/); // field 24 varint
    assert.match(all, /case 24:/);
    assert.match(all, /m\.premium = r\.int32\(\)/);
    assert.match(all, /StickerMessage\.prototype\.premium/);
    // anchors StickerMessage-specific hain (isLottie ke saath), aam nahi
    for (const [from] of g.edits) assert.match(from, /StickerMessage|isLottie/);
});

test('plugin file premium flag bhejta hai, koi pack asset nahi', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'premiumsticker.js'), 'utf8');
    assert.match(src, /premium: 1/);
    assert.doesNotMatch(src, /stickerPackId|FIRST_PARTY/);
});

test('command register hota hai', () => {
    require('../plugins/premiumsticker');
    assert.ok(findCommand('premiumsticker'));
    assert.ok(findCommand('psticker'));
});
