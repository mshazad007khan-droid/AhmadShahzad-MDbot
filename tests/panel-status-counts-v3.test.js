// Panel Tool v3 + Waveform Line v2 tests (mock, no WhatsApp)
// chfwd/gcfwd song/voice quoted media + flat line, panel user/group/
// channel status, strict verified counts (fail par 0 cache nahi).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pt3-'));
const Module = require('module');
const orig = Module._load;
let reupNode = null;
Module._load = function (r, ...a) {
    if (r === 'dotenv') return { config: () => ({}) };
    if (r === 'axios') return { get: async () => ({ data: {} }), post: async () => ({ data: {} }) };
    if (r === '@whiskeysockets/baileys') return {
        downloadContentFromMessage: async () => { throw new Error('stub'); },
        downloadMediaMessage: async (msg) => { reupNode = msg.message.audioMessage; return Buffer.from('song-bytes'); }
    };
    return orig.call(this, r, ...a);
};
const chf = require('../lib/chforward');
const reg = require('../lib/chforward-registry');
const flat = (w) => w && w.length === 64 && [...w].every(v => v === 1);

(async () => {
    // 1) Group song direct path (sendMusic) flat line — pehle waveform hi nahi tha
    let sent = null;
    const connG = { sendMessage: async (jid, content) => { sent = { jid, content }; return { key: { id: 'G1' } }; } };
    await chf.sendMusic(connG, '123@g.us', { audio: Buffer.from('ID3xxxxxxx'), mimetype: 'audio/mpeg', ptt: false, seconds: 5 }, new Map());
    assert.ok(flat(sent.content.waveform), 'group song flat line');
    assert.strictEqual(sent.content.ptt, false);

    // 2) Document-audio quoted song flat line
    const doc = await chf.buildContent(
        { documentMessage: { mimetype: 'audio/mpeg', fileName: 'song.mp3' } },
        async () => Buffer.from('ID3xxxxxxx'));
    assert.ok(doc.audio && flat(doc.waveform), 'document song flat line');

    // 3) Conversion real waveform de to bhi group voice + channel music flat
    const realPrep = async (buf, ptt) => ({ audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 3, waveform: new Uint8Array(64).fill(90) });
    await chf.sendOne(connG, '123@g.us', { audio: Buffer.from('a'), ptt: true, seconds: 3 }, 'voice', new Map(), { prepOpus: realPrep });
    assert.ok(flat(sent.content.waveform), 'group voice flat line');
    await chf.sendOne(connG, '123@newsletter', { audio: Buffer.from('a'), ptt: false, seconds: 3 }, undefined, new Map(), { prepOpus: realPrep });
    assert.ok(flat(sent.content.waveform), 'channel music flat line');

    // 4) Quoted media: asal message store se mila, download expire, re-upload
    //    par merged node (mediaKey/url asal wala) jaye, adhoora quoted nahi
    const origMsg = {
        key: { remoteJid: '923001111111@s.whatsapp.net', id: 'SONG1', fromMe: true },
        message: { audioMessage: { mimetype: 'audio/mpeg', ptt: false, seconds: 9, url: 'https://mmg.whatsapp.net/x', directPath: '/x', mediaKey: Buffer.from('keykeykey') } }
    };
    const connQ = {
        user: { id: '999999999999999@lid', lid: '999999999999999@lid', phoneNumber: '923001111111@s.whatsapp.net' },
        authState: { creds: { me: { id: '923001111111@s.whatsapp.net', lid: '999999999999999@lid' } } },
        ahmadStore: { chats: new Map(), loadMessage: async () => origMsg },
        updateMediaMessage: async () => ({}),
        sendMessage: async (jid, content) => { sent = { jid, content }; return { key: { id: 'F1' } }; }
    };
    const mek = {
        key: { remoteJid: '923001111111@s.whatsapp.net', id: 'CMD1', fromMe: true },
        message: { extendedTextMessage: { text: '.gcfwd 123@g.us', contextInfo: {
            stanzaId: 'SONG1', participant: '999999999999999@lid',
            quotedMessage: { audioMessage: { mimetype: 'audio/mpeg', ptt: false, seconds: 9 } }
        } } }
    };
    let reply = '';
    await chf.run(connQ, mek, { from: '923001111111@s.whatsapp.net', reply: async (t) => { reply = t; } },
        '123@g.us', { dl: async () => { throw new Error('expired'); }, delayMs: 0 });
    assert.ok(reply.includes('Forward ho gaya'), 'quoted song forward: ' + reply);
    assert.ok(reupNode && reupNode.mediaKey && reupNode.url, 're-upload merged node');
    assert.ok(flat(sent.content.waveform), 'forwarded song flat line');

    // 5) Caption-media command ka quoted context (forwardall shape)
    const ci = chf.getContext({ message: { imageMessage: { caption: '.forwardall', contextInfo: {
        stanzaId: 'V1', quotedMessage: { audioMessage: { ptt: true } } } } } });
    assert.ok(ci && ci.stanzaId === 'V1', 'caption quoted context');

    // 6) Session key PN, purani LID-key proven entry bhi count mein
    assert.strictEqual(chf.sessionId(connQ), '923001111111');
    reg._setPathForTest(path.join(process.env.DATA_DIR, 'ch.json'));
    reg._resetForTest();
    reg.registerProven('777@newsletter', 'OldLidCh', 'test', '999999999999999');
    const cfg = require('../config');
    const oldLink = cfg.FORCE_CHANNEL_1;
    cfg.FORCE_CHANNEL_1 = '';
    const found = await chf.adminChannels({
        ...connQ,
        generateMessageTag: () => 't',
        query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([1]) }] }),
        newsletterMetadata: async () => ({ name: 'x' })
    }, { strict: true });
    cfg.FORCE_CHANNEL_1 = oldLink;
    assert.ok(found.has('777@newsletter'), 'LID-key proven channel verified count mein');

    // 7) Group status: secret outer=inner, origin meta, generateWAMessageContent
    const gs = require('../lib/group-status');
    let relayed = null;
    await gs.sendGroupStatus(
        { user: { id: '923001111111@s.whatsapp.net' }, waUploadToServer: async () => ({}),
          relayMessage: async (jid, msg, opts) => { relayed = { jid, msg, opts }; } },
        '123@g.us', { text: 'bot link' },
        { baileys: {
            generateWAMessageContent: async (content) => ({ extendedTextMessage: { text: content.text } }),
            generateWAMessageFromContent: (jid, wrapped) => ({ message: wrapped, key: { id: 'GS1' } })
        } });
    const outer = relayed.msg.messageContextInfo.messageSecret;
    const innerSecret = relayed.msg.groupStatusMessageV2.message.messageContextInfo.messageSecret;
    assert.ok(outer && outer.length === 32 && Buffer.compare(Buffer.from(outer), Buffer.from(innerSecret)) === 0, 'group status secret ek hi');
    assert.deepStrictEqual(relayed.opts.additionalNodes, [{ tag: 'meta', attrs: { is_group_status: 'true', origin: 'group_status' } }]);
    assert.strictEqual(relayed.msg.groupStatusMessageV2.message.extendedTextMessage.contextInfo.isGroupStatus, true);

    // 8) User status audience: LID fake PN nahi, cap, LID chat ka PN alt
    const sb = require('../lib/status-broadcast');
    const participants = Array.from({ length: 800 }, (_, i) => ({ id: '9231' + String(1000000 + i) + '@s.whatsapp.net' }));
    const aud = await sb.audienceJidsFull({
        user: { id: '999999999999999@lid', phoneNumber: '923001111111@s.whatsapp.net' },
        authState: { creds: { me: { id: '923001111111@s.whatsapp.net' } } },
        ahmadStore: { chats: new Map([['555555555555555@lid', [{ key: { remoteJidAlt: '923002222222@s.whatsapp.net' } }]]]) },
        groupFetchAllParticipating: async () => ({ '1@g.us': { participants } })
    });
    assert.ok(aud.length <= 500, 'audience cap');
    assert.ok(aud.includes('923001111111@s.whatsapp.net') && aud.includes('923002222222@s.whatsapp.net'));
    assert.ok(!aud.includes('999999999999999@s.whatsapp.net'), 'LID fake PN nahi');

    // 9) Claimed fail par release: pehla user fail, asal admin dusra kamyab
    const cg = require('../lib/channel-group-broadcast');
    const claimed = new Set();
    const sockBase = {
        user: { id: '923001111111@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'x' } }),
        groupFetchAllParticipating: async () => ({})
    };
    const depsFail = { gapMs: 0, claimed, adminChannels: async () => new Map([['888@newsletter', 'Ch']]),
        sendChannel: async () => { throw new Error('not admin'); } };
    let st = await cg.postToTargets(sockBase, { text: 'x', mode: 'status', targets: { channel: true, group: false } }, depsFail);
    assert.strictEqual(st.channels.fail, 1);
    st = await cg.postToTargets(sockBase, { text: 'x', mode: 'status', targets: { channel: true, group: false } },
        { ...depsFail, sendChannel: async () => {} });
    assert.strictEqual(st.channels.ok, 1, 'fail ke baad dusra user channel status laga sake');

    // 10) Channel discovery fail chupke se 0 nahi, wajah stats mein
    st = await cg.postToTargets(
        { ...sockBase, groupFetchAllParticipating: async () => ({ '1@g.us': { subject: 'G', participants: [{ id: '923001111111@s.whatsapp.net', admin: 'admin' }] } }) },
        { text: 'x', mode: 'post', targets: { channel: true, group: true } },
        { gapMs: 0, adminChannels: async () => { throw new Error('mex down'); } });
    assert.strictEqual(st.groups.ok, 1);
    assert.strictEqual(st.channels.fail, 1);
    assert.ok(st.fails.some(f => /channel list/.test(f.reason)));

    // 11) Badges strict verified + fail 0 cache nahi
    const badges = require('../lib/panel-badges');
    badges._cache.clear();
    let b = await badges.refresh('9001', {}, {
        adminChannels: async () => { throw new Error('mex fail'); },
        discoverGroups: async () => { throw new Error('groups fail'); }
    });
    assert.strictEqual(b.pending, true, 'pehla fail pending, pakka 0 nahi');
    assert.strictEqual(b.verified, false);
    assert.ok(b.nextSyncAt <= Date.now() + 20000, 'jaldi retry');

    badges._cache.set('9002', { ch: true, chCount: 3, channels: [{ jid: '1@newsletter', name: 'A' }], attemptCount: 0, attemptChannels: [], gr: true, grCount: 2, grTotal: 5, at: Date.now() - 999999, nextSyncAt: 0 });
    b = await badges.refresh('9002', {}, {
        adminChannels: async () => { throw new Error('mex fail'); },
        discoverGroups: async () => ({ groups: [{ admin: true }], totalGroups: 7, unknownSelf: 0 })
    });
    assert.strictEqual(b.chCount, 3, 'CH fail par purani sahi value');
    assert.strictEqual(b.grTotal, 7, 'GR hissa taaza');

    const attemptMap = new Map([['1@newsletter', 'Verified']]);
    attemptMap.attemptChannels = new Map([['2@newsletter', 'Unknown']]);
    attemptMap.discoveryComplete = false;
    b = await badges.compute({}, {
        adminChannels: async () => attemptMap,
        discoverGroups: async () => ({ groups: [{ admin: true }], totalGroups: 4, unknownSelf: 1 })
    });
    assert.strictEqual(b.chCount, 1, 'sirf verified CH count');
    assert.strictEqual(b.attemptCount, 1);
    assert.strictEqual(b.verified, false);
    assert.ok(b.nextSyncAt <= Date.now() + 130000, 'adhoori discovery jaldi retry');

    // 12) GR total kul groups (announce non-admin samait), admin verified
    const disc = await cg.discoverGroups({
        user: { id: '923001111111@s.whatsapp.net' },
        groupFetchAllParticipating: async () => ({
            '1@g.us': { subject: 'A', announce: true, participants: [{ id: '923001111111@s.whatsapp.net' }] },
            '2@g.us': { subject: 'B', participants: [{ id: '923001111111@s.whatsapp.net', admin: 'admin' }] },
            '3@g.us': { subject: 'C', participants: [{ id: '111@lid' }] }
        })
    });
    assert.strictEqual(disc.totalGroups, 3);
    assert.strictEqual(disc.groups.filter(g => g.admin).length, 1);
    assert.strictEqual(disc.unknownSelf, 1);

    // 13) Markers + panel attempt display
    const main = fs.readFileSync(path.join(R, 'main.js'), 'utf8');
    const panel = fs.readFileSync(path.join(R, 'panel.html'), 'utf8');
    assert.ok(main.includes("panelTool: 'Panel Tool v3'"), 'panel tool v3 marker');
    assert.ok(main.includes("waveformLine: 'Waveform Line v2'"), 'waveform v2 marker');
    assert.ok(panel.includes('attemptCount'), 'panel attempt count');

    console.log('panel-status-counts-v3 ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
