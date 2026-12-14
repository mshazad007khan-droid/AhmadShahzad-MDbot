'use strict';
// tests/chforward.test.js — .chforward/.gcforward/.chforwardall/.gcforwardall logic.
// Dummy socket only, koi network nahi.
const test = require('node:test');
const assert = require('node:assert/strict');

const fs = require('fs');
const os = require('os');
const path = require('path');
// Proven registry asal data file ko na chhue — temp file par rakho.
const chRegistry = require('../lib/chforward-registry');
chRegistry._setPathForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chreg-')), 'chforward-channels.json'));
chRegistry._resetForTest();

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

test('adminChannels: mex argo mode — panel/own/config declared andar, cache-only bahar, role verify nahi', async () => {
    chRegistry._resetForTest();
    const cfg = require('../config');
    const forceCode = (String(cfg.FORCE_CHANNEL_1).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
    const store = require('../lib/channels-store');
    const origList = store.list;
    store.list = async () => [{ code: 'panelcode', jid: '111@newsletter', name: 'Panel Ch' }];
    global.__chJidCache = new Map([[forceCode, '999@newsletter'], ['somecode', '888@newsletter']]);
    global.__ownChannelJids = new Set(['999@newsletter', '777@newsletter']); // 999=config-only, 777=own
    try {
        let metaCalls = 0;
        const conn = {
            user: { id: '923001234567@s.whatsapp.net' },
            generateMessageTag: () => 'tag1',
            query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([0x01, 0x02, 0x03]) }] }),
            newsletterMetadata: async () => { metaCalls++; throw new Error('server returned non-JSON result'); },
        };
        const m = await chf.adminChannels(conn);
        assert.equal(m.argoMode, true);
        assert.equal(m.declaredMode, true);
        assert.ok(m.has('111@newsletter'));       // panel-registered declared
        assert.ok(m.has('777@newsletter'));       // own declared
        // v17.5: config CHANNEL_LINK/FORCE user ka apna channel hota hai;
        // pehle ye bahar tha aur panel khali ho to .chforwardall zero deta
        // tha. Ab declared andar, send+delivery-verify faisla karega.
        assert.ok(m.has('999@newsletter'));       // config declared
        assert.ok(!m.has('888@newsletter'));      // cache-only -> bahar
        // Role verify ki koshish nahi hoti; sirf cache-miss config link
        // (FORCE_2) resolve ki ek bounded koshish hoti hai.
        assert.ok(metaCalls <= 1);
    } finally {
        store.list = origList;
        delete global.__chJidCache; delete global.__ownChannelJids;
    }
});

test('adminChannels: config channel panel-registered bhi ho to argo mein andar', async () => {
    chRegistry._resetForTest();
    const cfg = require('../config');
    const forceCode = (String(cfg.FORCE_CHANNEL_1).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
    const store = require('../lib/channels-store');
    const origList = store.list;
    store.list = async () => [{ code: forceCode, jid: '999@newsletter', name: 'Force+Panel' }];
    global.__chJidCache = new Map([[forceCode, '999@newsletter']]);
    global.__ownChannelJids = new Set(['999@newsletter']);
    try {
        const conn = {
            user: { id: '923001234567@s.whatsapp.net' },
            generateMessageTag: () => 'tag1',
            query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([1]) }] }),
            newsletterMetadata: async () => { throw new Error('non-JSON'); },
        };
        const m = await chf.adminChannels(conn);
        assert.ok(m.has('999@newsletter'));
    } finally {
        store.list = origList;
        delete global.__chJidCache; delete global.__ownChannelJids;
    }
});

