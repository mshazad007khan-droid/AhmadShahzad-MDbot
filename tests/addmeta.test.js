'use strict';
// tests/addmeta.test.js — .addmeta/.removemeta variant + status logic.
// Dummy socket only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');

const { META_VARIANTS, isMetaJid, findMetaParticipant, addMeta, removeMeta } =
    require('../plugins/addmeta');
const { findCommand } = require('../ahmadcore');

const quiet = () => {};

test('isMetaJid: saare Meta forms pehchanta hai, aam user nahi', () => {
    assert.equal(isMetaJid('13135550002@s.whatsapp.net'), true);
    assert.equal(isMetaJid('13135550002@bot'), true);
    assert.equal(isMetaJid('13135550002@c.us'), true);
    assert.equal(isMetaJid('867051314767696@bot'), true);
    assert.equal(isMetaJid('923001234567@s.whatsapp.net'), false);
    assert.equal(isMetaJid('923001234567@lid'), false);
    assert.equal(isMetaJid(''), false);
    assert.equal(isMetaJid(null), false);
});

test('findMetaParticipant: id/jid/lid fields mein dhoondta hai', () => {
    assert.equal(findMetaParticipant([{ id: '923001234567@s.whatsapp.net' }]), null);
    assert.equal(
        findMetaParticipant([{ id: '1@lid' }, { id: '13135550002@bot' }]),
        '13135550002@bot'
    );
    assert.equal(
        findMetaParticipant([{ lid: '867051314767696@bot' }]),
        '867051314767696@bot'
    );
    assert.equal(findMetaParticipant([]), null);
    assert.equal(findMetaParticipant(null), null);
});

test('addMeta: pehla variant 200 de to wahi ruk jata hai', async () => {
    const calls = [];
    const conn = {
        groupParticipantsUpdate: async (g, [jid], action) => {
            calls.push([g, jid, action]);
            return [{ status: '200', jid }];
        }
    };
    const r = await addMeta(conn, '123@g.us', quiet);
    assert.equal(r.ok, true);
    assert.equal(r.variant, META_VARIANTS[0]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['123@g.us', META_VARIANTS[0], 'add']);
});

test('addMeta: fail status/exception par agla variant, 409 = already', async () => {
    const statuses = ['403', null, '409']; // doosra exception phenkega
    let i = 0;
    const conn = {
        groupParticipantsUpdate: async (g, [jid]) => {
            const s = statuses[i++];
            if (s === null) throw new Error('boom');
            return [{ status: s, jid }];
        }
    };
    const r = await addMeta(conn, '123@g.us', quiet);
    assert.equal(r.ok, true);
    assert.equal(r.already, true);
    assert.equal(r.attempts.length, 3);
});

test('addMeta: sab variant fail hon to ok:false, saare try hue', async () => {
    const conn = {
        groupParticipantsUpdate: async (g, [jid]) => [{ status: '408', jid }]
    };
    const r = await addMeta(conn, '123@g.us', quiet);
    assert.equal(r.ok, false);
    assert.equal(r.attempts.length, META_VARIANTS.length);
});

test('removeMeta: present JID remove, status check', async () => {
    const calls = [];
    const conn = {
        groupParticipantsUpdate: async (g, [jid], action) => {
            calls.push([g, jid, action]);
            return [{ status: '200', jid }];
        }
    };
    const r = await removeMeta(conn, '123@g.us', '13135550002@bot', quiet);
    assert.equal(r.ok, true);
    assert.deepEqual(calls[0], ['123@g.us', '13135550002@bot', 'remove']);
});

test('commands register hue: addmeta + removemeta, group category', () => {
    const a = findCommand('addmeta');
    const r = findCommand('removemeta');
    assert.ok(a && typeof a.function === 'function');
    assert.ok(r && typeof r.function === 'function');
    assert.equal(a.category, 'group');
    assert.equal(r.category, 'group');
});
