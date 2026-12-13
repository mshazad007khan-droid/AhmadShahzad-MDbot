'use strict';
// tests/audio-sticker.test.js — .as/.asnote full-length ladder. Dummy data, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { stickerTries, convTimeout, voiceBitrate, noteParts, tArg } = require('../plugins2/audio-sticker');
const { findCommand } = require('../ahmadcore');

test('ladder: lambi video par fps/size/quality girta hai, duration nahi', () => {
    const short = stickerTries(8)[0];
    const long = stickerTries(120)[0];
    const longer = stickerTries(600)[0];
    assert.ok(long.fps < short.fps && long.size <= short.size);
    assert.ok(longer.fps <= long.fps);
    // har band ki aakhri try sab se halki hai (size limit mein ghusne ke liye)
    for (const d of [8, 20, 40, 90, 180, 600]) {
        const t = stickerTries(d);
        assert.ok(t[t.length - 1].fps <= t[0].fps);
        assert.ok(t[t.length - 1].size <= 320);
    }
});

test('tArg: secs=0 matlab poori video, koi -t cap nahi', () => {
    assert.deepEqual(tArg(0), []);
    assert.deepEqual(tArg(30), ['-t', '30']);
});

test('voiceBitrate: lambi awaaz par bitrate kam, lambai poori', () => {
    assert.equal(voiceBitrate(30), '48k');
    assert.equal(voiceBitrate(200), '32k');
    assert.equal(voiceBitrate(900), '24k');
});

test('noteParts: 60s se lambi note hisso mein, kul lambai poori', () => {
    assert.deepEqual(noteParts(45), [{ start: 0, len: 45 }]);
    const p = noteParts(150);
    assert.equal(p.length, 3);
    assert.equal(p.reduce((a, x) => a + x.len, 0), 150);
    assert.ok(p.every(x => x.len <= 60));
});

test('convTimeout: lambi video ko zyada waqt, cap 600s', () => {
    assert.ok(convTimeout(120) > convTimeout(10));
    assert.equal(convTimeout(99999), 600000);
});

test('plugin mein purane 10s/9.9s/60s caps nahi rahe', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins2', 'audio-sticker.js'), 'utf8');
    assert.doesNotMatch(src, /Math\.min\(10,/);
    assert.doesNotMatch(src, /9\.9/);
    assert.doesNotMatch(src, /Math\.min\(secs, 60\)/);
    assert.match(src, /'asnote'/);
});

test('command + asnote alias register hota hai', () => {
    assert.ok(findCommand('as'));
    assert.ok(findCommand('asnote'));
    assert.ok(findCommand('audiosticker'));
});