test('adminChannels: role-missing bounded verify — sirf pakka admin andar', async () => {
    chRegistry._resetForTest();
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
    assert.ok(!m.has('666@newsletter'));  // verify na ho saka -> fail-closed bahar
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
    for (const id of ['newsletter-media-upload', 'newsletter-media-prepare', 'newsletter-plaintext-mediatype',
        'newsletter-media-handle', 'newsletter-media-url-omit', 'newsletter-media-id']) {
        assert.ok(ids.includes(id), id);
    }
    const upload = GROUPS.find(g => g.id === 'newsletter-media-upload');
    const all = upload.edits.map(e => String(e[1])).join('\n');
    for (const p of ['newsletter-image', 'newsletter-video', 'newsletter-ptt', 'newsletter-audio', 'server_thumb_gen=1']) {
        assert.ok(all.includes(p), p);
    }
    assert.ok(!all.includes('newsletter-document'));   // upstream: document /mms/document hi
    for (const id of ['newsletter-media-handle', 'newsletter-media-url-omit', 'newsletter-media-id']) {
        const g = GROUPS.find(x => x.id === id);
        process.env.BAILEYS_NEWSLETTER_MEDIA = '0';
        try { assert.equal(g.skip(), true, id); } finally { delete process.env.BAILEYS_NEWSLETTER_MEDIA; }
        assert.equal(g.skip(), false, id);
    }
    const allEdits = GROUPS.filter(g => g.id.startsWith('newsletter-media')).flatMap(g => g.edits.map(e => String(e[1]))).join('\n');
    assert.match(allEdits, /handle: result\.handle/);
    assert.match(allEdits, /media_id/);
    assert.match(allEdits, /url: process\.env\.BAILEYS_NEWSLETTER_MEDIA === '0' \? mediaUrl : undefined/);
    process.env.BAILEYS_NEWSLETTER_MEDIA = '0';
    try { assert.equal(upload.skip(), true); } finally { delete process.env.BAILEYS_NEWSLETTER_MEDIA; }
    assert.equal(upload.skip(), false);
});

test('parseNewsletterLatest: raw BinaryNode tree se server_id (asli rc14 shape)', () => {
    const raw = { tag: 'iq', attrs: { type: 'result' }, content: [
        { tag: 'message_updates', attrs: {}, content: [
            { tag: 'message', attrs: { server_id: '41', id: 'AAA' }, content: [{ tag: 'plaintext', attrs: {}, content: Buffer.from('x') }] },
            { tag: 'message', attrs: { server_id: '43', id: 'BBB' }, content: [] },
        ] },
    ] };
    assert.equal(chf.parseNewsletterLatest(raw), 43);
    assert.equal(chf.parseNewsletterLatest({ tag: 'iq', content: [{ tag: 'message_updates', content: [] }] }), 0);
    assert.equal(chf.parseNewsletterLatest([{ server_id: 7 }]), 7);
    assert.equal(chf.parseNewsletterLatest([{ key: { id: '9' } }]), 9);
    assert.equal(chf.parseNewsletterLatest(null), null);
    assert.equal(chf.parseNewsletterLatest({ tag: 'iq', content: [] }), null);
});

test('nlLatest: ek hi sahi signature call (jid, count)', async () => {
    const calls = [];
    const conn = { newsletterFetchMessages: async (jid, count) => {
        calls.push([jid, count]);
        return { tag: 'iq', content: [{ tag: 'messages', content: [{ tag: 'message', attrs: { server_id: '12' } }] }] };
    } };
    assert.equal(await chf.nlLatest(conn, '111@newsletter'), 12);
    assert.deepEqual(calls, [['111@newsletter', 5]]);
});

test('adminGroups: cross-group LID alias (ek group mein phoneNumber, dusre mein sirf lid)', async () => {
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        groupFetchAllParticipating: async () => ({
            '1@g.us': { participants: [{ id: '555000111@lid', phoneNumber: '923001234567@s.whatsapp.net', admin: null }] },
            '2@g.us': { participants: [{ id: '555000111@lid', admin: 'admin' }] },
            '3@g.us': { participants: [{ id: '999000111@lid', admin: 'admin' }] },
        }),
    };
    assert.deepEqual(await adminGroups(conn), ['2@g.us']);
});

