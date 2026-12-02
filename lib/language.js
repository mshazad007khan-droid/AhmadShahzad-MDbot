// lib/language.js — .botlanguage (per-user language)
//   Default: Urdu (jaisa pehle tha — kuch nahi badalta).
//   .botlanguage en  -> is user ko sab kuch English mein
//   .botlanguage ar  -> is user ko sab kuch Arabic mein
//   .botlanguage ur  -> wapas Urdu
// Setting DATA_DIR/botlanguage.json mein save hoti hai (har user ki apni).
// Menu (.cmdlist / .menu <category>), greeting aur aam replies is se
// translate hote hain. Har command ki en/ar description lib/lang-descs.js
// mein hai; default Urdu hai aur Urdu ke liye purani description hi dikhti hai.
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'botlanguage.json');

const LANGS = {
    ur: { code: 'ur', name: 'Urdu', native: 'اردو' },
    en: { code: 'en', name: 'English', native: 'English' },
    ar: { code: 'ar', name: 'Arabic', native: 'العربية' }
};

function normalizeLang(v) {
    const s = String(v || '').trim().toLowerCase();
    if (['en', 'eng', 'english', 'angrezi'].includes(s)) return 'en';
    if (['ar', 'arb', 'arabic', 'arbi', 'arab', 'عربي', 'العربية'].includes(s)) return 'ar';
    if (['ur', 'urd', 'urdu', 'اردو'].includes(s)) return 'ur';
    return null;
}

function loadAll() { return settingsStore.loadJson(FILE, {}); }
function saveAll(all) {
    const r = settingsStore.saveJson(FILE, all);
    if (!r.ok) console.error('[LANG] save failed:', r.code || '', r.message);
    return r.ok;
}
// Aakhri save fail hui ho to uski wajah (handler user ko asal reason bata sake)
function getLastSaveError() { return settingsStore.lastError(); }

// sender: number string, JID, ya ctx object (ctx.senderNumber / ctx.sender)
function keyOf(sender) {
    if (!sender) return null;
    if (typeof sender === 'object') sender = sender.senderNumber || sender.sender || sender.from || '';
    return String(sender).split('@')[0].split(':')[0].replace(/\D/g, '') || null;
}
function getLang(sender) {
    const k = keyOf(sender);
    if (!k) return 'ur';
    const v = loadAll()[k];
    return LANGS[v] ? v : 'ur';
}
function setLang(sender, code) {
    const k = keyOf(sender);
    const norm = normalizeLang(code);
    if (!k || !norm) return false;
    const all = loadAll();
    all[k] = norm;
    return saveAll(all);
}

