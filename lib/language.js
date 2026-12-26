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
// sender: number string, JID, ya ctx object (ctx.senderNumber / ctx.sender / ctx.senderAlt)
//   Hamesha EK hi stable key: phone (mile to), warna alias-resolved LID.
//   (LID FIX neeche — .botlanguage 'reset' ki root cause.)

// ---------- LID <-> phone canonicalization ----------
// ROOT CAUSE (.botlanguage 'reset' — live bug):
//   LID wale users ka sender JID '115591310495843@lid' hota hai, phone number
//   sirf alt fields (participantPn / remoteJidAlt / senderPn) mein hota hai.
//   Purana keyOf() sirf pehla mila identifier leta tha — ek message mein LID
//   digits, doosre mein phone digits — dono alag keys. Setting ek key par save
//   hoti, agla command doosri key par lookup karta -> miss -> default Urdu.
//   Isi duality ne pehle owner check bhi toda tha (main.js v11 fix: senderAlt
//   bhi check karo); language path ko woh fix kabhi mila hi nahi.
// FIX: ek hi stable key — phone number jab mile, warna LID — aur LID<->phone
//   ka persistent alias map, taake sirf LID milne par bhi wohi key nikle.
const ALIAS_FILE = path.join(path.dirname(FILE), 'lid-alias.json');
let _aliases = null; // null = abhi load nahi hua
try { require('./mongo-state').onSync(() => { _aliases = null; }); } catch (_) {}   // Mongo State v1
function aliasMap() {
    if (_aliases) return _aliases;
    const v = settingsStore.loadJson(ALIAS_FILE, {});
    _aliases = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    return _aliases;
}
function digitsOf(v) { return String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '') || ''; }
// Ek JID/value ko classify karo: phone JID, LID JID, ya bare digits (form pata nahi)
function classifyIdent(v) {
    const s = String(v || '').trim();
    if (!s) return null;
    if (/@lid\b/i.test(s)) return { kind: 'lid', digits: digitsOf(s) };
    if (/@s\.whatsapp\.net\b/i.test(s)) return { kind: 'phone', digits: digitsOf(s) };
    if (!s.includes('@')) return { kind: 'digits', digits: digitsOf(s) };
    return null; // group JID (@g.us) waghera — per-user key nahi
}
function learnAlias(lidDigits, phoneDigits) {
    lidDigits = String(lidDigits || '').replace(/\D/g, '');
    phoneDigits = String(phoneDigits || '').replace(/\D/g, '');
    if (!lidDigits || !phoneDigits || lidDigits === phoneDigits) return;
    const m = aliasMap();
    if (m[lidDigits] === phoneDigits) return; // pehle se maloom — koi I/O nahi
    m[lidDigits] = phoneDigits;
    const r = settingsStore.saveJson(ALIAS_FILE, m);
    if (!r.ok) console.error('[LANG] alias save failed:', r.code || '');
}
// Kisi message ke identifiers se LID<->phone joda seekho (best effort).
// main.js har message par ye call karta hai (sender + senderAlt).
function noteIdentity(a, b) {
    let lid = '', phone = '';
    for (const v of [a, b]) {
        const c = classifyIdent(v);
        if (!c || !c.digits) continue;
        if (c.kind === 'lid') lid = c.digits;
        else if (c.kind === 'phone') phone = c.digits;
    }
    if (lid && phone) learnAlias(lid, phone);
}
// LID digits ko alias map se phone key par lao (na mile to waisa hi).
function resolveAlias(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (!d) return '';
    return aliasMap()[d] || d;
}
// Kisi JID ki doosri form (LID <-> phone) alias map se do (na mile to '').
// Gate (main.js) is se sender/bot ke dono forms check karta hai, taake
// senderAlt missing hone par bhi asli admin pehchana jaye.
function altJidFor(v) {
    const c = classifyIdent(v);
    if (!c || !c.digits) return '';
    const m = aliasMap();
    if (c.kind === 'lid') {
        const phone = m[c.digits];
        return phone ? phone + '@s.whatsapp.net' : '';
    }
    if (c.kind === 'phone') {
        for (const lid of Object.keys(m)) if (m[lid] === c.digits) return lid + '@lid';
        return '';
    }
    // bare digits: pehle LID samajh kar, phir phone samajh kar
    if (m[c.digits]) return m[c.digits] + '@s.whatsapp.net';
    for (const lid of Object.keys(m)) if (m[lid] === c.digits) return lid + '@lid';
    return '';
}

