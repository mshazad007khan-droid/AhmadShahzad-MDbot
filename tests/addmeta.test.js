'use strict';
// tests/addmeta.test.js — Fix2 .addmeta/.removemeta/.metagroup logic.
// Dummy socket only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    META_BOT_JID, META_PN_JID, META_LID_JID, META_VARIANTS,
    isMetaJid, findMetaParticipant, addMeta, removeMeta,
    buildParticipantsStanza, parseRawResult, evaluateGuards, createMetaGroup
} = require('../plugins/addmeta');
const { findCommand } = require('../ahmadcore');

const quiet = () => {};
const OPTS = { verifyDelayMs: 0, timeoutMs: 1000 };

// Raw iq result dummy: status error attr mein, add_request code ke saath
// (code log/return mein kabhi nahi aana chahiye).
function rawResult(action, jid, status, extraKids = []) {
    return {
        tag: 'iq',
        attrs: { type: 'result' },
        content: [{
            tag: action,
            attrs: {},
            content: [{
                tag: 'participant',
                attrs: status === '200' ? { jid } : { jid, error: status },
                content: extraKids
            }]
        }]
    };
}

test('isMetaJid: saare Meta forms incl LID, aam user nahi', () => {
    assert.equal(isMetaJid('867051314767696@bot'), true);
    assert.equal(isMetaJid('165332417282214@lid'), true);
    assert.equal(isMetaJid('13135550002@s.whatsapp.net'), true);
    assert.equal(isMetaJid('13135550002@bot'), true);
    assert.equal(isMetaJid('13135550002@c.us'), true);
    assert.equal(isMetaJid('13135550099@bot'), true);
    assert.equal(isMetaJid('923001234567@s.whatsapp.net'), false);
    assert.equal(isMetaJid('923001234567@lid'), false);
    assert.equal(isMetaJid('165332417282214@s.whatsapp.net'), false);
    assert.equal(isMetaJid(''), false);
    assert.equal(isMetaJid(null), false);
    assert.deepEqual(META_VARIANTS, [META_BOT_JID, META_PN_JID]);
});

test('findMetaParticipant: id/jid/lid/phoneNumber fields, LID form bhi', () => {
    assert.equal(findMetaParticipant([{ id: '923001234567@s.whatsapp.net' }]), null);
    assert.equal(
        findMetaParticipant([{ id: '1@lid' }, { id: META_LID_JID }]),
        META_LID_JID
    );
    assert.equal(
        findMetaParticipant([{ lid: META_BOT_JID }]),
        META_BOT_JID
    );
    assert.equal(findMetaParticipant([]), null);
    assert.equal(findMetaParticipant(null), null);
});

test('raw stanza shape: w:g2 iq, add > participant jid bilkul waisa hi', () => {
    assert.deepEqual(buildParticipantsStanza('123@g.us', META_BOT_JID, 'add'), {
        tag: 'iq',
        attrs: { type: 'set', xmlns: 'w:g2', to: '123@g.us' },
        content: [{
            tag: 'add',
            attrs: {},
            content: [{ tag: 'participant', attrs: { jid: META_BOT_JID } }]
        }]
    });
});

test('parseRawResult: status/returned/error+add_request presence, code nahi', () => {
    const r = parseRawResult(rawResult('add', META_BOT_JID, '403', [
        { tag: 'error', attrs: { code: '403' } },
        { tag: 'add_request', attrs: { code: 'SECRETCODE' } }
    ]), 'add');
    assert.equal(r.status, '403');
    assert.equal(r.returnedJid, META_BOT_JID);
    assert.equal(r.hasError, true);
    assert.equal(r.hasAddRequest, true);
    assert.ok(!JSON.stringify(r).includes('SECRETCODE'));
});

test('addMeta: @bot pehle raw stanza se, 200 + verify present = ok, 1 attempt', async () => {
    const stanzas = [];
    const conn = {
        query: async (stanza) => {
            stanzas.push(stanza);
            return rawResult('add', META_BOT_JID, '200');
        },
        groupMetadata: async () => ({
            participants: [{ id: '923001234567@s.whatsapp.net' }, { id: META_LID_JID }]
        })
    };
    const r = await addMeta(conn, '123@g.us', quiet, OPTS);
    assert.equal(r.ok, true);
    assert.equal(r.verified, true);
    assert.equal(r.metaJid, META_LID_JID);
    assert.equal(r.attempts.length, 1);
    assert.equal(stanzas.length, 1);
    assert.equal(stanzas[0].content[0].content[0].attrs.jid, META_BOT_JID);
});

