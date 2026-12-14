// tests/chpoll.test.js — .chpoll channel poll vote (fake sockets, no network)
const assert = require('assert');
const crypto = require('crypto');
const { proto } = require('@whiskeysockets/baileys');
const voter = require('../lib/pollvoter');

let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('ok -', name); });

function pollNode(serverId, options, tallyCounts) {
    const msg = proto.Message.create({
        pollCreationMessageV3: {
            name: 'Best?',
            options: options.map(optionName => ({ optionName })),
            selectableOptionsCount: 1
        }
    });
    const votes = Object.entries(tallyCounts || {}).map(([name, count]) => ({
        tag: 'vote',
        attrs: { count: String(count) },
        content: crypto.createHash('sha256').update(name).digest()
    }));
    return {
        tag: 'message',
        attrs: { server_id: String(serverId), id: 'ABC' + serverId },
        content: [
            { tag: 'plaintext', attrs: {}, content: Buffer.from(proto.Message.encode(msg).finish()) },
            { tag: 'meta', attrs: { polltype: 'creation' } },
            { tag: 'votes', attrs: {}, content: votes }
        ]
    };
}
const fetchResult = (posts) => ({
    tag: 'iq', attrs: { type: 'result' },
    content: [{ tag: 'message_updates', attrs: {}, content: posts }]
});
function fakeSock(id, posts, opts = {}) {
    const calls = { query: [], fetch: [], meta: 0 };
    return {
        user: { id },
        calls,
        generateMessageTag: () => 'TAG' + Math.random().toString(36).slice(2, 8),
        newsletterMetadata: async () => { calls.meta++; if (opts.metaFail) throw new Error('argo'); return { id: '120363111@newsletter' }; },
        newsletterFetchMessages: async (jid, count, since, after) => {
            calls.fetch.push([jid, count, since, after]);
            return fetchResult(posts);
        },
        query: async (node) => {
            calls.query.push(node);
            if (opts.ackError) return { tag: 'ack', attrs: {}, content: [{ tag: 'error', attrs: { code: '403', text: 'forbidden' } }] };
            return { tag: 'ack', attrs: { class: 'message' }, content: [] };
        }
    };
}