function keyOf(sender) {
    if (!sender) return null;
    if (typeof sender === 'object') {
        const fields = [sender.senderNumber, sender.senderAlt, sender.participantPn,
            sender.senderPn, sender.remoteJidAlt, sender.participantAlt,
            sender.sender, sender.from];
        let lid = '', phone = '', digits = '';
        for (const f of fields) {
            const c = classifyIdent(f);
            if (!c || !c.digits) continue;
            if (c.kind === 'phone' && !phone) phone = c.digits;
            else if (c.kind === 'lid' && !lid) lid = c.digits;
            else if (c.kind === 'digits' && !digits) digits = c.digits;
        }
        if (lid && phone) learnAlias(lid, phone);
        if (phone) return phone;
        if (digits) return resolveAlias(digits);
        if (lid) return resolveAlias(lid);
        return null;
    }
    const c = classifyIdent(sender);
    if (!c || !c.digits) return null;
    if (c.kind === 'phone') return c.digits;
    return resolveAlias(c.digits); // LID ya bare digits — alias ho to phone key
}
// Purana (pre-fix) raw key — bina alias resolution; sirf legacy fallback ke liye.
function rawKeyOf(sender) {
    if (!sender) return null;
    let s = sender;
    if (typeof s === 'object') s = s.senderNumber || s.sender || s.from || '';
    return digitsOf(s) || null;
}
// Legacy entry: purani LID key par save hui setting (fix se pehle ki).
function legacyKeyFor(all, canonical, sender) {
    if (!all || !canonical) return null;
    const raw = rawKeyOf(sender);
    if (raw && raw !== canonical && LANGS[all[raw]]) return raw;
    const m = aliasMap();
    for (const lid of Object.keys(m)) {
        if (m[lid] === canonical && lid !== canonical && LANGS[all[lid]]) return lid;
    }
    return null;
}
function getLang(sender) {
    const k = keyOf(sender);
    if (!k) return 'ur';
    const all = loadAll();
    if (LANGS[all[k]]) return all[k];
    const legacy = legacyKeyFor(all, k, sender);
    if (legacy) return all[legacy];
    return 'ur';
}
function setLang(sender, code) {
    const k = keyOf(sender);
    const norm = normalizeLang(code);
    if (!k || !norm) return false;
    const all = loadAll();
    all[k] = norm;
    const legacy = legacyKeyFor(all, k, sender);
    if (legacy) delete all[legacy]; // purani LID key khatam — ab canonical key hi source hai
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
    },
    // ---------- top download/search commands (issue D) ----------
    // ur = pehle wali reply, lafz-ba-lafz (default Urdu badla nahi).
    // en/ar = usi reply ka tarjuma — .botlanguage en/ar ke baad ye replies
    // user ki language mein aate hain (pehle sab hardcoded Urdu the).
    song_usage: {
        ur: '🎵 *{bot} MUSIC*\n\nUse: .play song name\nExample: .play a song title',
        en: '🎵 *{bot} MUSIC*\n\nUse: .play song name\nExample: .play a song title',
        ar: '🎵 *{bot} MUSIC*\n\nالاستخدام: .play song name\nمثال: .play a song title'
    },
    song_too_big: {
        ur: '❌ Audio bohat bari hai (100MB se zyada).',
        en: '❌ Audio is too big (over 100MB).',
        ar: '❌ الملف الصوتي كبير جدًا (أكثر من 100 ميغابايت).'
    },
    song_not_found: {
        ur: '❌ Song nahi mila. Dusra naam try karo.',
        en: '❌ Song not found. Try another name.',
        ar: '❌ لم يتم العثور على الأغنية. جرّب اسمًا آخر.'
    },
    search_timeout: {
        ur: '❌ Search mein zyada waqt lag gaya. Dobara try karo.',
        en: '❌ Search took too long. Please try again.',
        ar: '❌ استغرق البحث وقتًا طويلًا. حاول مرة أخرى.'
    },
    song_download_timeout: {
        ur: '❌ Download mein zyada waqt lag gaya (3 minute). Server slow hai ya YouTube block kar raha hai — thori der baad dobara try karo, ya `.nettest` chalao.',
        en: '❌ Download took too long (3 minutes). The server is slow or YouTube is blocking it — try again later, or run `.nettest`.',
        ar: '❌ استغرق التنزيل وقتًا طويلًا (3 دقائق). الخادم بطيء أو يوتيوب يحجبه — حاول مرة أخرى لاحقًا أو شغّل `.nettest`.'
    },
    song_failed_title: {
        ur: '❌ *Audio download nahi ho saka.*',
        en: '❌ *Audio could not be downloaded.*',
        ar: '❌ *تعذّر تنزيل الصوت.*'
    },
    song_hint_ipblock: {
        ur: '🔒 YouTube ne server ka IP block kiya hai.\n👉 Railway Variables mein YTDLP_COOKIES_B64 set karein (browser se export ki hui cookies.txt ka base64).',
        en: '🔒 YouTube has blocked the server IP.\n👉 Set YTDLP_COOKIES_B64 in Railway Variables (base64 of a cookies.txt exported from your browser).',
        ar: '🔒 حجب يوتيوب عنوان IP الخاص بالخادم.\n👉 عيّن YTDLP_COOKIES_B64 في متغيرات Railway (بصيغة base64 لملف cookies.txt المصدّر من المتصفح).'
    },
    // Media v2: cookies LAGI hui hain phir bhi YouTube rok raha hai — user ko
    // "cookies dalo" kabhi nahi kehna (wo pehle se dali hui hain).
    song_hint_blocked_loaded: {
        ur: '🔒 YouTube ne abhi roka hai, thodi dair baad try karo.',
        en: '🔒 YouTube has blocked this for now — try again in a little while.',
        ar: '🔒 حجب يوتيوب هذا الآن — حاول مرة أخرى بعد قليل.'
    },
    // Bot-block + cookies nahi lagi: generic hint ke saath asli wajah ({reason}:
    // MISSING / INVALID_FORMAT / NO_AUTH_COOKIE / PATH_NOT_FOUND).
    song_hint_ipblock_reason: {
        ur: '🔒 YouTube ne server ka IP block kiya hai.\n⚠️ Cookies ka masla — wajah: {reason}\n👉 Railway Variables mein YTDLP_COOKIES_B64 set karein (browser se export ki hui cookies.txt ka base64).',
        en: '🔒 YouTube has blocked the server IP.\n⚠️ Cookie problem — reason: {reason}\n👉 Set YTDLP_COOKIES_B64 in Railway Variables (base64 of a cookies.txt exported from your browser).',
        ar: '🔒 حجب يوتيوب عنوان IP الخاص بالخادم.\n⚠️ مشكلة في ملفات تعريف الارتباط — السبب: {reason}\n👉 عيّن YTDLP_COOKIES_B64 في متغيرات Railway (بصيغة base64 لملف cookies.txt المصدّر من المتصفح).'
    },
    song_hint_network: {
        ur: '🌐 Server se YouTube/internet nahi khul raha (network block).',
        en: '🌐 The server cannot reach YouTube/the internet (network blocked).',
        ar: '🌐 لا يستطيع الخادم الوصول إلى يوتيوب/الإنترنت (الشبكة محجوبة).'
    },
    song_hint_ytdlp: {
        ur: '⚙️ yt-dlp install nahi ho saka. YTDLP_PATH set karein ya GitHub access check karein.',
        en: '⚙️ yt-dlp could not be installed. Set YTDLP_PATH or check GitHub access.',
        ar: '⚙️ تعذّر تثبيت yt-dlp. عيّن YTDLP_PATH أو تحقق من الوصول إلى GitHub.'
    },
    song_hint_ffmpeg: {
        ur: '⚙️ ffmpeg missing hai.',
        en: '⚙️ ffmpeg is missing.',
        ar: '⚙️ ffmpeg مفقود.'
    },
    song_hint_reason: {
        ur: '🧾 *Reason:*',
        en: '🧾 *Reason:*',
        ar: '🧾 *السبب:*'
    },
    song_hint_nettest: {
        ur: '💡 `.nettest` chala kar dekhein kya block hai.',
        en: '💡 Run `.nettest` to see what is blocked.',
        ar: '💡 شغّل `.nettest` لمعرفة ما هو المحجوب.'
    },
    song_failed_generic: {
        ur: '❌ Audio could not be downloaded right now. Please try again later.',
        en: '❌ Audio could not be downloaded right now. Please try again later.',
        ar: '❌ تعذّر تنزيل الصوت الآن. حاول مرة أخرى لاحقًا.'
    },
    video_usage: {
        ur: '❌ Example:\n.video pasoori',
        en: '❌ Example:\n.video pasoori',
        ar: '❌ مثال:\n.video pasoori'
    },
    video_not_found: {
        ur: '❌ No video found',
        en: '❌ No video found',
        ar: '❌ لم يتم العثور على فيديو'
    },
    video_too_long: {
        ur: '❌ Video 20 minute se lambi hai. Chhoti video try karo.',
        en: '❌ Video is longer than 20 minutes. Try a shorter video.',
        ar: '❌ الفيديو أطول من 20 دقيقة. جرّب فيديو أقصر.'
    },
    video_too_big: {
        ur: '❌ Video bohat bari hai (100MB+).',
        en: '❌ Video is too big (100MB+).',
        ar: '❌ الفيديو كبير جدًا (أكثر من 100 ميغابايت).'
    },
    video_download_timeout: {
        ur: '❌ Video download mein zyada waqt lag gaya (3 minute). Server slow hai ya YouTube block kar raha hai — thori der baad dobara try karo, ya `.nettest` chalao.',
        en: '❌ Video download took too long (3 minutes). The server is slow or YouTube is blocking it — try again later, or run `.nettest`.',
        ar: '❌ استغرق تنزيل الفيديو وقتًا طويلًا (3 دقائق). الخادم بطيء أو يوتيوب يحجبه — حاول مرة أخرى لاحقًا أو شغّل `.nettest`.'
    },
    video_failed: {
        ur: '❌ Video download nahi ho saki.',
        en: '❌ Video could not be downloaded.',
        ar: '❌ تعذّر تنزيل الفيديو.'
    },
    failed_retry: {
        ur: '\nThori der baad try karo.',
        en: '\nPlease try again later.',
        ar: '\nحاول مرة أخرى لاحقًا.'
    },
    video_sending: {
        ur: '⚡ Video bhej raha hoon…',
        en: '⚡ Sending the video…',
        ar: '⚡ جارٍ إرسال الفيديو…'
    },
    yts_usage: {
        ur: '*🔍 AP NE YOUTUBE KI VIDEOS SEARCH KARNI HAI 🥺*\n\n*Use:*\n.yts Video name\n\n*Example:*\n.yts Tajdar e Haram',
        en: '*🔍 SEARCH YOUTUBE VIDEOS*\n\n*Use:*\n.yts Video name\n\n*Example:*\n.yts Tajdar e Haram',
        ar: '*🔍 ابحث عن فيديوهات يوتيوب*\n\n*الاستخدام:*\n.yts Video name\n\n*مثال:*\n.yts Tajdar e Haram'
    },
    yts_no_result: {
        ur: '*❌ KOI VIDEO NAHI MILI 🥺*',
        en: '*❌ NO VIDEO FOUND*',
        ar: '*❌ لم يتم العثور على أي فيديو*'
    },
    yts_error: {
        ur: '*❌ YOUTUBE SEARCH ME ERROR AYA 🥺*',
        en: '*❌ ERROR IN YOUTUBE SEARCH*',
        ar: '*❌ حدث خطأ في البحث على يوتيوب*'
    },
    yts_results_title: {
        ur: '*📺 YOUTUBE SEARCH RESULTS 📺*',
        en: '*📺 YOUTUBE SEARCH RESULTS 📺*',
        ar: '*📺 نتائج البحث على يوتيوب 📺*'
    },
    pack_searching: {
        ur: '{icon} *{title}* dhoond raha hoon…',
        en: '{icon} Searching for *{title}*…',
        ar: '{icon} جارٍ البحث عن *{title}*…'
    },
    pack_not_found: {
        ur: '❌ Is naam ki koi suitable video nahi mili. Dusra naam try karo.',
        en: '❌ No suitable video found with this name. Try another name.',
        ar: '❌ لم يتم العثور على فيديو مناسب بهذا الاسم. جرّب اسمًا آخر.'
    },
    pack_failed: {
        ur: '❌ {title} download nahi ho saki.',
        en: '❌ {title} could not be downloaded.',
        ar: '❌ تعذّر تنزيل {title}.'
    },
    pack_downloading_long: {
        ur: '⏳ Download ho rahi hai (kuch minute lag sakte hain)…',
        en: '⏳ Downloading (may take a few minutes)…',
        ar: '⏳ جارٍ التنزيل (قد يستغرق بضع دقائق)…'
    },
    drama_no_name: {
        ur: '⚠️ Drama ka naam likho.\nExample: *.drama Ertugrul episode*',
        en: '⚠️ Write the drama name.\nExample: *.drama Ertugrul episode*',
        ar: '⚠️ اكتب اسم الدراما.\nمثال: *.drama Ertugrul episode*'
    },
    drama_no_link: {
        ur: '❌ Link nahi, sirf drama ka naam likho.',
        en: '❌ No link — write only the drama name.',
        ar: '❌ لا ترسل رابطًا، اكتب اسم الدراما فقط.'
    },
    drama_searching: {
        ur: '🔎 Drama search ho raha hai, please wait…',
        en: '🔎 Searching for the drama, please wait…',
        ar: '🔎 جارٍ البحث عن الدراما، يرجى الانتظار…'
    },
    drama_not_found: {
        ur: '❌ Is naam ka suitable drama nahi mila. Naam thoda badal kar likho (jaise: Ertugrul episode 1).',
        en: '❌ No suitable drama found with this name. Change the name a little (e.g. Ertugrul episode 1).',
        ar: '❌ لم يتم العثور على دراما مناسبة بهذا الاسم. غيّر الاسم قليلًا (مثال: Ertugrul episode 1).'
    },
    drama_downloading: {
        ur: '┃ ⏳ Download shuru hai... (3-10 min lag sakte hain)',
        en: '┃ ⏳ Download starting... (may take 3-10 min)',
        ar: '┃ ⏳ بدأ التنزيل... (قد يستغرق 3-10 دقائق)'
    },
    drama_failed: {
        ur: '❌ Drama download/send nahi ho saki.',
        en: '❌ Drama could not be downloaded/sent.',
        ar: '❌ تعذّر تنزيل/إرسال الدراما.'
    },
    drama_search_error: {
        ur: '❌ Drama search mein error aaya. Thori dair baad dobara try karo.',
        en: '❌ Error while searching for the drama. Please try again later.',
        ar: '❌ حدث خطأ أثناء البحث عن الدراما. حاول مرة أخرى لاحقًا.'
    },
    dl_link_needed: {
        ur: '❌ Link do.\n{use}\n\nYa kisi link wale message par reply karke ye command likho.',
        en: '❌ Give a link.\n{use}\n\nOr reply to a message containing a link and write this command.',
        ar: '❌ أرسل رابطًا.\n{use}\n\nأو ردّ على رسالة تحتوي على رابط واكتب هذا الأمر.'
    },
    moviebox_no_name: {
        ur: '❌ Film ka naam ya MovieBox link do.\n.moviebox <naam>\nMisal: .moviebox Pathaan',
        en: '❌ Give a movie name or MovieBox link.\n.moviebox <name>\nExample: .moviebox Pathaan',
        ar: '❌ اكتب اسم فيلم أو رابط MovieBox.\n.moviebox <name>\nمثال: .moviebox Pathaan'
    },
    autodl_on: {
        ur: '✅ *AutoDL ON*\nAb is chat mein jaisi hi koi download wali link aayegi (YouTube, TikTok, Instagram, Facebook, MediaFire, Terabox, MovieBox, ya direct video/file), bot khud download karke bhej dega.\nBand karne ke liye: .autodl off',
        en: '✅ *AutoDL ON*\nNow whenever a download link arrives in this chat (YouTube, TikTok, Instagram, Facebook, MediaFire, Terabox, MovieBox, or a direct video/file), the bot will download and send it automatically.\nTo turn it off: .autodl off',
        ar: '✅ *AutoDL مفعّل*\nالآن كلما وصل رابط تنزيل إلى هذه المحادثة (يوتيوب، تيك توك، إنستغرام، فيسبوك، MediaFire، Terabox، MovieBox، أو فيديو/ملف مباشر)، سيقوم البوت بتنزيله وإرساله تلقائيًا.\nلإيقافه: .autodl off'
    },
    autodl_off: {
        ur: '❌ *AutoDL OFF*',
        en: '❌ *AutoDL OFF*',
        ar: '❌ *AutoDL متوقف*'
    },
    autodl_status: {
        ur: '⬇️ *AutoDL:* {state}\n\nChalu karne ke liye: .autodl on\nBand karne ke liye: .autodl off',
        en: '⬇️ *AutoDL:* {state}\n\nTo turn it on: .autodl on\nTo turn it off: .autodl off',
        ar: '⬇️ *AutoDL:* {state}\n\nلتشغيله: .autodl on\nلإيقافه: .autodl off'
    },
    autodl_on_state: {
        ur: '✅ ON',
        en: '✅ ON',
        ar: '✅ مفعّل'
    },
    autodl_off_state: {
        ur: '❌ OFF',
        en: '❌ OFF',
        ar: '❌ متوقف'
    },
    // ---------- pairing: code + socket ek saath marte hain ----------
    // Baileys requestPairingCode code ko usi socket ki creds (noiseKey +
    // pairingEphemeralKeyPair) se bandhta hai — socket marte hi code bhi mar jata hai,
    // is liye phone par "number ya code galat" aata hai. Dono strings user ki
    // .botlanguage setting mein aati hain (default Urdu).
    pair_code_guide: {
        ur: '⚠️ Code sirf usi number wale phone par dalna hai jis number ke liye code manga hai, aur 60 second ke andar. Agar WhatsApp "number ya code galat" kahe to purana code mar chuka hai — dobara .pair se FRESH code lo, purana code dobara mat dalo.',
        en: '⚠️ Enter the code only on the phone with the same number you requested the code for, and within 60 seconds. If WhatsApp says "number or code is wrong", the old code is already dead — get a FRESH code with .pair again, do not enter the old code again.',
        ar: '⚠️ أدخل الرمز فقط على الهاتف الذي يحمل نفس الرقم الذي طلبت الرمز له، وخلال 60 ثانية. إذا قال واتساب إن "الرقم أو الرمز غير صحيح" فالرمز القديم لم يعد صالحًا — احصل على رمز جديد بأمر .pair، ولا تُدخل الرمز القديم مرة أخرى.'
    },
    pair_401_retry: {
        ur: '⚠️ Pichla code mar gaya: WhatsApp ne pairing ke doran connection band kar diya (401), is liye wo code ab kaam nahi karega — ye NAYA code hai. Ise usi number wale phone par 60 second ke andar dalo. Agar phir bhi "number ya code galat" aaye to Railway logs ki 401 wali lines owner ko bhejo.',
        en: '⚠️ The previous code is dead: WhatsApp closed the connection during pairing (401), so that code will not work anymore — this is a NEW code. Enter it on the phone with the same number within 60 seconds. If you still get "number or code is wrong", send the 401 lines from the Railway logs to the owner.',
        ar: '⚠️ الرمز السابق مات: أغلق واتساب الاتصال أثناء الاقتران (401)، لذا لن يعمل ذلك الرمز بعد الآن — هذا رمز جديد. أدخله على الهاتف الذي يحمل نفس الرقم خلال 60 ثانية. إذا ظهرت لك رسالة "الرقم أو الرمز غير صحيح" مرة أخرى، فأرسل سطور 401 من سجلات Railway إلى المالك.'
    },
    // v25: Android-mode pairing is number par fail hui — ab compatible (web) mode ka code.
    pair_retry_other: {
        ur: 'ℹ️ Pichli koshish WhatsApp ne is number par qabool nahi ki. Ye NAYA code dusre (zyada compatible) tareeqe se bana hai — usi number wale phone par 60 second ke andar dalo.',
        en: 'ℹ️ WhatsApp did not accept the previous attempt on this number. This NEW code uses a different, more compatible method — enter it on the phone with the same number within 60 seconds.',
        ar: 'ℹ️ لم يقبل واتساب المحاولة السابقة على هذا الرقم. هذا الرمز الجديد يستخدم طريقة أخرى أكثر توافقًا — أدخله على الهاتف الذي يحمل نفس الرقم خلال 60 ثانية.',
    },
    pair_fallback_web: {
        ur: 'ℹ️ Pehli koshish (Android mode) WhatsApp ne is number par qabool nahi ki. Ye NAYA code COMPATIBLE mode mein bana hai — ye link zaroor hoga. Usi number wale phone par 60 second ke andar dalo. Note: is mode mein WhatsApp view-once photo/video bot ko nahi deta (.vv kaam nahi karega), baqi saari commands chalengi.',
        en: 'ℹ️ WhatsApp did not accept the first attempt (Android mode) on this number. This NEW code is made in COMPATIBLE mode — it will link. Enter it on the phone with the same number within 60 seconds. Note: in this mode WhatsApp does not deliver view-once photos/videos to the bot (.vv will not work); all other commands work.',
        ar: 'ℹ️ لم يقبل واتساب المحاولة الأولى (وضع Android) على هذا الرقم. هذا الرمز الجديد أُنشئ في الوضع المتوافق — وسيتم الربط. أدخله على الهاتف الذي يحمل نفس الرقم خلال 60 ثانية. ملاحظة: في هذا الوضع لا يسلّم واتساب صور/فيديوهات العرض لمرة واحدة للبوت (.vv لن يعمل)، وباقي الأوامر تعمل.'
    },
    // PAIR2: 401 ke ilawa band hua socket (515/440/403/network) — {code} close code hai.
    pair_socket_retry: {
        ur: '⚠️ Pichla code mar gaya: WhatsApp ne pairing ke doran connection band kar diya (code {code}), is liye wo code ab kaam nahi karega — ye NAYA code hai. Ise usi number wale phone par 60 second ke andar dalo.',
        en: '⚠️ The previous code is dead: WhatsApp closed the connection during pairing (code {code}), so that code will not work anymore — this is a NEW code. Enter it on the phone with the same number within 60 seconds.',
        ar: '⚠️ الرمز السابق مات: أغلق واتساب الاتصال أثناء الاقتران (الرمز {code})، لذا لن يعمل ذلك الرمز بعد الآن — هذا رمز جديد. أدخله على الهاتف الذي يحمل نفس الرقم خلال 60 ثانية.'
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

module.exports = { LANGS, normalizeLang, getLang, setLang, getLastSaveError, t, descFor, keyOf, noteIdentity, altJidFor };
