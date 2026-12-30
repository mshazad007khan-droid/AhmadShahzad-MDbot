// plugins/dltest.js — download system ka test (owner): yt-dlp, ffmpeg, JS runtime, cookies + ek asli YouTube check
const fs = require('fs');
const { cmd } = require('../ahmadcore');
const mediaDl = require('../lib/media-dl');
const langMod = require('../lib/language');

// ── Cookies status (defensive fallback) ──
// lib/media-dl.js ka naya cookiesStatus() jab available ho to wohi use hota
// hai; parallel rewrite se pehle purane cookiesFile()/cookiesSourceName()
// exports se andaza lagaya jata hai. Sirf source naam / count / reason —
// cookie content kabhi nahi parhte ya dikhate.
const COOKIE_B64_VARS = ['YTDLP_COOKIES_B64', 'COOKIES_B64', 'YT_COOKIES_B64', 'YOUTUBE_COOKIES_B64'];
const COOKIE_TEXT_VARS = ['YTDLP_COOKIES_TEXT', 'COOKIES_TXT', 'YT_COOKIES_TEXT'];
function cookieSourceLabel() {
    try {
        const s = typeof mediaDl.cookiesSourceName === 'function' ? mediaDl.cookiesSourceName() : null;
        if (s === 'env (B64)') return COOKIE_B64_VARS.find(v => process.env[v]) || 'env (B64)';
        if (s === 'env (TEXT)') return COOKIE_TEXT_VARS.find(v => process.env[v]) || 'env (TEXT)';
        if (s) return s;
    } catch (_) {}
    return 'env';
}
function getCookiesStatus() {
    try {
        if (typeof mediaDl.cookiesStatus === 'function') {
            const s = mediaDl.cookiesStatus();
            if (s && typeof s === 'object') return {
                found: !!s.found,
                source: s.source || null,
                count: Number(s.count) || 0,
                reason: s.reason || (s.found ? 'OK' : 'MISSING')
            };
        }
    } catch (_) { /* neeche fallback */ }
    try {
        const file = typeof mediaDl.cookiesFile === 'function' ? mediaDl.cookiesFile() : null;
        if (file) {
            let count = 0;
            try {
                count = fs.readFileSync(file, 'utf8').split('\n')
                    .filter(l => { const t = l.trim(); return t && !t.startsWith('#'); }).length;
            } catch (_) {}
            return { found: true, source: cookieSourceLabel(), count, reason: 'OK' };
        }
    } catch (_) {}
    if (process.env.YTDLP_COOKIES) return { found: false, source: null, count: 0, reason: 'PATH_NOT_FOUND' };
    if ([...COOKIE_B64_VARS, ...COOKIE_TEXT_VARS].some(v => process.env[v])) return { found: false, source: null, count: 0, reason: 'INVALID_FORMAT' };
    return { found: false, source: null, count: 0, reason: 'MISSING' };
}

