'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const DEFAULT_OUTPUT_DIR = path.join(os.homedir(), IS_WIN ? 'Videos' : 'Movies', 'DowStream Downloads');
const DEFAULT_HISTORY_FILE = path.join(
  IS_WIN ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')) : path.join(os.homedir(), 'Library', 'Application Support'),
  'DowStream',
  'history.json'
);

const ALLOWED_COOKIE_BROWSERS = new Set(['chrome', 'safari', 'firefox', 'brave', 'edge']);
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function buildVideoEncodeArgs(sampleRate = 48000, useHardware = process.platform === 'darwin') {
  const codecArgs = useHardware
    ? ['-c:v', 'h264_videotoolbox', '-q:v', '68']
    : ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18'];

  return [
    ...codecArgs,
    '-pix_fmt', 'yuv420p',
    '-fps_mode', 'cfr',
    '-c:a', 'aac',
    '-b:a', '256k',
    '-ar', String(sampleRate || 48000),
    '-movflags', '+faststart'
  ];
}

function makeVideoPreset(id, label, title, maxHeight) {
  const heightFilter = maxHeight ? `[height<=${maxHeight}]` : '';
  return {
    id,
    ext: 'mp4',
    label,
    title,
    type: 'video',
    videoArgs: (sampleRate) => buildVideoEncodeArgs(sampleRate),
    ytdlpArgs: () => [
      '-f',
      `bestvideo${heightFilter}[vcodec^=avc1]+bestaudio[acodec^=mp4a]/bestvideo${heightFilter}[ext=mp4]+bestaudio[ext=m4a]/bestvideo${heightFilter}+bestaudio/best${heightFilter}`,
      '--merge-output-format', 'mp4'
    ]
  };
}

const FORMAT_PRESETS = {
  wav: {
    id: 'wav',
    ext: 'wav',
    label: 'WAV',
    title: 'WAV 48kHz PCM',
    type: 'audio',
    audioArgs: (sampleRate) => ['-vn', '-sn', '-dn', '-threads', '0', '-acodec', 'pcm_s16le', '-ar', String(sampleRate || 48000), '-ac', '2'],
    ytdlpArgs: (sampleRate) => [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '-x',
      '--audio-format', 'wav',
      '--postprocessor-args', `ExtractAudio:-ar ${sampleRate || 48000} -ac 2 -acodec pcm_s16le`
    ]
  },
  mp3: {
    id: 'mp3',
    ext: 'mp3',
    label: 'MP3',
    title: 'MP3 320kbps',
    type: 'audio',
    audioArgs: (sampleRate) => ['-vn', '-sn', '-dn', '-threads', '0', '-c:a', 'libmp3lame', '-b:a', '320k', '-ar', String(sampleRate || 48000)],
    ytdlpArgs: (sampleRate) => [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', '0',
      '--postprocessor-args', `ExtractAudio:-ar ${sampleRate || 48000} -b:a 320k`
    ]
  },
  m4a: {
    id: 'm4a',
    ext: 'm4a',
    label: 'M4A',
    title: 'M4A AAC 256k',
    type: 'audio',
    audioArgs: (sampleRate) => ['-vn', '-sn', '-dn', '-threads', '0', '-c:a', 'aac', '-b:a', '256k', '-ar', String(sampleRate || 48000)],
    ytdlpArgs: (sampleRate) => [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '-x',
      '--audio-format', 'm4a',
      '--postprocessor-args', `ExtractAudio:-ar ${sampleRate || 48000} -b:a 256k`
    ]
  },
  flac: {
    id: 'flac',
    ext: 'flac',
    label: 'FLAC',
    title: 'FLAC Lossless',
    type: 'audio',
    audioArgs: (sampleRate) => ['-vn', '-sn', '-dn', '-threads', '0', '-c:a', 'flac', '-ar', String(sampleRate || 48000)],
    ytdlpArgs: (sampleRate) => [
      '-f', 'bestaudio/best',
      '-x',
      '--audio-format', 'flac',
      '--postprocessor-args', `ExtractAudio:-ar ${sampleRate || 48000}`
    ]
  },
  mp4_720: makeVideoPreset('mp4_720', 'MP4 720p', 'MP4 HD 720p (H.264)', 720),
  mp4_1080: makeVideoPreset('mp4_1080', 'MP4 1080p', 'MP4 FHD 1080p (H.264)', 1080),
  mp4_1440: makeVideoPreset('mp4_1440', 'MP4 2K', 'MP4 2K 1440p (H.264 Priority)', 1440),
  mp4_2160: makeVideoPreset('mp4_2160', 'MP4 4K', 'MP4 4K 2160p (H.264 Priority)', 2160),
  mp4_best: makeVideoPreset('mp4_best', 'MP4 Max', 'MP4 Best Quality', 0)
};

