'use strict';
// tests/chforward.test.js — .chforward/.gcforward/.chforwardall/.gcforwardall logic.
// Dummy socket only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');

const chf = require('../lib/chforward');
const { adminGroups } = require('../plugins/gcforwardall');

test('parseAdminChannels: sirf OWNER/ADMIN, subscriber aur bina-role wale nahi', () => {
    const data = [
        { id: '111@newsletter', thread_metadata: { name: { text: 'Mera Channel' } }, viewer_metadata: { role: 'OWNER' } },
        { id: '222@newsletter', viewer_metadata: { role: 'ADMIN' } },
        { id: '333@newsletter', viewer_metadata: { role: 'SUBSCRIBER' } },
        { id: '444@newsletter' },
        { id: '923001234567@s.whatsapp.net', viewer_metadata: { role: 'OWNER' } },
    ];
    const m = chf.parseAdminChannels(data);
    assert.deepEqual([...m.keys()], ['111@newsletter', '222@newsletter']);
    assert.equal(m.get('111@newsletter'), 'Mera Channel');
});

test('parseAdminChannels: mex shape xwa2_newsletter_subscribed', () => {
    const m = chf.parseAdminChannels({ xwa2_newsletter_subscribed: [
        { id: '555@newsletter', thread_metadata: { name: { text: 'X' }, viewer_metadata: { role: 'ADMIN' } } },
    ] });
    assert.deepEqual([...m.keys()], ['555@newsletter']);
});

test('adminChannels: stock Baileys (koi newsletterSubscribed nahi) par mex query chalti hai', async () => {
    const queries = [];
    const conn = {
        user: { id: '923001234567:1@s.whatsapp.net' },
        generateMessageTag: () => 'tag1',
        query: async (node) => {
            queries.push(node.content[0].attrs.query_id);
            return { content: [{ tag: 'result', content: Buffer.from(JSON.stringify({
                data: { xwa2_newsletter_subscribed: [
                    { id: '111@newsletter', viewer_metadata: { role: 'OWNER' } },
                    { id: '333@newsletter', viewer_metadata: { role: 'SUBSCRIBER' } },
                ] }
            })) }] };
        },
        newsletterMetadata: async () => null,
    };
    const m = await chf.adminChannels(conn);
    assert.deepEqual([...m.keys()], ['111@newsletter']);
    assert.equal(queries[0], '6388546374527196');
});

test('adminGroups: sirf admin groups, LID aur phoneNumber forms bhi', async () => {
    const conn = {
        user: { id: '923001234567:2@s.whatsapp.net', lid: '777888999@lid' },
        groupFetchAllParticipating: async () => ({
            '1@g.us': { participants: [{ id: '923001234567@s.whatsapp.net', admin: 'admin' }] },
            '2@g.us': { participants: [{ id: '777888999@lid', admin: 'superadmin' }] },
            '3@g.us': { participants: [{ id: '555@lid', phoneNumber: '923001234567@s.whatsapp.net', admin: true }] },
            '4@g.us': { participants: [{ id: '923001234567@s.whatsapp.net', admin: null }] },
            '5@g.us': { participants: [{ id: '923009999999@s.whatsapp.net', admin: 'admin' }] },
        }),
    };
    assert.deepEqual(await adminGroups(conn), ['1@g.us', '2@g.us', '3@g.us']);
});

test('buildContent: voice/video/music/sticker/text sab types', async () => {
    const dl = async () => Buffer.from('x');
    const voice = await chf.buildContent({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 9 } }, dl);
    assert.equal(voice.ptt, true); assert.equal(voice.seconds, 9);
    const music = await chf.buildContent({ audioMessage: { mimetype: 'audio/mpeg', ptt: false } }, dl);
    assert.equal(music.ptt, false);
    const video = await chf.buildContent({ viewOnceMessageV2: { message: { videoMessage: { caption: 'cap', gifPlayback: true } } } }, dl);
    assert.equal(video.caption, 'cap'); assert.equal(video.gifPlayback, true);
    const sticker = await chf.buildContent({ stickerMessage: { isAnimated: true } }, dl);
    assert.ok(sticker.sticker);
    const text = await chf.buildContent({ conversation: 'salam' }, dl);
    assert.equal(text.text, 'salam');
    const docAudio = await chf.buildContent({ documentMessage: { mimetype: 'audio/mpeg', fileName: 'gana.mp3' } }, dl);
    assert.ok(docAudio.audio);
});