test('addMeta: conn.query na ho to groupParticipantsUpdate usi @bot JID par', async () => {
    const calls = [];
    const conn = {
        groupParticipantsUpdate: async (g, [jid], action) => {
            calls.push([g, jid, action]);
            return [{ status: '200', jid }];
        },
        groupMetadata: async () => ({ participants: [{ id: META_BOT_JID }] })
    };
    const r = await addMeta(conn, '123@g.us', quiet, OPTS);
    assert.equal(r.ok, true);
    assert.deepEqual(calls, [['123@g.us', META_BOT_JID, 'add']]);
});

test('addMeta: 403 par doosri attempt NAHI (eligibility), sirf 1 try', async () => {
    let n = 0;
    const conn = {
        query: async () => { n++; return rawResult('add', META_BOT_JID, '403'); },
        groupMetadata: async () => ({ participants: [] })
    };
    const r = await addMeta(conn, '123@g.us', quiet, OPTS);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'eligibility');
    assert.equal(r.attempts.length, 1);
    assert.equal(n, 1);
});

test('addMeta: 408 par PN form se doosri (aakhri) attempt, phir verify', async () => {
    const jids = [];
    const conn = {
        query: async (stanza) => {
            const jid = stanza.content[0].content[0].attrs.jid;
            jids.push(jid);
            return rawResult('add', jid, jid === META_BOT_JID ? '408' : '200');
        },
        groupMetadata: async () => ({ participants: [{ id: META_PN_JID }] })
    };
    const r = await addMeta(conn, '123@g.us', quiet, OPTS);
    assert.equal(r.ok, true);
    assert.deepEqual(jids, [META_BOT_JID, META_PN_JID]);
    assert.equal(r.attempts.length, 2);
});

test('addMeta: 200 magar member list mein nahi = verify fail, ok nahi', async () => {
    const conn = {
        query: async () => rawResult('add', META_BOT_JID, '200'),
        groupMetadata: async () => ({ participants: [{ id: '923001234567@s.whatsapp.net' }] })
    };
    const r = await addMeta(conn, '123@g.us', quiet, OPTS);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'verify');
    assert.equal(r.verified, false);
});

test('addMeta: 409 + verify present = already; 409 magar absent = verify fail', async () => {
    const present = {
        query: async () => rawResult('add', META_BOT_JID, '409'),
        groupMetadata: async () => ({ participants: [{ id: META_BOT_JID }] })
    };
    const r1 = await addMeta(present, '123@g.us', quiet, OPTS);
    assert.equal(r1.ok, true);
    assert.equal(r1.already, true);

    const absent = {
        query: async () => rawResult('add', META_BOT_JID, '409'),
        groupMetadata: async () => ({ participants: [] })
    };
    const r2 = await addMeta(absent, '123@g.us', quiet, OPTS);
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'verify');
});

test('addMeta: exception statusCode log/result mein, timeout category', async () => {
    const boom = {
        query: async () => { const e = new Error('forbidden'); e.statusCode = 403; throw e; },
        groupMetadata: async () => ({ participants: [] })
    };
    const r1 = await addMeta(boom, '123@g.us', quiet, OPTS);
    assert.equal(r1.ok, false);
    assert.equal(r1.reason, 'eligibility');
    assert.equal(r1.attempts[0].errorStatusCode, '403');
    assert.equal(r1.attempts.length, 1);

    const slow = {
        query: () => new Promise(() => {}),
        groupMetadata: async () => ({ participants: [] })
    };
    const r2 = await addMeta(slow, '123@g.us', quiet, { verifyDelayMs: 0, timeoutMs: 30 });
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'timeout');
});

test('removeMeta: mila hua JID pehle, fail ho to @bot fallback', async () => {
    const jids = [];
    const conn = {
        query: async (stanza) => {
            const jid = stanza.content[0].content[0].attrs.jid;
            jids.push(jid);
            return rawResult('remove', jid, jid === META_LID_JID ? '404' : '200');
        }
    };
    const r = await removeMeta(conn, '123@g.us', META_LID_JID, quiet, OPTS);
    assert.equal(r.ok, true);
    assert.deepEqual(jids, [META_LID_JID, META_BOT_JID]);
});

