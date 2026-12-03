// v21: 401 burst dedupe + channel-follow band socket guard (static checks on main.js)
const fs = require('fs'), path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('PASS:', n); } else { fail++; console.log('FAIL:', n); } };
ok('last401At map declared', /const last401At = new Map\(\)/.test(s));
ok('401 burst (<20s) not counted', s.includes('_burst401') && s.includes('< 20000'));
ok('last401At cleared on open + reset', (s.match(/last401At\.delete/g) || []).length >= 2);
ok('socketIsOpen helper', s.includes('function socketIsOpen('));
ok('auto-follow stops on closed socket', (s.match(/Auto-follow ruk gaya/g) || []).length >= 4);
ok('refollowTick only open sockets', s.includes('isNumberAlreadyConnected(n) && socketIsOpen(sk)'));
ok('verify-401 line is warning not error', s.includes("wasPaired ? 'warning' : 'error'"));
console.log(`\nV21: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
