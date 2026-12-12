'use strict';

// lib/socket-identity.js — WhatsApp socket identity (Android vs Ubuntu).
//
// DEFAULT: Android — view-once media sirf Android (phone-class) linked device
// ko milti hai; Ubuntu/Chrome (WEB platform) ko WhatsApp Nov 2026 se khaali
// lifafa bhejta hai, is liye .vv / .antivv kaam nahi karte.
// Rollback: Railway vars mein WA_IDENTITY=ubuntu set karo (redeploy) —
// Browsers.ubuntu('Chrome') wapas. WA_IDENTITY=macos / windows bhi chalte hain.
// Koi bhi aur value (ya khaali) = Android.
//
// ⚠️ TUPLE SHAPE — Browsers.android('Chrome') rc14 mein JAAN-BOOJH kar ulta hai:
//   Browsers.android('Chrome') -> ['Chrome', 'Android', '']
//   Browsers.ubuntu('Chrome')  -> ['Ubuntu', 'Chrome', '22.04.4']
// Baileys browser[1] ko platform manta hai (validate-connection.js:
// browser[1] mein 'android' ho to platform ANDROID, warna WEB; deviceProps
// platformType ANDROID_PHONE). Is liye ['Android', 'Chrome', ...] likhna
// GHALAT hai — us se platform WEB hi rehta hai aur view-once phir nahi khulti.
// Is tuple ko "theek" mat karna.
//
// ⚠️ IDENTITY SWITCH = EK BAAR DOBARA PAIR: WhatsApp linked-device ki identity
// pairing ke waqt lock karta hai. Ubuntu se pair hui session Android identity
// par dobara connect nahi hoti — server session gira deta hai (v18.1/v22.2 ka
// tajarba: identity badalne par 3-4 ghante mein disconnect / dobara pair).
// Is liye switch ke baad har number ko EK BAAR dobara pair karna hoga;
// uske baad session tab tak chalegi jab tak user khud unpair na kare.
// Pairing code ka Android par chalna UNVERIFIED hai (v22.2 note: "Android
// identity par pairing code link nahi hota tha" — Dec 2 ke 428 crisis se
// bhi uljha hua hai jo Ubuntu par bhi tha). Pehle EK test number pair karo;
// code na link ho to WA_IDENTITY=ubuntu se rollback (pairing se PEHLE).

const { Browsers } = require('@whiskeysockets/baileys');

const IDENTITIES = {
  android: () => Browsers.android('Chrome'),
  ubuntu: () => Browsers.ubuntu('Chrome'),
  macos: () => Browsers.macOS('Chrome'),
  mac: () => Browsers.macOS('Chrome'),
  windows: () => Browsers.windows('Chrome'),
};

function resolveIdentity(identity) {
  const id = String(identity || process.env.WA_IDENTITY || 'android').trim().toLowerCase();
  return IDENTITIES[id] ? id : 'android';
}

function getSocketBrowser(identity) {
  return IDENTITIES[resolveIdentity(identity)]();
}

function isDynamicPairEnabled(env = process.env) {
  return !!env && env.WA_DYNAMIC_PAIR === '1';
}

// Android-Safari-display experiment (DEFAULT OFF, WA_ANDROID_SAFARI_DISPLAY=1):
// registration poori Android rehti hai (tuple ['Chrome','Android',''],
// UA ANDROID/Android, DeviceProps ANDROID_PHONE os 'Chrome', webInfo nahi)
// taake view-once phone-class delivery mile, lekin pairing hello mein
// companion display 'Chrome (Android)' ki jagah 'Safari (Mac OS)' jata hai.
// Hypothesis ("Jawad MD" observation): display Safari/macOS, pairing bhi
// hota hai aur .vv bhi chalta hai — yani Android-class registration ke
// saath Safari display presentation server ke pairing gate ko zyada
// numbers par pass kar sakti hai. Platform id default display ke saath
// consistent '6' (SAFARI) jata hai; WA_ANDROID_SAFARI_ID=1 se id '1'
// (CHROME) force kar sakte ho — dono variants document/test ke liye hain.
// Asal tabdeeli Baileys patches mein hai (scripts/patch-baileys.js groups
// pair-android-safari-display / pair-android-safari-id, runtime env check
// ke saath); ye helper sirf gate/presentation ka single source hai taake
// main.js diagnostic log aur tests ek hi logic use karein.
// PRECEDENCE: WA_DYNAMIC_PAIR=1 bhi ON ho to unregistered socket par
// dynamic identity (Safari REGISTRATION) jeetti hai — ye experiment sirf
// Android pairing hello par lagta hai, Safari tuple par no-op hai.
// Genuinely paired session par display/id ka koi asar nahi (ye sirf
// pairing hello ke fields hain, login ke nahi).
function isAndroidSafariDisplayEnabled(env = process.env) {
  return !!env && env.WA_ANDROID_SAFARI_DISPLAY === '1';
}

function androidSafariDisplayPresentation(env = process.env) {
  if (!isAndroidSafariDisplayEnabled(env)) return null;
  return {
    display: 'Safari (Mac OS)',
    platformId: env.WA_ANDROID_SAFARI_ID === '1' ? '1' : '6',
  };
}

