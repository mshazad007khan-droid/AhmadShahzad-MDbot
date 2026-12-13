'use strict';
// tests/audio-sticker.test.js — .as/.asnote EK message: sound sticker max 30s, gol note max 60s. Dummy data, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { stickerTries, convTimeout, voiceBitrate, tArg, asSecs, asAudioSecs, noteLen, MAX_AS, MAX_AS_AUDIO, MAX_NOTE } = require('../plugins2/audio-sticker');
const { findCommand } = require('../ahmadcore');

test('haddain: .as max 30s, audio 29.9s, .asnote max 60s', () => {
    assert.equal(MAX_AS, 30);
    assert.equal(MAX_AS_AUDIO, 29.9);
    assert.equal(MAX_NOTE, 60);
});

test('asSecs: lambi video/zyada manga ho to 30 par rukta hai, chhota manga to utna hi', () => {
    assert.equal(asSecs(45, 100), 30);     // .as 45 -> 30
    assert.equal(asSecs(0, 45), 30);       // 45s video, .as -> pehle 30
    assert.equal(asSecs(6, 100), 6);       // .as 6 -> 6
    assert.equal(asSecs(6, 4), 4);         // video hi 4s ki hai
    assert.equal(asSecs(0, 8), 8);         // chhoti video poori
    assert.equal(asSecs(0, 0), 30);        // duration na mile to 30 cap
});

test('asAudioSecs: audio kabhi 29.9s se zyada nahi', () => {
    assert.equal(asAudioSecs(30), 29.9);
    assert.equal(asAudioSecs(6), 6);
});

test('noteLen: EK note, 150s video par bhi sirf ek 60s note (hisse nahi)', () => {
    assert.equal(noteLen(0, 150), 60);
    assert.equal(noteLen(150, 200), 60);
    assert.equal(noteLen(0, 45), 45);
    assert.equal(noteLen(10, 45), 10);
    assert.equal(noteLen(0, 0), 60);
});

test('ladder: lambi video par fps/size/quality girta hai', () => {
    const short = stickerTries(8)[0];
    const long = stickerTries(120)[0];
    const longer = stickerTries(600)[0];
    assert.ok(long.fps < short.fps && long.size <= short.size);
    assert.ok(longer.fps <= long.fps);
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

test('voiceBitrate: lambi awaaz par bitrate kam', () => {
    assert.equal(voiceBitrate(30), '48k');
    assert.equal(voiceBitrate(200), '32k');
    assert.equal(voiceBitrate(900), '24k');
});

test('convTimeout: lambi video ko zyada waqt, cap 600s', () => {
    assert.ok(convTimeout(120) > convTimeout(10));
    assert.equal(convTimeout(99999), 600000);
});

test('plugin: hisse wala code aur <=10s gate khatam, native hamesha', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins2', 'audio-sticker.js'), 'utf8');
    assert.doesNotMatch(src, /noteParts/);
    assert.doesNotMatch(src, /Hissa/);
    assert.doesNotMatch(src, /secs <= 10/);
    assert.doesNotMatch(src, /native fail -> legacy/);
    assert.match(src, /MAX_AS = 30/);
    assert.match(src, /MAX_AS_AUDIO = 29\.9/);
    assert.match(src, /MAX_NOTE = 60/);
    assert.match(src, /'asnote'/);
});

test('command + asnote alias register hota hai', () => {
    assert.ok(findCommand('as'));
    assert.ok(findCommand('asnote'));
    assert.ok(findCommand('audiosticker'));
});
