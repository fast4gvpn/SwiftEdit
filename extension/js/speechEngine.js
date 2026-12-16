'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { execFile } = require('child_process');
const { findBinary, downloadDirectFile } = require('./mediaEngine');

const IS_WIN = process.platform === 'win32';
const WHISPER_DIR = path.join(
  IS_WIN ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')) : path.join(os.homedir(), 'Library', 'Application Support'),
  'DowStream',
  'whisper'
);

function buildAtempoChain(speed) {
  let s = Math.abs(Number(speed));
  if (!Number.isFinite(s) || s <= 0 || Math.abs(s - 1) <= 0.001) return [];
  const filters = [];
  while (s > 2.0 + 1e-6) {
    filters.push('atempo=2');
    s /= 2.0;
  }
  while (s < 0.5 - 1e-6) {
    filters.push('atempo=0.5');
    s /= 0.5;
  }
  if (Math.abs(s - 1) > 0.001) {
    filters.push('atempo=' + Number(s.toFixed(4)));
  }
  return filters;
}

/**
 * Build a single 16kHz mono WAV file from multiple timeline audio clips,
 * preserving exact timeline silence gaps relative to `originSec` as well as speed/reverse.
 */
function buildTimelineAudioMix({ clips, ffmpegPath, outWavPath, originSec = 0, sampleRate = 16000, onWarning }) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('Không tìm thấy ffmpeg để trích xuất âm thanh.'));
      return;
    }
    const valid = (clips || []).filter((c) => c && c.filePath && fs.existsSync(c.filePath) && c.clipEndSec > c.clipStartSec);
    if (!valid.length) {
      reject(new Error('Không có clip âm thanh hợp lệ để trích xuất.'));
      return;
    }

    fs.mkdirSync(path.dirname(outWavPath), { recursive: true });

    const args = ['-y', '-v', 'error'];
    const filterParts = [];
    const mixInputs = [];
    const timeRemapClips = [];

    const sr = String(Number(sampleRate) || 16000);
    valid.forEach((c, idx) => {
      const inPt = Math.max(0, Number(c.inPointSec) || 0);
      const tlDur = Math.max(0.05, Number(c.clipEndSec) - Number(c.clipStartSec));
      const isTimeRemap = Boolean(c.timeRemap);
      if (isTimeRemap) timeRemapClips.push(c.name || 'Audio');
      const rawSpeed = Math.abs(Number(c.speed) || 1);
      const speed = (!isTimeRemap && Number.isFinite(rawSpeed) && rawSpeed > 0.01) ? rawSpeed : 1;
      const outPt = Number(c.outPointSec);
      const srcDur = (Number.isFinite(outPt) && outPt > inPt + 0.01) ? (outPt - inPt) : (tlDur * speed);
      const delayMs = Math.max(0, Math.round((Number(c.clipStartSec) - originSec) * 1000));

      args.push('-ss', inPt.toFixed(3), '-t', Math.max(0.05, srcDur).toFixed(3), '-i', c.filePath);

      const chain = [`aformat=sample_rates=${sr}:channel_layouts=mono`];
      if (c.reversed && !isTimeRemap) {
        chain.push('areverse');
      }
      if (Math.abs(speed - 1) > 0.001) {
        chain.push(...buildAtempoChain(speed));
      }
      chain.push(`atrim=0:${tlDur.toFixed(3)}`, `apad=whole_dur=${tlDur.toFixed(3)}`);
      chain.push(`adelay=${delayMs}|${delayMs}`);
      filterParts.push(`[${idx}:a]${chain.join(',')}[a${idx}]`);
      mixInputs.push(`[a${idx}]`);
    });

    if (timeRemapClips.length && typeof onWarning === 'function') {
      onWarning('Phát hiện clip Time Remapping (' + timeRemapClips.join(', ') + '): âm thanh dùng tốc độ 1x nên có thể lệch phụ đề.');
    }

    if (valid.length === 1) {
      filterParts[0] = filterParts[0].replace(`[a0]`, '[aout]');
    } else {
      filterParts.push(`${mixInputs.join('')}amix=inputs=${valid.length}:duration=longest:normalize=0[aout]`);
    }

    args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-ac', '1', '-ar', sr, '-c:a', 'pcm_s16le', outWavPath);

    execFile(ffmpegPath, args, { maxBuffer: 10 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message || 'Lỗi ghép âm thanh Timeline.').trim()));
        return;
      }
      resolve(outWavPath);
    });
  });
}

