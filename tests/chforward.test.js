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
