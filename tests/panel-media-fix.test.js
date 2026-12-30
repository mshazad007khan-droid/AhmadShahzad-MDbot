// Panel Media Fix v1 mock tests — node tests/panel-media-fix.test.js
'use strict';
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pmf-'));
const assert = require('assert');
const QM = require('../lib/quoted-media');
const PU = require('../lib/panel-users');

const fullNode = { url: 'https://mmg.whatsapp.net/v/full', directPath: '/v/full', mediaKey: Buffer.alloc(32, 1), mimetype: 'video/mp4', caption: 'desc', fileLength: 1234 };
const strippedNode = { mimetype: 'video/mp4', caption: 'desc', fileLength: 1234 }; // url/directPath/mediaKey gayab

async function main() {
    // 1) nodeUsable / merge
    assert.strictEqual(QM.nodeUsable(fullNode), true);
    assert.strictEqual(QM.nodeUsable(strippedNode), false);
    const merged = QM.mergeNode(strippedNode, fullNode);
    assert.strictEqual(merged.url, fullNode.url);
    assert.strictEqual(merged.caption, 'desc');

    // 2) bot-sent registry: .pin video bheja, reply mein quoted adhoora
    QM.rememberSentMessage({ key: { id: 'PIN1', remoteJid: '923001234567@s.whatsapp.net', fromMe: true }, message: { videoMessage: fullNode } });
    const mek = {
        key: { id: 'CMD1', remoteJid: '923001234567@s.whatsapp.net', fromMe: true },
        message: { extendedTextMessage: { text: '.as', contextInfo: { stanzaId: 'PIN1', participant: '923001234567@s.whatsapp.net', quotedMessage: { videoMessage: strippedNode } } } },
    };
    let downloadedNode = null;
    const fakeDl = async (node, kind) => {
        downloadedNode = node;
        assert.strictEqual(kind, 'video');
        if (!QM.nodeUsable(node)) throw new Error('No valid media URL or directPath present in message');
        return (async function* () { yield Buffer.from('VIDEOBYTES'); })();
    };
    const r1 = await QM.downloadQuotedMedia({}, mek, null, { kinds: ['video'], downloadContentFromMessage: fakeDl });
    assert.strictEqual(r1.buffer.toString(), 'VIDEOBYTES');
    assert.strictEqual(r1.source, 'sent-registry');
    assert.strictEqual(downloadedNode.directPath, '/v/full');

    // 3) store fallback (LID chat key alag) + .mp3 wala rasta
    const store = {
        chats: new Map([['12345@lid', [{ key: { id: 'TT1', remoteJid: '12345@lid' }, message: { videoMessage: fullNode } }]]]),
        async loadMessage(jid, id) { const a = this.chats.get(jid) || []; return a.find(x => x.key.id === id) || null; },
    };
    const mek2 = {
        key: { id: 'CMD2', remoteJid: '923009999999@s.whatsapp.net' },
        message: { extendedTextMessage: { text: '.mp3', contextInfo: { stanzaId: 'TT1', quotedMessage: { videoMessage: strippedNode } } } },
    };
    const r2 = await QM.downloadQuotedMedia({ ahmadStore: store }, mek2, null, { kinds: ['video', 'audio'], downloadContentFromMessage: fakeDl });
    assert.strictEqual(r2.buffer.toString(), 'VIDEOBYTES');
    assert.strictEqual(r2.source, 'store');

    // 4) quoted poora ho to seedha quoted se
    const mek3 = { key: { remoteJid: 'x@s.whatsapp.net' }, message: { extendedTextMessage: { text: '.as', contextInfo: { stanzaId: 'ZZ', quotedMessage: { videoMessage: fullNode } } } } };
    const r3 = await QM.downloadQuotedMedia({}, mek3, null, { kinds: ['video'], downloadContentFromMessage: fakeDl });
    assert.strictEqual(r3.source, 'quoted');

    // 5) kahin na mile to asal error (jhooti kamyabi nahi)
    const mek4 = { key: { remoteJid: 'x@s.whatsapp.net' }, message: { extendedTextMessage: { text: '.as', contextInfo: { stanzaId: 'NOPE', quotedMessage: { videoMessage: strippedNode } } } } };
    await assert.rejects(
        QM.downloadQuotedMedia({}, mek4, null, { kinds: ['video'], downloadContentFromMessage: fakeDl, downloadMediaMessage: async () => { throw new Error('No valid media URL or directPath present in message'); } }),
        /No valid media URL/);

    // 6) panel registry: naam creds.me se, LID alag, naam kabhi mita nahi
    PU.record('923001111111', { user: { id: '923001111111:5@s.whatsapp.net', lid: '777@lid' }, authState: { creds: { me: { id: '923001111111@s.whatsapp.net', name: 'Ali Raza' } } } });
    assert.strictEqual(PU.get('923001111111').name, 'Ali Raza');
    assert.strictEqual(PU.get('923001111111').lid, '777@lid');
    PU.record('923001111111', { user: {}, authState: { creds: { me: {} } } });
    assert.strictEqual(PU.get('923001111111').name, 'Ali Raza'); // purana naam bacha

    // 7) panel merge: live + registry (reconnect wala) + saved backfill, ek hi baar
    PU.recordNumber('923002222222');
    const items = PU.mergePanelUsers({
        live: [{ number: '923003333333', name: 'Sara', uptimeSeconds: 60 }],
        savedNumbers: ['923001111111', '923002222222', '923004444444'],
    });
    assert.strictEqual(items.length, 4);
    assert.strictEqual(items[0].number, '923003333333'); // connected pehle
    assert.strictEqual(items[0].connected, true);
    const ali = items.find(x => x.number === '923001111111');
    assert.strictEqual(ali.name, 'Ali Raza');            // reconnect wala bhi naam ke saath
    assert.strictEqual(ali.connected, false);
    assert.ok(items.find(x => x.number === '923004444444')); // saved backfill

    // 8) forward: buildContent waveform rakhta hai (seedhi line nahi)
    // local node_modules nahi — chforward ke bahar wale module stub karo
    const Module = require('module');
    const origLoad = Module._load;
    Module._load = function (req, ...a) {
        if (['axios', '@whiskeysockets/baileys', 'sharp'].includes(req)) return {};
        return origLoad.call(this, req, ...a);
    };
    let CF;
    try { CF = require('../lib/chforward'); } finally { Module._load = origLoad; }
    const wf = Array.from({ length: 64 }, (_, i) => (i % 8) * 12 + 4);
    const content = await CF.buildContent(
        { audioMessage: { ...fullNode, mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 9, waveform: wf } },
        async () => Buffer.from('AUDIO'));
    assert.strictEqual(content.ptt, true);
    assert.strictEqual(content.waveform.length, 64);
    assert.ok([...content.waveform].every(v=>v===1)); // Vip Notify Fix v1: Waveform Line v1: one long line, columns nahi

    // 9) panel merge firstSeenAt (kab connect kiya)
    const items2 = PU.mergePanelUsers({ live: [], savedNumbers: ['923001111111'] });
    assert.ok(items2[0].firstSeenAt > 0);

    console.log('panel-media-fix: all tests pass');
}
main().catch(e => { console.error(e); process.exit(1); });