function getChildEnv() {
  const env = Object.assign({}, process.env);
  if (!IS_WIN && !env.SSL_CERT_FILE) {
    if (fs.existsSync('/etc/ssl/cert.pem')) {
      env.SSL_CERT_FILE = '/etc/ssl/cert.pem';
    } else if (fs.existsSync('/opt/homebrew/etc/ca-certificates/cert.pem')) {
      env.SSL_CERT_FILE = '/opt/homebrew/etc/ca-certificates/cert.pem';
    }
  }
  return env;
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (!IS_WIN) {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch (_) {
    return false;
  }
}

function findBinary(name, extensionRoot) {
  const exeName = IS_WIN && !name.toLowerCase().endsWith('.exe') ? `${name}.exe` : name;
  const candidates = [];
  if (extensionRoot) {
    candidates.push(path.join(extensionRoot, 'binaries', exeName));
    if (IS_WIN) candidates.push(path.join(extensionRoot, 'binaries', name));
  }
  if (IS_WIN) {
    const localApp = process.env.LOCALAPPDATA || '';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    candidates.push(
      path.join(progFiles, 'SwiftEdit', 'bin', exeName),
      path.join(progFiles, 'ffmpeg', 'bin', exeName),
      path.join('C:\\ffmpeg\\bin', exeName),
      path.join(localApp, 'Microsoft', 'WinGet', 'Links', exeName),
      path.join(os.homedir(), 'scoop', 'shims', exeName)
    );
  } else {
    candidates.push(
      path.join('/opt/homebrew/bin', exeName),
      path.join('/usr/local/bin', exeName),
      path.join('/usr/bin', exeName)
    );
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    candidates.push(path.join(dir, exeName));
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveBinaries(extensionRoot) {
  return {
    ytdlp: findBinary('yt-dlp', extensionRoot),
    ffmpeg: findBinary('ffmpeg', extensionRoot),
    ffprobe: findBinary('ffprobe', extensionRoot),
    node: findBinary('node', extensionRoot)
  };
}

function sanitizeFilename(input) {
  const cleaned = String(input || 'dowstream_media')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'dowstream_media').slice(0, 120);
}

function isUrl(input) {
  return /^https?:\/\//i.test(String(input || '').trim());
}

function isDirectMediaUrl(url) {
  try {
    const u = new URL(String(url || '').trim());
    return /\.(mp3|wav|m4a|aac|flac|ogg|opus|mp4|mov|webm|mkv)$/i.test(u.pathname);
  } catch (_) {
    return false;
  }
}

function extractYouTubeId(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const match = raw.match(/(?:youtube\.com\/(?:watch\?.*v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return match ? match[1] : '';
}

function detectPlatform(url) {
  const raw = String(url || '').toLowerCase();
  if (raw.includes('artlist.io')) return 'Artlist';
  if (extractYouTubeId(url) || raw.includes('youtube.com') || raw.includes('youtu.be')) return 'YouTube';
  if (raw.includes('tiktok.com')) return 'TikTok';
  if (raw.includes('facebook.com') || raw.includes('fb.watch')) return 'Facebook';
  if (raw.includes('instagram.com')) return 'Instagram';
  if (raw.includes('soundcloud.com')) return 'SoundCloud';
  if (isDirectMediaUrl(url)) return 'Direct Media';
  return 'Web Link';
}

function isArtlistPageUrl(url) {
  const raw = String(url || '').toLowerCase();
  return /^https?:\/\/([^/]+\.)?artlist\.io\//i.test(raw) && !isDirectMediaUrl(url);
}

async function inspectArtlistUrl(url) {
  let resp;
  try {
    resp = await httpGetText(url, 5, {
      'Referer': 'https://artlist.io/',
      'Origin': 'https://artlist.io',
      'Accept-Language': 'en-US,en;q=0.9'
    });
  } catch (err) {
    throw new Error(
      'Artlist chặn tải trực tiếp từ HTML (' + (err && err.message ? err.message : 'HTTP error') + '). Hãy bấm nút Bookmarklet "⬇️ Gửi Artlist → DowStream" trên trình duyệt khi đang nghe bài hát, hoặc dán trực tiếp link .aac!'
    );
  }

  if (!resp || resp.status >= 400 || !resp.body) {
    throw new Error(
      'Artlist chặn tải trực tiếp từ HTML (HTTP ' + (resp ? resp.status : 'error') + '). Hãy bấm nút Bookmarklet "⬇️ Gửi Artlist → DowStream" trên trình duyệt khi đang nghe bài hát, hoặc dán trực tiếp link .aac!'
    );
  }

  const normalized = String(resp.body || '').replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const match = normalized.match(/https:\/\/cms-public-artifacts\.artlist\.io\/content\/(?:music|sfx|video)\/[^"'\s<>]+\.(?:aac|mp3|wav|mp4)/i);
  if (!match) {
    throw new Error(
      'Trang Artlist này tải nhạc động bằng JS hoặc bị chặn bot. Hãy bấm nút Bookmarklet "⬇️ Gửi Artlist → DowStream" trên trình duyệt khi đang Play nhạc để gửi thẳng vào Premiere!'
    );
  }

  const mediaUrl = match[0];
  const titleMatch = normalized.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    normalized.match(/<title>([^<]+)<\/title>/i);
  const rawTitle = titleMatch ? titleMatch[1].replace(/\s*[-|•].*Artlist.*$/i, '').trim() : '';
  const fallbackName = decodeURIComponent(path.basename(new URL(mediaUrl).pathname));
  const title = rawTitle || fallbackName;

  return {
    mode: 'video',
    video: {
      id: String(Date.now()),
      youtubeId: '',
      platform: 'Artlist',
      title,
      uploader: 'Artlist.io',
      viewCount: 0,
      duration: 0,
      thumbnail: '',
      webpageUrl: mediaUrl,
      previewAudioUrl: mediaUrl,
      previewVideoUrl: /\.mp4$/i.test(mediaUrl) ? mediaUrl : '',
      isDirectMedia: true
    }
  };
}

function parseDurationTextToSec(text) {
  const raw = String(text || '').trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);
  const parts = raw.split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function normalizeTimestamp(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) return raw;
  if (/^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(raw)) return raw;
  throw new Error(`Thời gian không hợp lệ "${raw}". Hãy nhập dạng 01:30 hoặc số giây (vd 90).`);
}

function normalizeTimeRange(startTime, endTime) {
  const start = normalizeTimestamp(startTime);
  const end = normalizeTimestamp(endTime);
  if (!start && !end) return null;
  return {
    start,
    end,
    ytdlpSection: `*${start || '0'}-${end || 'inf'}`
  };
}

function parseYtdlpProgress(line) {
  const text = String(line || '').trim();
  if (!text) return null;

  const dlMatch = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+~?\s*([^\s]+))?(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/);
  if (dlMatch) {
    return {
      stage: 'downloading',
      percent: Math.min(100, Math.max(0, parseFloat(dlMatch[1]))),
      totalSize: dlMatch[2] || '',
      speed: dlMatch[3] || '',
      eta: dlMatch[4] || ''
    };
  }
  if (/\[ExtractAudio\]|\[Merger\]|\[VideoConvertor\]|\[ModifyChapters\]/.test(text)) {
    return {
      stage: 'converting',
      percent: 96,
      speed: '',
      eta: ''
    };
  }
  return null;
}

function parseFfmpegTimeProgress(line, totalDurationSec) {
  const text = String(line || '').trim();
  if (!text) return null;

  const outTimeUsMatch = text.match(/^out_time_us=(\d+)$/);
  if (outTimeUsMatch && totalDurationSec > 0) {
    const seconds = Number(outTimeUsMatch[1]) / 1000000;
    return {
      stage: 'converting',
      percent: Math.min(99, Math.max(0, Math.round((seconds / totalDurationSec) * 100)))
    };
  }

  const timeMatch = text.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (timeMatch && totalDurationSec > 0) {
    const seconds = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
    return {
      stage: 'converting',
      percent: Math.min(99, Math.max(0, Math.round((seconds / totalDurationSec) * 100)))
    };
  }

  if (text === 'progress=end') {
    return { stage: 'done', percent: 100 };
  }
  return null;
}

function buildFfmpegConvertArgs({ inputPath, outputPath, format = 'wav', sampleRate = 48000, startTime = '', endTime = '' }) {
  const preset = FORMAT_PRESETS[format] || FORMAT_PRESETS.wav;
  const range = normalizeTimeRange(startTime, endTime);
  const codecArgs = preset.type === 'video'
    ? preset.videoArgs(sampleRate)
    : preset.audioArgs(sampleRate);

  const args = ['-y', '-i', inputPath];
  if (range && range.start) args.push('-ss', range.start);
  if (range && range.end) args.push('-to', range.end);
  args.push(...codecArgs, '-progress', 'pipe:1', '-nostats', outputPath);
  return args;
}

function buildYtdlpDownloadArgs({
  url,
  outputTemplate,
  format = 'wav',
  sampleRate = 48000,
  ffmpegPath,
  nodePath,
  startTime = '',
  endTime = '',
  forceCfr = false,
  cookiesBrowser = 'none'
}) {
  const preset = FORMAT_PRESETS[format] || FORMAT_PRESETS.wav;
  const range = normalizeTimeRange(startTime, endTime);

  const args = [
    '--no-playlist',
    '--newline',
    '--progress',
    '--no-mtime',
    '--restrict-filenames',
    '--concurrent-fragments', '8',
    '--socket-timeout', '15',
    '-o', outputTemplate,
    '--print', 'after_move:filepath'
  ];

  if (ffmpegPath) {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }

  if (nodePath) {
    args.push('--js-runtimes', `node:${nodePath}`);
  }

  if (cookiesBrowser && ALLOWED_COOKIE_BROWSERS.has(cookiesBrowser)) {
    args.push('--cookies-from-browser', cookiesBrowser);
  }

  if (range) {
    args.push('--download-sections', range.ytdlpSection, '--force-keyframes-at-cuts');
  }

  args.push(...preset.ytdlpArgs(sampleRate));

  if (preset.type === 'video' && forceCfr) {
    const hwVideo = process.platform === 'darwin'
      ? '-c:v h264_videotoolbox -q:v 68'
      : '-c:v libx264 -preset fast -crf 18';
    args.push(
      '--recode-video', 'mp4',
      '--postprocessor-args',
      `VideoConvertor:${hwVideo} -pix_fmt yuv420p -fps_mode cfr -c:a aac -ar ${sampleRate || 48000} -movflags +faststart`
    );
  }

  args.push(url);
  return args;
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

class CancelError extends Error {
  constructor(message = 'Đã hủy tác vụ.') {
    super(message);
    this.name = 'CancelError';
    this.code = 'E_CANCELED';
  }
}

function isCancelError(err) {
  return Boolean(err && (err.code === 'E_CANCELED' || err.name === 'CancelError'));
}

function createCancelToken() {
  const listeners = new Set();
  const token = {
    canceled: false,
    cancel() {
      if (token.canceled) return;
      token.canceled = true;
      for (const fn of Array.from(listeners)) {
        try { fn(); } catch (_) {}
      }
      listeners.clear();
    },
    onCancel(fn) {
      if (typeof fn !== 'function') return () => {};
      if (token.canceled) {
        try { fn(); } catch (_) {}
        return () => {};
      }
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    throwIfCanceled(msg) {
      if (token.canceled) {
        throw new CancelError(msg || 'Đã hủy tác vụ.');
      }
    }
  };
  return token;
}

function createLineSplitter(onLine) {
  let carry = '';
  return {
    push(chunk) {
      carry += String(chunk || '');
      const parts = carry.split(/\r?\n/);
      carry = parts.pop() || '';
      for (const part of parts) {
        if (typeof onLine === 'function') onLine(part);
      }
    },
    flush() {
      if (carry) {
        const rem = carry;
        carry = '';
        if (typeof onLine === 'function') onLine(rem);
      }
    }
  };
}

function looksLikeAbsolutePath(s) {
  const val = String(s || '').trim();
  if (!val) return false;
  return path.isAbsolute(val) || /^[A-Za-z]:[\\/]/.test(val) || val.startsWith('\\\\');
}

function reserveOutputPath(outputDir, baseName, ext) {
  ensureDir(outputDir);
  const safeBase = sanitizeFilename(baseName);
  let counter = 0;
  while (true) {
    const candidate = counter === 0
      ? path.join(outputDir, `${safeBase}.${ext}`)
      : path.join(outputDir, `${safeBase} (${counter}).${ext}`);
    try {
      const fd = fs.openSync(candidate, 'wx');
      fs.closeSync(fd);
      return candidate;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        counter += 1;
        continue;
      }
      throw err;
    }
  }
}

function uniqueOutputPath(outputDir, baseName, ext) {
  const safeBase = sanitizeFilename(baseName);
  let candidate = path.join(outputDir, `${safeBase}.${ext}`);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(outputDir, `${safeBase} (${counter}).${ext}`);
    counter += 1;
  }
  return candidate;
}

function loadHistory(historyFile = DEFAULT_HISTORY_FILE) {
  try {
    if (!fs.existsSync(historyFile)) return [];
    const raw = fs.readFileSync(historyFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveHistory(items, historyFile = DEFAULT_HISTORY_FILE) {
  ensureDir(path.dirname(historyFile));
  const trimmed = items.slice(0, 100);
  fs.writeFileSync(historyFile, JSON.stringify(trimmed, null, 2), 'utf8');
  return trimmed;
}

function addHistoryEntry(entry, historyFile = DEFAULT_HISTORY_FILE) {
  const items = loadHistory(historyFile).filter((item) => item.filePath !== entry.filePath);
  items.unshift(entry);
  return saveHistory(items, historyFile);
}

function removeHistoryEntry(id, historyFile = DEFAULT_HISTORY_FILE) {
  const items = loadHistory(historyFile).filter((item) => item.id !== id);
  return saveHistory(items, historyFile);
}

function clearHistory(historyFile = DEFAULT_HISTORY_FILE) {
  return saveHistory([], historyFile);
}

function httpGetText(targetUrl, redirectsLeft = 5, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(
      targetUrl,
      {
        headers: Object.assign({
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8'
        }, extraHeaders || {}),
        timeout: 12000
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          res.resume();
          httpGetText(nextUrl, redirectsLeft - 1, extraHeaders).then(resolve, reject);
          return;
        }
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: data, finalUrl: targetUrl }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('Hết thời gian kết nối tới trang web.')));
    req.on('error', reject);
  });
}

function extractBalancedJson(html, marker) {
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const start = html.indexOf('{', idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else {
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(start, i + 1));
          } catch (_) {
            return null;
          }
        }
      }
    }
  }
  return null;
}