test('evaluateGuards: bot-admin sirf admin_add mein lazmi, fresh LID match', () => {
    const meta = {
        memberAddMode: 'all_member_add',
        participants: [
            { id: '111@lid', phoneNumber: '923001111111@s.whatsapp.net', admin: 'admin' },
            { id: '923002222222@s.whatsapp.net' } // bot, admin nahi
        ]
    };
    const base = {
        meta,
        senderJids: ['923001111111@s.whatsapp.net'],
        botJids: ['923002222222@s.whatsapp.net'],
        isOwner: false, ctxIsAdmins: false, ctxIsBotAdmins: false
    };
    const relaxed = evaluateGuards(base);
    assert.equal(relaxed.senderAdmin, true); // phoneNumber field se match
    assert.equal(relaxed.botAdmin, false);
    assert.equal(relaxed.botAdminRequired, false);
    assert.equal(relaxed.blocked, null); // bot admin na ho tab bhi add try hoga

    const strict = evaluateGuards({ ...base, meta: { ...meta, memberAddMode: 'admin_add' } });
    assert.equal(strict.botAdminRequired, true);
    assert.equal(strict.blocked, 'botadmin');

    const unknownMode = evaluateGuards({ ...base, meta: { participants: meta.participants } });
    assert.equal(unknownMode.memberAddMode, null);
    assert.equal(unknownMode.blocked, null); // mode maloom na ho to server decide kare

    const nonAdminSender = evaluateGuards({ ...base, senderJids: ['923009999999@s.whatsapp.net'] });
    assert.equal(nonAdminSender.blocked, 'sender');
});

test('createMetaGroup: requester+@bot participants, verify, promote, invite', async () => {
    const calls = [];
    const conn = {
        groupCreate: async (subject, participants) => {
            calls.push(['create', subject, participants]);
            return {
                id: '999@g.us',
                participants: [
                    { id: '923001234567@s.whatsapp.net' },
                    { id: META_BOT_JID }
                ]
            };
        },
        groupParticipantsUpdate: async (g, [jid], action) => {
            calls.push(['update', g, jid, action]);
            return [{ status: '200', jid }];
        },
        groupInviteCode: async () => 'AbC123'
    };
    const r = await createMetaGroup(conn, {
        subject: 'Test Group',
        requesterJid: '923001234567@s.whatsapp.net',
        botJid: '923004444444@s.whatsapp.net'
    }, quiet, OPTS);
    assert.equal(r.ok, true);
    assert.equal(r.metaPresent, true);
    assert.equal(r.promoted, true);
    assert.equal(r.inviteLink, 'https://chat.whatsapp.com/AbC123');
    assert.deepEqual(calls[0], ['create', 'Test Group',
        ['923001234567@s.whatsapp.net', META_BOT_JID]]);
    assert.deepEqual(calls[1], ['update', '999@g.us', '923001234567@s.whatsapp.net', 'promote']);
});

test('createMetaGroup: Meta drop ho jaye to metaPresent false, link phir bhi', async () => {
    const conn = {
        groupCreate: async () => ({
            id: '999@g.us',
            participants: [{ id: '923001234567@s.whatsapp.net' }]
        }),
        groupMetadata: async () => ({
            participants: [{ id: '923001234567@s.whatsapp.net' }]
        }),
        groupParticipantsUpdate: async (g, [jid]) => [{ status: '200', jid }],
        groupInviteCode: async () => 'XyZ789'
    };
    const r = await createMetaGroup(conn, {
        subject: 'Test',
        requesterJid: '923001234567@s.whatsapp.net',
        botJid: '923004444444@s.whatsapp.net'
    }, quiet, OPTS);
    assert.equal(r.ok, true);
    assert.equal(r.metaPresent, false);
    assert.equal(r.inviteLink, 'https://chat.whatsapp.com/XyZ789');
});

test('commands register hue: addmeta + removemeta + metagroup, group category', () => {
    for (const name of ['addmeta', 'removemeta', 'metagroup']) {
        const c = findCommand(name);
        assert.ok(c && typeof c.function === 'function', name);
        assert.equal(c.category, 'group', name);
    }
});