// .dltest reply ki cookies wali maloomat — user ki language mein.
// (lib/language.js ki STR table mein nahi — ye plugin-local strings hain,
// taake language.js chhede baghair ur/en/ar mile. Default Urdu.)
const COOKIE_STR = {
    ok: {
        ur: '🍪 Cookies: {source} ({count} cookies)',
        en: '🍪 Cookies: {source} ({count} cookies)',
        ar: '🍪 ملفات تعريف الارتباط: {source} ({count} ملف تعريف ارتباط)'
    },
    missing: {
        ur: '🍪 Cookies nahi mili: {reason}',
        en: '🍪 Cookies not found: {reason}',
        ar: '🍪 لم يتم العثور على ملفات تعريف الارتباط: {reason}'
    },
    hint: {
        ur: 'ℹ️ Cookies ke liye supported: {names} — ya file: DATA_DIR/cookies.txt, SESSION_DIR/cookies.txt, ./cookies.txt, data/cookies.txt',
        en: 'ℹ️ Supported for cookies: {names} — or as a file: DATA_DIR/cookies.txt, SESSION_DIR/cookies.txt, ./cookies.txt, data/cookies.txt',
        ar: 'ℹ️ المدعوم لملفات تعريف الارتباط: {names} — أو كملف: DATA_DIR/cookies.txt، أو SESSION_DIR/cookies.txt، أو ./cookies.txt، أو data/cookies.txt'
    },
    reason_MISSING: {
        ur: 'koi cookies variable/file nahi mili',
        en: 'no cookies variable or file found',
        ar: 'لم يتم العثور على أي متغير أو ملف لملفات تعريف الارتباط'
    },
    reason_INVALID_FORMAT: {
        ur: 'cookies mili magar format sahi nahi lagta (B64 ki jagah seedha text paste kar diya ho, ya text adhoora ho)',
        en: 'cookies were found but the format does not look right (plain text may have been pasted instead of base64, or the text is incomplete)',
        ar: 'تم العثور على ملفات تعريف الارتباط لكن التنسيق غير صحيح (ربما تم لصق نص عادي بدلًا من base64، أو النص غير مكتمل)'
    },
    reason_NO_AUTH_COOKIE: {
        ur: 'cookies mili magar YouTube login wali cookie nahi mili — nayi cookies.txt export karo',
        en: 'cookies were found but the YouTube login cookie is missing — export a fresh cookies.txt',
        ar: 'تم العثور على ملفات تعريف الارتباط لكن ملف تعريف ارتباط تسجيل الدخول إلى يوتيوب مفقود — صدّر ملف cookies.txt جديدًا'
    },
    reason_PATH_NOT_FOUND: {
        ur: 'YTDLP_COOKIES wali file nahi mili (path ghalat hai)',
        en: 'the file in YTDLP_COOKIES was not found (wrong path)',
        ar: 'تعذّر العثور على الملف في YTDLP_COOKIES (المسار غير صحيح)'
    },
    running: {
        ur: '🧪 Check chal raha hai… (30-45 second)',
        en: '🧪 Check is running… (30-45 seconds)',
        ar: '🧪 جارٍ الفحص… (30-45 ثانية)'
    },
    owner_only: {
        ur: '⛔ Sirf bot owner.',
        en: '⛔ Only the bot owner.',
        ar: '⛔ مالك البوت فقط.'
    },
    error: {
        ur: '❌ Test mein error: {msg}',
        en: '❌ Error in test: {msg}',
        ar: '❌ خطأ في الفحص: {msg}'
    }
};
function ct(key, lang, vars) {
    const l = (lang === 'en' || lang === 'ar') ? lang : 'ur';
    let s = (COOKIE_STR[key] && (COOKIE_STR[key][l] || COOKIE_STR[key].ur)) || key;
    if (vars) for (const k of Object.keys(vars)) s = s.split(`{${k}}`).join(String(vars[k]));
    return s;
}
function cookiesBlock(cs, lang) {
    if (cs.found) return ct('ok', lang, { source: cs.source || 'env', count: cs.count });
    const reasonKey = 'reason_' + String(cs.reason || 'MISSING');
    const reason = COOKIE_STR[reasonKey] ? ct(reasonKey, lang) : String(cs.reason || 'MISSING');
    return ct('missing', lang, { reason }) + '\n' + ct('hint', lang, { names: supportedNames() });
}
// Hint hamesha resolver ke saath sync rahe — naam lib/media-dl.js ke
// COOKIE_ENV_ALL se lo (na mile to purani list).
function supportedNames() {
    try {
        if (Array.isArray(mediaDl.COOKIE_ENV_ALL) && mediaDl.COOKIE_ENV_ALL.length) return mediaDl.COOKIE_ENV_ALL.join(', ');
    } catch (_) {}
    return ['YTDLP_COOKIES', ...COOKIE_B64_VARS, ...COOKIE_TEXT_VARS].join(', ');
}
// diagnose() ki cookies wali line (purani ya nayi format) — taake cookies
// ki maloomat reply mein do dafa na aaye.
function isCookiesLine(l) {
    if (!/cookies/i.test(l)) return false;
    const t = l.trimStart();
    if (/^cookies\s*:/i.test(t)) return true;
    return ['✅', 'ℹ️', '❌', '⚠️', '🍪'].some(p => t.startsWith(p));
}