function parseYouTubeSearchHtml(html) {
  const data = extractBalancedJson(html, 'var ytInitialData =');
  if (!data) return [];

  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const items = [];

  for (const section of sections) {
    const contents = section?.itemSectionRenderer?.contents || [];
    for (const entry of contents) {
      const v = entry.videoRenderer;
      if (!v || !v.videoId) continue;
      const title = (v.title?.runs || []).map((r) => r.text).join('') || 'Untitled';
      const channel = (v.ownerText?.runs || []).map((r) => r.text).join('') || 'YouTube';
      const durText = v.lengthText?.simpleText || '';
      const viewsText = v.viewCountText?.simpleText || '';
      const viewsNum = Number(viewsText.replace(/[^\d]/g, '')) || 0;
      const thumbs = v.thumbnail?.thumbnails || [];
      const thumb = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

      items.push({
        id: v.videoId,
        title,
        uploader: channel,
        viewCount: viewsNum,
        duration: parseDurationTextToSec(durText),
        thumbnail: thumb,
        webpageUrl: `https://www.youtube.com/watch?v=${v.videoId}`
      });
      if (items.length >= 12) return items;
    }
  }
  return items;
}

async function fastYouTubeSearch(query) {
  const { body } = await httpGetText(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`);
  return parseYouTubeSearchHtml(body);
}

async function fastYouTubeInspect(url) {
  const ytId = extractYouTubeId(url);
  if (!ytId) return null;
  const watchUrl = `https://www.youtube.com/watch?v=${ytId}`;
  const { body } = await httpGetText(watchUrl);
  const player = extractBalancedJson(body, 'var ytInitialPlayerResponse =');
  const details = player && player.videoDetails;
  if (!details) return null;

  const thumbs = details.thumbnail?.thumbnails || [];
  const thumb = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;

  return {
    id: ytId,
    youtubeId: ytId,
    platform: 'YouTube',
    title: details.title || 'YouTube Video',
    uploader: details.author || 'YouTube',
    viewCount: Number(details.viewCount) || 0,
    duration: Number(details.lengthSeconds) || 0,
    thumbnail: thumb,
    webpageUrl: watchUrl,
    previewAudioUrl: '',
    previewVideoUrl: ''
  };
}

function getFileDurationSec(ffprobePath, inputPath, cancelToken) {
  return new Promise((resolve) => {
    if (!ffprobePath || (cancelToken && cancelToken.canceled)) {
      resolve(0);
      return;
    }
    let settled = false;
    let offCancel = () => {};
    const done = (val) => {
      if (settled) return;
      settled = true;
      offCancel();
      resolve(val);
    };
    const child = execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', inputPath],
      { timeout: 10000 },
      (err, stdout) => {
        if (err || (cancelToken && cancelToken.canceled)) {
          done(0);
          return;
        }
        const val = parseFloat(String(stdout || '').trim());
        done(Number.isFinite(val) ? val : 0);
      }
    );
    if (cancelToken && cancelToken.onCancel) {
      offCancel = cancelToken.onCancel(() => {
        try { child.kill('SIGTERM'); } catch (_) {}
        done(0);
      });
    }
  });
}