test('adminGroups: enumeration timeout par latakta nahi', async () => {
    const conn = { user: { id: '923001234567@s.whatsapp.net' },
        groupFetchAllParticipating: () => new Promise(() => {}) };
    await assert.rejects(() => chf.adminGroups(conn, 50), /timeout/);
});

test('quotedKey: apni .song/voice par fromMe true, dusre ki par false', () => {
    const conn = { user: { id: '923001234567:2@s.whatsapp.net', lid: '777888999@lid' } };
    assert.equal(chf.quotedKey(conn, '1@g.us', { stanzaId: 'a', participant: '923001234567@s.whatsapp.net' }).fromMe, true);
    assert.equal(chf.quotedKey(conn, '1@g.us', { stanzaId: 'a', participant: '777888999@lid' }).fromMe, true);
    assert.equal(chf.quotedKey(conn, '1@g.us', { stanzaId: 'a', participant: '923009999999@s.whatsapp.net' }).fromMe, false);
    const stored = { key: { remoteJid: '1@g.us', id: 'b', participant: '923001234567@s.whatsapp.net', fromMe: true } };
    assert.deepEqual(chf.quotedKey(conn, '1@g.us', { stanzaId: 'b' }, stored),
        { remoteJid: '1@g.us', id: 'b', participant: '923001234567@s.whatsapp.net', fromMe: true });
});

test('prepCached: fail bhi cache hota hai (ffmpeg har target par dobara nahi)', async () => {
    const cache = new Map();
    let calls = 0;
    const make = async () => { calls++; throw new Error('ffmpeg fail'); };
    await assert.rejects(() => chf.prepCached(cache, 'opus-true', make), /ffmpeg fail/);
    await assert.rejects(() => chf.prepCached(cache, 'opus-true', make), /ffmpeg fail/);
    assert.equal(calls, 1);
});

test('sendOne: gaana group mein player, voice channel par opus ptt', async () => {
    const sent = [];
    const conn = { sendMessage: async (jid, content) => { sent.push([jid, content]); return { key: { id: 'x' } }; } };
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)]);
    await chf.sendOne(conn, '1@g.us', { audio: mp3, mimetype: 'audio/mpeg', ptt: false, seconds: 30 }, null, new Map());
    assert.equal(sent[0][1].ptt, false);
    assert.equal(sent[0][1].mimetype, 'audio/mpeg');
    assert.equal(sent[0][1].seconds, 30);
    const fakePrep = async (buf, ptt) => ({ audio: Buffer.from('opus'), mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 5, waveform: new Uint8Array(64) });
    await chf.sendOne(conn, '111@newsletter', { audio: mp3, mimetype: 'audio/mpeg', ptt: true, seconds: 5 }, null, new Map(), { prepOpus: fakePrep });
    assert.equal(sent[1][0], '111@newsletter');
    assert.equal(sent[1][1].ptt, true);
    assert.equal(sent[1][1].mimetype, 'audio/ogg; codecs=opus');
});

test('run: voice reply .gcforwardall — source chhod kar sab admin groups + summary', async () => {
    const sent = [];
    const conn = { user: { id: '923001234567@s.whatsapp.net' },
        sendMessage: async (jid, content) => { sent.push([jid, content]); return { key: { id: 'x' } }; } };
    const replies = [];
    const mek = { key: { remoteJid: 'src@g.us', id: 'cmd1' }, message: { extendedTextMessage: {
        text: '.gcforwardall', contextInfo: { stanzaId: 'q1', participant: '923001234567@s.whatsapp.net',
            quotedMessage: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 5 } } } } } };
    const ctx = { from: 'src@g.us', reply: async (t) => replies.push(t) };
    const fakePrep = async (buf, ptt) => ({ audio: Buffer.from('opus'), mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 5 });
    await chf.run(conn, mek, ctx, 'src@g.us a@g.us b@g.us',
        { skipSource: true, kindLabel: 'groups', delayMs: 0, dl: async () => Buffer.from('OggSxxxx'), prepOpus: fakePrep });
    assert.deepEqual(sent.map(s => s[0]), ['a@g.us', 'b@g.us']);
    assert.ok(sent.every(s => s[1].ptt === true));
    assert.match(replies[replies.length - 1], /2\/2 groups/);
});