test('getContext: stanzaId-only media reply bhi milta hai', () => {
    const mek = { message: { extendedTextMessage: { text: '.gcforwardall', contextInfo: { stanzaId: 'ABC', participant: '1@s.whatsapp.net' } } } };
    assert.equal(chf.getContext(mek).stanzaId, 'ABC');
});

test('run: dedupe + source skip + ek fail ho to baqi jate hain, summary short', async () => {
    const sent = [];
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
            if (jid === 'bad@g.us') throw new Error('raw secret error 403 blah');
            sent.push([jid, content.text]);
            return { key: { id: 'x' } };
        },
    };
    const replies = [];
    const mek = { key: { remoteJid: 'src@g.us', id: 'cmd1' }, message: { extendedTextMessage: {
        text: '.gcforwardall', contextInfo: { stanzaId: 'q1', quotedMessage: { conversation: 'post hai' } } } } };
    const ctx = { from: 'src@g.us', reply: async (t) => replies.push(t) };
    await chf.run(conn, mek, ctx, 'src@g.us a@g.us a@g.us bad@g.us b@g.us',
        { skipSource: true, kindLabel: 'groups', delayMs: 0 });
    assert.deepEqual(sent.map(s => s[0]), ['a@g.us', 'b@g.us']);
    const summary = replies[replies.length - 1];
    assert.match(summary, /2\/3 groups/);
    assert.doesNotMatch(summary, /raw secret|@g\.us/);
});

test('parseChannelList: role ghayab wala unknown, subscriber bahar', () => {
    const { admin, unknown } = chf.parseChannelList([
        { id: '111@newsletter', viewer_metadata: { role: 'OWNER' } },
        { id: '444@newsletter' },
        { id: '333@newsletter', viewer_metadata: { role: 'SUBSCRIBER' } },
    ]);
    assert.deepEqual([...admin.keys()], ['111@newsletter']);
    assert.deepEqual([...unknown.keys()], ['444@newsletter']);
});

test('adminChannels: mex argo jawab par cache fallback (bina role check)', async () => {
    global.__chJidCache = new Map([['somecode', '999@newsletter']]);
    try {
        const conn = {
            user: { id: '923001234567@s.whatsapp.net' },
            generateMessageTag: () => 'tag1',
            query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([0x01, 0x02, 0x03]) }] }),
            newsletterMetadata: async () => null,
        };
        const m = await chf.adminChannels(conn);
        assert.ok(m.has('999@newsletter'));
    } finally { delete global.__chJidCache; }
});

test('adminChannels: role-missing bounded verify — admin/inconclusive andar, subscriber bahar', async () => {
    const roles = { '444@newsletter': 'ADMIN', '555@newsletter': 'SUBSCRIBER' };
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        generateMessageTag: () => 'tag1',
        query: async () => ({ content: [{ tag: 'result', content: Buffer.from(JSON.stringify({
            data: { xwa2_newsletter_subscribed: [{ id: '444@newsletter' }, { id: '555@newsletter' }, { id: '666@newsletter' }] }
        })) }] }),
        newsletterMetadata: async (kind, jid) => (kind === 'jid' && roles[jid])
            ? { id: jid, viewer_metadata: { role: roles[jid] } } : null,
    };
    const m = await chf.adminChannels(conn);
    assert.ok(m.has('444@newsletter'));
    assert.ok(!m.has('555@newsletter'));
    assert.ok(m.has('666@newsletter'));   // verify na ho saka -> fallback include
});

test('nlRole: thread_metadata role, dead owner field par bharosa nahi', async () => {
    const conn = { user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => ({ owner: '923001234567@s.whatsapp.net',
            thread_metadata: { name: { text: 'Ch' }, viewer_metadata: { role: 'subscriber' } } }) };
    const info = await chf.nlRole(conn, '111@newsletter');
    assert.equal(info.role, 'SUBSCRIBER');
    assert.equal(info.name, 'Ch');
    assert.equal(info.isOwner, undefined);
});