const STREAM_CACHE_TTL_MS = 10 * 60 * 1000;
const streamCache = new Map();

function getCachedStreams(url) {
  const entry = streamCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > STREAM_CACHE_TTL_MS) {
    streamCache.delete(url);
    return null;
  }
  return entry;
}

function setCachedStreams(url, payload) {
  if (streamCache.size >= 30) {
    const oldestKey = streamCache.keys().next().value;
    if (oldestKey) streamCache.delete(oldestKey);
  }
  streamCache.set(url, Object.assign({ cachedAt: Date.now() }, payload));
}

function runProcessJson(binary, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { maxBuffer: 25 * 1024 * 1024, timeout: timeoutMs, env: getChildEnv() }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || 'Process failed').trim();
        reject(new Error(msg));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (parseErr) {
        reject(new Error(`Không đọc được JSON metadata: ${parseErr.message}`));
      }
    });
  });
}

function pickPreviewUrls(info) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const httpsFormats = formats.filter((f) => f.url && /^https?:/i.test(f.url) && f.protocol !== 'm3u8_native' && f.protocol !== 'm3u8');

  const audioFormat = httpsFormats
    .filter((f) => f.vcodec === 'none' && f.acodec && f.acodec !== 'none')
    .sort((a, b) => {
      const aM4a = a.ext === 'm4a' ? 1 : 0;
      const bM4a = b.ext === 'm4a' ? 1 : 0;
      if (bM4a !== aM4a) return bM4a - aM4a;
      return (b.abr || 0) - (a.abr || 0);
    })[0];

  const progressiveFormat = httpsFormats
    .filter((f) => f.vcodec !== 'none' && f.acodec !== 'none' && (f.ext === 'mp4' || f.ext === 'webm'))
    .sort((a, b) => (b.height || 0) - (a.height || 0))[0];

  return {
    previewAudioUrl: (audioFormat && audioFormat.url) || (progressiveFormat && progressiveFormat.url) || '',
    previewVideoUrl: (progressiveFormat && progressiveFormat.url) || '',
    bestAudio: audioFormat ? {
      url: audioFormat.url,
      ext: audioFormat.ext || 'm4a',
      headers: audioFormat.http_headers || {}
    } : null
  };
}

