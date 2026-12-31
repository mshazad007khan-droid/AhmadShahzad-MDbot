// Waveform Line v1 tests (mock, no WhatsApp)
// Forward voice/music: waves/columns nahi, ek lambi flat row line.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '..');
const Module = require('module');
const orig = Module._load;
Module._load = function (r, ...a) {
    if (r === 'axios') return { get: async () => ({ data: {} }), post: async () => ({ data: {} }) };
    if (r === '@whiskeysockets/baileys') return {
        downloadContentFromMessage: async () => { throw new Error('stub'); },
        downloadMediaMessage: async () => Buffer.from('x'),
        prepareWAMessageMedia: async (content) => ({
            audioMessage: { mimetype: content.mimetype, ptt: !!content.ptt, seconds: content.seconds || 0, waveform: content.waveform }
        })
    };
    return orig.call(this, r, ...a);
};
const chf = require('../lib/chforward');
const gs = require('../lib/group-status');
Module._load = orig;

(async () => {
    // 1) flat waveform: 64 hisse, sab sab se chhoti value (1) — column nahi
    const w = chf.flatWaveform();
    assert.strictEqual(w.length, 64);
    assert.ok([...w].every(v => v === 1), 'flat line value 1');
    assert.ok(Math.max(...w) <= 2, 'columns jitni unchai nahi');

    // 2) buildContent (chforward/gcforward/channel/group): asli waves hata kar flat
    const c = await chf.buildContent(
        { audioMessage: { ptt: true, seconds: 3, waveform: [1, 90, 5, 100, 80] } },
        async () => Buffer.from('x'));
    assert.ok([...c.waveform].every(v => v === 1), 'buildContent flat line');

    // 3) sendOne group voice: prepOpus ko jo content jaye us mein flat ho,
    //    aur bheja gaya content bhi flat line wala ho
    let sentGroup = null;
    const connGroup = { sendMessage: async (jid, content) => { sentGroup = { jid, content }; return { key: { id: 'G1' } }; } };
    await chf.sendOne(connGroup, '123@g.us',
        { audio: Buffer.from('a'), mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 3, waveform: [90, 10, 100] },
        'voice', new Map(),
        { prepOpus: async (buf, ptt) => ({ audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 3, waveform: chf.flatWaveform() }) });
    assert.ok([...sentGroup.content.waveform].every(v => v === 1), 'group voice flat line');

    // 4) sendOne channel music: opus content flat line
    let sentCh = null;
    const connCh = { sendMessage: async (jid, content) => { sentCh = { jid, content }; return { key: { id: 'C1' } }; } };
    await chf.sendOne(connCh, '123@newsletter',
        { audio: Buffer.from('a'), mimetype: 'audio/mpeg', ptt: false, seconds: 3, waveform: [90, 10, 100] },
        undefined, new Map(),
        { prepOpus: async (buf, ptt) => ({ audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 3, waveform: chf.flatWaveform() }) });
    assert.ok([...sentCh.content.waveform].every(v => v === 1), 'channel music flat line');

    // 5) group status audio: asli waves flat line se badal jayen
    const inner = await gs.innerMessage(
        { waUploadToServer: async () => ({}) },
        { audio: Buffer.from('a'), mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 3, waveform: [90, 10, 100] },
        { baileys: { prepareWAMessageMedia: async (content) => ({ audioMessage: { mimetype: content.mimetype, ptt: !!content.ptt, waveform: content.waveform } }) } });
    assert.ok(inner.audioMessage, 'group status audio');
    assert.ok([...inner.audioMessage.waveform].every(v => v === 1), 'group status flat line');

    // 6) status/panel media mein audio hai hi nahi (photo/video/text) —
    //    wahan waveform ka sawal hi nahi; assistant bhi audio nahi bhejta.
    const sb = require('../lib/status-broadcast');
    const sc = sb.buildContent({ text: 'hi', media: { kind: 'image', dataB64: Buffer.from('i').toString('base64') } });
    assert.ok(sc.image && !sc.audio && !sc.waveform, 'status/panel audio nahi');

    // 7) marker health + panel metrics mein
    const main = fs.readFileSync(path.join(R, 'main.js'), 'utf8');
    assert.ok(main.includes("waveformLine: 'Waveform Line v2'"), 'marker');
    assert.ok((main.match(/Waveform Line v2/g) || []).length >= 2, 'health + panel marker');

    console.log('waveform-line ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