test('run: gaana reply single channel — verified post, summary 1/1', async () => {
    let latest = 41;
    const sent = [];
    const conn = { user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => ({ viewer_metadata: { role: 'OWNER' } }),
        newsletterFetchMessages: async () => ({ tag: 'iq', content: [{ tag: 'message_updates', content: [
            { tag: 'message', attrs: { server_id: String(latest) } }] }] }),
        sendMessage: async (jid, content) => { sent.push([jid, content]); latest = 42; return { key: { id: 'x' } }; } };
    const replies = [];
    const mek = { key: { remoteJid: 'src@g.us', id: 'cmd1' }, message: { extendedTextMessage: {
        text: '.chforward 111@newsletter', contextInfo: { stanzaId: 'q1', participant: '923001234567@s.whatsapp.net',
            quotedMessage: { audioMessage: { mimetype: 'audio/mpeg', ptt: false, seconds: 30 } } } } } };
    const ctx = { from: 'src@g.us', reply: async (t) => replies.push(t) };
    const fakePrep = async (buf, ptt) => ({ audio: Buffer.from('opus'), mimetype: 'audio/ogg; codecs=opus', ptt, seconds: 30 });
    await chf.run(conn, mek, ctx, '111@newsletter',
        { kindLabel: 'channels', delayMs: 0, dl: async () => Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)]), prepOpus: fakePrep });
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], '111@newsletter');
    assert.match(replies[replies.length - 1], /1\/1 channels/);
    assert.doesNotMatch(replies[replies.length - 1], /confirm nahi/);
});

test('.chforward/.chfwd/.chforwardall/.chfwdall har ek sirf ek jagah registered hai (dedupe)', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const hits = { chforward: [], chfwd: [], chforwardall: [], chfwdall: [] };
    for (const dir of ['plugins', 'plugins2', 'plugins3']) {
        for (const f of fs.readdirSync(path.join(root, dir))) {
            if (!f.endsWith('.js')) continue;
            const src = fs.readFileSync(path.join(root, dir, f), 'utf8');
            for (const name of Object.keys(hits)) {
                if (new RegExp("(pattern|alias):[^\\]]*'" + name + "'").test(src)) hits[name].push(dir + '/' + f);
            }
        }
    }
    assert.deepEqual(hits.chforward, ['plugins2/channel-status.js']);
    assert.deepEqual(hits.chfwd, ['plugins2/channel-status.js']);
    assert.deepEqual(hits.chforwardall, ['plugins/chforwardall.js']);
    assert.deepEqual(hits.chfwdall, ['plugins/chforwardall.js']);
});