test('sendToChannelChecked: SUBSCRIBER role par warn+send+verify, hard-stop nahi', async () => {
    let latest = 10;
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => ({ viewer_metadata: { role: 'SUBSCRIBER' } }),
        newsletterFetchMessages: async () => [{ server_id: latest }],
        sendMessage: async () => { latest = 11; return { key: { id: 'x' } }; },
    };
    const r = await chf.sendToChannelChecked(conn, '111@newsletter', { text: 'hi' }, null, null);
    assert.equal(r.verified, true);
    assert.equal(r.warnRole, 'SUBSCRIBER');
});

test('resolveTarget: 18-digit bare id channel confirm ya clear error', async () => {
    const okConn = { newsletterMetadata: async () => ({ id: '120363012345678901@newsletter', name: 'Ch' }) };
    assert.equal(await chf.resolveTarget(okConn, '120363012345678901', null), '120363012345678901@newsletter');
    const noConn = { newsletterMetadata: async () => null };
    await assert.rejects(() => chf.resolveTarget(noConn, '120363012345678901', null), /18-digit/);
    assert.equal(await chf.resolveTarget(noConn, '1203630123456789012', null), '1203630123456789012@g.us');
});

test('adminGroups: lidMapping se mila LID bhi admin match karta hai', async () => {
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        signalRepository: { lidMapping: { getLIDForPN: async () => '424242@lid', getPNForLID: async () => null } },
        groupFetchAllParticipating: async () => ({
            '9@g.us': { participants: [{ id: '424242@lid', admin: 'admin' }] },
            '10@g.us': { participants: [{ id: '999@lid', admin: 'admin' }] },
        }),
    };
    assert.deepEqual(await adminGroups(conn), ['9@g.us']);
});

test('run: progress + summary mein short Urdu wajah, raw error nahi', async () => {
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        sendMessage: async (jid) => {
            if (jid === 'bad@g.us') throw new Error('raw secret 403 blah');
            return { key: { id: 'x' } };
        },
    };
    const replies = [];
    const mek = { key: { remoteJid: 'src@g.us', id: 'cmd1' }, message: { extendedTextMessage: {
        text: '.gcforwardall', contextInfo: { stanzaId: 'q1', quotedMessage: { conversation: 'post' } } } } };
    const ctx = { from: 'src@g.us', reply: async (t) => replies.push(t) };
    await chf.run(conn, mek, ctx, 'a@g.us b@g.us bad@g.us c@g.us d@g.us e@g.us',
        { kindLabel: 'groups', delayMs: 0, progress: true });
    assert.ok(replies.some(r => /⏳ 5\/6/.test(r)));
    const summary = replies[replies.length - 1];
    assert.match(summary, /5\/6 groups/);
    assert.match(summary, /ijazat nahi di/);
    assert.doesNotMatch(summary, /raw secret/);
});

test('patch-baileys: newsletter-media groups + kill-switch', () => {
    const { GROUPS } = require('../scripts/patch-baileys');
    const ids = GROUPS.map(g => g.id);
    for (const id of ['newsletter-media-upload', 'newsletter-media-prepare', 'newsletter-plaintext-mediatype']) {
        assert.ok(ids.includes(id), id);
    }
    const upload = GROUPS.find(g => g.id === 'newsletter-media-upload');
    const all = upload.edits.map(e => String(e[1])).join('\n');
    for (const p of ['newsletter-image', 'newsletter-video', 'newsletter-ptt', 'newsletter-audio', 'server_thumb_gen=1']) {
        assert.ok(all.includes(p), p);
    }
    assert.ok(!all.includes('newsletter-document'));   // upstream: document /mms/document hi
    process.env.BAILEYS_NEWSLETTER_MEDIA = '0';
    try { assert.equal(upload.skip(), true); } finally { delete process.env.BAILEYS_NEWSLETTER_MEDIA; }
    assert.equal(upload.skip(), false);
});
