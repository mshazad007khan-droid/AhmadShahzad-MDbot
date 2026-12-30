// Del AddBgMusic v1 mock tests: node tests/del-addbgmusic.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bgm = require('../lib/bgmusic');
const dlCleanup = require('../lib/download-cleanup');

(async () => {
    // RAM cleanup maintain: per-user timer schedule + status
    const id = dlCleanup.scheduleDownloadCleanup('923000000000', () => {}, { delayMs: 60000 });
    assert(id > 0 && dlCleanup.cleanupStatus().pending >= 1 && dlCleanup.cleanupStatus().delayMin === 10, 'ram cleanup timer');
    console.log('ok ram-cleanup');

    // .del handler: asal + command dono delete, koi reply nahi
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'zz-del-addbgmusic.js'), 'utf8');
    assert(src.includes("pattern: 'del'") && src.includes("alias: ['delete']"), 'del pattern');
    assert((src.match(/\{ delete:/g) || []).length === 2, 'dono delete');
    assert(src.includes("pattern: 'addbgmusic'"), 'addbgmusic pattern');
    assert(src.includes("kinds: ['audio', 'video']"), 'audio/video reply');
    const menu = fs.readFileSync(path.join(__dirname, '..', 'plugins3', 'carousel-menu.js'), 'utf8');
    assert(menu.indexOf("'addbgmusic'") < menu.indexOf("'bgmusicvoice'"), 'menu mein bgmusic se pehle');
    console.log('ok del+addbgmusic+menu');

    // custom bgmusic save + mix (ffmpeg ho to)
    const conn = { user: { id: '923000000001:1@s.whatsapp.net' } };
    const { execSync } = require('child_process');
    let hasFfmpeg = true;
    try { execSync('ffmpeg -version', { stdio: 'ignore' }); } catch (_) { hasFfmpeg = false; }
    if (hasFfmpeg) {
        const tone = path.join(require('os').tmpdir(), 'addbgm-tone.mp3');
        execSync(`ffmpeg -y -hide_banner -loglevel error -f lavfi -i sine=frequency=440:duration=3 -b:a 64k ${tone}`);
        const buf = fs.readFileSync(tone);
        const saved = await bgm.saveCustomMusic(conn, buf);
        assert(fs.existsSync(saved) && bgm.status(conn).custom === saved, 'custom save');
        bgm.setAlways(conn, true);
        assert(bgm.isActive(conn), 'always on');
        const mixed = await bgm.mixVoiceWithMusic(buf, { customFile: bgm.status(conn).custom });
        assert(mixed.length > 1000, 'voice mix custom');
        // bgmusic1-5 rehne diye: setTrack custom hata deta hai, files maujood
        bgm.setTrack(conn, 1);
        assert(!bgm.status(conn).custom && bgm.userMusicFiles().length >= 5, 'bgmusic1-5 intact');
        console.log('ok custom-bgmusic-mix');
    } else console.log('skip ffmpeg nahi');
    console.log('ALL PASS Del AddBgMusic v1');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
