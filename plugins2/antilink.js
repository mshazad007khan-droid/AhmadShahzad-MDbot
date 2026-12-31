const { cmd } = require('../ahmadcore');
const fs = require('fs-extra');
const path = require('path');
const settingsStore = require('../lib/settings-store');   // Mongo State v1: antilink settings MongoDB mein bhi

// Persistent per-group AntiLink settings.
const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'antilink.json');
fs.ensureDirSync(DATA_DIR);

function loadStore() {
  const v = settingsStore.loadJson(DATA_FILE, {});
  return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
}

let store = loadStore();
try { require('../lib/mongo-state').onSync(() => { store = loadStore(); }); } catch (_) {}
let saveTimer;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const r = settingsStore.saveJson(DATA_FILE, store);
    if (!r.ok) console.error('AntiLink save error:', r.code || '', r.message);
  }, 150);
}

function getConfig(jid) {
  if (!store[jid]) {
    store[jid] = {
      enabled: false,
      action: 'kick', // antilink on = delete+remove
      limit: 3,
      warnings: {},
      whitelist: []
    };
  }
  const c = store[jid];
  c.action = ['delete', 'warn', 'kick'].includes(c.action) ? c.action : 'kick';
  c.antiwarn = Boolean(c.antiwarn);
  c.antiwarnWarnings = c.antiwarnWarnings && typeof c.antiwarnWarnings === 'object' ? c.antiwarnWarnings : {};
  c.limit = Math.max(1, Math.min(20, Number(c.limit) || 3));
  c.whitelist = Array.isArray(c.whitelist) ? c.whitelist.map(x => String(x).toLowerCase()) : [];
  c.warnings = c.warnings && typeof c.warnings === 'object' ? c.warnings : {};
  return c;
}

