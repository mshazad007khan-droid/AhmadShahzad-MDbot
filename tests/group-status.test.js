'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { sendGroupStatus } = require('../lib/group-status');
const badges = require('../lib/panel-badges');
const { postToTargets } = require('../lib/channel-group-broadcast');

(async () => {
    // Text group status: wrap + meta node
    let relayed = null;
    const sock = {
        user: { id: '923000000000@s.whatsapp.net' },
        sendMessage: async () => { throw new Error('normal message nahi jana chahiye'); },
        relayMessage: async (jid, msg, opts) => { relayed = { jid, msg, opts }; }
    };
    const fakeBaileys = {
        generateWAMessageFromContent: (jid, content) => ({ key: { id: 'GS1', remoteJid: jid }, message: content }),
        prepareWAMessageMedia: async () => ({ imageMessage: { url: 'x', caption: 'cap' } })
    };
    const r = await sendGroupStatus(sock, '120363@g.us', { text: 'bot link' }, { baileys: fakeBaileys });
    assert.strictEqual(r.groupStatus, true);
    assert.strictEqual(relayed.msg.groupStatusMessageV2.message.extendedTextMessage.text, 'bot link');
    assert.strictEqual(relayed.msg.groupStatusMessageV2.message.extendedTextMessage.contextInfo.isGroupStatus, true);
    assert.deepStrictEqual(relayed.opts.additionalNodes, [{ tag: 'meta', attrs: { is_group_status: 'true', origin: 'group_status' } }]);

    // Media group status: image wrap + type media
    await sendGroupStatus(sock, '120363@g.us', { image: Buffer.from('x'), caption: 'cap' }, { baileys: fakeBaileys });
    assert.ok(relayed.msg.groupStatusMessageV2.message.imageMessage);
    assert.strictEqual(relayed.opts.additionalAttributes.type, 'media');

    // Non-group reject
    await assert.rejects(() => sendGroupStatus(sock, '923@s.whatsapp.net', { text: 'x' }, { baileys: fakeBaileys }));

    // Broadcast: groups par group status, normal message nahi
    let groupStatusCalls = 0;
    const sock2 = {
        user: { id: '923000000000@s.whatsapp.net' },
        sendMessage: async () => { throw new Error('normal nahi'); },
        groupFetchAllParticipating: async () => ({ '111@g.us': { subject: 'G1', participants: [{ id: '923000000000@s.whatsapp.net', admin: 'admin' }] } })
    };
    const stats = await postToTargets(sock2, { text: 'link' }, {
        gapMs: 0,
        adminChannels: async () => new Map([['222@newsletter', 'Chan']]),
        sendChannel: async () => {},
        sendGroup: async () => { groupStatusCalls++; }
    });
    assert.strictEqual(groupStatusCalls, 1);
    assert.strictEqual(stats.groups.ok, 1);
    assert.strictEqual(stats.channels.ok, 1);

    // Badges compute
    const b = await badges.compute({}, {
        adminChannels: async () => new Map([['1@newsletter', 'A'], ['2@newsletter', 'B']]),
        discoverGroups: async () => ({ groups: [{ admin: true }, { admin: false }, { admin: true }] })
    });
    assert.deepStrictEqual({ ch: b.ch, chCount: b.chCount, gr: b.gr, grCount: b.grCount }, { ch: true, chCount: 2, gr: true, grCount: 2 });
    const b2 = await badges.compute({}, {
        adminChannels: async () => new Map(),
        discoverGroups: async () => ({ groups: [{ admin: false }] })
    });
    assert.strictEqual(b2.ch, false); assert.strictEqual(b2.gr, false);

    // Wiring: marker + panel CH
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.ok(main.includes("groupStatus: 'Group Status v1'"));
    assert.ok(main.includes('panel-badges'));
    const panel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
    assert.ok(panel.includes('CH '+"'"+'x.badges.chCount') || panel.includes('CH '));
    assert.ok(panel.includes('data-chuser'));
    assert.ok(panel.includes('/api/panel/userchannels'));
    assert.ok(main.includes('/api/panel/userchannels/post'));
    assert.ok(panel.includes('Channel Admin/Owner'));


    // Panel CH post: sirf admin channels, chun kar post
    const pcp = require('../lib/panel-channel-post');
    const sock3 = { user: { id: '923@s.whatsapp.net' } };
    const adminChannels = async () => new Map([['1@newsletter','Chan A'],['2@newsletter','Chan B']]);
    const lst = await pcp.listUserChannels(sock3, { adminChannels });
    assert.strictEqual(lst.count, 2);
    const sentTo = [];
    const ps = await pcp.postToUserChannels(sock3,
        { channels: ['1@newsletter','9@newsletter'], text: 'https://ahmadshahzadmd.vercel.app' },
        { adminChannels, gapMs: 0, sendChannel: async (jid,c) => { sentTo.push({jid,c}); } });
    assert.strictEqual(ps.ok, 1); assert.strictEqual(ps.skipped, 1);
    assert.ok(sentTo[0].c.text.includes('through bot owner'));

    console.log('group-status.test.js ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
