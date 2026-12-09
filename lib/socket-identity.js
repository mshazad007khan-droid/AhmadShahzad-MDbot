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

module.exports = { getSocketBrowser, resolveIdentity };
