'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const badges = require('../lib/panel-badges');
const { postToTargets } = require('../lib/channel-group-broadcast');

(async () => {
    // CH sync: strict mode pass hota hai, channels list + GR total
    let strictSeen = null;
    const b = await badges.compute({}, {
        adminChannels: async (sock, opts) => { strictSeen = opts; return new Map([['1@newsletter', 'A']]); },
        discoverGroups: async () => ({ groups: [{ admin: true }, { admin: false }] })
    });
    assert.deepStrictEqual(strictSeen, { strict: true });
    assert.strictEqual(b.chCount, 1);
    assert.strictEqual(b.channels[0].name, 'A');
    assert.strictEqual(b.grCount, 1); assert.strictEqual(b.grTotal, 2);

    // Fail par purani sahi value bachi rehti hai, 0 cache nahi hota
    badges._cache.set('923111', { ch: true, chCount: 3, channels: [], gr: true, grCount: 2, grTotal: 5, at: Date.now() - 999999 });
    const kept = await badges.refresh('923111', {}, {
        adminChannels: async () => { throw new Error('mex fail'); },
        discoverGroups: async () => ({ groups: [] })
    });
    assert.strictEqual(kept.chCount, 3);
    assert.ok(kept.retryAt > Date.now());

    // Tool post mode: group par normal post, channel post
    const sent = [];
    const sock = {
        user: { id: '923000000000@s.whatsapp.net' },
        sendMessage: async (jid) => { sent.push(jid); },
        groupFetchAllParticipating: async () => ({ '111@g.us': { subject: 'G1', participants: [{ id: '923000000000@s.whatsapp.net', admin: 'admin' }] } })
    };
    const deps = { gapMs: 0, adminChannels: async () => new Map([['222@newsletter', 'Chan']]), sendChannel: async (jid) => { sent.push(jid); } };
    let st = await postToTargets(sock, { text: 'link', mode: 'post', targets: { channel: true, group: true } }, deps);
    assert.strictEqual(st.channels.ok, 1); assert.strictEqual(st.groups.ok, 1);
    assert.ok(sent.includes('111@g.us') && sent.includes('222@newsletter'));

    // Targets toggle: sirf group status, channel nahi
    sent.length = 0;
    let gsCalls = 0;
    st = await postToTargets(sock, { text: 'link', mode: 'status', targets: { channel: false, group: true } },
        { ...deps, sendGroup: async () => { gsCalls++; } });
    assert.strictEqual(gsCalls, 1); assert.strictEqual(st.channels.ok, 0);

    // Wiring: Tool page, route, marker, command band
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const panel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
    assert.ok(main.includes("panelTool: 'Panel Tool v1'"));
    assert.ok(main.includes('/api/panel/tool'));
    assert.ok(main.includes('startSync'));
    assert.ok(!main.includes('global.__statusBroadcast') && !main.includes('global.__channelGroupBroadcast'));
    assert.ok(panel.includes('🧰 Tool') && panel.includes('Bot Status') && panel.includes('Bot Post'));
    assert.ok(panel.includes('tsUser') && panel.includes('tsGroup') && panel.includes('tsChannel'));
    assert.ok(panel.includes('tpChannel') && panel.includes('tpGroup'));
    assert.ok(!panel.includes('ntStatus') && !panel.includes('ntChGr'));
    for (const p of ['botstatus', 'botchgr']) {
        const plug = fs.readFileSync(path.join(__dirname, '..', 'plugins', p + '.js'), 'utf8');
        assert.ok(!plug.includes('pattern:'), p + ' command nahi honi chahiye');
    }
    const brand = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'brand-pack.js'), 'utf8');
    assert.ok(!brand.includes("'botstatus'"));

    console.log('panel-tool.test.js ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
