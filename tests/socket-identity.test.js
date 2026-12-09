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
const { getSocketBrowser, resolveIdentity } = require('../lib/socket-identity');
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
