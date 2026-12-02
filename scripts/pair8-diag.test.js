// scripts/pair8-diag.test.js — PAIR8 mock tests (koi network / Baileys / Railway nahi).
//
// Kya test karta hai:
//  isPairCodeFixed (lib/pairing-timeout.js se): env PAIR_CODE_FIXED='1' par true,
//  unset / '0' / 'true' / ' 1' / khaali par false — sirf sakht '1' hi true.
//  Plus static check: main.js /api/diag response mein pairCodeFixed field
//  isPairCodeFixed() se aata hai (boolean hi, code ki value kabhi nahi).
//  Test mein koi code value nahi likhi — sirf boolean logic.
//
// Chalane ke liye:  node scripts/pair8-diag.test.js   (exit 0 = sab pass)
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isPairCodeFixed } = require('../lib/pairing-timeout');

let passed = 0;
function ok(name, cond) {
    assert.ok(cond, name);
    passed++;
    console.log(`PASS: ${name}`);
}

const KEY = 'PAIR_CODE_FIXED';
const hadEnv = Object.prototype.hasOwnProperty.call(process.env, KEY);
const savedEnv = process.env[KEY];
function setEnv(v) {
    if (v === undefined) delete process.env[KEY];
    else process.env[KEY] = v;
}
try {
    setEnv('1');
    ok("PAIR8-1 fixed: env='1' par true", isPairCodeFixed() === true);
    setEnv(undefined);
    ok('PAIR8-2 fixed: env unset par false', isPairCodeFixed() === false);
    setEnv('0');
    ok("PAIR8-3 fixed: env='0' par false", isPairCodeFixed() === false);
    setEnv('');
    ok("PAIR8-4 fixed: env khaali par false", isPairCodeFixed() === false);
    setEnv('true');
    ok("PAIR8-5 fixed: env='true' par false (sirf sakht '1')", isPairCodeFixed() === false);
    setEnv(' 1');
    ok("PAIR8-6 fixed: env=' 1' (space) par false", isPairCodeFixed() === false);
    setEnv('1');
    ok('PAIR8-7 fixed: dobara set karne par phir true (live read)', isPairCodeFixed() === true);
    // Return type hamesha boolean ho — diag JSON mein true/false hi jaye.
    setEnv('1');
    ok('PAIR8-8 fixed: return type boolean', typeof isPairCodeFixed() === 'boolean');
    setEnv(undefined);
    ok('PAIR8-9 fixed: unset par bhi return type boolean', typeof isPairCodeFixed() === 'boolean');

    // Static check: /api/diag mein field maujood hai aur helper se aata hai.
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    ok('PAIR8-10 diag: main.js mein "pairCodeFixed: isPairCodeFixed()," maujood', mainSrc.includes('pairCodeFixed: isPairCodeFixed(),'));
    // Field sirf ek dafa ho — duplicate field se confusion na ho.
    ok('PAIR8-11 diag: pairCodeFixed field sirf ek dafa', mainSrc.split('pairCodeFixed:').length === 2);
    // Diag response mein code ki value kabhi expose na ho — field ke aas-paas
    // koi fixed-code constant ka naam nahi aana chahiye.
    const diagIdx = mainSrc.indexOf('pairCodeFixed: isPairCodeFixed(),');
    const diagCtx = mainSrc.slice(Math.max(0, diagIdx - 400), diagIdx + 100);
    ok('PAIR8-12 diag: pairCodeFixed ke aas-paas koi code value/constant nahi', !/FIXED_PAIR_CODE|AHMAD/.test(diagCtx));
} finally {
    if (hadEnv) process.env[KEY] = savedEnv;
    else delete process.env[KEY];
}

console.log(`\nPAIR8: ${passed}/12 assertions passed`);