(async () => {
    await ok('parseNewsletterPolls raw node se options + tally', () => {
        const posts = voter.parseNewsletterPolls(fetchResult([pollNode(1673, ['Yes', 'No'], { Yes: 5, No: 2 })]));
        assert.strictEqual(posts.length, 1);
        assert.strictEqual(posts[0].serverId, 1673);
        assert.deepStrictEqual(posts[0].poll.options, ['Yes', 'No']);
        assert.strictEqual(posts[0].tally[crypto.createHash('sha256').update('Yes').digest('hex')], 5);
    });

    await ok('fetchPollOptions sahi signature + number option', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', [pollNode(10, ['A', 'B']), pollNode(1673, ['Yes', 'No'])]);
        const info = await voter.fetchPollOptions(sock, '120363111@newsletter', '1673');
        assert.deepStrictEqual(info.options, ['Yes', 'No']);
        assert.strictEqual(sock.calls.fetch[0][1], 50);
        assert.strictEqual(voter.pickOption('2', info.options), 'No');
        assert.strictEqual(voter.pickOption('b', info.options), 'No');
        assert.strictEqual(voter.pickOption('yes', info.options), 'Yes');
    });

    await ok('link mein post number na ho to latest poll', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', [pollNode(10, ['A', 'B']), pollNode(99, ['X', 'Y'])]);
        const info = await voter.fetchPollOptions(sock, '120363111@newsletter', null);
        assert.strictEqual(info.serverId, 99);
        assert.deepStrictEqual(info.options, ['X', 'Y']);
    });

    await ok('resolve cache/panel mex se pehle, mex fail par doosra session', async () => {
        global.__chJidCache = new Map([['CODE1', '120363999@newsletter']]);
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        let r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/CODE1/1673');
        assert.strictEqual(r.channelJid, '120363999@newsletter');
        assert.strictEqual(bad.calls.meta, 0);
        global.__chJidCache = new Map();
        const good = fakeSock('923002@s.whatsapp.net', []);
        global.activeSockets = new Map([['923001', bad], ['923002', good]]);
        r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/CODE2/55');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363111@newsletter');
        assert.strictEqual(r.serverId, '55');
    });

    await ok('vote stanza shape + ACK error success nahi', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', []);
        const r = await voter.voteOneAccount(sock, '120363111@newsletter', '1673', 'Yes');
        assert.strictEqual(r.ok, true);
        const node = sock.calls.query[0];
        assert.strictEqual(node.attrs.type, 'poll');
        assert.strictEqual(node.attrs.server_id, '1673');
        assert.strictEqual(node.content[0].attrs.polltype, 'vote');
        assert.ok(node.content[1].content[0].content.equals(crypto.createHash('sha256').update('Yes').digest()));
        const bad = fakeSock('923003@s.whatsapp.net', [], { ackError: true });
        const r2 = await voter.voteOneAccount(bad, '120363111@newsletter', '1673', 'Yes');
        assert.strictEqual(r2.ok, false);
        assert.match(r2.error, /403/);
    });

    await ok('voteAllSessions sab users, duplicate socket dedupe, tally delta', async () => {
        const posts = [pollNode(1673, ['Yes', 'No'], { Yes: 5 })];
        const s1 = fakeSock('923001:4@s.whatsapp.net', posts);
        const s1dup = fakeSock('923001:9@s.whatsapp.net', posts);
        const s2 = fakeSock('923002@s.whatsapp.net', posts);
        const s3 = fakeSock('923003@s.whatsapp.net', posts, { ackError: true });
        global.activeSockets = new Map([['923001', s1], ['923001b', s1dup], ['923002', s2], ['923003', s3]]);
        assert.strictEqual(voter.getAccountStats().total, 3);
        const r = await voter.voteAllSessions('120363111@newsletter', '1673', 'Yes');
        assert.strictEqual(r.total, 3);
        assert.strictEqual(r.success, 2);
        assert.strictEqual(r.failed, 1);
        assert.strictEqual(s1dup.calls.query.length, 0);
        assert.strictEqual(r.tallyBefore, 5);
    });


    await ok('persistent cache: restart (cold memory) par bhi resolve, mex nahi chala', async () => {
        const os = require('os'), path = require('path'), fs = require('fs');
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chpoll-')), 'cache.json');
        voter._setCacheFileForTest(file);
        voter.rememberChannelJid('CODEP', '120363777@newsletter');
        global.__chJidCache = new Map(); // restart simulation
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        global.activeSockets = new Map([['923001', bad]]);
        const r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/CODEP/42');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363777@newsletter');
        assert.strictEqual(bad.calls.meta, 0);
        voter._setCacheFileForTest(null);
    });

    await ok('fetch count ladder: 50 reject, 20 par poll mila', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', [pollNode(1673, ['Yes', 'No'])]);
        const orig = sock.newsletterFetchMessages;
        sock.newsletterFetchMessages = async (jid, count, since, after) => {
            if (count === 50) throw new Error('bad-request');
            return orig(jid, count, since, after);
        };
        global.activeSockets = new Map();
        const info = await voter.fetchPollOptions(sock, '120363111@newsletter', '1673');
        assert.deepStrictEqual(info.options, ['Yes', 'No']);
    });

    await ok('purani poll batch se bahar: anchor after=serverId-1 se mili', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.newsletterFetchMessages = async (jid, count, since, after) => {
            sock.calls.fetch.push([jid, count, since, after]);
            return fetchResult(after === 99 ? [pollNode(100, ['X', 'Y'])] : [pollNode(500, ['A', 'B'])]);
        };
        global.activeSockets = new Map();
        const info = await voter.fetchPollOptions(sock, '120363111@newsletter', '100');
        assert.strictEqual(info.serverId, 100);
        assert.deepStrictEqual(info.options, ['X', 'Y']);
    });

    await ok('ack na mile to uncertain, retry nahi; bare JID parse', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.query = async (node, timeoutMs) => { sock.calls.query.push([node, timeoutMs]); return undefined; };
        const r = await voter.voteOneAccount(sock, '120363111@newsletter', '1673', 'Yes');
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.uncertain, true);
        assert.strictEqual(sock.calls.query.length, 1);
        assert.strictEqual(sock.calls.query[0][1], 8000);
        assert.deepStrictEqual(voter.parseChannelLink('120363111@newsletter/1673'),
            { inviteCode: null, serverId: '1673', channelJid: '120363111@newsletter' });
    });

    console.log(`\n${passed}/10 pass`);
})().catch(e => { console.error(e); process.exit(1); });
