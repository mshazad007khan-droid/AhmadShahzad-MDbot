'use strict';
// tests/socket-identity.test.js — Android identity helper.
// Baileys ko stub karte hain (Module._load) taake test node_modules ke
// baghair bhi chale; stub ke tuples ASAL rc14 wale hain (browser-utils.js
// se verify kiye hue), aur ek test asal package se bhi milata hai jab
// wo resolvable ho.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const FAKE_BROWSERS = {
  android: (b) => [b, 'Android', ''],
  ubuntu: (b) => ['Ubuntu', b, '22.04.4'],
  macOS: (b) => ['Mac OS', b, '14.4.1'],
  windows: (b) => ['Windows', b, '10.0.22631'],
};
const origLoad = Module._load;
function stubBaileys() {
  Module._load = function (req, ...rest) {
    if (req === '@whiskeysockets/baileys') return { Browsers: FAKE_BROWSERS };
    return origLoad.call(this, req, ...rest);
  };
}
function unStub() { Module._load = origLoad; }

stubBaileys();
const { getSocketBrowser, resolveIdentity, isDynamicPairEnabled, selectSocketIdentity, isAndroidSafariDisplayEnabled, androidSafariDisplayPresentation, isAndroidSafariClassEnabled, androidSafariClassPresentation } = require('../lib/socket-identity');
unStub();

function withEnv(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, 'WA_IDENTITY');
  const prev = process.env.WA_IDENTITY;
  if (value === undefined) delete process.env.WA_IDENTITY;
  else process.env.WA_IDENTITY = value;
  try { fn(); } finally {
    if (had) process.env.WA_IDENTITY = prev;
    else delete process.env.WA_IDENTITY;
  }
}