test('patch-baileys scratch: newsletter-media patch idempotent + media_id threading', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { pathToFileURL } = require('url');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'baileys-scratch-'));
    try {
        fs.writeFileSync(path.join(scratch, 'package.json'),
            JSON.stringify({ name: '@whiskeysockets/baileys', version: '7.0.0-rc14', type: 'module' }));
        const write = (rel, src) => {
            const full = path.join(scratch, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, src);
        };
        write('lib/Utils/messages-media.js', [
            'export const getWAUploadToServer = (refreshMediaConn) => {',
            '    return async (filePath, { mediaType, fileEncSha256B64, timeoutMs }) => {',
            '        const hostname = "h", MEDIA_PATH_MAP = {}, auth = "a";',
            '            const url = `https://${hostname}${MEDIA_PATH_MAP[mediaType]}/${fileEncSha256B64}?auth=${auth}&token=${fileEncSha256B64}`;',
            '        const result = await refreshMediaConn(url);',
            '        let urls;',
            '                    urls = {',
            '                        mediaUrl: result.url,',
            '                        directPath: result.direct_path,',
            '                        meta_hmac: result.meta_hmac,',
            '                        fbid: result.fbid,',
            '                        ts: result.ts',
            '                    };',
            '        return urls;',
            '    };',
            '};',
        ].join('\n'));
        write('lib/Utils/messages.js', [
            'export const prepare = async (message, options, mediaType, uploadData, isJidNewsletter, MessageTypeProto) => {',
            '    const cacheableKey = typeof uploadData.media === \'object\' &&',
            '        \'url\' in uploadData.media &&',
            '        !!uploadData.media.url &&',
            '        !!options.mediaCache &&',
            '        mediaType + \':\' + uploadData.media.url.toString();',
            '    const filePath = "f", fileSha256B64 = "s", fileSha256 = Buffer.alloc(1), fileLength = 1;',
            '        const { mediaUrl, directPath } = await options.upload(filePath, {',
            '            fileEncSha256B64: fileSha256B64,',
            '            mediaType: mediaType,',
            '            timeoutMs: options.mediaUploadTimeoutMs',
            '        });',
            '        const obj = {',
            '            [`${mediaType}Message`]: MessageTypeProto[mediaType].fromObject({',
            '                url: mediaUrl,',
            '                directPath,',
            '                fileSha256,',
            '                fileLength,',
            '                ...uploadData,',
            '                media: undefined',
            '            })',
            '        };',
            '        if (obj.stickerMessage) {',
            '            obj.stickerMessage.stickerSentTs = Date.now();',
            '        }',
            '        return { obj, cacheableKey, isJidNewsletter };',
            '};',
        ].join('\n'));
        write('lib/Socket/messages-send.js', [
            'export const relay = (message, jid, msgId, additionalAttributes, binaryNodeContent, bytes, mediaType, getMessageType) => {',
            '                binaryNodeContent.push({',
            "                    tag: 'plaintext',",
            '                    attrs: {},',
            '                    content: bytes',
            '                });',
            '                const stanza = {',
            "                    tag: 'message',",
            '                    attrs: {',
            '                        to: jid,',
            '                        id: msgId,',
            '                        type: getMessageType(message),',
            '                        ...(additionalAttributes || {})',
            '                    },',
            '                    content: binaryNodeContent',
            '                };',
            '                return stanza;',
            '};',
        ].join('\n'));
        const patcher = require('../scripts/patch-baileys');
        const first = patcher.run({ root: scratch, quiet: true });
        for (const id of ['newsletter-media-upload', 'newsletter-media-prepare', 'newsletter-plaintext-mediatype',
            'newsletter-media-handle', 'newsletter-media-url-omit', 'newsletter-media-id']) {
            assert.ok(first.applied.includes(id), id + ' applied');
        }
        assert.deepEqual(Object.values(first.newsletterMedia), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
        const snapshot = ['lib/Utils/messages.js', 'lib/Utils/messages-media.js', 'lib/Socket/messages-send.js']
            .map(rel => fs.readFileSync(path.join(scratch, rel), 'utf8'));
        const second = patcher.run({ root: scratch, quiet: true });
        assert.deepEqual(second.applied.filter(id => id.startsWith('newsletter-media')), []);
        assert.deepEqual(['lib/Utils/messages.js', 'lib/Utils/messages-media.js', 'lib/Socket/messages-send.js']
            .map(rel => fs.readFileSync(path.join(scratch, rel), 'utf8')), snapshot);
        // Functional: prepare url omit + handle registry, relay media_id + mediatype
        const prep = await import(pathToFileURL(path.join(scratch, 'lib/Utils/messages.js')).href);
        const send = await import(pathToFileURL(path.join(scratch, 'lib/Socket/messages-send.js')).href);
        const upload = async () => ({ mediaUrl: 'https://x/y', directPath: '/m1/abc', handle: 'HANDLE1',
            thumbnailDirectPath: '/m1/t', thumbnailSha256: Buffer.alloc(2).toString('base64') });
        const { obj } = await prep.prepare({}, { upload, messageId: 'MSG1' }, 'audio',
            { media: Buffer.from('x'), mimetype: 'audio/ogg; codecs=opus', ptt: true },
            () => true, { audio: { fromObject: (o) => o } });
        assert.equal(obj.audioMessage.url, undefined);
        assert.equal(obj.audioMessage.directPath, '/m1/abc');
        const nodes = [];
        const stanza = send.relay({ audioMessage: obj.audioMessage }, '111@newsletter', 'MSG1', {}, nodes,
            Buffer.from('bytes'), 'ptt', () => 'media');
        assert.equal(stanza.attrs.media_id, 'HANDLE1');
        assert.equal(nodes[0].attrs.mediatype, 'ptt');
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
        delete globalThis.__ahmadNewsletterMediaHandles;
    }
});

