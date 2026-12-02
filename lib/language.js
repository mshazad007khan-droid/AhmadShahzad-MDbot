// lib/language.js — .botlanguage (per-user language)
//   Default: Urdu (jaisa pehle tha — kuch nahi badalta).
//   .botlanguage en  -> is user ko sab kuch English mein
//   .botlanguage ar  -> is user ko sab kuch Arabic mein
//   .botlanguage ur  -> wapas Urdu
// Setting DATA_DIR/botlanguage.json mein save hoti hai (har user ki apni).
// Menu (.cmdlist / .menu <category>), greeting aur aam replies is se
// translate hote hain. Jin commands ki translation abhi nahi hai, unki
// purani description (Urdu/English mix) waisi hi dikhti hai.
const fs = require('fs');
const path = require('path');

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

function loadAll() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function saveAll(all) {
    try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(all, null, 2)); return true; }
    catch (e) { console.error('[LANG] save failed:', e.message); return false; }
}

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

// ---------- command descriptions (top commands, en + ar) ----------
// ur ke liye registry wali description hi use hoti hai.
const DESC = {
    song: { en: 'Download song / audio from YouTube', ar: 'تنزيل الأغاني والصوتيات من يوتيوب' },
    video: { en: 'Download video from YouTube', ar: 'تنزيل الفيديو من يوتيوب' },
    play: { en: 'Play / download a song', ar: 'تشغيل / تنزيل أغنية' },
    tiktok: { en: 'Download TikTok video (no watermark)', ar: 'تنزيل فيديو تيك توك بدون علامة مائية' },
    fb: { en: 'Download Facebook video', ar: 'تنزيل فيديو فيسبوك' },
    igdl: { en: 'Download Instagram video / reel', ar: 'تنزيل فيديو / ريلز إنستغرام' },
    instagram: { en: 'Download Instagram video / reel', ar: 'تنزيل فيديو / ريلز إنستغرام' },
    sticker: { en: 'Make a sticker from photo / video', ar: 'إنشاء ملصق من صورة / فيديو' },
    menu: { en: 'Show all commands', ar: 'عرض كل الأوامر' },
    alive: { en: 'Check if bot is alive', ar: 'التحقق من أن البوت يعمل' },
    owner: { en: 'Show bot owner contact', ar: 'عرض جهة اتصال مالك البوت' },
    ping: { en: 'Check bot speed', ar: 'فحص سرعة البوت' },
    vv: { en: 'Open a view-once photo / video', ar: 'فتح صورة / فيديو للعرض مرة واحدة' },
    tts: { en: 'Text to speech (voice message)', ar: 'تحويل النص إلى كلام (رسالة صوتية)' },
    ai: { en: 'Ask AI anything', ar: 'اسأل الذكاء الاصطناعي أي شيء' },
    mediafire: { en: 'Download a file from MediaFire', ar: 'تنزيل ملف من ميديا فاير' },
    terabox: { en: 'Download video / file from Terabox', ar: 'تنزيل فيديو / ملف من تيرابوكس' },
    moviebox: { en: 'Download a movie (name or link)', ar: 'تنزيل فيلم (بالاسم أو الرابط)' },
    dl: { en: 'Download from any link', ar: 'تنزيل من أي رابط' },
    autodl: { en: 'Auto-download links in this chat on/off', ar: 'تنزيل الروابط تلقائيًا في هذه المحادثة' },
    botlanguage: { en: 'Change bot language (en / ar / ur)', ar: 'تغيير لغة البوت (en / ar / ur)' },
    autoreact: { en: 'Auto emoji reaction on every message', ar: 'تفاعل تلقائي بالرموز على كل رسالة' },
    translate: { en: 'Translate text to another language', ar: 'ترجمة النص إلى لغة أخرى' },
    ytmp3: { en: 'Download YouTube audio (mp3)', ar: 'تنزيل صوت يوتيوب (mp3)' },
    ytmp4: { en: 'Download YouTube video (mp4)', ar: 'تنزيل فيديو يوتيوب (mp4)' },
    drama: { en: 'Download a full drama episode', ar: 'تنزيل حلقة درامية كاملة' },
    movie: { en: 'Download a full movie', ar: 'تنزيل فيلم كامل' },
    movies: { en: 'Search movies', ar: 'البحث عن الأفلام' },
    islamiccartoon: { en: 'Download Islamic cartoon video', ar: 'تنزيل فيديو كرتون إسلامي' },
    naatvideo: { en: 'Download naat video', ar: 'تنزيل فيديو نعت' },
    anime: { en: 'Anime pictures / videos', ar: 'صور / فيديوهات أنمي' },
    kick: { en: 'Remove a member from group (admin)', ar: 'إزالة عضو من المجموعة (للمشرف)' },
    promote: { en: 'Make someone group admin', ar: 'جعل شخص مشرفًا في المجموعة' },
    demote: { en: 'Remove group admin', ar: 'إزالة مشرف المجموعة' },
    tagall: { en: 'Tag all group members', ar: 'الإشارة إلى كل أعضاء المجموعة' },
    hidetag: { en: 'Tag all members silently', ar: 'الإشارة إلى كل الأعضاء بصمت' },
    groupinfo: { en: 'Show group info', ar: 'عرض معلومات المجموعة' },
    setname: { en: 'Change group name (owner)', ar: 'تغيير اسم المجموعة (للمالك)' },
    setdesc: { en: 'Change group description (owner)', ar: 'تغيير وصف المجموعة (للمالك)' },
    gname: { en: 'Change group name (admin)', ar: 'تغيير اسم المجموعة (للمشرف)' },
    gdesc: { en: 'Change group description (admin)', ar: 'تغيير وصف المجموعة (للمشرف)' },
    welcome: { en: 'Welcome message on/off', ar: 'رسالة الترحيب تشغيل / إيقاف' },
    antibot: { en: 'Anti-bot protection on/off', ar: 'حماية ضد البوتات تشغيل / إيقاف' },
    block: { en: 'Block a user', ar: 'حظر مستخدم' },
    unblock: { en: 'Unblock a user', ar: 'إلغاء حظر مستخدم' },
    ban: { en: 'Ban a user from bot', ar: 'حظر مستخدم من البوت' },
    unban: { en: 'Unban a user', ar: 'إلغاء حظر مستخدم' },
    help: { en: 'Show all commands', ar: 'عرض كل الأوامر' },
    cmdlist: { en: 'Full list of all commands', ar: 'القائمة الكاملة لكل الأوامر' },
    profile: { en: 'Show your profile card', ar: 'عرض بطاقة ملفك الشخصي' },
    me: { en: 'Show your info', ar: 'عرض معلوماتك' },
    setprefix: { en: 'Change bot prefix (owner)', ar: 'تغيير بادئة البوت (للمالك)' },
    mode: { en: 'Change bot mode (owner)', ar: 'تغيير وضع البوت (للمالك)' },
    restart: { en: 'Restart the bot (owner)', ar: 'إعادة تشغيل البوت (للمالك)' },
    update: { en: 'Update the bot (owner)', ar: 'تحديث البوت (للمالك)' },
    countdown: { en: 'Countdown timer', ar: 'مؤقت العد التنازلي' },
    coin: { en: 'Flip a coin (heads / tails)', ar: 'رمي عملة (وجه / ظهر)' },
    chforward: { en: 'Forward a channel post to group', ar: 'إعادة توجيه منشور قناة إلى المجموعة' },
    song2: { en: 'Download song (alt)', ar: 'تنزيل أغنية (بديل)' }
};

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

module.exports = { LANGS, normalizeLang, getLang, setLang, t, descFor, keyOf };