function normalizeMetadata(info) {
  const previews = pickPreviewUrls(info);
  const webpageUrl = info.webpage_url || info.original_url || info.url || '';
  const thumb = info.thumbnail ||
    (Array.isArray(info.thumbnails) && info.thumbnails.length > 0
      ? info.thumbnails[info.thumbnails.length - 1].url
      : '');

  return {
    id: info.id || String(Date.now()),
    youtubeId: extractYouTubeId(webpageUrl) || (info.extractor_key === 'Youtube' ? info.id : ''),
    platform: detectPlatform(webpageUrl),
    title: info.title || 'Untitled Media',
    uploader: info.channel || info.uploader || 'Unknown creator',
    viewCount: info.view_count || 0,
    duration: info.duration || 0,
    thumbnail: thumb,
    webpageUrl,
    previewAudioUrl: previews.previewAudioUrl,
    previewVideoUrl: previews.previewVideoUrl
  };
}

async function resolveStreamPreview(url, { extensionRoot, cookiesBrowser = 'none' } = {}) {
  if (isDirectMediaUrl(url)) {
    return { previewVideoUrl: url, previewAudioUrl: url, hasCachedAudio: true };
  }

  const cached = getCachedStreams(url);
  if (cached && cached.previewVideoUrl) {
    return {
      previewVideoUrl: cached.previewVideoUrl,
      previewAudioUrl: cached.previewAudioUrl,
      hasCachedAudio: Boolean(cached.bestAudio)
    };
  }

  const bins = resolveBinaries(extensionRoot);
  if (!bins.ytdlp) {
    throw new Error('Không tìm thấy yt-dlp.');
  }

  const args = ['--dump-single-json', '--no-playlist', '--no-warnings'];
  if (bins.node) {
    args.push('--js-runtimes', `node:${bins.node}`);
  }
  if (cookiesBrowser && ALLOWED_COOKIE_BROWSERS.has(cookiesBrowser)) {
    args.push('--cookies-from-browser', cookiesBrowser);
  }
  args.push(url);

  const info = await runProcessJson(bins.ytdlp, args, 35000);
  const picked = pickPreviewUrls(info);
  if (!picked.previewVideoUrl && !picked.previewAudioUrl) {
    throw new Error('Không lấy được URL stream xem trước.');
  }

  setCachedStreams(url, picked);
  return {
    previewVideoUrl: picked.previewVideoUrl || picked.previewAudioUrl,
    previewAudioUrl: picked.previewAudioUrl || picked.previewVideoUrl,
    hasCachedAudio: Boolean(picked.bestAudio)
  };
}