test('resolveTarget: channel link cache-first, argo fail par poora JID mango', async () => {
    global.__chJidCache = new Map([['abc123', '555@newsletter']]);
    try {
        const argoConn = { newsletterMetadata: async () => { throw new Error('server returned non-JSON result'); } };
        assert.equal(await chf.resolveTarget(argoConn, 'https://whatsapp.com/channel/abc123', null), '555@newsletter');
        await assert.rejects(
            () => chf.resolveTarget(argoConn, 'https://whatsapp.com/channel/unknown9', null),
            /poora @newsletter JID/);
        // 18-digit jo own/cache mein channel hai: mex ke baghair confirm
        global.__ownChannelJids = new Set(['120363012345678901@newsletter']);
        assert.equal(await chf.resolveTarget(argoConn, '120363012345678901', null), '120363012345678901@newsletter');
    } finally { delete global.__chJidCache; delete global.__ownChannelJids; }
});

test('sendToChannelChecked: after=before anchor + sent-id match verification', async () => {
    const calls = [];
    let sentDone = false;
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => { throw new Error('non-JSON'); },
        newsletterFetchMessages: async (jid, count, since, after) => {
            calls.push(after);
            const posts = sentDone
                ? [{ tag: 'message', attrs: { server_id: '11', id: 'SENT1' } }]
                : [{ tag: 'message', attrs: { server_id: '10', id: 'OLD1' } }];
            return { tag: 'iq', content: [{ tag: 'message_updates', content: posts }] };
        },
        sendMessage: async () => { sentDone = true; return { key: { id: 'SENT1' }, status: 2 }; },
    };
    const r = await chf.sendToChannelChecked(conn, '111@newsletter', { text: 'hi' }, null, null);
    assert.equal(r.verified, true);
    assert.ok(calls.includes(10));   // after anchor = pehle wali last post
});

test('shortReason: 479 newsletter-media reject hai, rate-limit nahi', () => {
    assert.match(chf.shortReason(new Error('ack 479')), /479/);
    assert.doesNotMatch(chf.shortReason(new Error('ack 479')), /thodi dair/);
    assert.match(chf.shortReason(new Error('rate limit')), /thodi dair/);
});

test('chstatforward sirf ek jagah registered hai (dedupe, chforward alias wahi)', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const hits = [];
    for (const dir of ['plugins', 'plugins2', 'plugins3']) {
        for (const f of fs.readdirSync(path.join(root, dir))) {
            if (!f.endsWith('.js')) continue;
            const src = fs.readFileSync(path.join(root, dir, f), 'utf8');
            if (/pattern:\s*'chstatforward'/.test(src)) hits.push(dir + '/' + f);
        }
    }
    assert.deepEqual(hits, ['plugins2/channel-status.js']);
});

