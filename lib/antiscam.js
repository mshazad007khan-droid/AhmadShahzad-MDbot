// lib/antiscam.js — AntiScam v1 (safe process)
// Research: WhatsApp report sirf usi chat se asar karti hai jahan scam/blackmail
// aya ho — report mein us chat ke aakhri 5 messages WhatsApp ko jate hain.
// Jin users ko target ne kabhi message hi nahi kiya, un ki report khaali jati
// hai, aur coordinated mass report / block-unblock repeat Terms ke khilaf hai
// (users ke number ban ho sakte hain). Is liye yahan mass report NAHI hai.
// Safe process: screenshot proof record -> owner verify -> victim ko official
// WhatsApp report + block steps -> verified scammer se bachne ki warning
// selected/sab users ko (report karwane ke liye nahi, hifazat ke liye).
'use strict';
const path = require('path');
const settingsStore = require('./settings-store');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'antiscam-cases.json');
const MAX_KEEP = 100;
const TYPES = ['blackmail', 'scam', 'spam', 'impersonation', 'other'];

let cache = null;
try { require('./mongo-state').onSync(() => { cache = null; }); } catch (_) {}
function load() {
    if (cache) return cache;
    const raw = settingsStore.loadJson(FILE, []);
    cache = Array.isArray(raw) ? raw : [];
    return cache;
}
function save() {
    const r = settingsStore.saveJson(FILE, cache || []);
    return !!(r && r.ok);
}
const digits = (v) => String(v || '').replace(/[^0-9]/g, '');

