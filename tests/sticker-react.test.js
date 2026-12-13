'use strict';
// tests/sticker-react.test.js — .rs target types (voice/video/sticker) + multi-chat runs.
// Dummy messages only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');

const { quotedTarget, targetType, parentKey, running, startRun, finishRun, stopRuns } =
    require('../plugins3/sticker-react');
const { findCommand } = require('../ahmadcore');

const conn = { user: { id: '923001112233:4@s.whatsapp.net', lid: '111222333@lid' } };
const cmdMsg = (quotedMessage, extra = {}) => ({
    message: {
        extendedTextMessage: {
            text: '.rs 5',
            contextInfo: { stanzaId: extra.id || 'MSG1', participant: extra.participant || '923009998887@s.whatsapp.net', quotedMessage }
        }
    }
});

test('targetType: voice/video/sticker/photo/text sab pehchanta hai', () => {
    assert.equal(targetType({ audioMessage: { ptt: true } }), 'voice');
    assert.equal(targetType({ audioMessage: {} }), 'audio');
    assert.equal(targetType({ videoMessage: {} }), 'video');
    assert.equal(targetType({ stickerMessage: {} }), 'sticker');
    assert.equal(targetType({ imageMessage: {} }), 'image');
    assert.equal(targetType({ conversation: 'hi' }), 'text');
    assert.equal(targetType({ viewOnceMessageV2: { message: { videoMessage: {} } } }), 'video');
    assert.equal(targetType({ ephemeralMessage: { message: { audioMessage: { ptt: true } } } }), 'voice');
});

test('quotedTarget: voice/video/sticker reply par target milta hai', () => {
    for (const [q, type] of [
        [{ audioMessage: { ptt: true } }, 'voice'],
        [{ videoMessage: {} }, 'video'],
        [{ stickerMessage: {} }, 'sticker'],
        [{ viewOnceMessage: { message: { videoMessage: {} } } }, 'video']
    ]) {
        const t = quotedTarget(conn, cmdMsg(q), '123@g.us');
        assert.ok(t, type);
        assert.equal(t.type, type);
        assert.equal(t.key.id, 'MSG1');
        assert.equal(t.key.fromMe, false);
    }
    // stanzaId ho, quotedMessage na ho (media reply) — phir bhi target
    const t2 = quotedTarget(conn, { message: { extendedTextMessage: { text: '.rs 5', contextInfo: { stanzaId: 'M9', participant: '923009998887@s.whatsapp.net' } } } }, '923009998887@s.whatsapp.net');
    assert.ok(t2); assert.equal(t2.key.id, 'M9');
    // apna message (LID participant) fromMe pehchanta hai
    const t3 = quotedTarget(conn, cmdMsg({ stickerMessage: {} }, { participant: '111222333@lid' }), '123@g.us');
    assert.equal(t3.key.fromMe, true);
});

test('parentKey: group mein participant, DM mein nahi', () => {
    const target = { key: { id: 'M1', participant: '923009998887@s.whatsapp.net', fromMe: false } };
    assert.equal(parentKey(conn, '123@g.us', target).participant, '923009998887@s.whatsapp.net');
    assert.equal(parentKey(conn, '923009998887@s.whatsapp.net', target).participant, undefined);
});

test('runs: doosra message/chat block nahi, same message duplicate block', () => {
    running.clear();
    const t = (id) => ({ key: { id } });
    const a = startRun(conn, 'chat1@g.us', t('M1'));
    const b = startRun(conn, 'chat1@g.us', t('M2'));      // same chat, doosra message
    const c = startRun(conn, 'chat2@g.us', t('M1'));      // doosri chat
    assert.ok(a && b && c);
    assert.equal(startRun(conn, 'chat1@g.us', t('M1')), null); // same message duplicate
    // doosra account same chat/message — takrao nahi
    const conn2 = { user: { id: '923004445556@s.whatsapp.net' } };
    assert.ok(startRun(conn2, 'chat1@g.us', t('M1')));
    // stop: sirf is chat ke runs (is account ke)
    assert.equal(stopRuns(conn, 'chat1@g.us', false), 2);
    assert.equal(a.stop, true); assert.equal(b.stop, true); assert.equal(c.stop, false);
    // stop all: baqi saare is account ke
    assert.equal(stopRuns(conn, 'chat1@g.us', true), 1);
    assert.equal(c.stop, true);
    for (const st of [...running.values()]) finishRun(st);
    assert.equal(running.size, 0);
});

test('commands register hue: rs + was', () => {
    assert.ok(findCommand('rs'));
    assert.ok(findCommand('was'));
});