function withEnvs(values, fn) {
  const prev = {};
  for (const [key, value] of Object.entries(values)) {
    prev[key] = {
      had: Object.prototype.hasOwnProperty.call(process.env, key),
      value: process.env[key],
    };
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { fn(); } finally {
    for (const [key, old] of Object.entries(prev)) {
      if (old.had) process.env[key] = old.value;
      else delete process.env[key];
    }
  }
}

test('default (koi env nahi) = Android tuple', () => {
  withEnv(undefined, () => {
    assert.equal(resolveIdentity(), 'android');
    assert.deepEqual(getSocketBrowser(), ['Chrome', 'Android', '']);
  });
});

test('WA_IDENTITY=ubuntu = Ubuntu Chrome tuple', () => {
  withEnv('ubuntu', () => {
    assert.equal(resolveIdentity(), 'ubuntu');
    assert.deepEqual(getSocketBrowser(), ['Ubuntu', 'Chrome', '22.04.4']);
  });
});

test('WA_IDENTITY=macos = Mac OS tuple', () => {
  withEnv('macos', () => {
    assert.equal(resolveIdentity(), 'macos');
    assert.deepEqual(getSocketBrowser(), ['Mac OS', 'Chrome', '14.4.1']);
  });
});

test('WA_IDENTITY=bogus = safe default Android (crash nahi)', () => {
  withEnv('bogus', () => {
    assert.equal(resolveIdentity(), 'android');
    assert.deepEqual(getSocketBrowser(), ['Chrome', 'Android', '']);
  });
});

test('explicit arg env se upar (case-insensitive)', () => {
  withEnv('android', () => {
    assert.equal(resolveIdentity('UBUNTU'), 'ubuntu');
    assert.deepEqual(getSocketBrowser('Ubuntu'), ['Ubuntu', 'Chrome', '22.04.4']);
  });
});

test('dynamic gate OFF = purana WA_IDENTITY path bilkul waisa hi', () => {
  withEnvs({ WA_DYNAMIC_PAIR: undefined, WA_IDENTITY: undefined }, () => {
    assert.equal(isDynamicPairEnabled(), false);
    assert.deepEqual(selectSocketIdentity({ genuinelyPaired: false }), {
      dynamic: false,
      identity: 'android',
      browser: ['Chrome', 'Android', ''],
      reason: 'gate-off',
    });
  });
  withEnvs({ WA_DYNAMIC_PAIR: '0', WA_IDENTITY: 'ubuntu' }, () => {
    assert.equal(isDynamicPairEnabled(), false);
    assert.deepEqual(selectSocketIdentity({ genuinelyPaired: false }), {
      dynamic: false,
      identity: 'ubuntu',
      browser: ['Ubuntu', 'Chrome', '22.04.4'],
      reason: 'gate-off',
    });
  });
});

test('dynamic gate ON + unregistered = Safari pair tuple', () => {
  withEnvs({ WA_DYNAMIC_PAIR: '1', WA_IDENTITY: undefined }, () => {
    assert.equal(isDynamicPairEnabled(), true);
    assert.deepEqual(selectSocketIdentity({ genuinelyPaired: false }), {
      dynamic: true,
      identity: 'safari-pair',
      browser: ['Mac OS', 'Safari', '14.4.1'],
      reason: 'unregistered',
    });
  });
});

test('dynamic gate ON + genuinely paired = hamesha Android (session switch nahi)', () => {
  withEnvs({ WA_DYNAMIC_PAIR: '1', WA_IDENTITY: 'ubuntu' }, () => {
    assert.deepEqual(selectSocketIdentity({ genuinelyPaired: true }), {
      dynamic: true,
      identity: 'android',
      browser: ['Chrome', 'Android', ''],
      reason: 'paired',
    });
  });
});

test('MACOS UA patch group v26: default ON, WA_DYNAMIC_PAIR=0 se band', () => {
  const { GROUPS } = require('../scripts/patch-baileys');
  const group = GROUPS.find((g) => g.id === 'pair-dynamic-macos-ua');
  assert.ok(group, 'pair-dynamic-macos-ua group maujood ho');
  withEnvs({ WA_DYNAMIC_PAIR: undefined, BAILEYS_PAIR_WEB_IDENTITY: undefined }, () => {
    assert.equal(group.skip(), false);
  });
  withEnvs({ WA_DYNAMIC_PAIR: '0', BAILEYS_PAIR_WEB_IDENTITY: undefined }, () => {
    assert.equal(group.skip(), true);
  });
  withEnvs({ WA_DYNAMIC_PAIR: '1', BAILEYS_PAIR_WEB_IDENTITY: undefined }, () => {
    assert.equal(group.skip(), false);
  });
  withEnvs({ WA_DYNAMIC_PAIR: '1', BAILEYS_PAIR_WEB_IDENTITY: '1' }, () => {
    assert.equal(group.skip(), true, 'pair-web-identity ke saath incompatible');
  });
  const patchText = group.edits.map(([, to]) => to).join('\n');
  assert.match(patchText, /Platform\.MACOS/);
  assert.match(patchText, /'Mac'/);
  assert.match(patchText, /14\.4\.1/);
  assert.match(patchText, /23E224/);
  assert.match(patchText, /process\.env\.WA_DYNAMIC_PAIR !== '0'/);
});

test('android-safari-display gate OFF = presentation null (aaj wala behavior)', () => {
  withEnvs({ WA_ANDROID_SAFARI_DISPLAY: undefined, WA_ANDROID_SAFARI_ID: undefined }, () => {
    assert.equal(isAndroidSafariDisplayEnabled(), false);
    assert.equal(androidSafariDisplayPresentation(), null);
  });
  withEnvs({ WA_ANDROID_SAFARI_DISPLAY: '0', WA_ANDROID_SAFARI_ID: '1' }, () => {
    assert.equal(isAndroidSafariDisplayEnabled(), false);
    assert.equal(androidSafariDisplayPresentation(), null);
  });
});

test('android-safari-display gate ON = Safari display, default id 6 (display-consistent)', () => {
  withEnvs({ WA_ANDROID_SAFARI_DISPLAY: '1', WA_ANDROID_SAFARI_ID: undefined }, () => {
    assert.equal(isAndroidSafariDisplayEnabled(), true);
    assert.deepEqual(androidSafariDisplayPresentation(), {
      display: 'Safari (Mac OS)',
      platformId: '6',
    });
  });
});

test('WA_ANDROID_SAFARI_ID=1 = id 1 force; bogus value = default 6', () => {
  withEnvs({ WA_ANDROID_SAFARI_DISPLAY: '1', WA_ANDROID_SAFARI_ID: '1' }, () => {
    assert.deepEqual(androidSafariDisplayPresentation(), {
      display: 'Safari (Mac OS)',
      platformId: '1',
    });
  });
  withEnvs({ WA_ANDROID_SAFARI_DISPLAY: '1', WA_ANDROID_SAFARI_ID: 'bogus' }, () => {
    assert.equal(androidSafariDisplayPresentation().platformId, '6');
  });
});

test('android-safari patch groups sirf gate par chalte hain, runtime env check ke saath', () => {
  const { GROUPS } = require('../scripts/patch-baileys');
  for (const id of ['pair-android-safari-display', 'pair-android-safari-id']) {
    const group = GROUPS.find((g) => g.id === id);
    assert.ok(group, `${id} group maujood ho`);
    withEnvs({ WA_ANDROID_SAFARI_DISPLAY: undefined }, () => {
      assert.equal(group.skip(), true, `${id} gate OFF par skip`);
    });
    withEnvs({ WA_ANDROID_SAFARI_DISPLAY: '1' }, () => {
      assert.equal(group.skip(), false, `${id} gate ON par chale`);
    });
    const patchText = group.edits.map(([, to]) => to).join('\n');
    // Runtime check: patch reh bhi jaye to gate OFF par purana behavior
    assert.match(patchText, /process\.env\.WA_ANDROID_SAFARI_DISPLAY === '1'/);
  }
  const displayText = GROUPS.find((g) => g.id === 'pair-android-safari-display')
    .edits.map(([, to]) => to).join('\n');
  assert.match(displayText, /'Safari \(Mac OS\)'/);
  assert.match(displayText, /BAILEYS_PAIR_DISPLAY === '0'/, 'gate OFF par aaj wala display fallback');
  const idText = GROUPS.find((g) => g.id === 'pair-android-safari-id')
    .edits.map(([, to]) => to).join('\n');
  assert.match(idText, /WA_ANDROID_SAFARI_ID === '1' \? '1' : '6'/);
  assert.match(idText, /BAILEYS_PAIR_SPOOF_ID === '0'/, 'gate OFF par aaj wala id fallback');
});


test('android-safari-class B3 gate OFF = presentation null (aaj wala behavior)', () => {
  withEnvs({ WA_ANDROID_SAFARI_CLASS: undefined, WA_ANDROID_SAFARI_ID: undefined }, () => {
    assert.equal(isAndroidSafariClassEnabled(), false);
    assert.equal(androidSafariClassPresentation(), null);
  });
  withEnvs({ WA_ANDROID_SAFARI_CLASS: '0', WA_ANDROID_SAFARI_ID: '1' }, () => {
    assert.equal(isAndroidSafariClassEnabled(), false);
    assert.equal(androidSafariClassPresentation(), null);
  });
});

test('android-safari-class B3 gate ON = SAFARI class + Mac OS os + Safari display, id 6', () => {
  withEnvs({ WA_ANDROID_SAFARI_CLASS: '1', WA_ANDROID_SAFARI_ID: undefined, WA_ANDROID_SAFARI_DISPLAY: undefined }, () => {
    assert.equal(isAndroidSafariClassEnabled(), true);
    // B3 akela poori presentation deta hai — B1 gate zaroori nahi
    assert.deepEqual(androidSafariClassPresentation(), {
      display: 'Safari (Mac OS)',
      platformId: '6',
      devicePropsPlatformType: 'SAFARI',
      devicePropsOs: 'Mac OS',
    });
  });
  withEnvs({ WA_ANDROID_SAFARI_CLASS: '1', WA_ANDROID_SAFARI_ID: '1' }, () => {
    assert.equal(androidSafariClassPresentation().platformId, '1');
  });
  withEnvs({ WA_ANDROID_SAFARI_CLASS: '1', WA_ANDROID_SAFARI_ID: 'bogus' }, () => {
    assert.equal(androidSafariClassPresentation().platformId, '6');
  });
});

test('android-safari-class patch groups sirf gate par chalte hain, runtime env check ke saath', () => {
  const { GROUPS } = require('../scripts/patch-baileys');
  for (const id of ['pair-android-safari-class', 'pair-android-safari-class-display', 'pair-android-safari-class-id']) {
    const group = GROUPS.find((g) => g.id === id);
    assert.ok(group, `${id} group maujood ho`);
    withEnvs({ WA_ANDROID_SAFARI_CLASS: undefined, BAILEYS_PAIR_WEB_IDENTITY: undefined }, () => {
      assert.equal(group.skip(), true, `${id} gate OFF par skip`);
    });
    withEnvs({ WA_ANDROID_SAFARI_CLASS: '1', BAILEYS_PAIR_WEB_IDENTITY: undefined }, () => {
      assert.equal(group.skip(), false, `${id} gate ON par chale`);
    });
    const patchText = group.edits.map(([, to]) => to).join('\n');
    assert.match(patchText, /process\.env\.WA_ANDROID_SAFARI_CLASS === '1'/, `${id} runtime check`);
  }
  // web-identity ke saath class group incompatible hai
  const classGroup = GROUPS.find((g) => g.id === 'pair-android-safari-class');
  withEnvs({ WA_ANDROID_SAFARI_CLASS: '1', BAILEYS_PAIR_WEB_IDENTITY: '1' }, () => {
    assert.equal(classGroup.skip(), true);
  });
  const classText = classGroup.edits.map(([, to]) => to).join('\n');
  assert.match(classText, /PlatformType\.SAFARI/);
  assert.match(classText, /'Mac OS'/);
  assert.match(classText, /config\.browser\[0\]/, 'gate OFF par aaj wala os fallback');
  assert.match(classText, /getPlatformType\(config\.browser\[1\]\)/, 'gate OFF par aaj wala platformType fallback');
  const displayText = GROUPS.find((g) => g.id === 'pair-android-safari-class-display')
    .edits.map(([, to]) => to).join('\n');
  assert.match(displayText, /'Safari \(Mac OS\)'/);
  assert.match(displayText, /WA_ANDROID_SAFARI_DISPLAY === '1' \|\| process\.env\.WA_ANDROID_SAFARI_CLASS === '1'/, 'B1 ya B3 dono se display');
  assert.match(displayText, /BAILEYS_PAIR_DISPLAY === '0'/, 'dono gate OFF par aaj wala display fallback');
  const idText = GROUPS.find((g) => g.id === 'pair-android-safari-class-id')
    .edits.map(([, to]) => to).join('\n');
  assert.match(idText, /WA_ANDROID_SAFARI_ID === '1' \? '1' : '6'/);
  assert.match(idText, /BAILEYS_PAIR_SPOOF_ID === '0'/, 'dono gate OFF par aaj wala id fallback');
});

test('asal rc14 package ke tuples stub se milte hain (jab resolvable ho)', (t) => {
  let real;
  try {
    real = require('@whiskeysockets/baileys');
  } catch (_) {
    t.skip('baileys yahan installed nahi — bot-audit copy mein chalega');
    return;
  }
  // rc14 browser-utils.js: android tuple JAAN-BOOJH kar ulta hai
  assert.deepEqual(real.Browsers.android('Chrome'), ['Chrome', 'Android', '']);
  assert.deepEqual(real.Browsers.ubuntu('Chrome'), ['Ubuntu', 'Chrome', '22.04.4']);
  // aur Android tuple se platform ANDROID banta hai (browser[1] dekho)
  assert.equal(real.Browsers.android('Chrome')[1], 'Android');
});