function parseSrtTimestampToSec(ts) {
  const m = String(ts || '').trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

function formatSecToSrt(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${String(ms).padStart(3, '0')}`;
}

/**
 * Parse SRT text into [{ id, start, end, text }] (with optional timeline offset).
 */
function parseSrtToSegments(srtText, offsetSec = 0) {
  const blocks = String(srtText || '').trim().split(/\r?\n\r?\n+/);
  const segments = [];
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx < 0) continue;
    const parts = lines[timeLineIdx].split('-->').map((s) => s.trim());
    if (parts.length !== 2) continue;
    const start = Number((parseSrtTimestampToSec(parts[0]) + offsetSec).toFixed(3));
    const end = Number((parseSrtTimestampToSec(parts[1]) + offsetSec).toFixed(3));
    const text = lines.slice(timeLineIdx + 1).join(' ').replace(/\s+/g, ' ').trim();
    if (text && end > start) {
      segments.push({ id: segments.length + 1, start, end, text });
    }
  }
  return segments;
}

function segmentsToSrt(segments, baseOffsetSec = 0) {
  return (segments || [])
    .map((seg, idx) => {
      const s = Math.max(0, Number(seg.start) - baseOffsetSec);
      const e = Math.max(s + 0.1, Number(seg.end) - baseOffsetSec);
      return `${idx + 1}\n${formatSecToSrt(s)} --> ${formatSecToSrt(e)}\n${String(seg.text || '').trim()}`;
    })
    .join('\n\n') + '\n';
}

/**
 * Split long subtitle segments into CapCut-style short readable captions (maxCharsPerCue),
 * strictly bounded inside [seg.start, seg.end] with zero overlap.
 */
function splitLongCaptions(segments, maxCharsPerCue = 42) {
  const MIN_CUE_SEC = 0.15;
  const limit = Math.max(12, Number(maxCharsPerCue) || 42);
  const out = [];
  for (const seg of (segments || [])) {
    const text = String(seg.text || '').trim();
    if (!text) continue;
    const segStart = Number(seg.start) || 0;
    const segEnd = Number(seg.end) || segStart;
    const totalDur = segEnd - segStart;

    if (text.length <= limit || totalDur <= 0) {
      out.push({ id: out.length + 1, start: segStart, end: segEnd, text });
      continue;
    }

    const words = text.split(/\s+/);
    const chunks = [];
    let cur = '';
    for (const w of words) {
      if (cur && (cur.length + 1 + w.length) > limit) {
        chunks.push(cur);
        cur = w;
      } else {
        cur = cur ? `${cur} ${w}` : w;
      }
    }
    if (cur) chunks.push(cur);

    const maxByDur = Math.max(1, Math.floor((totalDur + 1e-9) / MIN_CUE_SEC));
    const n = Math.min(chunks.length, words.length, maxByDur);

    if (n <= 1) {
      out.push({ id: out.length + 1, start: segStart, end: segEnd, text });
      continue;
    }

    let groups = chunks;
    if (n < chunks.length) {
      groups = [];
      let wIdx = 0;
      const allWordsChars = words.reduce((sum, w) => sum + w.length, 0);
      let remainingWordsChars = allWordsChars;
      for (let g = 0; g < n; g++) {
        const slotsLeft = n - g;
        const targetChars = remainingWordsChars / slotsLeft;
        const picked = [];
        let gChars = 0;
        while (wIdx < words.length && (words.length - wIdx) >= slotsLeft) {
          const w = words[wIdx];
          if (picked.length > 0 && gChars + 1 + w.length > targetChars && (words.length - wIdx) >= slotsLeft) {
            break;
          }
          picked.push(w);
          gChars += (picked.length > 1 ? 1 : 0) + w.length;
          remainingWordsChars -= w.length;
          wIdx++;
          if (g < n - 1 && gChars >= targetChars) break;
        }
        groups.push(picked.join(' '));
      }
      if (wIdx < words.length && groups.length) {
        groups[groups.length - 1] += ' ' + words.slice(wIdx).join(' ');
      }
    }

    const totalChars = groups.reduce((sum, g) => sum + g.length, 0) || 1;
    const slack = Math.max(0, totalDur - groups.length * MIN_CUE_SEC);
    const boundStart = Number(segStart.toFixed(3));
    const boundEnd = Number(segEnd.toFixed(3));
    let cursor = boundStart;

    groups.forEach((groupText, i) => {
      const shareDur = MIN_CUE_SEC + (groupText.length / totalChars) * slack;
      const endT = i === groups.length - 1
        ? boundEnd
        : Math.max(cursor, Math.min(boundEnd, Number((cursor + shareDur).toFixed(3))));
      out.push({
        id: out.length + 1,
        start: cursor,
        end: endT,
        text: groupText
      });
      cursor = endT;
    });
  }
  return out;
}

/**
 * Transcribe WAV/MP3 via OpenAI-compatible Whisper API (Groq or OpenAI).
 */
function transcribeWithCloudWhisper({ audioPath, provider = 'groq', apiKey, language = 'vi', offsetSec = 0 }) {
  return new Promise((resolve, reject) => {
    const key = String(apiKey || '').trim();
    if (!key) {
      reject(new Error('Chưa nhập API Key (Groq miễn phí hoặc OpenAI) cho chế độ Cloud Whisper.'));
      return;
    }
    if (!audioPath || !fs.existsSync(audioPath)) {
      reject(new Error('Không tìm thấy file âm thanh để nhận diện giọng nói.'));
      return;
    }

    const isGroq = provider === 'groq';
    const host = isGroq ? 'api.groq.com' : 'api.openai.com';
    const apiPath = isGroq ? '/openai/v1/audio/transcriptions' : '/v1/audio/transcriptions';
    const model = isGroq ? 'whisper-large-v3' : 'whisper-1';

    const boundary = '----SwiftEditWhisper' + Date.now().toString(16);
    const fileBuf = fs.readFileSync(audioPath);
    const fileName = path.basename(audioPath);

    const parts = [];
    const addField = (name, val) => {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${val}\r\n`, 'utf8'));
    };
    addField('model', model);
    addField('response_format', 'verbose_json');
    if (language && language !== 'auto') addField('language', language);
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8'));
    parts.push(fileBuf);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
    const body = Buffer.concat(parts);

    const req = https.request({
      hostname: host,
      path: apiPath,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${key}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length
      },
      timeout: 120000
    }, (res) => {
      let raw = '';
      res.on('error', reject);
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw || '{}');
          if (res.statusCode >= 400) {
            reject(new Error((parsed.error && parsed.error.message) || `Whisper API lỗi HTTP ${res.statusCode}`));
            return;
          }
          const rawSegs = Array.isArray(parsed.segments) ? parsed.segments : [];
          const segs = rawSegs
            .map((s, idx) => ({
              id: idx + 1,
              start: Number((Number(s.start || 0) + offsetSec).toFixed(3)),
              end: Number((Number(s.end || 0) + offsetSec).toFixed(3)),
              text: String(s.text || '').trim()
            }))
            .filter((s) => s.text && s.end > s.start);

          if (!segs.length && parsed.text) {
            segs.push({ id: 1, start: offsetSec, end: offsetSec + 3, text: String(parsed.text).trim() });
          }
          resolve({ segments: segs, language: parsed.language || language });
        } catch (err) {
          reject(new Error('Không đọc được phản hồi từ Whisper API: ' + err.message));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Whisper API quá thời gian chờ (120s)'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function findLocalWhisperEngine(extensionRoot) {
  const cli = findBinary('whisper-cli', extensionRoot) || findBinary('whisper-cpp', extensionRoot) || findBinary('whisper', extensionRoot);
  let modelPath = '';
  if (fs.existsSync(WHISPER_DIR)) {
    const models = fs.readdirSync(WHISPER_DIR).filter((f) => f.endsWith('.bin'));
    const preferred = models.find((m) => m.includes('small')) || models.find((m) => m.includes('base')) || models[0];
    if (preferred) modelPath = path.join(WHISPER_DIR, preferred);
  }
  return { cli, modelPath, whisperDir: WHISPER_DIR };
}

