const { cmd } = require('../ahmadcore');
const { isOwner, cleanNumber } = require('../lib/premium-check');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { PromoPremium } = require('../lib/database');

const ownerOnly = (ctx) => isOwner(ctx);
const deny = (ctx) => ctx.reply('⛔ Owner only — use the WhatsApp account paired to this bot.');

cmd({ pattern: 'ownerhelp', alias: ['ownercommands', 'ohhelp'], desc: 'Owner: list owner panel commands', category: 'owner', react: '👑', filename: __filename }, async (conn, mek, m, ctx) => {
  if (!ownerOnly(ctx)) return deny(ctx);
  return ctx.reply([
    '👑 *𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃 — OWNER COMMANDS*', '',
    '*Dashboard & health*', '• .ownerhub — dashboard', '• .bothealth — runtime health', '• .pluginscan — plugin file scan', '• .usagestats — command/category stats', '',
    '*Control*', '• .botpause / .botresume', '• .maintenance on/off', '• .botnotice <text|clear>', '• .setprefix !', '',
    '*Messaging*', '• .sendto <number> <message>', '• .broadcast2 <message> (groups)', '• .forwardall (reply to a message)', '',
    '⚠️ Use broadcast tools only for appropriate chats and avoid unsolicited bulk messages.'
  ].join('\n'));
});

cmd({ pattern: 'bothealth', alias: ['healthcheck', 'amanhealth'], desc: 'Owner: detailed runtime health', category: 'owner', react: '🩺', filename: __filename }, async (conn, mek, m, ctx) => {
  if (!ownerOnly(ctx)) return deny(ctx);
  const mem = process.memoryUsage();
  const seconds = Math.floor(process.uptime());
  const pluginsDir = path.join(__dirname);
  let pluginCount = 0;
  try { pluginCount = ['plugins', 'plugins2', 'plugins3'].map(n => path.join(pluginsDir, '..', n)).reduce((n, d) => n + (fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.js')).length : 0), 0); } catch {}
  const sockets = global.activeSockets instanceof Map ? global.activeSockets : new Map();
  const live = [...sockets.values()].filter(s => s && s.user).length;
  const dbState = (() => { try { return require('mongoose').connection.readyState; } catch { return -1; } })();
  const dbLabel = ({ 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' })[dbState] || 'unknown';
  return ctx.reply([
    '🩺 *𝐀𝐡𝐦𝐚𝐝𝐒𝐡𝐚𝐡𝐳𝐚𝐝-𝐌𝐃*', '',
    `• Node.js: ${process.version}`, `• Uptime: ${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`,
    `• Process RAM: ${(mem.rss / 1048576).toFixed(1)} MB`, `• Heap used: ${(mem.heapUsed / 1048576).toFixed(1)} MB`,
    `• Plugins: ${pluginCount}`, `• Active sockets: ${live}`, `• MongoDB: ${dbLabel}`,
    `• Pause flag: ${global.botPaused ? 'ON' : 'OFF'}`, `• Maintenance: ${global.maintenance ? 'ON' : 'OFF'}`
  ].join('\n'));
});

cmd({ pattern: 'pluginscan', alias: ['plugincheck'], desc: 'Owner: list plugin files and sizes', category: 'owner', react: '🧩', filename: __filename }, async (conn, mek, m, ctx) => {
  if (!ownerOnly(ctx)) return deny(ctx);
  try {
    const dirs = ['plugins', 'plugins2', 'plugins3'].map(n => path.join(__dirname, '..', n)).filter(d => fs.existsSync(d));
    const entries = dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.js')).map(f => ({ f, p: path.join(d, f) })));
    const files = entries.map(e => e.f).sort();
    const totalBytes = entries.reduce((sum, e) => sum + fs.statSync(e.p).size, 0);
    const unusual = files.filter(f => f.endsWith('.js.js') || f.startsWith('.'));
    return ctx.reply([
      '🧩 *PLUGIN FILE SCAN*', '',
      `• Plugin JS files: ${files.length}`, `• Total source size: ${(totalBytes / 1024).toFixed(1)} KB`,
      `• Unusual filenames: ${unusual.length ? unusual.join(', ') : 'none detected'}`, '',
      '*First 35 files:*', ...files.slice(0, 35).map(f => `• ${f}`),
      files.length > 35 ? `…and ${files.length - 35} more.` : ''
    ].filter(Boolean).join('\n'));
  } catch (e) { return ctx.reply(`❌ Plugin scan failed: ${e.message}`); }
});


console.log('[AHMAD SHAHZAD] Extra owner panel commands loaded');