// Case banao: target number YA channel link lazmi, proof screenshot lazmi.
function createCase(input = {}) {
    const targetNumber = digits(input.targetNumber);
    const channelLink = String(input.channelLink || '').trim().slice(0, 300);
    const victimNumber = digits(input.victimNumber);
    const type = TYPES.includes(input.type) ? input.type : 'scam';
    const description = String(input.description || '').trim().slice(0, 1000);
    const proof = input.proof && input.proof.dataB64 ? {
        kind: 'image', mimetype: String(input.proof.mimetype || 'image/jpeg').slice(0, 60),
        name: String(input.proof.name || 'proof.jpg').slice(0, 120),
        dataB64: String(input.proof.dataB64).replace(/\s/g, '')
    } : null;
    if (!targetNumber && !channelLink) throw new Error('Blackmailer/scammer ka number ya channel link dein.');
    if (targetNumber && (targetNumber.length < 10 || targetNumber.length > 15)) throw new Error('Number sahi likhein (country code ke saath).');
    if (channelLink && !/whatsapp\.com\/channel\//i.test(channelLink) && !/@newsletter$/.test(channelLink)) throw new Error('Channel link sahi nahi hai (whatsapp.com/channel/... wala dein).');
    if (!proof || !proof.dataB64) throw new Error('Screenshot proof lazmi hai — bina proof case nahi bane ga.');
    if (proof.dataB64.length > 11 * 1024 * 1024) throw new Error('Screenshot bohat bara hai (8MB se kam rakhein).');
    if (!description) throw new Error('Thodi tafseel likhein ke hua kya tha.');
    const c = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        createdAt: new Date().toISOString(),
        status: 'pending',           // pending -> verified | rejected
        type, targetNumber, channelLink, victimNumber, description, proof,
        verifiedAt: null, warningSentAt: null, warningTargets: 0
    };
    const all = load();
    all.push(c);
    while (all.length > MAX_KEEP) all.shift();
    save();
    return c;
}
const list = () => load().slice().reverse();
const get = (id) => load().find(x => x.id === id) || null;
function setStatus(id, status) {
    const c = get(id);
    if (!c) return null;
    if (!['pending', 'verified', 'rejected'].includes(status)) throw new Error('Status ghalat hai.');
    c.status = status;
    c.verifiedAt = status === 'verified' ? new Date().toISOString() : c.verifiedAt;
    save();
    return c;
}
function markWarning(id, targets) {
    const c = get(id);
    if (!c) return null;
    c.warningSentAt = new Date().toISOString();
    c.warningTargets = targets;
    save();
    return c;
}
function remove(id) {
    const all = load();
    const i = all.findIndex(x => x.id === id);
    if (i < 0) return false;
    all.splice(i, 1);
    save();
    return true;
}
// Panel list mein proof ka base64 nahi bhejna (bhari hai) — sirf hai/na hai.
function summary(c) {
    return {
        id: c.id, createdAt: c.createdAt, status: c.status, type: c.type,
        targetNumber: c.targetNumber, channelLink: c.channelLink,
        victimNumber: c.victimNumber, description: c.description,
        hasProof: !!(c.proof && c.proof.dataB64),
        verifiedAt: c.verifiedAt, warningSentAt: c.warningSentAt, warningTargets: c.warningTargets || 0
    };
}
// Victim ke liye official steps — yahi report WhatsApp tak asal saboot le jati hai.
function victimGuide(c) {
    const lines = [
        '🛡️ *AntiScam Guide — Official WhatsApp Report*',
        '',
        c.targetNumber ? `Target number: +${c.targetNumber}` : `Target channel: ${c.channelLink}`,
        '',
        '*Pehle saboot sambhalo:*',
        '1. Chat ke screenshot lo — number aur date nazar aye.',
        '2. Chat delete mat karo, report se pehle bilkul nahi.',
        '',
        '*Phir apni usi chat se report karo (yahi asal report hai):*'
    ];
    if (c.channelLink && !c.targetNumber) {
        lines.push(
            '1. Channel kholo, upar channel ke naam par tap karo.',
            '2. Neeche Report channel par tap karo, wajah chuno, Report dabao.',
            '3. Channel unfollow kar do.'
        );
    } else {
        lines.push(
            '1. Us number ki chat kholo.',
            '2. Upar number/naam par tap karo, neeche Report par tap karo.',
            '3. Block wala option bhi tick karo, phir Report dabao.',
            '   (Report mein tumhari chat ke aakhri messages WhatsApp ko jate hain — is liye yehi report sab se mazboot hai.)'
        );
    }
    lines.push(
        '',
        '*Us ke baad:*',
        '• Paisay mange thay to bank ko foran call karo, aur FIA Cyber Crime (complaint.fia.gov.pk) par bhi report karo.',
        '• Dhamki/blackmail hai to qareebi police station mein bhi report karo, screenshot saath le jao.',
        '• Us number ko dobara unblock mat karo, jawab mat do.',
        '',
        '⚠️ Dusre users se report karwana WhatsApp par kaam nahi karta aur un ke number ban ho sakte hain — is liye bot aisa nahi karta.',
        '',
        '— through bot owner · AhmadShahzad-MD'
    );
    return lines.join('\n');
}
// Warning broadcast: users ko hifazat ke liye khabar, report karwane ke liye nahi.
function warningText(c) {
    const who = c.targetNumber ? `+${c.targetNumber}` : c.channelLink;
    const kind = { blackmail: 'blackmail', scam: 'scam/fraud', spam: 'spam', impersonation: 'fake account (kisi aur ke naam par)', other: 'ghalat harkat' }[c.type] || 'scam';
    return [
        '⚠️ *AntiScam Warning*',
        '',
        `Ek user ne proof ke saath report ki hai ke ${who} ${kind} kar raha hai.`,
        '',
        '• Is number/channel se paisay, code ya personal photo/video mat bhejo.',
        '• Agar ye tumhe bhi message kare to jawab mat do — apni chat se Report + Block karo.',
        '• Kisi ke dabao mein aa kar paisay kabhi mat bhejo.',
        '',
        'Apne doston ko bhi bata do taake koi nuqsan na ho.',
        '',
        '— through bot owner · AhmadShahzad-MD'
    ].join('\n');
}
module.exports = { createCase, list, get, setStatus, markWarning, remove, summary, victimGuide, warningText, TYPES };
