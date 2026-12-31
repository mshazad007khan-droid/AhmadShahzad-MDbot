const fs=require('fs'),assert=require('assert');
for(const f of ['plugins/antilink.js','plugins2/antilink.js']){const s=fs.readFileSync(f,'utf8');
assert(s.includes("pattern: 'antiwarn'"));assert(s.includes('communityParticipantsUpdate'));
assert(s.includes("c.action = 'kick'"));assert(s.includes('wc >= 3'));assert(s.includes('Warning *${wc}/3*'));}
assert(fs.readFileSync('main.js','utf8').includes("antiLinkWarn: 'AntiLinkWarn v1'"));
console.log('antilink-antiwarn PASS');