async function inspectMedia(queryOrUrl, { extensionRoot, cookiesBrowser = 'none' } = {}) {
  const input = String(queryOrUrl || '').trim();
  if (!input) {
    throw new Error('Vui lòng nhập từ khóa YouTube hoặc dán link video/nhạc.');
  }

  // Auto-detect any URL (YouTube, TikTok, Facebook, Instagram, SoundCloud, direct media...)
  if (isUrl(input)) {
    if (isDirectMediaUrl(input)) {
      const parsed = new URL(input);
      const name = decodeURIComponent(path.basename(parsed.pathname)) || 'Direct Media';
      return {
        mode: 'video',
        video: {
          id: String(Date.now()),
          youtubeId: '',
          platform: detectPlatform(input),
          title: name,
          uploader: parsed.hostname,
          viewCount: 0,
          duration: 0,
          thumbnail: '',
          webpageUrl: input,
          previewAudioUrl: input,
          previewVideoUrl: /\.(mp4|mov|webm)$/i.test(name) ? input : '',
          isDirectMedia: true
        }
      };
    }

    if (isArtlistPageUrl(input)) {
      return await inspectArtlistUrl(input);
    }

    if (extractYouTubeId(input)) {
      try {
        const fastVideo = await fastYouTubeInspect(input);
        if (fastVideo) {
          return { mode: 'video', video: fastVideo };
        }
      } catch (_) {}
    }

    const bins = resolveBinaries(extensionRoot);
    if (!bins.ytdlp) {
      throw new Error('Không tìm thấy yt-dlp để đọc thông tin link này.');
    }

    const args = ['--dump-single-json', '--no-playlist', '--no-warnings'];
    if (bins.node) args.push('--js-runtimes', `node:${bins.node}`);
    if (cookiesBrowser && ALLOWED_COOKIE_BROWSERS.has(cookiesBrowser)) {
      args.push('--cookies-from-browser', cookiesBrowser);
    }
    args.push(input);

    const data = await runProcessJson(bins.ytdlp, args);
    return { mode: 'video', video: normalizeMetadata(data) };
  }

  // Keyword search -> YouTube directly (< 1s)
  try {
    const fastItems = await fastYouTubeSearch(input);
    if (fastItems.length > 0) {
      return { mode: 'search', items: fastItems };
    }
  } catch (_) {}

  const bins = resolveBinaries(extensionRoot);
  if (!bins.ytdlp) {
    throw new Error('Không tìm thấy yt-dlp trong hệ thống hoặc thư mục binaries/.');
  }

  const searchData = await runProcessJson(bins.ytdlp, [
    '--flat-playlist',
    '--dump-single-json',
    '--no-warnings',
    `ytsearch10:${input}`
  ]);

  const entries = Array.isArray(searchData.entries) ? searchData.entries : [];
  return {
    mode: 'search',
    items: entries.map((entry) => ({
      id: entry.id || '',
      title: entry.title || 'Untitled',
      uploader: entry.channel || entry.uploader || 'YouTube',
      viewCount: entry.view_count || 0,
      duration: entry.duration || 0,
      thumbnail: entry.thumbnail ||
        (Array.isArray(entry.thumbnails) && entry.thumbnails.length
          ? entry.thumbnails[entry.thumbnails.length - 1].url
          : (entry.id ? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg` : '')),
      webpageUrl: entry.url && isUrl(entry.url)
        ? entry.url
        : (entry.id ? `https://www.youtube.com/watch?v=${entry.id}` : '')
    }))
  };
}

function downloadDirectFile(url, destPath, onProgress, customHeaders = {}, redirectsLeft = 5, options = {}) {
  const opts = options || {};
  const cancelToken = opts.cancelToken || null;
  const idleTimeoutMs = Number(opts.idleTimeoutMs) > 0 ? Number(opts.idleTimeoutMs) : 30000;

  if (cancelToken && cancelToken.canceled) {
    return Promise.reject(new CancelError('Đã hủy tác vụ tải xuống.'));
  }

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const autoHeaders = parsed.hostname.toLowerCase().includes('artlist.io')
      ? { Referer: 'https://artlist.io/', Origin: 'https://artlist.io' }
      : {};
    const headers = Object.assign({ 'User-Agent': BROWSER_UA }, autoHeaders, customHeaders || {});
    const partPath = destPath + '.part';
    let settled = false;
    let outStream = null;
    let req = null;
    let activeRes = null;
    let offCancel = () => {};

    const cleanupPart = () => {
      if (outStream) {
        try { outStream.destroy(); } catch (_) {}
        outStream = null;
      }
      if (fs.existsSync(partPath)) {
        try { fs.unlinkSync(partPath); } catch (_) {}
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      offCancel();
      if (req && !req.destroyed) {
        try { req.destroy(); } catch (_) {}
      }
      if (activeRes && !activeRes.destroyed) {
        try { activeRes.destroy(); } catch (_) {}
      }
      cleanupPart();
      reject(err);
    };

    const succeed = (finalFile) => {
      if (settled) return;
      settled = true;
      offCancel();
      resolve(finalFile);
    };

    if (cancelToken && cancelToken.onCancel) {
      offCancel = cancelToken.onCancel(() => {
        fail(new CancelError('Đã hủy tác vụ tải xuống.'));
      });
    }

    req = client.get(url, { headers }, (res) => {
      activeRes = res;
      if (settled) {
        res.resume();
        return;
      }

      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          fail(new Error('Quá nhiều chuyển hướng khi tải file.'));
          return;
        }
        let nextUrl;
        try {
          nextUrl = new URL(res.headers.location, url).toString();
        } catch (uErr) {
          fail(uErr);
          return;
        }
        settled = true;
        offCancel();
        downloadDirectFile(nextUrl, destPath, onProgress, customHeaders, redirectsLeft - 1, opts).then(resolve, reject);
        return;
      }

      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        fail(new Error(`Tải file trực tiếp thất bại (HTTP ${res.statusCode})`));
        return;
      }

      const total = Number(res.headers['content-length'] || 0);
      let downloaded = 0;
      ensureDir(path.dirname(destPath));
      outStream = fs.createWriteStream(partPath);

      res.on('error', (err) => fail(err));
      res.on('aborted', () => fail(new Error('Kết nối tải file bị ngắt giữa chừng.')));
      outStream.on('error', (err) => fail(err));

      res.on('data', (chunk) => {
        if (settled) return;
        downloaded += chunk.length;
        if (total > 0 && typeof onProgress === 'function') {
          onProgress({ stage: 'downloading', percent: Math.round((downloaded / total) * 85), speed: '', eta: '' });
        }
      });

      res.pipe(outStream);
      outStream.on('finish', () => {
        if (settled) return;
        outStream.close((closeErr) => {
          outStream = null;
          if (settled) {
            cleanupPart();
            return;
          }
          if (closeErr) {
            fail(closeErr);
            return;
          }
          if (cancelToken && cancelToken.canceled) {
            fail(new CancelError('Đã hủy tác vụ tải xuống.'));
            return;
          }
          if (total > 0 && downloaded !== total) {
            fail(new Error(`Tải bị ngắt giữa chừng (${downloaded}/${total} bytes)`));
            return;
          }
          try {
            fs.renameSync(partPath, destPath);
            succeed(destPath);
          } catch (renErr) {
            fail(renErr);
          }
        });
      });
    });

    req.setTimeout(idleTimeoutMs, () => {
      const timeoutErr = new Error('Hết thời gian chờ mạng khi tải file.');
      if (req && !req.destroyed) {
        try { req.destroy(timeoutErr); } catch (_) {}
      }
      fail(timeoutErr);
    });

    req.on('error', (err) => fail(err));
  });
}

