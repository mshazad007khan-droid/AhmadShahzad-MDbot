// Vip Notify Fix v1 tests (mock, no WhatsApp)
const assert=require('assert'); const fs=require('fs'); const path=require('path');
const R=path.join(__dirname,'..');
const Module=require('module'); const orig=Module._load;
Module._load=function(r,...a){ if(r==='axios')return{get:async()=>({data:{}}),post:async()=>({data:{}})}; if(r==='@whiskeysockets/baileys')return{downloadContentFromMessage:async()=>{throw new Error('stub')},downloadMediaMessage:async()=>Buffer.from('x')}; return orig.call(this,r,...a)};
// 1 flat waveform single line
const chf=require('../lib/chforward');
const w=chf.flatWaveform(); assert.strictEqual(w.length,64); assert.ok([...w].every(v=>v===50),'single line');
(async()=>{
 const c=await chf.buildContent({audioMessage:{ptt:true,seconds:3,waveform:[1,90,5,100]}},async()=>Buffer.from('x'));
 assert.ok([...c.waveform].every(v=>v===50),'buildContent flat');
 // 2 vip getMedia quoted incomplete -> sent registry
 const qm=require('../lib/quoted-media');
 qm.rememberSentMessage({key:{id:'VIP1',remoteJid:'1@s.whatsapp.net'},message:{audioMessage:{url:'u',directPath:'/d',mediaKey:Buffer.from([1]),mimetype:'audio/mpeg'}}});
 const U=require('../lib/v10util');
 // download will fail network-ish; ensure resolve path used via quoted-media directly
 const res=await qm.resolveQuotedMedia({ahmadStore:null},{key:{remoteJid:'1@s.whatsapp.net'},message:{extendedTextMessage:{text:'.vipbassboost',contextInfo:{stanzaId:'VIP1',quotedMessage:{audioMessage:{mimetype:'audio/mpeg'}}}}}},null,{kinds:['audio','video']});
 assert.strictEqual(res.source,'sent-registry'); assert.ok(qm.nodeUsable(res.node));
 assert.ok(fs.readFileSync(path.join(R,'lib/v10util.js'),'utf8').includes('downloadQuotedMedia'));
 assert.ok(fs.readFileSync(path.join(R,'plugins3/vip-commands.js'),'utf8').includes("['audio', 'video'], conn"));
 // 3 notify media store + panel attach + main send
 process.env.DATA_DIR=fs.mkdtempSync('/tmp/nt-');
 delete require.cache[require.resolve('../lib/notify')];
 const ns=require('../lib/notify');
 const it=ns.create('hi',['923'],{kind:'image',mimetype:'image/jpeg',name:'a.jpg',dataB64:Buffer.from('img').toString('base64')});
 assert.strictEqual(ns.summary(it).media,'image'); assert.strictEqual(it.media.kind,'image');
 const panel=fs.readFileSync(path.join(R,'panel.html'),'utf8');
 assert.ok(panel.includes('ntFile')&&panel.includes('Photo/Video attach')&&panel.includes('offline (saved)'));
 const main=fs.readFileSync(path.join(R,'main.js'),'utf8');
 assert.ok(main.includes("vipNotifyFix: 'Vip Notify Fix v1'")&&main.includes('it.media.kind'));
 console.log('vip-notify-fix ALL PASS');
})().catch(e=>{console.error(e);process.exit(1)});
