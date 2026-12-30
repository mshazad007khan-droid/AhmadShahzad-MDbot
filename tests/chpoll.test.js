// tests/chpoll.test.js — .chvote (purana .chpoll) channel poll vote (fake sockets, no network)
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
        assert.strictEqual(sock.calls.fetch[0][1], 5); // v9: chforward-proven count=5 pehle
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

    await ok('v9 fetch: count=5 pehle, ek session reject to doosra parallel session poll de deta hai', async () => {
        const bad = fakeSock('923001@s.whatsapp.net', []);
        bad.newsletterFetchMessages = async (jid, count, since, after) => {
            bad.calls.fetch.push([jid, count, since, after]);
            throw new Error('bad-request');
        };
        const good = fakeSock('923002@s.whatsapp.net', [pollNode(1673, ['Yes', 'No'])]);
        global.activeSockets = new Map([['923001', bad], ['923002', good]]);
        const info = await voter.fetchPollOptions(bad, '120363111@newsletter', '1673');
        assert.deepStrictEqual(info.options, ['Yes', 'No']);
        assert.strictEqual(bad.calls.fetch[0][1], 5); // pehla attempt count=5
        assert.strictEqual(good.calls.fetch[0][1], 5);
    });

    await ok('purani poll batch se bahar: window anchor after=serverId-2 count=5 se mili', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.newsletterFetchMessages = async (jid, count, since, after) => {
            sock.calls.fetch.push([jid, count, since, after]);
            return fetchResult(after === 98 ? [pollNode(100, ['X', 'Y'])] : [pollNode(500, ['A', 'B'])]);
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
        sock.query = async (node) => {
            const qid = node && node.content && node.content[0] && node.content[0].attrs && node.content[0].attrs.query_id;
            if (qid === '6620195908089573') return { tag: 'iq', attrs: {}, content: [{ tag: 'result', attrs: {}, content: Buffer.from('argo-bina-jid') }] };
            return { tag: 'iq', attrs: {}, content: [{ tag: 'result', attrs: { format: 'json' },
                content: Buffer.from(JSON.stringify({ data: { xwa2_newsletter_subscribed: [
                    { id: '120363111222333444@newsletter', thread_metadata: { invite: 'SUBCODE1', name: { text: 'Sub Chan' } } }
                ] } })) }] };
        };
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

    await ok('v6 .chvote primary, .chpoll alias; .chvoteme primary, .chpollme alias (dono copies)', () => {
        require('../plugins/chpoll');
        require('../plugins2/chpoll');
        const { findCommand } = require('../ahmadcore');
        assert.strictEqual(findCommand('chvote').pattern, 'chvote');
        assert.strictEqual(findCommand('chpoll'), findCommand('chvote'));
        assert.strictEqual(findCommand('chvoteme').pattern, 'chvoteme');
        assert.strictEqual(findCommand('chpollme'), findCommand('chvoteme'));
        assert.ok(findCommand('chvote').alias.includes('chpoll'));
        assert.ok(findCommand('chvoteme').alias.includes('chpollme'));
    });

    await ok('v6 option number 1-5 + letter A-E (chhota/bara), range se bahar galat', () => {
        const opts = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Echo'];
        for (let i = 1; i <= 5; i++) assert.strictEqual(voter.pickOption(String(i), opts), opts[i - 1]);
        'ABCDE'.split('').forEach((L, i) => {
            assert.strictEqual(voter.pickOption(L, opts), opts[i]);
            assert.strictEqual(voter.pickOption(L.toLowerCase(), opts), opts[i]);
        });
        assert.strictEqual(voter.pickOption(' 2 ', opts), 'Beta');
        assert.strictEqual(voter.pickOption('6', opts), null);
        assert.strictEqual(voter.pickOption('0', opts), null);
        assert.strictEqual(voter.pickOption('F', opts), null);
        // valid index 5 se aage bhi chale agar poll mein utne options hon
        const six = [...opts, 'Foxtrot'];
        assert.strictEqual(voter.pickOption('6', six), 'Foxtrot');
        assert.strictEqual(voter.pickOption('f', six), 'Foxtrot');
        // number/letter token naam ke andar dhoondh kar match NAHI hota
        assert.strictEqual(voter.pickOption('9', ['9 lives', 'No']), null);
        assert.strictEqual(voter.pickOption('z', ['Zebra', 'No']), null);
    });

    await ok('v6 option poora naam / partial unambiguous; ambiguous par error, andaza nahi', () => {
        const opts = ['Yes please', 'Yes sure', 'No way', 'Maybe later'];
        assert.strictEqual(voter.pickOption('yes PLEASE', opts), 'Yes please');
        assert.strictEqual(voter.pickOption('  No   Way ', opts), 'No way');
        assert.strictEqual(voter.pickOption('maybe', opts), 'Maybe later'); // startsWith unique
        assert.strictEqual(voter.pickOption('later', opts), 'Maybe later'); // contains unique
        assert.strictEqual(voter.pickOption('way no', opts), 'No way'); // words unique
        const amb = voter.parseOption('yes', opts);
        assert.strictEqual(amb.ok, false);
        assert.strictEqual(amb.reason, 'ambiguous');
        assert.deepStrictEqual(amb.matches, ['Yes please', 'Yes sure']);
        assert.strictEqual(voter.pickOption('yes', opts), null);
        const bad = voter.parseOption('banana', opts);
        assert.strictEqual(bad.ok, false);
        assert.strictEqual(bad.reason, 'invalid');
        assert.strictEqual(voter.pickOption('', opts), null);
    });

    await ok('v8 options fetch na hon to blind vote NAHI (naam bhi nahi, 400x20 wala masla)', () => {
        assert.strictEqual(voter.pickOption('yes', null), null);
        assert.strictEqual(voter.pickOption('Yes', []), null);
        assert.strictEqual(voter.pickOption('1', null), null);
        assert.strictEqual(voter.parseOption('yes', null).reason, 'options-unknown');
    });

    await ok('v8 link /122 poll #121: nearest fallback, exact option case, vote #121 par', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', [pollNode(121, ['Yes', 'No'], { Yes: 3 }), pollNode(130, ['Old', 'New'])]);
        global.activeSockets = new Map();
        const info = await voter.fetchPollOptions(sock, '120363407571099651@newsletter', '122');
        assert.strictEqual(info.serverId, 121);
        assert.strictEqual(info.fallback, true);
        assert.strictEqual(info.requestedServerId, 122);
        // teeno tareeqe ek hi poll/options se: 1, A, naam (case alag)
        assert.strictEqual(voter.pickOption('1', info.options), 'Yes');
        assert.strictEqual(voter.pickOption('A', info.options), 'Yes');
        assert.strictEqual(voter.pickOption('yes', info.options), 'Yes');
        const stanza = voter.buildVoteStanza(sock, '120363407571099651@newsletter', info.serverId, 'Yes');
        assert.strictEqual(stanza.attrs.server_id, '121');
        assert.ok(stanza.content[1].content[0].content.equals(crypto.createHash('sha256').update('Yes').digest()));
        // door ki poll (hadd 10 se bahar) par andaza nahi
        const far = fakeSock('923001@s.whatsapp.net', [pollNode(100, ['Yes', 'No'])]);
        far.newsletterFetchMessages = async () => fetchResult([pollNode(100, ['Yes', 'No'])]);
        assert.strictEqual(await voter.fetchPollOptions(far, '120363407571099651@newsletter', '122'), null);
    });


    await ok('v7 raw mex poora payload scan: JID 200 char se aage bhi milta hai', async () => {
        // argo payload jisme naam/description pehle, JID 200-char preview se aage
        const payload = Buffer.concat([
            Buffer.from('Bz' + 'x'.repeat(400) + 'Channel Name Description '),
            Buffer.from('120363407571099651@newsletter'),
            Buffer.from('1793tail')
        ]);
        assert.strictEqual(voter.scanNodeForJid({ tag: 'iq', content: [{ tag: 'result', content: payload }] }),
            '120363407571099651@newsletter');
        assert.strictEqual(voter.scanNodeForJid({ tag: 'iq', content: [{ tag: 'result', content: Buffer.from('koi jid nahi') }] }), null);
        const sock = fakeSock('923001@s.whatsapp.net', []);
        let seenQid = null, seenVars = null;
        sock.query = async (node) => {
            seenQid = node.content[0].attrs.query_id;
            seenVars = JSON.parse(node.content[0].content.toString());
            return { tag: 'iq', attrs: {}, content: [{ tag: 'result', attrs: { format: 'argo' }, content: payload }] };
        };
        const jid = await voter.rawMexResolve(sock, '0029Vb8oQtn4Y9IqAIzVem0D');
        assert.strictEqual(jid, '120363407571099651@newsletter');
        assert.strictEqual(seenQid, '6620195908089573');
        assert.deepStrictEqual(seenVars.variables.input, { key: '0029Vb8oQtn4Y9IqAIzVem0D', type: 'INVITE' });
    });

    await ok('v7 resolve hang nahi: mex kabhi jawab na de to budget par timeout jawab', async () => {
        global.__chJidCache = new Map(); delete global.__ownChannelJids;
        voter._setPageFetcherForTest(async () => null);
        voter._setBudgetsForTest({ RESOLVE_BUDGET_MS: 1500, MEX_BUDGET_MS: 600, SUBSCRIBED_BUDGET_MS: 600, PAGE_BUDGET_MS: 300 });
        const hang = fakeSock('923001@s.whatsapp.net', []);
        hang.query = () => new Promise(() => {}); // kabhi resolve nahi
        hang.newsletterMetadata = () => new Promise(() => {});
        global.activeSockets = new Map([['923001', hang]]);
        const t0 = Date.now();
        const r = await voter.resolveChannelLink(hang, 'https://whatsapp.com/channel/HANGCODE1/122');
        const took = Date.now() - t0;
        assert.strictEqual(r.ok, false);
        assert.ok(took < 4000, 'resolve budget se zyada ruka: ' + took + 'ms');
        voter._setBudgetsForTest({ RESOLVE_BUDGET_MS: 15000, MEX_BUDGET_MS: 6000, SUBSCRIBED_BUDGET_MS: 4000, PAGE_BUDGET_MS: 3000 });
    });

    await ok('v7 mex parallel: slow session fast ko nahi rokta', async () => {
        global.__chJidCache = new Map(); delete global.__ownChannelJids;
        const slow = fakeSock('923001@s.whatsapp.net', []);
        slow.query = () => new Promise(res => setTimeout(() => res({ tag: 'iq', content: [] }), 3000));
        slow.newsletterMetadata = () => new Promise(res => setTimeout(() => res({ id: '120363000000000001@newsletter' }), 3000));
        const fast = fakeSock('923002@s.whatsapp.net', []);
        fast.query = async () => ({ tag: 'iq', content: [{ tag: 'result', content: Buffer.from('zz120363407571099651@newsletter') }] });
        global.activeSockets = new Map([['923001', slow], ['923002', fast]]);
        const t0 = Date.now();
        const r = await voter.resolveChannelLink(slow, 'https://whatsapp.com/channel/PARCODE1/122');
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.channelJid, '120363407571099651@newsletter');
        assert.strictEqual(r.source, 'mex-raw-scan');
        assert.ok(Date.now() - t0 < 2000, 'parallel resolve slow raha');
    });

    await ok('v7 poll fetch hang nahi: fetch kabhi jawab na de to budget par null', async () => {
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 1200, FETCH_ONE_MS: 500 });
        const hang = fakeSock('923001@s.whatsapp.net', []);
        hang.newsletterFetchMessages = () => new Promise(() => {});
        global.activeSockets = new Map();
        const t0 = Date.now();
        const info = await voter.fetchPollOptions(hang, '120363407571099651@newsletter', '122');
        assert.strictEqual(info, null);
        assert.ok(Date.now() - t0 < 3500, 'fetch budget se zyada ruka');
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 12000, FETCH_ONE_MS: 7000 });
    });


    await ok('v9 timeout-then-success: hang session exact poll wale fast session ko nahi rokta', async () => {
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 4000, FETCH_ONE_MS: 2500 });
        const hang = fakeSock('923001@s.whatsapp.net', []);
        hang.newsletterFetchMessages = () => new Promise(() => {});
        const good = fakeSock('923002@s.whatsapp.net', [pollNode(121, ['Yes', 'No'], { Yes: 3 })]);
        global.activeSockets = new Map([['923001', hang], ['923002', good]]);
        const t0 = Date.now();
        // link /122, poll #121: fallback hai, phase baqi attempts ka
        // intezaar karega magar hang per-attempt timeout (2.5s) par rukega
        const info = await voter.fetchPollOptions(hang, '120363407571099651@newsletter', '122');
        assert.strictEqual(info.serverId, 121);
        assert.strictEqual(info.fallback, true);
        assert.ok(Date.now() - t0 < 4000, 'hang session ne fetch budget kha liya');
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 12000, FETCH_ONE_MS: 7000 });
    });

    await ok('v9 exact poll hang ke bawajood foran: phase exact par khatam', async () => {
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 6000, FETCH_ONE_MS: 4000 });
        const hang = fakeSock('923001@s.whatsapp.net', []);
        hang.newsletterFetchMessages = () => new Promise(() => {});
        const good = fakeSock('923002@s.whatsapp.net', [pollNode(122, ['Yes', 'No'])]);
        global.activeSockets = new Map([['923001', hang], ['923002', good]]);
        const t0 = Date.now();
        const info = await voter.fetchPollOptions(hang, '120363407571099651@newsletter', '122');
        assert.strictEqual(info.serverId, 122);
        assert.ok(Date.now() - t0 < 2000, 'exact hit par phase foran khatam nahi hua');
        voter._setBudgetsForTest({ FETCH_BUDGET_MS: 12000, FETCH_ONE_MS: 7000 });
    });

    await ok('v9 proto variants: pollCreationMessage plain + V2, Uint8Array plaintext, hex tally', () => {
        const mk = (field, sid) => {
            const msg = proto.Message.create({ [field]: { name: 'Q?', options: [{ optionName: 'Yes' }, { optionName: 'No' }], selectableOptionsCount: 1 } });
            return { tag: 'message', attrs: { server_id: String(sid) }, content: [
                { tag: 'plaintext', attrs: {}, content: new Uint8Array(proto.Message.encode(msg).finish()) },
                { tag: 'votes', attrs: {}, content: [
                    { tag: 'vote', attrs: { count: '7' }, content: crypto.createHash('sha256').update('Yes').digest('hex') }
                ] }
            ] };
        };
        const { posts, stats } = voter.parseNewsletterPollsWithStats(
            fetchResult([mk('pollCreationMessage', 121), mk('pollCreationMessageV2', 122)]));
        assert.strictEqual(posts.length, 2);
        assert.deepStrictEqual(posts[0].poll.options, ['Yes', 'No']);
        assert.deepStrictEqual(posts[1].poll.options, ['Yes', 'No']);
        assert.strictEqual(posts[0].tally[crypto.createHash('sha256').update('Yes').digest('hex')], 7);
        assert.strictEqual(stats.plaintexts, 2);
        assert.strictEqual(stats.decodeFails, 0);
        // wrapper node ke andar plaintext bhi mile
        const wrapped = { tag: 'message', attrs: { server_id: '130' }, content: [
            { tag: 'wrapper', attrs: {}, content: [mk('pollCreationMessageV3', 130).content[0]] }
        ] };
        assert.deepStrictEqual(voter.parseNewsletterPolls(fetchResult([wrapped]))[0].poll.options, ['Yes', 'No']);
    });

    await ok('v9 stage=fetch log shape: har attempt count/posts/polls/shape/error ke saath', async () => {
        const lines = [];
        const origLog = console.log;
        console.log = (...a) => lines.push(a.join(' '));
        try {
            const empty = fakeSock('923001@s.whatsapp.net', []);
            global.activeSockets = new Map([['923001', empty]]);
            const info = await voter.fetchPollOptions(empty, '120363111@newsletter', '122');
            assert.strictEqual(info, null);
        } finally { console.log = origLog; }
        const fetchLines = lines.filter(l => l.includes('stage=fetch method=newsletterFetchMessages'));
        assert.ok(fetchLines.length >= 3, 'har phase ka attempt log hona chahiye: ' + fetchLines.length);
        for (const l of fetchLines)
            assert.match(l, /\[CHPOLL\] stage=fetch method=newsletterFetchMessages session=923001 count=\d+ after=\S+ posts=\d+ polls=\d+ shape=\S+ plaintexts=\d+ decodeFails=\d+ ms=\d+ error=\S+/);
        assert.ok(fetchLines.some(l => l.includes('count=5') && l.includes('posts=0') && l.includes('shape=iq>message_updates(0)')),
            'khali jawab shape se pehchana jaye');
        assert.ok(lines.some(l => l.includes('poll NAHI mili') && l.includes('attempts=')));
    });

    await ok('v9 khali fetch par follow-retry: follow ke baad poll, followed flag', async () => {
        let followed = false, followCalls = 0;
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.newsletterFetchMessages = async (jid, count, since, after) => {
            sock.calls.fetch.push([jid, count, since, after]);
            return fetchResult(followed ? [pollNode(121, ['Yes', 'No'], { Yes: 3 })] : []);
        };
        sock.newsletterFollow = async () => { followCalls++; followed = true; return {}; };
        global.activeSockets = new Map([['923001', sock]]);
        const info = await voter.fetchPollOptions(sock, '120363407571099651@newsletter', '122');
        assert.strictEqual(followCalls, 1);
        assert.strictEqual(info.serverId, 121);
        assert.strictEqual(info.followed, true);
        assert.strictEqual(voter.pickOption('1', info.options), 'Yes');
        assert.strictEqual(voter.pickOption('yes', info.options), 'Yes');
    });

    await ok('v9 posts aayein magar poll na ho to follow NAHI (saboot nahi)', async () => {
        let followCalls = 0;
        const plain = { tag: 'message', attrs: { server_id: '122' }, content: [
            { tag: 'plaintext', attrs: {}, content: Buffer.from(proto.Message.encode(
                proto.Message.create({ conversation: 'hello' })).finish()) }
        ] };
        const sock = fakeSock('923001@s.whatsapp.net', [plain]);
        sock.newsletterFollow = async () => { followCalls++; return {}; };
        global.activeSockets = new Map([['923001', sock]]);
        const info = await voter.fetchPollOptions(sock, '120363111@newsletter', '122');
        assert.strictEqual(info, null);
        assert.strictEqual(followCalls, 0);
    });

    await ok('v9 window: latest batch nayi posts, poll sid-1 window2 se mili', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', []);
        sock.newsletterFetchMessages = async (jid, count, since, after) => {
            sock.calls.fetch.push([jid, count, since, after]);
            if (after === 120) return fetchResult([pollNode(121, ['Yes', 'No']), plainPost(122)]);
            return fetchResult([plainPost(130), plainPost(131), plainPost(132), plainPost(133), plainPost(134)]);
        };
        function plainPost(sid) {
            return { tag: 'message', attrs: { server_id: String(sid) }, content: [
                { tag: 'plaintext', attrs: {}, content: Buffer.from(proto.Message.encode(
                    proto.Message.create({ conversation: 'post ' + sid })).finish()) }
            ] };
        }
        global.activeSockets = new Map([['923001', sock]]);
        const info = await voter.fetchPollOptions(sock, '120363407571099651@newsletter', '122');
        assert.strictEqual(info.serverId, 121);
        assert.strictEqual(info.fallback, true);
        assert.ok(sock.calls.fetch.some(c => c[1] === 5 && c[3] === 120), 'window2 anchor after=120 count=5 chala ho');
    });

    // ── Chvote v10: forwarded/replied poll + link-fail hint ──
    const quotedPollMek = (fnInfo, pollField = 'pollCreationMessageV3') => ({
        key: { remoteJid: '923001@s.whatsapp.net', id: 'CMD1' },
        message: {
            extendedTextMessage: {
                text: '.chvote 1',
                contextInfo: {
                    stanzaId: 'FWD1',
                    participant: '923001@s.whatsapp.net',
                    quotedMessage: {
                        [pollField]: {
                            name: 'Best?',
                            options: [{ optionName: 'Yes' }, { optionName: 'No' }],
                            selectableOptionsCount: 1,
                            ...(fnInfo ? { contextInfo: { forwardingScore: 1, isForwarded: true, forwardedNewsletterMessageInfo: fnInfo } } : {})
                        }
                    }
                }
            }
        }
    });

    await ok('v10 forwarded poll reply: options + newsletterJid/serverMessageId (Long) pehchan', () => {
        const q = voter.extractQuotedPoll(quotedPollMek({
            newsletterJid: '120363407571099651@newsletter',
            newsletterName: 'Test Channel',
            serverMessageId: { low: 1673, high: 0 }
        }), null);
        assert.deepStrictEqual(q.options, ['Yes', 'No']);
        assert.strictEqual(q.channelJid, '120363407571099651@newsletter');
        assert.strictEqual(q.serverId, 1673);
        // option 1-5/A-E/naam teeno forwarded options par
        assert.strictEqual(voter.parseOption('1', q.options).option, 'Yes');
        assert.strictEqual(voter.parseOption('B', q.options).option, 'No');
        assert.strictEqual(voter.parseOption('yes', q.options).option, 'Yes');
    });

    await ok('v10 forwarded poll variants: plain pollCreationMessage, numeric id, bahar wala contextInfo, m.quoted fallback', () => {
        const q1 = voter.extractQuotedPoll(quotedPollMek(
            { newsletterJid: '120363111222333444@newsletter', serverMessageId: 55 }, 'pollCreationMessage'), null);
        assert.strictEqual(q1.serverId, 55);
        assert.strictEqual(q1.channelJid, '120363111222333444@newsletter');
        // pehchan bahar wale reply contextInfo mein ho tab bhi
        const mek = quotedPollMek(null);
        mek.message.extendedTextMessage.contextInfo.forwardedNewsletterMessageInfo =
            { newsletterJid: '120363111222333444@newsletter', serverMessageId: '77' };
        assert.strictEqual(voter.extractQuotedPoll(mek, null).serverId, 77);
        // mek na mile to m.quoted.message se
        const m = { quoted: { message: quotedPollMek({
            newsletterJid: '120363111222333444@newsletter', serverMessageId: 88
        }).message.extendedTextMessage.contextInfo.quotedMessage } };
        assert.strictEqual(voter.extractQuotedPoll(null, m).serverId, 88);
    });

    await ok('v10 poll ho magar channel pehchan na ho: vote nahi, pehchan null; quoted poll hi na ho to null', () => {
        const q = voter.extractQuotedPoll(quotedPollMek(null), null);
        assert.deepStrictEqual(q.options, ['Yes', 'No']);
        assert.strictEqual(q.channelJid, null);
        assert.strictEqual(q.serverId, null);
        assert.strictEqual(voter.extractQuotedPoll({ message: { conversation: '.chvote 1' } }, null), null);
        assert.strictEqual(voter.extractQuotedPoll({
            message: { extendedTextMessage: { text: '.chvote 1', contextInfo: {
                stanzaId: 'X', quotedMessage: { conversation: 'hello' } } } }
        }, null), null);
    });

    await ok('v10 link fail message: short Urdu forward + reply .chvote, marker ke saath', () => {
        assert.match(voter.FORWARD_HINT, /forward/i);
        assert.match(voter.FORWARD_HINT, /reply karke likho: \*\.chvote 1\*/);
        assert.match(voter.FORWARD_HINT, /Chvote v10/);
        assert.ok(voter.FORWARD_HINT.length < 200, 'hint short rahe');
    });

    await ok('v10 asal tally: pehle wali tally na ho tab bhi baad wali fetch/report', async () => {
        const sock = fakeSock('923001@s.whatsapp.net', [pollNode(1673, ['Yes', 'No'], { Yes: 8 })]);
        global.activeSockets = new Map([['923001', sock]]);
        const r = await voter.voteAllSessions('120363111@newsletter', 1673, 'Yes', { tallyBefore: null });
        assert.strictEqual(r.success, 1);
        assert.strictEqual(r.tallyBefore, null);
        assert.strictEqual(r.tallyAfter, 8);
        assert.strictEqual(sock.calls.query[0].attrs.server_id, '1673');
        assert.strictEqual(sock.calls.query[0].attrs.to, '120363111@newsletter');
    });

    await ok('v10 duplicate chvote registration: plugins + plugins2 copies ek jaisi, registry mein baad wali jeet-ti hai', () => {
        const fs = require('fs'), path = require('path');
        const a = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'chpoll.js'), 'utf8');
        const b = fs.readFileSync(path.join(__dirname, '..', 'plugins2', 'chpoll.js'), 'utf8');
        const norm = (s) => s.replace(/require\('\.\.\/(arslan|ahmadcore)'\)/, "require('../REGISTRY')");
        assert.strictEqual(norm(a), norm(b), 'dono chpoll copies sync rakho warna plugins2 purani jeetegi');
        for (const s of [a, b]) {
            assert.match(s, /Chvote v10/);
            assert.match(s, /extractQuotedPoll\(mek, m\)/);
            assert.match(s, /FORWARD_HINT/);
        }
        const core = require('../ahmadcore');
        core.cmd({ pattern: 'chvote-dup-test' }, async () => 'pehli');
        core.cmd({ pattern: 'chvote-dup-test' }, async () => 'doosri');
        assert.strictEqual(core.commands.filter(c => c.pattern === 'chvote-dup-test').length, 1);
    });

    console.log(`\n${passed} pass`);
})().catch(e => { console.error(e); process.exit(1); });