// .dltest — aam user ke liye sirf short jawab (theek/kharab).
// Andar ki detail (cookies/server/PO token) sab ko nahi dikhti —
// wo sirf owner ki hidden .dltestowner mein hai.
cmd({
    pattern: 'dltest',
    alias: ['dlcheck', 'ytcheck'],
    desc: 'Download system check',
    category: 'download',
    react: '🧪',
    use: '.dltest',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const LANG = langMod.getLang(ctx);
    const cs = getCookiesStatus();
    const ok = cs.found;
    const msg = {
        ur: ok ? '✅ Download system theek lag raha hai.' : '❌ Download system mein masla hai, owner ko batao.',
        en: ok ? '✅ The download system looks fine.' : '❌ There is a problem with the download system — tell the owner.',
        ar: ok ? '✅ يبدو نظام التنزيل سليمًا.' : '❌ توجد مشكلة في نظام التنزيل — أخبر المالك.'
    };
    return ctx.reply(msg[LANG] || msg.ur);
});

// .dltestowner — HIDDEN, sirf owner. Menu/cmdlist/help/search mein nahi
// (dontAddCommandList, khaali desc — hidden react wala pattern).
// Poori diagnostic: Media v3 marker, yt-dlp/Node/EJS, PO token, cookies
// source/count/auth naam/expiry/rotated/env variable, search test, har
// client ki poori error, Mongo State v1 + boot timing.
cmd({
    pattern: 'dltestowner',
    dontAddCommandList: true,
    desc: '',
    category: 'owner',
    filename: __filename
}, async (conn, mek, m, ctx) => {
    const LANG = langMod.getLang(ctx);
    if (!(ctx.isCreator || ctx.isOwner)) return ctx.reply(ct('owner_only', LANG));
    const url = ((ctx.q || '').match(/https?:\/\/\S+/) || ['https://www.youtube.com/watch?v=dQw4w9WgXcQ'])[0];
    try { await ctx.reply(ct('running', LANG)); } catch (_) { /* report phir bhi bhejo */ }
    try {
        const report = await mediaDl.withTimeout(mediaDl.diagnose(url), 55000, 'DLTEST_TIMEOUT');
        // diagnose() ki poori report waisi ki waisi — cookies line bhi
        // (auth naam/expiry/rotated/env) nahi hatani, yahi owner evidence hai.
        const lines = String(report).split('\n');
        try {
            const mongoState = require('../lib/mongo-state');
            lines.push(mongoState.statusLine());
            const bt = typeof global.__bootTimingSummary === 'function' ? global.__bootTimingSummary() : null;
            if (bt) {
                lines.push(`⚡ Fast v3 + Media Stable v1 + Download Fast v1 — Sessions: ${bt.live}/${bt.knownTotal || bt.live} live`
                    + (bt.allLiveSec !== null ? `, sab ${bt.allLiveSec}s mein live hue` : (bt.firstLiveSec !== null ? `, pehla ${bt.firstLiveSec}s mein live` : ''))
                    + (bt.mongoMs !== null && bt.mongoMs !== undefined ? ` (Mongo ${Math.round(bt.mongoMs / 100) / 10}s` : ' (Mongo ?')
                    + (bt.pluginsMs !== null && bt.pluginsMs !== undefined ? `, plugins ${Math.round(bt.pluginsMs / 100) / 10}s` : '')
                    + (bt.rssMB ? `, RAM ${bt.rssMB}MB` : '') + ')');
            }
            try { const j = require('../lib/ram-janitor').janitorStatus();
                lines.push(`🧹 Janitor: ${j.runs} safai, aakhri ${j.beforeMB}MB -> ${j.afterMB}MB${j.gc ? ' (GC on)' : ''}`); } catch (_) {}
            try { const g = require('../lib/ram-guard').ramGuardStatus();
                lines.push(`🛡️ RAM Guard: RSS ${g.rssMB}MB (soft ${g.softMB}/hard ${g.hardMB}, peak ${g.peakMB}MB, safai hits ${g.softHits + g.hardHits}) — restart nahi karta`); } catch (_) {}
            try { const c = require('../lib/download-cleanup').cleanupStatus();
                lines.push(`⬇️ Download Fast v1: 10-min RAM safai pending ${c.pending}, ho chuki ${c.runs}${c.lastAt ? ', aakhri ' + new Date(c.lastAt).toLocaleTimeString() : ''}`); } catch (_) {}
        } catch (_) {}
        return ctx.reply('🧪 *DOWNLOAD TEST (OWNER)*\n\n' + lines.join('\n'));
    } catch (e) {
        return ctx.reply(ct('error', LANG, { msg: String(e.message).slice(0, 200) }));
    }
});
