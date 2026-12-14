'use strict';
// tests/panel-status.test.js — admin panel naam + react/follow status.
// Dummy sockets only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-status-test-'));
const Module = require('module');
const origLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === 'mongoose') return { Schema: class { constructor() {} }, models: {}, model: () => ({}), connection: { readyState: 0 } };
    if (req === '@whiskeysockets/baileys') return { delay: (ms) => new Promise(r => setTimeout(r, ms)), generateMessageID: () => 'TESTID' };
    return origLoad.call(this, req, ...rest);
};
const panelStatus = require('../lib/panel-status');
const channelStore = require('../lib/channels-store');
const groupStore = require('../lib/groups-store');

const CH_JID = '120363111111111111@newsletter';
const GR_JID = '120363222222222222@g.us';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

test('extractChannelName: har metadata shape', () => {
    assert.equal(panelStatus.extractChannelName({ name: 'Seedha Naam' }), 'Seedha Naam');
    assert.equal(panelStatus.extractChannelName({ name: { text: 'Object Naam' } }), 'Object Naam');
    assert.equal(panelStatus.extractChannelName({ thread_metadata: { name: { text: 'TM Naam' } } }), 'TM Naam');
    assert.equal(panelStatus.extractChannelName({ threadMetadata: { name: 'TM2' } }), 'TM2');
    assert.equal(panelStatus.extractChannelName({}), null);
    assert.equal(panelStatus.extractChannelName(null), null);
    assert.equal(panelStatus.extractGroupName({ subject: 'Group Naam' }), 'Group Naam');
    assert.equal(panelStatus.extractGroupName({}), null);
});

test('recordReact/recordSubscribe: statusFor mein aata hai, unknown = null', () => {
    assert.equal(panelStatus.statusFor('999@newsletter'), null);
    panelStatus.recordReact(CH_JID, { ok: 3, fail: 1, total: 4, errors: { 403: 1 } });
    panelStatus.recordSubscribe(CH_JID, { ok: 4, fail: 0, total: 4 });
    const st = panelStatus.statusFor(CH_JID);
    assert.equal(st.lastReact.ok, 3);
    assert.equal(st.lastReact.fail, 1);
    assert.ok(st.lastReact.at > 0);
    assert.equal(st.lastSubscribe.ok, 4);
});

test('channel add JID-only: naam resolve+store hota hai', async () => {
    global.activeSockets = new Map([['923001', {
        user: { id: '923001@s.whatsapp.net' },
        newsletterMetadata: async (kind, val) => {
            assert.equal(kind, 'jid');
            assert.equal(val, CH_JID);
            return { id: CH_JID, thread_metadata: { name: { text: 'Mera Channel' } } };
        },
    }]]);
    const entry = await channelStore.add({ code: '120363111111111111', link: null, jid: CH_JID, name: null });
    assert.equal(entry.name, 'Mera Channel');
    const list = await channelStore.list();
    const row = list.find(c => c.code === '120363111111111111');
    assert.equal(row.name, 'Mera Channel');
    assert.equal(row.lastReact.ok, 3);        // status list ke saath
    assert.equal(row.lastSubscribe.ok, 4);
});

test('channel add naam resolve fail: add phir bhi hota hai, naam null (unknown)', async () => {
    global.activeSockets = new Map([['923001', {
        user: { id: '923001@s.whatsapp.net' },
        newsletterMetadata: async () => { throw new Error('non-JSON'); },
    }]]);
    const entry = await channelStore.add({ code: 'InviteCodeXYZ', link: 'https://whatsapp.com/channel/InviteCodeXYZ', jid: null, name: null });
    assert.equal(entry.name, null);
    const row = (await channelStore.list()).find(c => c.code === 'InviteCodeXYZ');
    assert.ok(row);
    assert.equal(row.name, null);
});

test('purani entry ka naam list() backfill se bhar jata hai', async () => {
    delete global.activeSockets;
    await groupStore.add({ code: 'GroupCodeABC', link: 'https://chat.whatsapp.com/GroupCodeABC', jid: GR_JID, name: null });
    let row = (await groupStore.list()).find(g => g.code === 'GroupCodeABC');
    assert.equal(row.name, null);
    global.activeSockets = new Map([['923001', {
        user: { id: '923001@s.whatsapp.net' },
        groupMetadata: async () => ({ id: GR_JID, subject: 'Purana Group' }),
        groupGetInviteInfo: async () => ({ id: GR_JID, subject: 'Purana Group' }),
    }]]);
    await groupStore.list();                  // backfill trigger (fire-and-forget)
    await sleep(50);
    row = (await groupStore.list()).find(g => g.code === 'GroupCodeABC');
    assert.equal(row.name, 'Purana Group');
});

test('group add bina naam: invite info se resolve+store', async () => {
    global.activeSockets = new Map([['923001', {
        user: { id: '923001@s.whatsapp.net' },
        groupGetInviteInfo: async () => ({ id: '120363333333333333@g.us', subject: 'Naya Group' }),
    }]]);
    const entry = await groupStore.add({ code: 'GroupCodeDEF', link: 'https://chat.whatsapp.com/GroupCodeDEF', jid: null, name: null });
    assert.equal(entry.name, 'Naya Group');
    assert.equal(entry.jid, '120363333333333333@g.us');
});

test('panel-reacts: naam cache + status + link saath aata hai', async () => {
    const chauto = require('../lib/chauto');
    chauto.set(CH_JID, ['❤️'], '923001', 'https://whatsapp.com/channel/InviteCodeXYZ');
    panelStatus.setName(CH_JID, 'Mera Channel', 'channel');
    const reacts = require('../lib/panel-reacts').all();
    const row = reacts.find(r => r.jid === CH_JID);
    assert.ok(row);
    assert.equal(row.name, 'Mera Channel');
    assert.equal(row.link, 'https://whatsapp.com/channel/InviteCodeXYZ');
    assert.equal(row.lastReact.ok, 3);
    assert.equal(row.lastSubscribe.ok, 4);
});