const LINK_RE = /(?:https?:\/\/|www\.)[^\s]+|(?:wa\.me\/|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|whatsapp\.com\/invite\/|t\.me\/|telegram\.me\/|discord\.gg\/|discord\.com\/invite\/)[^\s]+/i;
const DOMAIN_RE = /^(?:https?:\/\/)?(?:www\.)?([^\s/:?#]+)(?:[/:?#]|$)/i;

function domainsFromText(text) {
  const found = new Set();
  const re = /(?:https?:\/\/|www\.)[^\s]+|(?:wa\.me\/|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|whatsapp\.com\/invite\/|t\.me\/|telegram\.me\/|discord\.gg\/|discord\.com\/invite\/)[^\s]+/gi;
  for (const match of String(text || '').matchAll(re)) {
    let value = match[0].replace(/[),.!?;]+$/g, '');
    if (/^wa\.me\//i.test(value)) value = 'https://' + value;
    else if (/^(?:chat\.whatsapp|whatsapp\.com|t\.me|telegram\.me|discord\.gg|discord\.com)/i.test(value)) value = 'https://' + value;
    const m = value.match(DOMAIN_RE);
    if (m) found.add(m[1].toLowerCase());
  }
  return [...found];
}

function isWhitelisted(domains, whitelist) {
  return domains.some(d => whitelist.some(w => d === w || d.endsWith('.' + w)));
}

function isProtected(sender, isOwner, isAdmins) {
  return Boolean(isOwner || isAdmins || String(sender || '').includes('status@broadcast'));
}

function statusText(from, c) {
  return [
    '🛡️ *𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 ANTILINK*',
    '',
    `• Status: *${c.enabled ? 'ON' : 'OFF'}*`,
    `• Action: *${c.action.toUpperCase()}*`,
    `• Warning limit: *${c.limit}*`,
    `• Whitelist: *${c.whitelist.length ? c.whitelist.join(', ') : 'None'}*`,
    '',
    'Commands:',
    '`.antilink on` / `.antilink off`',
    '`.antilink action delete|warn|kick`',
    '`.antilink limit 3`',
    '`.antilink whitelist add domain.com`',
    '`.antilink whitelist remove domain.com`',
    '`.antilink whitelist list`',
    '`.antilink reset`'
  ].join('\n');
}

async function requireGroupAdmin(reply, isGroup, isAdmins) {
  if (!isGroup) { await reply('❌ This command only works in a group.'); return false; }
  if (!isAdmins) { await reply('❌ Only group admins can change AntiLink settings.'); return false; }
  return true;
}

cmd({
  pattern: 'antilink',
  alias: ['antilinkstatus', 'antilinksettings'],
  desc: 'Configure group AntiLink protection',
  category: 'group',
  react: '🛡️',
  filename: __filename
}, async (conn, mek, m, ctx) => {
  const { from, args, q, reply, isGroup, isAdmins, isOwner } = ctx;
  if (!isGroup) return reply('❌ This command only works in a group.');
  const c = getConfig(from);
  const sub = String(args[0] || '').toLowerCase();

  if (!sub || sub === 'status') return reply(statusText(from, c));
  if (!isOwner && !isAdmins) return reply('❌ Only group admins can change AntiLink settings.');

  if (sub === 'on' || sub === 'enable') {
    c.enabled = true; c.action = 'kick'; c.antiwarn = false; saveStore();
    return reply('✅ *AntiLink enabled.*\nNormal members posting links will be handled automatically.');
  }
  if (sub === 'off' || sub === 'disable') {
    c.enabled = false; saveStore();
    return reply('✅ *AntiLink disabled.*');
  }
  if (sub === 'action') {
    const action = String(args[1] || '').toLowerCase();
    if (!['delete', 'warn', 'kick'].includes(action)) return reply('❌ Use: `.antilink action delete|warn|kick`');
    c.action = action; saveStore();
    return reply(`✅ AntiLink action set to *${action.toUpperCase()}*.`);
  }
  if (sub === 'limit') {
    const n = Number(args[1]);
    if (!Number.isInteger(n) || n < 1 || n > 20) return reply('❌ Warning limit must be between 1 and 20.');
    c.limit = n; saveStore();
    return reply(`✅ Warning limit set to *${n}*.`);
  }
  if (sub === 'reset') {
    delete store[from]; saveStore();
    return reply('♻️ AntiLink settings reset to defaults (OFF / DELETE / 3 warnings).');
  }
  if (sub === 'whitelist') {
    const op = String(args[1] || '').toLowerCase();
    const domain = String(args[2] || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    if (op === 'list') return reply(`📋 *Whitelisted domains:*\n${c.whitelist.length ? c.whitelist.map(x => `• ${x}`).join('\n') : '• None'}`);
    if (!domain || !/^[a-z0-9.-]+$/.test(domain)) return reply('❌ Example: `.antilink whitelist add youtube.com`');
    if (op === 'add') {
      if (!c.whitelist.includes(domain)) c.whitelist.push(domain);
      saveStore(); return reply(`✅ Added *${domain}* to AntiLink whitelist.`);
    }
    if (op === 'remove' || op === 'del') {
      c.whitelist = c.whitelist.filter(x => x !== domain);
      saveStore(); return reply(`✅ Removed *${domain}* from AntiLink whitelist.`);
    }
    return reply('❌ Use: `.antilink whitelist add|remove|list domain.com`');
  }

  return reply(statusText(from, c));
});

// Event handler: automatically inspect normal text messages in groups.
cmd({
  on: 'body',
  allowUnprefixedInGroups: true,
  dontAddCommandList: true,
  filename: __filename
}, async (conn, mek, m, ctx) => {
  const { from, body, isGroup, sender, isAdmins, isOwner, isBotAdmins, reply, groupMetadata } = ctx;
  if (!isGroup || !body) return;

  const c = getConfig(from);
  if (!c.enabled && !c.antiwarn) return;
  if (isProtected(sender, isOwner, isAdmins)) return;
  global.__alHandled = global.__alHandled || new Set();
  const _k = from + '|' + (mek.key && mek.key.id);
  if (global.__alHandled.has(_k)) return;
  global.__alHandled.add(_k);
  if (global.__alHandled.size > 2000) global.__alHandled.delete(global.__alHandled.values().next().value);

  const domains = domainsFromText(body);
  if (!domains.length || isWhitelisted(domains, c.whitelist)) return;

  // Do not attempt moderation if the bot cannot manage messages/members.
  if (!isBotAdmins) return reply('⚠️ AntiLink is ON, but I need group-admin permission to remove link messages.');

  try {
    await conn.sendMessage(from, { delete: mek.key });
  } catch (e) {
    console.error('AntiLink delete error:', e.message);
  }

  const user = sender || mek.key?.participant || from;
  const tag = '@' + String(user).split('@')[0];
  c.warnings[user] = (Number(c.warnings[user]) || 0) + 1;
  const count = c.warnings[user];
  saveStore();

  const meta = groupMetadata || {};
  const communityJid = meta.linkedParent || meta.parentGroupJid || (meta.isCommunityAnnounce ? from : null);
  const removeUser = async () => {
    if (communityJid && typeof conn.communityParticipantsUpdate === 'function') {
      try { await conn.communityParticipantsUpdate(communityJid, [user], 'remove'); return; } catch (e) { console.error('Community remove error:', e.message); }
    }
    await conn.groupParticipantsUpdate(communityJid || from, [user], 'remove');
  };
  if (c.antiwarn) {
    c.antiwarnWarnings[user] = (Number(c.antiwarnWarnings[user]) || 0) + 1;
    const wc = c.antiwarnWarnings[user]; saveStore();
    if (wc >= 3) {
      try { await removeUser(); } catch (e) { console.error('AntiWarn remove error:', e.message); }
      delete c.antiwarnWarnings[user]; saveStore();
      return reply(`⛔ ${tag} 3 warnings ke baad remove ho gaya.`, { mentions: [user] });
    }
    return reply(`⚠️ ${tag} link delete ho gaya. Warning *${wc}/3* — teesri baar remove ho jao ge.`, { mentions: [user] });
  }
  if (communityJid) {
    try { await removeUser(); } catch (e) { console.error('AntiLink community remove error:', e.message); }
    return reply(`⛔ ${tag} community mein link bhejne par remove ho gaya.`, { mentions: [user] });
  }

  if (c.action === 'delete') {
    return reply(`🚫 ${tag} links are not allowed here.\n🛡️ Message removed.`, { mentions: [user] });
  }

  if (c.action === 'warn') {
    if (count >= c.limit) {
      try { await conn.groupParticipantsUpdate(from, [user], 'remove'); }
      catch (e) { console.error('AntiLink kick error:', e.message); }
      delete c.warnings[user]; saveStore();
      return reply(`⛔ ${tag} reached the AntiLink warning limit and was removed.`, { mentions: [user] });
    }
    return reply(`⚠️ ${tag} please don't send links.\nWarning: *${count}/${c.limit}*`, { mentions: [user] });
  }

  if (c.action === 'kick') {
    try { await conn.groupParticipantsUpdate(from, [user], 'remove'); }
    catch (e) { console.error('AntiLink kick error:', e.message); }
    return reply(`⛔ ${tag} was removed for posting a link.`, { mentions: [user] });
  }
});

// Clear stored warning count for a quoted/mentioned member.
cmd({
  pattern: 'antilinkreset',
  alias: ['alreset'],
  desc: 'Reset AntiLink warnings for a member',
  category: 'group',
  react: '♻️',
  filename: __filename
}, async (conn, mek, m, { from, reply, isGroup, isAdmins, mentionedJid, quotedTarget }) => {
  if (!isGroup) return reply('❌ This command only works in a group.');
  if (!isAdmins) return reply('❌ Only group admins can use this command.');
  const target = (mentionedJid && mentionedJid[0]) || quotedTarget;
  if (!target) return reply('❌ Reply to a member or mention them.');
  const c = getConfig(from);
  delete c.warnings[target];
  saveStore();
  return reply(`✅ AntiLink warnings reset for @${target.split('@')[0]}.`, { mentions: [target] });
});


cmd({
  pattern: 'antiwarn',
  desc: 'Link delete + 3 warnings, teesri baar remove',
  category: 'group',
  react: '⚠️',
  filename: __filename
}, async (conn, mek, m, ctx) => {
  const { from, args, reply, isGroup, isAdmins, isOwner } = ctx;
  if (!isGroup) return reply('❌ This command only works in a group.');
  const c = getConfig(from);
  const sub = String(args[0] || 'status').toLowerCase();
  if (sub === 'status') return reply(`⚠️ *AntiWarn:* ${c.antiwarn ? 'ON' : 'OFF'}\nLink delete hoga, warn 1/3, 2/3, teesri baar remove.`);
  if (!isOwner && !isAdmins) return reply('❌ Only group admins can change AntiWarn settings.');
  if (sub === 'on' || sub === 'enable') { c.antiwarn = true; c.enabled = false; saveStore(); return reply('✅ *AntiWarn enabled.* Link delete + warn 1/3, 2/3, teesri baar remove.'); }
  if (sub === 'off' || sub === 'disable') { c.antiwarn = false; saveStore(); return reply('✅ *AntiWarn disabled.*'); }
  return reply('Use: `.antiwarn on|off|status`');
});