async function downloadMedia({
  url,
  format = 'wav',
  sampleRate = 48000,
  outputDir = DEFAULT_OUTPUT_DIR,
  titleHint = '',
  thumbnail = '',
  startTime = '',
  endTime = '',
  forceCfr = false,
  cookiesBrowser = 'none',
  extensionRoot,
  historyFile = DEFAULT_HISTORY_FILE,
  cancelToken,
  onProgress,
  onSpawn
}) {
  if (cancelToken && cancelToken.throwIfCanceled) {
    cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
  }
  const bins = resolveBinaries(extensionRoot);
  if (!bins.ffmpeg) {
    throw new Error('Không tìm thấy ffmpeg để convert định dạng.');
  }

  ensureDir(outputDir);
  const preset = FORMAT_PRESETS[format] || FORMAT_PRESETS.wav;

  // Fast cached audio path: if preview preload already resolved bestAudio CDN URL, download directly + ffmpeg convert!
  const cached = getCachedStreams(url);
  if (preset.type === 'audio' && cached && cached.bestAudio && cached.bestAudio.url) {
    const tempExt = `.${cached.bestAudio.ext || 'm4a'}`;
    const rand6 = Math.random().toString(36).slice(2, 8);
    const tempFile = path.join(os.tmpdir(), `dowstream_cached_${Date.now()}_${rand6}${tempExt}`);
    let stage = 'download';
    try {
      await downloadDirectFile(cached.bestAudio.url, tempFile, onProgress, cached.bestAudio.headers, 5, { cancelToken });
      if (cancelToken && cancelToken.throwIfCanceled) cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
      stage = 'convert';
      const result = await convertLocalFile({
        inputPath: tempFile,
        format,
        sampleRate,
        outputDir,
        startTime,
        endTime,
        outputBaseName: titleHint ? sanitizeFilename(titleHint) : undefined,
        extensionRoot,
        historyFile,
        cancelToken,
        onProgress,
        onSpawn
      });
      if (cancelToken && cancelToken.throwIfCanceled) cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
      result.entry.sourceUrl = url;
      result.entry.sourceType = 'download';
      result.entry.thumbnail = thumbnail || '';
      addHistoryEntry(result.entry, historyFile);
      return result;
    } catch (err) {
      if (isCancelError(err) || (cancelToken && cancelToken.canceled) || stage === 'convert') {
        throw err;
      }
      // Fallback transparently to yt-dlp only if cached CDN URL download failed/expired
    } finally {
      if (fs.existsSync(tempFile)) {
        try { fs.unlinkSync(tempFile); } catch (_) {}
      }
    }
  }

  if (isDirectMediaUrl(url)) {
    const parsedDirect = new URL(url);
    const ext = path.extname(parsedDirect.pathname) || '.mp3';
    const rawDirectName = path.basename(parsedDirect.pathname, ext);
    const baseLabel = titleHint
      ? sanitizeFilename(titleHint)
      : sanitizeFilename(rawDirectName || 'dowstream_media');
    const rand6 = Math.random().toString(36).slice(2, 8);
    const tempFile = path.join(os.tmpdir(), `${baseLabel}_${Date.now()}_${rand6}${ext}`);
    try {
      await downloadDirectFile(url, tempFile, onProgress, {}, 5, { cancelToken });
      if (cancelToken && cancelToken.throwIfCanceled) cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
      const result = await convertLocalFile({
        inputPath: tempFile,
        format,
        sampleRate,
        outputDir,
        startTime,
        endTime,
        outputBaseName: baseLabel,
        extensionRoot,
        historyFile,
        cancelToken,
        onProgress,
        onSpawn
      });
      if (cancelToken && cancelToken.throwIfCanceled) cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
      result.entry.title = titleHint || baseLabel;
      result.entry.sourceUrl = url;
      result.entry.sourceType = 'download';
      addHistoryEntry(result.entry, historyFile);
      return result;
    } finally {
      if (fs.existsSync(tempFile)) {
        try { fs.unlinkSync(tempFile); } catch (_) {}
      }
    }
  }

  if (!bins.ytdlp) {
    throw new Error('Không tìm thấy yt-dlp. Hãy kiểm tra phần Cài đặt / Binaries.');
  }
  if (cancelToken && cancelToken.throwIfCanceled) {
    cancelToken.throwIfCanceled('Đã hủy tác vụ tải xuống.');
  }

  const basePattern = titleHint ? sanitizeFilename(titleHint) : '%(title).100s';
  const outputTemplate = path.join(outputDir, `${basePattern} [%(id)s].%(ext)s`);
  const args = buildYtdlpDownloadArgs({
    url,
    outputTemplate,
    format,
    sampleRate,
    ffmpegPath: bins.ffmpeg,
    nodePath: bins.node,
    startTime,
    endTime,
    forceCfr,
    cookiesBrowser
  });

  const startedAt = Date.now();
  const ytId = extractYouTubeId(url);
  const titlePrefix = titleHint ? sanitizeFilename(titleHint) : '';

  return new Promise((resolve, reject) => {
    const env = Object.assign({}, getChildEnv(), { PYTHONIOENCODING: 'utf-8' });
    const child = spawn(bins.ytdlp, args, { env });
    if (typeof onSpawn === 'function') {
      onSpawn(child);
    }

    const offCancel = (cancelToken && cancelToken.onCancel)
      ? cancelToken.onCancel(() => { try { child.kill('SIGTERM'); } catch (_) {} })
      : () => {};

    let finalPath = '';
    let stderrText = '';

    const stdoutSplitter = createLineSplitter((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const prog = parseYtdlpProgress(line);
      if (prog && typeof onProgress === 'function') {
        onProgress(prog);
        return;
      }
      if (looksLikeAbsolutePath(line) && fs.existsSync(line)) {
        finalPath = line;
      }
    });

    const stderrSplitter = createLineSplitter((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      stderrText += `${line}\n`;
      const prog = parseYtdlpProgress(line);
      if (prog && typeof onProgress === 'function') {
        onProgress(prog);
      }
    });

    child.stdout.on('data', (chunk) => stdoutSplitter.push(chunk));
    child.stderr.on('data', (chunk) => stderrSplitter.push(chunk));

    child.on('error', (err) => {
      offCancel();
      reject(err);
    });

    child.on('close', (code, signal) => {
      offCancel();
      stdoutSplitter.flush();
      stderrSplitter.flush();

      if ((cancelToken && cancelToken.canceled) || signal === 'SIGTERM' || signal === 'SIGKILL') {
        reject(new CancelError('Đã hủy tác vụ tải xuống.'));
        return;
      }
      if (code !== 0) {
        reject(new Error(stderrText.trim() || `yt-dlp thoát với mã ${code}`));
        return;
      }
      if (!finalPath || !fs.existsSync(finalPath)) {
        const candidates = fs.readdirSync(outputDir)
          .map((name) => path.join(outputDir, name))
          .filter((p) => {
            if (!p.toLowerCase().endsWith(`.${preset.ext}`)) return false;
            let st;
            try { st = fs.statSync(p); } catch (_) { return false; }
            if (!st.isFile() || st.mtimeMs < startedAt - 2000) return false;
            const bName = path.basename(p, path.extname(p));
            if (ytId) return bName.includes(`[${ytId}]`);
            if (titlePrefix) return bName.startsWith(titlePrefix);
            return false;
          });
        if (candidates.length === 1) {
          finalPath = candidates[0];
        } else {
          finalPath = '';
        }
      }
      if (!finalPath || !fs.existsSync(finalPath)) {
        reject(new Error('Tải xong nhưng không xác định được file đầu ra.'));
        return;
      }
      if (cancelToken && cancelToken.canceled) {
        reject(new CancelError('Đã hủy tác vụ tải xuống.'));
        return;
      }

      const stat = fs.statSync(finalPath);
      const entry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        title: titleHint || path.basename(finalPath, path.extname(finalPath)),
        sourceUrl: url,
        sourceType: 'download',
        format: preset.label,
        formatId: preset.id,
        filePath: finalPath,
        fileName: path.basename(finalPath),
        fileSize: stat.size,
        thumbnail: thumbnail || '',
        createdAt: Date.now()
      };
      addHistoryEntry(entry, historyFile);
      if (typeof onProgress === 'function') {
        onProgress({ stage: 'done', percent: 100 });
      }
      resolve({ ok: true, entry });
    });
  });
}

