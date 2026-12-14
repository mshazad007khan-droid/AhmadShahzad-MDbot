// tests/chpoll.test.js — .chpoll channel poll vote (fake sockets, no network)
const assert = require('assert');
const crypto = require('crypto');
const { proto } = require('@whiskeysockets/baileys');
const voter = require('../lib/pollvoter');
voter._setPageFetcherForTest(async () => null); // tests mein asal network nahi
const _tmpCache = require('path').join(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'chpoll-main-')), 'cache.json');
voter._setCacheFileForTest(_tmpCache); // repo data/ mein test cache na likhe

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
        voter._setCacheFileForTest(_tmpCache);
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


    await ok('v4 page fetch: cold fresh link, mex argo, page se JID resolve', async () => {
        global.__chJidCache = new Map(); global.activeSockets = new Map();
        delete global.__ownChannelJids;
        voter._setPageFetcherForTest(async () => '<html><meta property="og:title" content="Fresh Channel | WhatsApp"><script>{"newsletter_id":"120363123456789012"}</script></html>');
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        const r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/FRESHCODE1/77');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363123456789012@newsletter');
        assert.strictEqual(r.source, 'whatsapp-page');
        assert.strictEqual(bad.calls.meta, 0); // page pehle, mex tak gaya hi nahi
        voter._setPageFetcherForTest(async () => null);
    });

    await ok('v4 page naam -> proven registry unique name match', async () => {
        const os = require('os'), path = require('path'), fs = require('fs');
        const reg = require('../lib/chforward-registry');
        reg._setPathForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chreg-')), 'reg.json'));
        reg.registerProven('120363555444333222@newsletter', 'My Poll Channel', 'proven', '923001');
        global.__chJidCache = new Map(); global.activeSockets = new Map();
        voter._setPageFetcherForTest(async () => '<meta property="og:title" content="My Poll Channel | WhatsApp">');
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        const r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/FRESHCODE2/9');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363555444333222@newsletter');
        assert.strictEqual(r.source, 'page-name-match');
        voter._setPageFetcherForTest(async () => null);
        reg._setPathForTest(null);
    });

    await ok('v4 config channel elimination: own pool mein ek bacha to wahi', async () => {
        const cfg = require('../config');
        const code = (String(cfg.FORCE_CHANNEL_2).match(/channel\/([A-Za-z0-9_-]+)/) || [])[1];
        global.__chJidCache = new Map(); global.activeSockets = new Map();
        global.__ownChannelJids = new Set(['120363999888777666@newsletter']);
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        const r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/' + code + '/1673');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363999888777666@newsletter');
        assert.strictEqual(r.source, 'config-elimination');
        delete global.__ownChannelJids;
    });

    await ok('v4 ajnabi link par elimination andaza NAHI, fail par sources list', async () => {
        global.__chJidCache = new Map();
        global.__ownChannelJids = new Set(['120363999888777666@newsletter']);
        const bad = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        global.activeSockets = new Map([['923001', bad]]);
        const r = await voter.resolveChannelLink(bad, 'https://whatsapp.com/channel/STRANGER99/5');
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.reason, 'channel-not-found');
        for (const src of ['cache', 'persistent-cache', 'panel', 'elimination', 'whatsapp-page', 'mex', 'subscribed-list'])
            assert.ok(r.sources.includes(src), 'source missing: ' + src);
        delete global.__ownChannelJids;
    });

    await ok('v4 subscribed list invite match (mex metadata fail, list JSON)', async () => {
        global.__chJidCache = new Map(); delete global.__ownChannelJids;
        const sock = fakeSock('923001@s.whatsapp.net', [], { metaFail: true });
        sock.query = async () => ({ tag: 'iq', attrs: {}, content: [{ tag: 'result', attrs: { format: 'json' },
            content: Buffer.from(JSON.stringify({ data: { xwa2_newsletter_subscribed: [
                { id: '120363111222333444@newsletter', thread_metadata: { invite: 'SUBCODE1', name: { text: 'Sub Chan' } } }
            ] } })) }] });
        global.activeSockets = new Map([['923001', sock]]);
        const r = await voter.resolveChannelLink(sock, 'https://whatsapp.com/channel/SUBCODE1/3');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363111222333444@newsletter');
        assert.strictEqual(r.source, 'subscribed-list');
    });

    await ok('v4 parseChannelPage galat number ko JID nahi banata', () => {
        assert.strictEqual(voter.parseChannelPage('<p>call 123456789012345678</p>').jid, null);
        assert.strictEqual(voter.parseChannelPage('x 120363123456789012@newsletter y').jid, '120363123456789012@newsletter');
    });

    await ok('v5 mex argo payload se JID scan: fresh link bina panel/config resolve + cache yaad', async () => {
        global.__chJidCache = new Map(); delete global.__ownChannelJids;
        voter._setPageFetcherForTest(async () => null);
        // patch-baileys mex-nonjson Boom shape: message + data.preview
        // mein argo payload, JID plaintext (asal bot log wali shakl)
        const payload = ' z120363407571099651@newsletter1793xyz';
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.newsletterMetadata = async () => {
            sock.calls.meta++;
            const e = new Error('newsletter metadata: server returned non-JSON result: ' + payload);
            e.data = { preview: payload };
            throw e;
        };
        global.activeSockets = new Map([['923001', sock]]);
        const r = await voter.resolveChannelLink(sock, 'https://whatsapp.com/channel/0029Vb8oQtn4Y9IqAIzVem0D/122');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363407571099651@newsletter');
        assert.strictEqual(r.source, 'mex-argo-scan');
        assert.strictEqual(r.serverId, '122');
        // persistent cache mein yaad: cold memory par bhi, mex dobara nahi
        global.__chJidCache = new Map();
        const metaBefore = sock.calls.meta;
        const r2 = await voter.resolveChannelLink(sock, 'https://whatsapp.com/channel/0029Vb8oQtn4Y9IqAIzVem0D/122');
        assert.strictEqual(r2.ok, true);
        assert.strictEqual(r2.channelJid, '120363407571099651@newsletter');
        assert.strictEqual(sock.calls.meta, metaBefore);
    });

    await ok('v5 extractArgoJid galat shape ko JID nahi banata', () => {
        assert.strictEqual(voter.extractArgoJid(new Error('non-JSON: abc123@newsletter')), null);
        assert.strictEqual(voter.extractArgoJid(new Error('120363123@newsletter')), null); // 12 digit nahi
        assert.strictEqual(voter.extractArgoJid(null), null);
        const e = new Error('boom'); e.data = { preview: 'xx120363123456789012@newsletteryy' };
        assert.strictEqual(voter.extractArgoJid(e), '120363123456789012@newsletter');
    });

    console.log(`\n${passed} pass`);
})().catch(e => { console.error(e); process.exit(1); });
