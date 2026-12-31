// Panel Tool v2 tests (mock, no WhatsApp)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pt2-'));
const Module = require('module');
const orig = Module._load;
Module._load = function (r, ...a) {
    if (r === 'dotenv') return { config: () => ({}) };
    if (r === 'axios') return { get: async () => ({ data: {} }), post: async () => ({ data: {} }) };
    if (r === '@whiskeysockets/baileys') return { downloadContentFromMessage: async () => { throw new Error('stub'); }, downloadMediaMessage: async () => Buffer.from('x') };
    return orig.call(this, r, ...a);
};
const chf = require('../lib/chforward');
const reg = require('../lib/chforward-registry');

(async () => {
    // 1) registry session-only: global entry dusre user ke count mein nahi
    reg._setPathForTest(path.join(process.env.DATA_DIR, 'ch.json'));
    reg._resetForTest();
    reg.registerProven('111@newsletter', 'GlobalCh', 'test', null);
    reg.registerProven('222@newsletter', 'MineCh', 'test', '923001111111');
    assert.deepStrictEqual(Object.keys(reg.listSessionOnly('923001111111')), ['222@newsletter']);
    assert.deepStrictEqual(Object.keys(reg.listSessionOnly('923009999999')), []);

    // 2) strict adminChannels argo wall: config candidate attempt mein,
    //    verified count mein nahi; role OWNER mile to verified.
    const cfg = require('../config');
    const oldLink = cfg.FORCE_CHANNEL_1;
    cfg.FORCE_CHANNEL_1 = 'https://whatsapp.com/channel/TestCode123';
    global.__chJidCache = new Map([['TestCode123', '333@newsletter']]);
    const argoConn = {
        user: { id: '923001111111:1@s.whatsapp.net' },
        generateMessageTag: () => 't1',
        query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([1, 2, 3]) }] }),
        newsletterMetadata: async () => ({ name: 'CfgCh' })   // role maloom nahi
    };
    let found = await chf.adminChannels(argoConn, { strict: true });
    assert.strictEqual(found.size, 1, 'sirf proven session channel verified'); // 222 proven
    assert.ok(found.has('222@newsletter'));
    assert.ok(!found.has('111@newsletter'), 'global proven count mein nahi');
    assert.ok(found.attemptChannels && found.attemptChannels.has('333@newsletter'), 'config channel attempt mein');
    // role OWNER -> verified
    argoConn.newsletterMetadata = async () => ({ name: 'CfgCh', viewer_metadata: { role: 'OWNER' } });
    found = await chf.adminChannels(argoConn, { strict: true });
    assert.ok(found.has('333@newsletter'), 'role OWNER verified');
    cfg.FORCE_CHANNEL_1 = oldLink;

    // 3) channel-group discover: attempt channel post list mein
    const cg = require('../lib/channel-group-broadcast');
    const attemptMap = new Map([['444@newsletter', 'AttCh']]);
    attemptMap.attemptChannels = new Map([['555@newsletter', 'Att2']]);
    const targets = await cg.discoverTargets(
        { user: { id: '923001111111@s.whatsapp.net' }, groupFetchAllParticipating: async () => ({}) },
        { adminChannels: async () => attemptMap });
    assert.strictEqual(targets.channels.length, 2);
    assert.ok(targets.channels.find(c => c.jid === '555@newsletter' && c.attempt));

    // 4) status audience: store khaali ho to group participants PN audience
    const sb = require('../lib/status-broadcast');
    let sentStatus = null;
    const sock = {
        user: { id: '923001111111:2@s.whatsapp.net', phoneNumber: '923001111111@s.whatsapp.net' },
        authState: { creds: { me: { id: '923001111111@s.whatsapp.net' } } },
        ahmadStore: { chats: new Map() },
        groupFetchAllParticipating: async () => ({
            '1@g.us': { participants: [
                { id: '999@lid', phoneNumber: '923002222222@s.whatsapp.net' },
                { id: '923003333333@s.whatsapp.net' }
            ] }
        }),
        sendMessage: async (jid, content, opts) => { sentStatus = { jid, content, opts }; return { key: { id: 'S1' } }; }
    };
    const st = await sb.postStatus(sock, { text: 'bot link', botName: 'AhmadShahzad-MD' });
    assert.ok(st.audience >= 3, 'audience own+participants');
    assert.ok(sentStatus.opts.statusJidList.includes('923002222222@s.whatsapp.net'));
    assert.strictEqual(sentStatus.opts.broadcast, true);
    // media status par background/font nahi
    await sb.postStatus(sock, { text: 'x', media: { kind: 'image', mimetype: 'image/jpeg', dataB64: Buffer.from('i').toString('base64') } });
    assert.ok(!('backgroundColor' in sentStatus.opts), 'media status background nahi');

    // 5) group status meta sirf is_group_status, type attr hamesha
    const gs = require('../lib/group-status');
    let relayed = null;
    await gs.sendGroupStatus(
        { user: { id: '923001111111@s.whatsapp.net' }, relayMessage: async (jid, msg, opts) => { relayed = { jid, msg, opts }; } },
        '123@g.us', { text: 'bot link' },
        { baileys: { generateWAMessageFromContent: (jid, wrapped) => ({ message: wrapped, key: { id: 'GS1' } }) } });
    assert.deepStrictEqual(relayed.opts.additionalNodes, [{ tag: 'meta', attrs: { is_group_status: 'true', origin: 'group_status' } }]);
    assert.strictEqual(relayed.opts.additionalAttributes.type, 'text');

    // 6) badges attempt alag, count verified
    const badges = require('../lib/panel-badges');
    const b = await badges.compute(
        { user: { id: '923001111111@s.whatsapp.net' } },
        { adminChannels: async () => attemptMap, discoverGroups: async () => ({ groups: [{ jid: '1@g.us', admin: true }, { jid: '2@g.us', admin: false }] }) });
    assert.strictEqual(b.chCount, 1);
    assert.strictEqual(b.attemptCount, 1);
    assert.strictEqual(b.grCount, 1);
    assert.strictEqual(b.grTotal, 2);

    // 7) marker
    const main = fs.readFileSync(path.join(R, 'main.js'), 'utf8');
    assert.ok(main.includes("panelTool: 'Panel Tool v3'"), 'marker v3');
    assert.ok(main.includes("waveformLine: 'Waveform Line v2'"), 'waveform marker');

    console.log('panel-tool-v2 ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