async function convertLocalFile({
  inputPath,
  format = 'wav',
  sampleRate = 48000,
  outputDir = DEFAULT_OUTPUT_DIR,
  startTime = '',
  endTime = '',
  outputBaseName,
  extensionRoot,
  historyFile = DEFAULT_HISTORY_FILE,
  cancelToken,
  onProgress,
  onSpawn
}) {
  if (cancelToken && cancelToken.throwIfCanceled) {
    cancelToken.throwIfCanceled('Đã hủy tác vụ convert.');
  }
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error('Không tìm thấy file nguồn để chuyển đổi.');
  }
  const bins = resolveBinaries(extensionRoot);
  if (!bins.ffmpeg) {
    throw new Error('Không tìm thấy ffmpeg để convert file.');
  }

  ensureDir(outputDir);
  const preset = FORMAT_PRESETS[format] || FORMAT_PRESETS.wav;
  const baseName = outputBaseName || path.basename(inputPath, path.extname(inputPath));
  const safeBase = sanitizeFilename(baseName);
  const outputPath = reserveOutputPath(outputDir, baseName, preset.ext);
  const rand6 = Math.random().toString(36).slice(2, 8);
  const tempOutputPath = path.join(outputDir, `.${safeBase}.${rand6}.part.${preset.ext}`);

  const cleanupFiles = (removeReserved) => {
    if (fs.existsSync(tempOutputPath)) {
      try { fs.unlinkSync(tempOutputPath); } catch (_) {}
    }
    if (removeReserved && fs.existsSync(outputPath)) {
      try { fs.unlinkSync(outputPath); } catch (_) {}
    }
  };

  let totalDurationSec = 0;
  try {
    totalDurationSec = await getFileDurationSec(bins.ffprobe, inputPath, cancelToken);
    if (cancelToken && cancelToken.throwIfCanceled) {
      cancelToken.throwIfCanceled('Đã hủy tác vụ convert.');
    }
  } catch (err) {
    cleanupFiles(true);
    throw err;
  }

  let effDurationSec = totalDurationSec;
  const range = normalizeTimeRange(startTime, endTime);
  if (range && (range.start || range.end)) {
    const startS = range.start ? parseDurationTextToSec(range.start) : 0;
    const endS = range.end ? parseDurationTextToSec(range.end) : totalDurationSec;
    if (endS > startS) {
      effDurationSec = endS - startS;
    }
  }

  const args = buildFfmpegConvertArgs({
    inputPath,
    outputPath: tempOutputPath,
    format,
    sampleRate,
    startTime,
    endTime
  });

  return new Promise((resolve, reject) => {
    const child = spawn(bins.ffmpeg, args, { env: getChildEnv() });
    if (typeof onSpawn === 'function') {
      onSpawn(child);
    }

    const offCancel = (cancelToken && cancelToken.onCancel)
      ? cancelToken.onCancel(() => { try { child.kill('SIGTERM'); } catch (_) {} })
      : () => {};

    let stderrText = '';
    const stdoutSplitter = createLineSplitter((line) => {
      const prog = parseFfmpegTimeProgress(line, effDurationSec);
      if (prog && typeof onProgress === 'function') {
        onProgress(prog);
      }
    });

    child.stdout.on('data', (chunk) => stdoutSplitter.push(chunk));
    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      offCancel();
      cleanupFiles(true);
      reject(err);
    });

    child.on('close', (code, signal) => {
      offCancel();
      stdoutSplitter.flush();

      if ((cancelToken && cancelToken.canceled) || signal === 'SIGTERM' || signal === 'SIGKILL') {
        cleanupFiles(true);
        reject(new CancelError('Đã hủy tác vụ convert.'));
        return;
      }
      if (code !== 0 || !fs.existsSync(tempOutputPath)) {
        cleanupFiles(true);
        reject(new Error(stderrText.trim().split('\n').slice(-4).join(' ') || `ffmpeg thoát với mã ${code}`));
        return;
      }
      if (cancelToken && cancelToken.canceled) {
        cleanupFiles(true);
        reject(new CancelError('Đã hủy tác vụ convert.'));
        return;
      }

      try {
        fs.renameSync(tempOutputPath, outputPath);
      } catch (renErr) {
        cleanupFiles(true);
        reject(renErr);
        return;
      }

      if (cancelToken && cancelToken.canceled) {
        cleanupFiles(true);
        reject(new CancelError('Đã hủy tác vụ convert.'));
        return;
      }

      const stat = fs.statSync(outputPath);
      const entry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        title: baseName,
        sourceUrl: inputPath,
        sourceType: 'convert',
        format: preset.label,
        formatId: preset.id,
        filePath: outputPath,
        fileName: path.basename(outputPath),
        fileSize: stat.size,
        thumbnail: '',
        createdAt: Date.now()
      };
      addHistoryEntry(entry, historyFile);
      if (typeof onProgress === 'function') {
        onProgress({ stage: 'done', percent: 100 });
      }
      resolve({ ok: true, entry });
    });
  });
}

module.exports = {
  DEFAULT_OUTPUT_DIR,
  DEFAULT_HISTORY_FILE,
  FORMAT_PRESETS,
  CancelError,
  isCancelError,
  createCancelToken,
  createLineSplitter,
  looksLikeAbsolutePath,
  reserveOutputPath,
  resolveBinaries,
  sanitizeFilename,
  isUrl,
  isDirectMediaUrl,
  extractYouTubeId,
  detectPlatform,
  parseDurationTextToSec,
  normalizeTimeRange,
  parseYtdlpProgress,
  parseFfmpegTimeProgress,
  buildFfmpegConvertArgs,
  buildYtdlpDownloadArgs,
  parseYouTubeSearchHtml,
  resolveStreamPreview,
  getFileDurationSec,
  loadHistory,
  saveHistory,
  addHistoryEntry,
  removeHistoryEntry,
  clearHistory,
  inspectMedia,
  downloadDirectFile,
  downloadMedia,
  convertLocalFile
};