async function setupOfflineWhisper({ modelSize = 'base', extensionRoot, onProgress } = {}) {
  const size = modelSize === 'small' ? 'small' : 'base';
  fs.mkdirSync(WHISPER_DIR, { recursive: true });
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };

  let info = findLocalWhisperEngine(extensionRoot);
  if (!info.cli) {
    if (!IS_WIN) {
      const brewPath = findBinary('brew') || (fs.existsSync('/opt/homebrew/bin/brew') ? '/opt/homebrew/bin/brew' : (fs.existsSync('/usr/local/bin/brew') ? '/usr/local/bin/brew' : null));
      if (!brewPath) {
        throw new Error('Máy chưa có Homebrew để cài whisper-cpp tự động. Hãy cài Homebrew trước hoặc chọn Cloud Groq miễn phí.');
      }
      report('⏳ Đang cài đặt whisper-cpp qua Homebrew (lần đầu mất ~1–2 phút)...');
      await new Promise((resolve, reject) => {
        execFile(brewPath, ['install', 'whisper-cpp'], { maxBuffer: 20 * 1024 * 1024 }, (err, _out, stderr) => {
          if (err) reject(new Error(String(stderr || err.message || 'Cài whisper-cpp thất bại.')));
          else resolve();
        });
      });
    } else {
      report('⏳ Đang tải whisper-cli.exe cho Windows...');
      const binDir = extensionRoot ? path.join(extensionRoot, 'binaries') : WHISPER_DIR;
      fs.mkdirSync(binDir, { recursive: true });
      const zipPath = path.join(os.tmpdir(), 'whisper-bin-x64.zip');
      await downloadDirectFile('https://github.com/ggml-org/whisper.cpp/releases/latest/download/whisper-bin-x64.zip', zipPath);
      await new Promise((resolve, reject) => {
        execFile('powershell.exe', [
          '-NoProfile', '-Command',
          `Expand-Archive -Path "${zipPath}" -DestinationPath "${binDir}" -Force`
        ], (err) => {
          try { fs.unlinkSync(zipPath); } catch (_) {}
          if (err) reject(err);
          else resolve();
        });
      });
    }
  }

  const targetModel = path.join(WHISPER_DIR, `ggml-${size}.bin`);
  if (!fs.existsSync(targetModel)) {
    const modelUrl = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${size}.bin`;
    report(`⏳ Đang tải model giọng nói ggml-${size}.bin (${size === 'small' ? '466MB' : '142MB'})...`);
    await downloadDirectFile(modelUrl, `${targetModel}.part`, (p) => {
      if (p && typeof p.percent === 'number') {
        report(`⏳ Đang tải model ggml-${size}.bin: ${Math.min(99, Math.round(p.percent * 1.17))}%`);
      }
    });
    fs.renameSync(`${targetModel}.part`, targetModel);
  }

  info = findLocalWhisperEngine(extensionRoot);
  if (!info.cli || !info.modelPath) {
    throw new Error('Cài đặt chưa hoàn tất (thiếu whisper-cli hoặc file model .bin).');
  }
  return info;
}

function transcribeWithLocalWhisper({ audioPath, extensionRoot, language = 'vi', offsetSec = 0 }) {
  return new Promise((resolve, reject) => {
    const info = findLocalWhisperEngine(extensionRoot);
    if (!info.cli) {
      reject(new Error('Chưa cài đặt whisper-cli / whisper trên máy. Hãy cài qua Homebrew (brew install whisper-cpp) hoặc dùng chế độ Cloud Whisper (Groq API miễn phí).'));
      return;
    }
    const isCpp = path.basename(info.cli).includes('whisper-cli') || path.basename(info.cli).includes('whisper-cpp');
    if (isCpp && !info.modelPath) {
      reject(new Error(`Chưa có file model .bin trong thư mục: ${info.whisperDir}`));
      return;
    }

    const outBase = path.join(os.tmpdir(), `swiftedit_sub_${Date.now()}`);
    const srtFile = `${outBase}.srt`;
    const args = isCpp
      ? ['-m', info.modelPath, '-f', audioPath, '-l', language || 'vi', '-osrt', '-of', outBase]
      : [audioPath, '--language', language || 'vi', '--output_format', 'srt', '--output_dir', os.tmpdir(), '--fp16', 'False'];

    execFile(info.cli, args, { maxBuffer: 20 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message || 'Lỗi chạy Whisper local.').trim()));
        return;
      }
      const actualSrt = isCpp ? srtFile : path.join(os.tmpdir(), `${path.basename(audioPath, path.extname(audioPath))}.srt`);
      if (!fs.existsSync(actualSrt)) {
        reject(new Error('Whisper chạy xong nhưng không tìm thấy file .srt đầu ra.'));
        return;
      }
      const text = fs.readFileSync(actualSrt, 'utf8');
      try { fs.unlinkSync(actualSrt); } catch (_) {}
      resolve({ segments: parseSrtToSegments(text, offsetSec), language });
    });
  });
}

function listSystemFonts() {
  return new Promise((resolve) => {
    const fallback = ['Helvetica Neue', 'Arial', 'Times New Roman', 'Georgia', 'Montserrat', 'SF Pro Display'];
    if (IS_WIN) {
      const ps = 'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }';
      execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
        if (err || !stdout) return resolve(fallback);
        const list = Array.from(new Set(String(stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)))
          .sort((a, b) => a.localeCompare(b));
        resolve(list.length ? list : fallback);
      });
    } else {
      execFile(
        'osascript',
        ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))'],
        { maxBuffer: 5 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) return resolve(fallback);
          try {
            const parsed = JSON.parse(String(stdout).trim());
            if (!Array.isArray(parsed) || !parsed.length) return resolve(fallback);
            const cleaned = Array.from(new Set(parsed.map((s) => String(s || '').trim()).filter((s) => s && !s.startsWith('.'))))
              .sort((a, b) => a.localeCompare(b));
            resolve(cleaned.length ? cleaned : fallback);
          } catch (_) {
            resolve(fallback);
          }
        }
      );
    }
  });
}

module.exports = {
  WHISPER_DIR,
  listSystemFonts,
  buildAtempoChain,
  buildTimelineAudioMix,
  parseSrtTimestampToSec,
  formatSecToSrt,
  parseSrtToSegments,
  segmentsToSrt,
  splitLongCaptions,
  transcribeWithCloudWhisper,
  findLocalWhisperEngine,
  setupOfflineWhisper,
  transcribeWithLocalWhisper
};
