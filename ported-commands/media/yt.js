/**
 * YouTube Downloader Plugin
 * Primary: ytdl-core (direct from YouTube, no third-party API dependency)
 * Fallback: https://backend1.tioo.eu.org (if ytdl-core fails)
 */

const axios = require('axios');
const ytdl = require('@distube/ytdl-core');
const yts = require('yt-search');
const config = require('../../config');

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', c => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
];

async function fetchWithRetry(url, maxRetries = 3, timeout = 15000) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const userAgent = USER_AGENTS[(attempt - 1) % USER_AGENTS.length];
      return await axios.get(url, { timeout, headers: { 'User-Agent': userAgent } });
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) break;
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt - 1) * 1000));
    }
  }
  throw lastError;
}

function isYoutubeUrl(text) {
  const patterns = [
    /youtube\.com\/watch\?v=/,
    /youtu\.be\//,
    /youtube\.com\/shorts\//,
    /youtube\.com\/embed\//,
    /m\.youtube\.com\/watch\?v=/
  ];
  return patterns.some(pattern => pattern.test(text));
}

// v31: .yt ab .video wali mazboot pipeline use karta hai (yt-dlp + clients + cookies + API fallbacks)
const mediaDl = require('../../lib/media-dl');
async function downloadYoutube(url) {
  let meta = { title: 'YouTube Video', author: 'Unknown', thumbnail: null };
  try {
    const r = await Promise.race([yts(url), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 12000))]);
    const v = r && r.videos && r.videos[0];
    if (v) meta = { title: v.title, author: v.author?.name || 'Unknown', thumbnail: v.thumbnail };
  } catch (_) { /* metadata optional */ }
  const { buffer } = await mediaDl.withTimeout(mediaDl.downloadVideo(url, 720), 180000, 'DOWNLOAD_TIMEOUT');
  if (!buffer || !buffer.length) throw new Error('Empty video');
  return { buffer, ...meta };
}

// Search — pehle shared searchYouTube (yt-search + yt-dlp fallback), phir purana yt-search
async function searchYoutube(query) {
  let list = [];
  try { list = await mediaDl.searchYouTube(query); } catch (_) {}
  if (!list || !list.length) {
    const search = await yts(query);
    list = (search && search.videos) || [];
  }
  if (!list.length) throw new Error('No videos found for your query.');
  const top = list[0];
  return { title: top.title, videoUrl: top.url, author: top.author?.name || 'Unknown', thumbnail: top.thumbnail };
}

module.exports = {
  name: 'yt',
  aliases: ['youtube', 'ytdl'],
  category: 'media',
  description: '🎬 Download YouTube videos (supports URL or search query)',
  usage: '.yt <url or search query>',

  async execute(sock, msg, args, extra) {
    const { from, reply, react } = extra;

    const input = args.join(' ').trim();
    if (!input) {
      return reply(`❌ Please provide a YouTube URL or search query.\nExample: ${this.usage}`);
    }

    try {
      await react('⏳');

      let videoInfo;

      if (isYoutubeUrl(input)) {
        videoInfo = await downloadYoutube(input);
      } else {
        const searchInfo = await searchYoutube(input);
        videoInfo = await downloadYoutube(searchInfo.videoUrl);
        if (videoInfo.author === 'Unknown' && searchInfo.author !== 'Unknown') {
          videoInfo.author = searchInfo.author;
        }
        if (!videoInfo.thumbnail) videoInfo.thumbnail = searchInfo.thumbnail;
      }

      let caption = `🎬 *${videoInfo.title}*`;
      if (videoInfo.author && videoInfo.author !== 'Unknown') {
        caption += `\n👤 *Author:* ${videoInfo.author}`;
      }
      caption += `\n\n${config.BOT_NAME}`;

      await sock.sendMessage(from, {
        video: videoInfo.buffer,
        mimetype: 'video/mp4',
        caption: caption
      }, { quoted: msg });

      await react('✅');
    } catch (error) {
      console.error('YouTube plugin error:', error.message);
      let errorMsg = '❌ Failed to download.';
      if (error.message === 'DOWNLOAD_TIMEOUT') errorMsg += ' Download time out ho gaya — dobara try karo.';
      else { let why = ''; try { why = mediaDl.explainError(error, 'ur'); } catch (_) {} errorMsg += why ? `\n\n💡 ${why}` : ` ${error.message}`; }
      await reply(errorMsg);
      await react('❌');
    }
  }
};