test('patch-baileys marker: K chain missing scratch mein missing, lage hue mein ok', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const patcher = require('../scripts/patch-baileys');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'baileys-empty-'));
    try {
        fs.writeFileSync(path.join(scratch, 'package.json'),
            JSON.stringify({ name: '@whiskeysockets/baileys', version: '7.0.0-rc14' }));
        const r = patcher.run({ root: scratch, quiet: true });
        assert.deepEqual(Object.values(r.newsletterMedia),
            ['missing', 'missing', 'missing', 'missing', 'missing', 'missing']);
        process.env.PATCH_STRICT_NEWSLETTER = '1';
        try { assert.throws(() => patcher.run({ root: scratch, quiet: true }), /newsletter-media patch missing/); }
        finally { delete process.env.PATCH_STRICT_NEWSLETTER; }
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test('adminChannels: mex bilkul fail (argo bhi nahi) to bhi declared mode — config/panel andar', async () => {
    chRegistry._resetForTest();
    const cfg = require('../config');
    const forceCode = (String(cfg.FORCE_CHANNEL_1).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
    const store = require('../lib/channels-store');
    const origList = store.list;
    store.list = async () => [{ code: 'panelcode', jid: '111@newsletter', name: 'Panel Ch' }];
    global.__chJidCache = new Map([[forceCode, '999@newsletter']]);
    delete global.__ownChannelJids;
    try {
        const conn = {
            user: { id: '923001234567@s.whatsapp.net' },
            generateMessageTag: () => 'tag1',
            query: async () => { throw new Error('Connection Closed'); },
            newsletterMetadata: async () => { throw new Error('server returned non-JSON result'); },
        };
        const m = await chf.adminChannels(conn);
        assert.equal(m.argoMode, false);
        assert.equal(m.declaredMode, true);   // pehle ye JSON mode ban kar sab gira deta tha
        assert.ok(m.has('111@newsletter'));
        assert.ok(m.has('999@newsletter'));
    } finally {
        store.list = origList;
        delete global.__chJidCache;
    }
});

test('adminChannels: proven registry wala channel argo mein andar, 2 delivery-FAIL par config skip, panel kabhi skip nahi', async () => {
    chRegistry._resetForTest();
    const cfg = require('../config');
    const forceCode = (String(cfg.FORCE_CHANNEL_1).match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
    const store = require('../lib/channels-store');
    const origList = store.list;
    store.list = async () => [{ code: 'panelcode', jid: '111@newsletter', name: 'Panel Ch' }];
    global.__chJidCache = new Map([[forceCode, '999@newsletter']]);
    delete global.__ownChannelJids;
    const conn = {
        user: { id: '923001234567@s.whatsapp.net' },
        generateMessageTag: () => 'tag1',
        query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([1]) }] }),
        newsletterMetadata: async () => { throw new Error('non-JSON'); },
    };
    try {
        // Ek dafa .chforward kamyab = proven; panel/config mein na ho tab bhi andar.
        chRegistry.registerProven('555@newsletter', 'Mera Ch', 'post-verified');
        let m = await chf.adminChannels(conn);
        assert.ok(m.has('555@newsletter'));
        assert.ok(m.has('999@newsletter'));
        // Config channel par 2 pakke delivery-FAIL = admin nahi, skip.
        chRegistry.noteDeliveryFail('999@newsletter');
        chRegistry.noteDeliveryFail('999@newsletter');
        // Panel wala bhi 2 fail, magar user ne khud add kiya — skip nahi.
        chRegistry.noteDeliveryFail('111@newsletter');
        chRegistry.noteDeliveryFail('111@newsletter');
        m = await chf.adminChannels(conn);
        assert.ok(!m.has('999@newsletter'));
        assert.ok(m.has('111@newsletter'));
        assert.ok(m.has('555@newsletter'));
        // Kamyab post fail count reset kar deti hai.
        chRegistry.registerProven('999@newsletter', null, 'post-verified');
        m = await chf.adminChannels(conn);
        assert.ok(m.has('999@newsletter'));
    } finally {
        store.list = origList;
        delete global.__chJidCache;
        chRegistry._resetForTest();
    }
});