// ---------- UI strings ----------
// ur = pehle jaisa; en/ar = translation
const STR = {
    lang_current: {
        ur: '🌐 *Bot Language:* {lang}\n\nBadalne ke liye:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu',
        en: '🌐 *Bot Language:* {lang}\n\nTo change it:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu',
        ar: '🌐 *لغة البوت:* {lang}\n\nلتغييرها:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu'
    },
    lang_set: {
        ur: '✅ *Bot language {lang} set ho gayi!*\nAb menu aur bot ki descriptions aapko {lang} mein milengi.',
        en: '✅ *Bot language set to {lang}!*\nNow the menu and bot descriptions will come to you in {lang}.',
        ar: '✅ *تم تعيين لغة البوت إلى {lang}!*\nالآن ستصلك القائمة وأوصاف البوت باللغة {lang}.'
    },
    lang_invalid: {
        ur: '❌ Sahi language likho:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu',
        en: '❌ Write a correct language:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu',
        ar: '❌ اكتب لغة صحيحة:\n.botlanguage en — English\n.botlanguage ar — Arabic\n.botlanguage ur — Urdu'
    },
    save_failed_disk_full: {
        ur: '❌ Setting save nahi hui — Railway volume FULL hai (jagah nahi bachi).\nVolume check karo (service > volume). Session delete mat karna, warna dobara pair karna padega.',
        en: '❌ Setting could not be saved — the Railway volume is FULL (no space left).\nCheck the volume (service > volume). Do not delete the session, or you will have to pair again.',
        ar: '❌ تعذّر حفظ الإعداد — وحدة تخزين Railway ممتلئة (لا توجد مساحة).\nتحقق من وحدة التخزين. لا تحذف الجلسة وإلا ستحتاج إلى الاقتران مرة أخرى.'
    },
    save_failed: {
        ur: '❌ Setting save nahi hui ({code}). Dobara try karo.',
        en: '❌ Setting could not be saved ({code}). Please try again.',
        ar: '❌ تعذّر حفظ الإعداد ({code}). حاول مرة أخرى.'
    },
    dl_too_big_movie: {
        ur: '❌ Film bohat bari hai (1.5 GB se zyada), WhatsApp par nahi bhej sakte.',
        en: '❌ The movie is too big (over 1.5 GB) to send on WhatsApp.',
        ar: '❌ الفيلم كبير جدًا (أكثر من 1.5 غيغابايت) ولا يمكن إرساله على واتساب.'
    },
    menu_owner: { ur: 'owner', en: 'owner', ar: 'المالك' },
    menu_prefix: { ur: 'prefix', en: 'prefix', ar: 'البادئة' },
    menu_commands: { ur: 'commands', en: 'commands', ar: 'الأوامر' },
    menu_categories: { ur: 'categories', en: 'categories', ar: 'الفئات' },
    menu_swipe: { ur: 'swipe cards', en: 'swipe cards', ar: 'بطاقات التمرير' },
    menu_tap_cat: { ur: 'Kisi bhi category par tap karo 👇', en: 'Tap any category 👇', ar: 'اضغط على أي فئة 👇' },
    menu_all_cmds: { ur: 'all commands', en: 'all commands', ar: 'كل الأوامر' },
    menu_lang_hint: {
        ur: '🌐 Language badalne ke liye: .botlanguage en | ar | ur',
        en: '🌐 To change language: .botlanguage en | ar | ur',
        ar: '🌐 لتغيير اللغة: .botlanguage en | ar | ur'
    },
    menu_tip: {
        ur: 'Tip: {p}menu <category> se us category ki commands dekho',
        en: 'Tip: use {p}menu <category> to see that category’s commands',
        ar: 'تلميح: استخدم {p}menu <category> لرؤية أوامر تلك الفئة'
    },
    menu_back_hint: {
        ur: 'Wapas categories dekhne ke liye: {p}menu',
        en: 'To see all categories again: {p}menu',
        ar: 'لرؤية كل الفئات مجددًا: {p}menu'
    },
    greet_connected: {
        ur: '— CONNECTED',
        en: '— CONNECTED',
        ar: '— متصل'
    },
    greet_type_menu: {
        ur: 'Type *{p}menu* see all commands 💫',
        en: 'Type *{p}menu* to see all commands 💫',
        ar: 'اكتب *{p}menu* لرؤية كل الأوامر 💫'
    },
    dl_downloading: {
        ur: '⬇️ Download ho raha hai, thora waqt lagega…',
        en: '⬇️ Downloading, please wait…',
        ar: '⬇️ جارٍ التنزيل، يرجى الانتظار…'
    },
    dl_failed: {
        ur: '❌ Download nahi ho saka.\nLink public hona chahiye. Thori der baad dobara try karo.',
        en: '❌ Download failed.\nThe link must be public. Please try again later.',
        ar: '❌ فشل التنزيل.\nيجب أن يكون الرابط عامًا. حاول مرة أخرى لاحقًا.'
    },
    dl_too_big: {
        ur: '❌ File bohat bari hai, WhatsApp par nahi bheji ja sakti (100 MB se zyada).',
        en: '❌ File is too big to send on WhatsApp (over 100 MB).',
        ar: '❌ الملف كبير جدًا ولا يمكن إرساله على واتساب (أكثر من 100 ميغابايت).'
    },
    owner_only: {
        ur: '*YEH COMMAND SIRF BOT OWNER KE LIYE HAI 😎*',
        en: '*THIS COMMAND IS ONLY FOR THE BOT OWNER 😎*',
        ar: '*هذا الأمر لمالك البوت فقط 😎*'
    }
};
function t(key, lang, vars) {
    const l = LANGS[lang] ? lang : 'ur';
    let s = (STR[key] && (STR[key][l] || STR[key].ur)) || key;
    if (vars) for (const k of Object.keys(vars)) s = s.split(`{${k}}`).join(String(vars[k]));
    return s;
}

// ---------- command descriptions (all commands, en + ar) ----------
// Poori table lib/lang-descs.js mein hai (907 patterns, live registry se bani).
// ur ke liye registry wali description hi use hoti hai.
const DESC = require('./lang-descs');

let _registry = null;
function registryDesc(pattern) {
    try {
        if (!_registry) _registry = require('../ahmadcore').commands || [];
        const c = _registry.find(x => x.pattern === pattern);
        return c && c.desc ? String(c.desc) : '';
    } catch (_) { return ''; }
}
// Kisi command ki description user ki language mein (na mile to purani wali)
function descFor(pattern, lang) {
    const l = LANGS[lang] ? lang : 'ur';
    if (l !== 'ur' && DESC[pattern] && DESC[pattern][l]) return DESC[pattern][l];
    return registryDesc(pattern);
}

module.exports = { LANGS, normalizeLang, getLang, setLang, getLastSaveError, t, descFor, keyOf };
