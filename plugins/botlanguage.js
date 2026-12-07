// plugins/botlanguage.js — .botlanguage (per-user language)
//   .botlanguage        -> apni current language dikhao
//   .botlanguage en     -> English
//   .botlanguage ar     -> Arabic
//   .botlanguage ur     -> Urdu (default)
// Har user ki apni setting hoti hai (lib/language.js, DATA_DIR/botlanguage.json).
// Menu, greeting aur aam replies usi language mein aate hain.
const { cmd } = require('../ahmadcore');
const lang = require('../lib/language');

cmd({
    pattern: 'botlanguage',
    alias: ['lang', 'language', 'setlang', 'botlang'],
    desc: 'Bot ki language badlo: English / Arabic / Urdu',
    category: 'settings',
    use: '.botlanguage en | ar | ur',
    react: '🌐',
    filename: __filename
}, async (conn, mek, m, { from, args, reply, senderNumber, sender, senderAlt }) => {
    // Poora ctx object pass karo — keyOf() is se LID<->phone alias seekhta hai
    // aur set/get dono ke liye EK hi stable key banata hai (LID vs phone
    // mismatch ki wajah se setting 'reset' lagti thi).
    const who = { senderNumber, sender, senderAlt };
    const cur = lang.getLang(who);
    const want = String(args[0] || '').trim();
    if (!want) {
        const curName = lang.LANGS[cur].native;
        return reply(lang.t('lang_current', cur, { lang: `${curName} (${cur})` }));
    }
    const norm = lang.normalizeLang(want);
    if (!norm) return reply(lang.t('lang_invalid', cur));
    if (!lang.setLang(who, norm)) {
        // FIX: generic "Setting save nahi hui" ki jagah asal wajah batao
        // (volume FULL = ENOSPC sab se aam wajah hai).
        const err = lang.getLastSaveError ? lang.getLastSaveError() : null;
        if (err && err.code === 'ENOSPC') return reply(lang.t('save_failed_disk_full', cur));
        return reply(lang.t('save_failed', cur, { code: (err && err.code) || 'ERROR' }));
    }
    return reply(lang.t('lang_set', norm, { lang: lang.LANGS[norm].native }));
});

module.exports = {};