test('sendToChannelChecked: verified post proven registry mein auto-register, pakka fail count hota hai', async () => {
    chRegistry._resetForTest();
    let latest = 10;
    const okConn = {
        user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => ({ viewer_metadata: { role: 'OWNER' } }),
        newsletterFetchMessages: async () => [{ server_id: latest }],
        sendMessage: async () => { latest = 11; return { key: { id: 'x1' } }; },
    };
    const r = await chf.sendToChannelChecked(okConn, '321@newsletter', { text: 'hi' }, null, null);
    assert.equal(r.verified, true);
    assert.ok(chRegistry.list('923001234567')['321@newsletter'].provenAt);
    assert.equal(chRegistry.failCount('321@newsletter', '923001234567'), 0);

    const failConn = {
        user: { id: '923001234567@s.whatsapp.net' },
        newsletterMetadata: async () => ({ viewer_metadata: { role: 'SUBSCRIBER' } }),
        newsletterFetchMessages: async () => [{ server_id: 7 }],
        sendMessage: async () => ({ key: { id: 'x2' } }),
    };
    await assert.rejects(
        () => chf.sendToChannelChecked(failConn, '654@newsletter', { text: 'hi' }, null, null),
        /Admin\/Owner nahi/);
    assert.equal(chRegistry.failCount('654@newsletter', '923001234567'), 1);
    chRegistry._resetForTest();
});

test('chforwardall plugin: explicit link target shamil, koi channel na mile to saaf Urdu guidance', async () => {
    chRegistry._resetForTest();
    require('../plugins/chforwardall');
    const { findCommand } = require('../ahmadcore');
    const handler = findCommand('chfwdall');
    assert.ok(handler);
    assert.equal(handler.pattern, 'chforwardall');
    assert.equal(findCommand('chforwardall'), handler);

    const store = require('../lib/channels-store');
    const origList = store.list;
    store.list = async () => [];
    delete global.__chJidCache; delete global.__ownChannelJids;
    const mek = { key: { remoteJid: '923001234567@s.whatsapp.net', id: 'cmd1' }, message: { extendedTextMessage: {
        text: '.chforwardall', contextInfo: { stanzaId: 'q1', quotedMessage: { conversation: 'post hai' } } } } };
    const baseConn = {
        user: { id: '923001234567@s.whatsapp.net' },
        generateMessageTag: () => 'tag1',
        query: async () => ({ content: [{ tag: 'result', attrs: { format: 'argo' }, content: Buffer.from([1]) }] }),
        newsletterMetadata: async () => { throw new Error('non-JSON'); },
    };
    try {
        // Koi discovered channel nahi, explicit bhi nahi -> guidance, khamoshi nahi.
        // (config links resolve nahi honge: cache khali + metadata argo fail)
        const replies1 = [];
        await handler.function(baseConn, mek, {}, {
            from: '923001234567@s.whatsapp.net', args: [], isOwner: true,
            reply: async (t) => replies1.push(t),
        });
        assert.match(replies1[replies1.length - 1], /\.chforward <channel link>/);
        assert.match(replies1[replies1.length - 1], /panel/);

        // Explicit JID diya to discovered khali honay par bhi wahan bhejta hai.
        let latest = 3;
        const sent = [];
        const conn2 = { ...baseConn,
            newsletterFetchMessages: async () => [{ server_id: latest }],
            sendMessage: async (jid, content) => { sent.push([jid, content.text]); latest = 4; return { key: { id: 's1' } }; },
        };
        const replies2 = [];
        await handler.function(conn2, mek, {}, {
            from: '923001234567@s.whatsapp.net', args: ['321@newsletter'], isOwner: true,
            reply: async (t) => replies2.push(t),
        });
        assert.deepEqual(sent, [['321@newsletter', 'post hai']]);
        assert.match(replies2[replies2.length - 1], /1\/1 channels/);
    } finally {
        store.list = origList;
        chRegistry._resetForTest();
    }
});