// Android-Safari-CLASS experiment B3 (DEFAULT OFF,
// WA_ANDROID_SAFARI_CLASS=1): B1 (sirf display/id) live FAIL hua
// (2026-12-12: 516 -> 401, Linked Devices naam bhi 'Android Chrome' hi
// raha — rendered naam DeviceProps se banta hai, display se nahi).
// Jawad MD ka rendered naam 'Safari (Mac OS)' + .vv chalta hai, is liye
// fingerprint: DeviceProps platformType SAFARI + os 'Mac OS', lekin UA
// ANDROID/Android aur webInfo NAHI (view-once bundle ka woh hissa jo
// 923464931117 par kaam karta hai). Tuple wahi ['Chrome','Android','']
// rehta hai; sirf registration ke DeviceProps class/os pin hote hain aur
// pairing hello display 'Safari (Mac OS)' + id '6' jata hai (B3 akela
// poori presentation deta hai, B1 gate zaroori nahi; B1+B3 = B3 superset,
// koi conflict nahi). WA_ANDROID_SAFARI_ID=1 id '1' force karta hai.
// LOGIN CONSISTENCY: rc14 mein DeviceProps SIRF registration node mein
// jata hai (generateRegistrationNode); login node (generateLoginNode)
// mein DeviceProps hai hi nahi — sirf UA/webInfo jata hai, aur tuple
// Android rehne se login UA ANDROID/Android hi rehta hai, webInfo nahi.
// Is liye maujooda genuinely-paired Android sessions par B3 gate ON karne
// se login presentation bilkul nahi badalti (koi identity-change logout
// risk nahi); asar sirf NAYI registrations par hai. Ulta bhi: B3 se pair
// hui session baad mein gate OFF par bhi Android UA se login karegi —
// server ke paas uski registered class SAFARI hi rahegi.
// PRECEDENCE: WA_DYNAMIC_PAIR=1 unregistered par jeetti hai (Safari
// REGISTRATION, MACOS UA + webInfo) — B3 us pairing par nahi lagta.
// Asal tabdeeli patches mein hai (pair-android-safari-class/-display/-id,
// runtime env check ke saath); ye helper gate/presentation ka single
// source hai taake main.js diagnostic log aur tests ek hi logic use karein.
function isAndroidSafariClassEnabled(env = process.env) {
  return !!env && env.WA_ANDROID_SAFARI_CLASS === '1';
}

function androidSafariClassPresentation(env = process.env) {
  if (!isAndroidSafariClassEnabled(env)) return null;
  return {
    display: 'Safari (Mac OS)',
    platformId: env.WA_ANDROID_SAFARI_ID === '1' ? '1' : '6',
    devicePropsPlatformType: 'SAFARI',
    devicePropsOs: 'Mac OS',
  };
}

// Dynamic-pair experiment (DEFAULT OFF): sirf WA_DYNAMIC_PAIR=1 par.
// - genuinely paired (everOpened ya registered+account) => hamesha Android;
//   maujooda paired Android session kabhi identity-switch nahi hogi.
// - unregistered / adhoori pairing => Safari/macOS tuple se pair karo;
//   pair-success ke baad agli socket creation par genuinelyPaired true hoga
//   aur wahi session full Android identity se login karegi.
// Gate off ho to ye bilkul purana WA_IDENTITY wala path return karta hai.
function selectSocketIdentity({ genuinelyPaired = false, env = process.env } = {}) {
  if (!isDynamicPairEnabled(env)) {
    const requested = String((env && env.WA_IDENTITY) || 'android').trim().toLowerCase();
    const identity = IDENTITIES[requested] ? requested : 'android';
    return {
      dynamic: false,
      identity,
      browser: IDENTITIES[identity](),
      reason: 'gate-off',
    };
  }
  if (genuinelyPaired) {
    return {
      dynamic: true,
      identity: 'android',
      browser: Browsers.android('Chrome'),
      reason: 'paired',
    };
  }
  return {
    dynamic: true,
    identity: 'safari-pair',
    browser: Browsers.macOS('Safari'),
    reason: 'unregistered',
  };
}

// v25 PAIR-FALLBACK: jis number par Android-class registration WhatsApp ne qabool nahi ki, us ka agla code
// WEB (Ubuntu/Chrome) identity se banta hai — ye sab accounts par link hoti hai (view-once ke baghair).
// Identity us number ke creds mein (`ahmadIdentity: 'web'`) likhi jati hai, lib/pair-identity.js dekho.
function webFallbackIdentity() {
  return { dynamic: false, identity: 'ubuntu', browser: Browsers.ubuntu('Chrome'), reason: 'pair-fallback' };
}

// v26 DYN: registration Safari/Mac (UA MACOS — sab accounts par link hoti hai), registration ke baad LOGIN Android (view-once).
// stablebail ka "Dynamic identity" (registered ? androidPhone : macOS('Safari')) wahi hai. genuinelyPaired = registered+account ya kabhi open.
function dynIdentity(genuinelyPaired) {
  return genuinelyPaired
    ? { dynamic: true, identity: 'android', browser: Browsers.android('Chrome'), reason: 'dyn-login' }
    : { dynamic: true, identity: 'safari-pair', browser: Browsers.macOS('Safari'), reason: 'dyn-register' };
}

// v26 MAC: dyn session ka Android login refuse ho gaya — wahi creds Safari/Mac identity se login (view-once nahi, link pakka).
function macIdentity() {
  return { dynamic: true, identity: 'safari-mac', browser: Browsers.macOS('Safari'), reason: 'mac-login' };
}

module.exports = {
  dynIdentity,
  macIdentity,
  webFallbackIdentity,
  getSocketBrowser,
  resolveIdentity,
  isDynamicPairEnabled,
  selectSocketIdentity,
  isAndroidSafariDisplayEnabled,
  androidSafariDisplayPresentation,
  isAndroidSafariClassEnabled,
  androidSafariClassPresentation,
};
