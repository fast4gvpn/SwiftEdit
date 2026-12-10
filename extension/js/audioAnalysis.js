'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const DEFAULT_HOTKEYS_FILE = path.join(
  IS_WIN ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')) : path.join(os.homedir(), 'Library', 'Application Support'),
  'DowStream',
  'hotkeys.json'
);

// Built-in default Premiere Pro macOS keyboard shortcuts for instant conflict checking
const DEFAULT_PREMIERE_SHORTCUTS = {
  'V': 'Selection Tool',
  'A': 'Track Select Forward Tool',
  'Shift+A': 'Track Select Backward Tool',
  'B': 'Ripple Edit Tool',
  'N': 'Rolling Edit Tool',
  'R': 'Rate Stretch Tool',
  'C': 'Razor Tool',
  'Shift+C': 'Razor All Tracks',
  'Y': 'Slip Tool',
  'U': 'Slide Tool',
  'P': 'Pen Tool',
  'H': 'Hand Tool',
  'Z': 'Zoom Tool',
  'T': 'Type Tool',
  'I': 'Mark In',
  'O': 'Mark Out',
  'X': 'Mark Clip',
  'M': 'Add Marker',
  'S': 'Snap in Timeline',
  'Q': 'Ripple Trim Previous Edit To Playhead',
  'W': 'Ripple Trim Next Edit To Playhead',
  'D': 'Select Clip at Playhead',
  'G': 'Audio Gain',
  'J': 'Shuttle Left',
  'K': 'Shuttle Stop',
  'L': 'Shuttle Right',
  'Space': 'Play-Stop Toggle',
  'F9': 'Insert Clip',
  'F10': 'Overwrite Clip',
  'Cmd+K': 'Add Edit (Cut)',
  'Cmd+Shift+K': 'Add Edit to All Tracks',
  'Cmd+D': 'Apply Video Transition',
  'Cmd+Shift+D': 'Apply Audio Transition',
  'Cmd+L': 'Link / Unlink',
  'Cmd+U': 'Make Subclip',
  'Cmd+R': 'Speed / Duration',
  'Cmd+M': 'Export Media',
  'Cmd+I': 'Import',
  'Cmd+S': 'Save',
  'Cmd+Z': 'Undo',
  'Cmd+Shift+Z': 'Redo',
  'Cmd+C': 'Copy',
  'Cmd+V': 'Paste',
  'Cmd+Alt+V': 'Paste Attributes',
  'Cmd+X': 'Cut',
  'Cmd+A': 'Select All'
};

// macOS Virtual Key Code map (used in Premiere .kys XML files and Carbon RegisterEventHotKey)
const MAC_VIRTUAL_KEYCODES = {
  'A': 0, 'S': 1, 'D': 2, 'F': 3, 'H': 4, 'G': 5, 'Z': 6, 'X': 7, 'C': 8, 'V': 9,
  'B': 11, 'Q': 12, 'W': 13, 'E': 14, 'R': 15, 'Y': 16, 'T': 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, 'O': 31, 'U': 32, '[': 33, 'I': 34, 'P': 35, 'L': 37, 'J': 38, 'K': 40, ';': 41, '\\': 42, ',': 43, '/': 44, 'N': 45, 'M': 46, '.': 47,
  'Space': 49, '`': 50,
  'F5': 96, 'F6': 97, 'F7': 98, 'F3': 99, 'F8': 100, 'F9': 101, 'F11': 103, 'F13': 105, 'F14': 107, 'F10': 109, 'F12': 111, 'F15': 113, 'F4': 118, 'F2': 120, 'F1': 122
};

function normalizeShortcutCombo(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const parts = text.split('+').map((p) => p.trim()).filter(Boolean);
  const mods = [];
  let mainKey = '';

  for (const p of parts) {
    const lower = p.toLowerCase();
    if (lower === 'cmd' || lower === 'command' || lower === 'meta') mods.push('Cmd');
    else if (lower === 'ctrl' || lower === 'control') mods.push('Ctrl');
    else if (lower === 'alt' || lower === 'opt' || lower === 'option') mods.push('Alt');
    else if (lower === 'shift') mods.push('Shift');
    else {
      mainKey = p.length === 1 ? p.toUpperCase() : (p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
      if (/^f\d{1,2}$/i.test(p)) mainKey = p.toUpperCase();
    }
  }
  if (!mainKey) return '';
  const orderedMods = ['Cmd', 'Ctrl', 'Alt', 'Shift'].filter((m) => mods.includes(m));
  return [...orderedMods, mainKey].join('+');
}

function comboToCarbonSpec(combo) {
  const norm = normalizeShortcutCombo(combo);
  if (!norm) return null;
  const parts = norm.split('+');
  const key = parts[parts.length - 1];
  const keyCode = MAC_VIRTUAL_KEYCODES[key];
  if (keyCode === undefined) return null;

  // Carbon modifier flags: cmdKey=256, shiftKey=512, optionKey=2048, controlKey=4096
  let carbonMods = 0;
  if (parts.includes('Cmd')) carbonMods |= 256;
  if (parts.includes('Shift')) carbonMods |= 512;
  if (parts.includes('Alt')) carbonMods |= 2048;
  if (parts.includes('Ctrl')) carbonMods |= 4096;

  return { combo: norm, key, keyCode, carbonMods };
}

const WIN_VIRTUAL_KEYCODES = {
  Space: 0x20, Enter: 0x0D, Tab: 0x09, Escape: 0x1B, Backspace: 0x08, Delete: 0x2E,
  F1: 0x70, F2: 0x71, F3: 0x72, F4: 0x73, F5: 0x74, F6: 0x75,
  F7: 0x76, F8: 0x77, F9: 0x78, F10: 0x79, F11: 0x7A, F12: 0x7B,
  '[': 0xDB, ']': 0xDD, '\\': 0xDC, ';': 0xBA, '\'': 0xDE, ',': 0xBC, '.': 0xBE, '/': 0xBF, '-': 0xBD, '=': 0xBB, '`': 0xC0
};

function comboToWindowsSpec(combo) {
  const norm = normalizeShortcutCombo(combo);
  if (!norm) return null;
  const parts = norm.split('+');
  const key = parts[parts.length - 1];
  let winVk = WIN_VIRTUAL_KEYCODES[key];
  if (winVk === undefined && /^[A-Z0-9]$/.test(key)) {
    winVk = key.charCodeAt(0);
  }
  if (winVk === undefined) return null;

  // Win32 RegisterHotKey modifiers: MOD_ALT=1, MOD_CONTROL=2, MOD_SHIFT=4, MOD_WIN=8
  let winMods = 0;
  if (parts.includes('Alt')) winMods |= 1;
  if (parts.includes('Ctrl')) winMods |= 2;
  if (parts.includes('Shift')) winMods |= 4;
  if (parts.includes('Cmd')) winMods |= 8;

  return { combo: norm, key, winVk, winMods };
}

/**
 * Pure DSP beat detector from raw 16-bit signed mono PCM buffer.
 * Uses 1-pole bass emphasis (~180Hz) + spectral/energy onset flux + BPM tempo tracking + beat subdivision.
 */
function detectBeatsFromPcmBuffer(pcmBuffer, sampleRate = 11025, { division = 1, sensitivity = 0.55 } = {}) {
  const totalSamples = Math.floor(pcmBuffer.length / 2);
  if (totalSamples < sampleRate * 0.5) {
    return { bpm: 0, beats: [], totalBeatsRaw: 0 };
  }

  const hopSize = 256; // ~23.2ms at 11025Hz
  const frameCount = Math.floor(totalSamples / hopSize);
  const bassEnergy = new Float32Array(frameCount);
  const fullEnergy = new Float32Array(frameCount);

  // Simple 1-pole low-pass filter (~180 Hz cutoff) to emphasize kick/bass drum beats
  const rc = 1 / (2 * Math.PI * 180);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  let lp = 0;

  for (let f = 0; f < frameCount; f++) {
    let sumBass = 0;
    let sumFull = 0;
    const baseByte = f * hopSize * 2;
    for (let i = 0; i < hopSize; i++) {
      const s = pcmBuffer.readInt16LE(baseByte + i * 2) / 32768;
      lp = lp + alpha * (s - lp);
      sumBass += lp * lp;
      sumFull += s * s;
    }
    bassEnergy[f] = Math.sqrt(sumBass / hopSize);
    fullEnergy[f] = Math.sqrt(sumFull / hopSize);
  }

  // Positive first-order difference (onset flux) weighted toward low-frequency punch
  const flux = new Float32Array(frameCount);
  for (let f = 1; f < frameCount; f++) {
    const dBass = Math.max(0, bassEnergy[f] - bassEnergy[f - 1]);
    const dFull = Math.max(0, fullEnergy[f] - fullEnergy[f - 1]);
    flux[f] = dBass * 0.72 + dFull * 0.28;
  }

  // Adaptive moving average threshold (~0.7s local window)
  const winRadius = Math.max(4, Math.round((0.35 * sampleRate) / hopSize));
  const clampedSens = Math.min(0.95, Math.max(0.1, Number(sensitivity) || 0.55));
  // Higher sensitivity -> lower multiplier threshold -> more beats detected
  const thresholdMultiplier = 2.4 - clampedSens * 1.35;
  const minGapFrames = Math.max(2, Math.round((0.28 * sampleRate) / hopSize)); // max ~214 BPM

  let globalMaxFlux = 0;
  for (let f = 0; f < frameCount; f++) {
    if (flux[f] > globalMaxFlux) globalMaxFlux = flux[f];
  }
  const noiseFloor = globalMaxFlux * 0.06;

  const rawBeatFrames = [];
  let lastPeakFrame = -minGapFrames;

  for (let f = 2; f < frameCount - 2; f++) {
    if (flux[f] <= noiseFloor) continue;
    if (flux[f] < flux[f - 1] || flux[f] < flux[f + 1]) continue;

    let sumLocal = 0;
    let countLocal = 0;
    const startW = Math.max(0, f - winRadius);
    const endW = Math.min(frameCount - 1, f + winRadius);
    for (let k = startW; k <= endW; k++) {
      sumLocal += flux[k];
      countLocal += 1;
    }
    const localMean = sumLocal / countLocal;
    if (flux[f] > localMean * thresholdMultiplier && (f - lastPeakFrame) >= minGapFrames) {
      rawBeatFrames.push(f);
      lastPeakFrame = f;
    }
  }

  const frameToSec = hopSize / sampleRate;
  const rawBeats = rawBeatFrames.map((f) => Number((f * frameToSec).toFixed(3)));

  // Estimate dominant BPM from inter-onset intervals
  const bpmBuckets = new Map();
  for (let i = 1; i < rawBeats.length; i++) {
    const dtSec = rawBeats[i] - rawBeats[i - 1];
    if (dtSec <= 0.25 || dtSec >= 2.2) continue;
    let bpm = 60 / dtSec;
    while (bpm < 75) bpm *= 2;
    while (bpm > 165) bpm /= 2;
    const rounded = Math.round(bpm);
    bpmBuckets.set(rounded, (bpmBuckets.get(rounded) || 0) + 1);
  }

  let bestBpm = 120;
  let bestScore = 0;
  for (const [b, count] of bpmBuckets.entries()) {
    const neighborhood = count + (bpmBuckets.get(b - 1) || 0) * 0.6 + (bpmBuckets.get(b + 1) || 0) * 0.6;
    if (neighborhood > bestScore) {
      bestScore = neighborhood;
      bestBpm = b;
    }
  }

  const step = Math.max(1, Number(division) || 1);
  const filteredBeats = rawBeats.filter((_, idx) => idx % step === 0);

  return {
    bpm: rawBeats.length >= 2 ? bestBpm : 0,
    beats: filteredBeats,
    totalBeatsRaw: rawBeats.length
  };
}

function detectBeatsFromMedia({
  filePath,
  ffmpegPath,
  inSec = 0,
  outSec = 0,
  division = 1,
  sensitivity = 0.55
}) {
  return new Promise((resolve, reject) => {
    if (!filePath || !fs.existsSync(filePath)) {
      reject(new Error('Không tìm thấy file âm thanh để dò Beat.'));
      return;
    }
    if (!ffmpegPath) {
      reject(new Error('Không tìm thấy ffmpeg để giải mã âm thanh.'));
      return;
    }

    const sampleRate = 11025;
    const args = ['-v', 'error'];
    if (inSec > 0) args.push('-ss', String(inSec));
    if (outSec > inSec) args.push('-to', String(outSec));
    args.push(
      '-i', filePath,
      '-vn',
      '-ac', '1',
      '-ar', String(sampleRate),
      '-f', 's16le',
      'pipe:1'
    );

    const chunks = [];
    let stderrText = '';
    const child = spawn(ffmpegPath, args);

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { stderrText += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderrText.trim() || `ffmpeg thoát với mã ${code}`));
        return;
      }
      const pcm = Buffer.concat(chunks);
      const result = detectBeatsFromPcmBuffer(pcm, sampleRate, { division, sensitivity });
      resolve(result);
    });
  });
}

/**
 * Pure parser converting ffmpeg silencedetect output into active speech segments.
 */
function parseSilenceDetectOutput(stderrText, totalDurationSec = 0, options = {}) {
  const paddingSec = Math.max(0, Number(options.paddingSec) || 0);
  const minSpeechSec = Math.max(0.08, Number(options.minSpeechSec) || 0.25);
  const lines = String(stderrText || '').split(/\r?\n/);
  const silences = [];
  let currentStart = null;

  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*([\d.]+)/);
    if (startMatch) {
      currentStart = parseFloat(startMatch[1]);
      continue;
    }
    const endMatch = line.match(/silence_end:\s*([\d.]+)/);
    if (endMatch && currentStart !== null) {
      silences.push({ start: currentStart, end: parseFloat(endMatch[1]) });
      currentStart = null;
    }
  }
  if (currentStart !== null && totalDurationSec > currentStart) {
    silences.push({ start: currentStart, end: totalDurationSec });
  }

  const rawSpeech = [];
  let cursor = 0;
  for (const sil of silences) {
    if (sil.start - cursor >= minSpeechSec) {
      rawSpeech.push({ start: cursor, end: sil.start });
    }
    cursor = Math.max(cursor, sil.end);
  }
  if (totalDurationSec > 0 && totalDurationSec - cursor >= minSpeechSec) {
    rawSpeech.push({ start: cursor, end: totalDurationSec });
  }

  if (paddingSec <= 0 || !rawSpeech.length) {
    return rawSpeech.map((s) => ({ start: Number(s.start.toFixed(3)), end: Number(s.end.toFixed(3)) }));
  }

  // Expand by paddingSec and merge overlapping / very close segments
  const padded = rawSpeech.map((s) => ({
    start: Math.max(0, s.start - paddingSec),
    end: totalDurationSec > 0 ? Math.min(totalDurationSec, s.end + paddingSec) : (s.end + paddingSec)
  }));

  const merged = [padded[0]];
  for (let i = 1; i < padded.length; i++) {
    const prev = merged[merged.length - 1];
    if (padded[i].start <= prev.end + 0.08) {
      prev.end = Math.max(prev.end, padded[i].end);
    } else {
      merged.push(padded[i]);
    }
  }
  return merged.map((s) => ({ start: Number(s.start.toFixed(3)), end: Number(s.end.toFixed(3)) }));
}

function detectSpeechSegments({
  filePath,
  ffmpegPath,
  inSec = 0,
  outSec = 0,
  noiseDb = -35,
  minSilenceSec = 0.9,
  paddingSec = 0,
  minSpeechSec = 0.25,
  highpassHz = 0
}) {
  return new Promise((resolve, reject) => {
    if (!filePath || !fs.existsSync(filePath)) {
      reject(new Error('Không tìm thấy file voice để phân tích khoảng lặng.'));
      return;
    }
    if (!ffmpegPath) {
      reject(new Error('Không tìm thấy ffmpeg.'));
      return;
    }

    const filters = [];
    if (Number(highpassHz) > 20) {
      filters.push(`highpass=f=${Math.round(Number(highpassHz))}`);
    }
    filters.push(`silencedetect=noise=${Number(noiseDb) || -35}dB:d=${Number(minSilenceSec) || 0.9}`);

    const args = ['-hide_banner'];
    if (inSec > 0) args.push('-ss', String(inSec));
    if (outSec > inSec) args.push('-to', String(outSec));
    args.push(
      '-i', filePath,
      '-vn',
      '-af', filters.join(','),
      '-f', 'null',
      '-'
    );

    execFile(ffmpegPath, args, { maxBuffer: 10 * 1024 * 1024 }, (_err, _stdout, stderr) => {
      const durMatch = String(stderr || '').match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
      let dur = outSec > inSec ? (outSec - inSec) : 0;
      if (!dur && durMatch) {
        dur = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
      }
      const segments = parseSilenceDetectOutput(stderr, dur, { paddingSec, minSpeechSec });
      resolve({ duration: dur, segments });
    });
  });
}

function measureAudioMeanDb({ filePath, ffmpegPath, inSec = 0, outSec = 0 }) {
  return new Promise((resolve, reject) => {
    if (!filePath || !fs.existsSync(filePath)) {
      reject(new Error('Không tìm thấy file âm thanh để đo âm lượng.'));
      return;
    }
    if (!ffmpegPath) {
      reject(new Error('Không tìm thấy ffmpeg.'));
      return;
    }
    const args = ['-hide_banner'];
    if (inSec > 0) args.push('-ss', String(inSec));
    if (outSec > inSec) args.push('-to', String(outSec));
    args.push('-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-');

    execFile(ffmpegPath, args, { maxBuffer: 10 * 1024 * 1024 }, (_err, _stdout, stderr) => {
      const meanMatch = String(stderr || '').match(/mean_volume:\s*([-\d.]+)\s*dB/i);
      const maxMatch = String(stderr || '').match(/max_volume:\s*([-\d.]+)\s*dB/i);
      resolve({
        meanDb: meanMatch ? parseFloat(meanMatch[1]) : -18,
        maxDb: maxMatch ? parseFloat(maxMatch[1]) : -1
      });
    });
  });
}

function findUserKysFiles(customDocsDir) {
  const docsRoot = customDocsDir || path.join(os.homedir(), 'Documents', 'Adobe');
  const results = [];
  if (!fs.existsSync(docsRoot)) return results;

  try {
    const pproDirs = fs.readdirSync(docsRoot).filter((d) => d.toLowerCase().startsWith('premiere pro'));
    for (const pDir of pproDirs) {
      const fullPDir = path.join(docsRoot, pDir);
      if (!fs.statSync(fullPDir).isDirectory()) continue;
      const subDirs = fs.readdirSync(fullPDir).filter((d) => d.startsWith('Profile-'));
      for (const prof of subDirs) {
        for (const platDir of ['Mac', 'Win']) {
          const kysDir = path.join(fullPDir, prof, platDir);
          if (!fs.existsSync(kysDir)) continue;
          const kys = fs.readdirSync(kysDir).filter((f) => f.toLowerCase().endsWith('.kys'));
          for (const k of kys) {
            results.push(path.join(kysDir, k));
          }
        }
      }
    }
  } catch (_) {}
  return results;
}

function parseKysShortcuts(xmlText) {
  const reverseVk = {};
  for (const [k, code] of Object.entries(MAC_VIRTUAL_KEYCODES)) {
    reverseVk[code] = k;
  }

  const map = {};
  const itemRegex = /<item[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xmlText)) !== null) {
    const block = match[1];
    const cmdMatch = block.match(/<commandname>([^<]+)<\/commandname>/i);
    const vkMatch = block.match(/<virtualkey>(\d+)<\/virtualkey>/i);
    if (!cmdMatch || !vkMatch) continue;

    const rawVk = Number(vkMatch[1]);
    // Some .kys files store ASCII or Mac virtual key codes; check both cleanly
    let keyName = reverseVk[rawVk] || '';
    if (!keyName && rawVk >= 65 && rawVk <= 90) keyName = String.fromCharCode(rawVk);
    if (!keyName && rawVk >= 48 && rawVk <= 57) keyName = String.fromCharCode(rawVk);
    if (!keyName) continue;

    const mods = [];
    if (/<modifier\.cmd>true<\/modifier\.cmd>/i.test(block) || /<modifier\.meta>true<\/modifier\.meta>/i.test(block)) {
      mods.push('Cmd');
    }
    if (/<modifier\.ctrl>true<\/modifier\.ctrl>/i.test(block)) mods.push('Ctrl');
    if (/<modifier\.alt>true<\/modifier\.alt>/i.test(block) || /<modifier\.opt>true<\/modifier\.opt>/i.test(block)) {
      mods.push('Alt');
    }
    if (/<modifier\.shift>true<\/modifier\.shift>/i.test(block)) mods.push('Shift');

    const combo = [...mods, keyName].join('+');
    map[combo] = cmdMatch[1].trim();
  }
  return map;
}

function checkPremiereShortcutConflicts(rawCombo, { customDocsDir } = {}) {
  const combo = normalizeShortcutCombo(rawCombo);
  if (!combo) {
    return { valid: false, combo: '', conflict: false };
  }

  const kysFiles = findUserKysFiles(customDocsDir);
  for (const kysPath of kysFiles) {
    try {
      const xml = fs.readFileSync(kysPath, 'utf8');
      const parsed = parseKysShortcuts(xml);
      if (parsed[combo]) {
        return {
          valid: true,
          combo,
          conflict: true,
          commandName: parsed[combo],
          source: path.basename(kysPath)
        };
      }
    } catch (_) {}
  }

  if (DEFAULT_PREMIERE_SHORTCUTS[combo]) {
    return {
      valid: true,
      combo,
      conflict: true,
      commandName: DEFAULT_PREMIERE_SHORTCUTS[combo],
      source: 'Premiere Default'
    };
  }

  return {
    valid: true,
    combo,
    conflict: false,
    commandName: '',
    source: '',
    carbonSpec: comboToCarbonSpec(combo)
  };
}

function loadHotkeys(hotkeysFile = DEFAULT_HOTKEYS_FILE) {
  try {
    if (!fs.existsSync(hotkeysFile)) return [];
    const parsed = JSON.parse(fs.readFileSync(hotkeysFile, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveHotkeys(bindings, hotkeysFile = DEFAULT_HOTKEYS_FILE) {
  fs.mkdirSync(path.dirname(hotkeysFile), { recursive: true });
  const enriched = (bindings || [])
    .map((b) => {
      const spec = comboToCarbonSpec(b.combo);
      const winSpec = comboToWindowsSpec(b.combo);
      return spec ? Object.assign({}, b, {
        combo: spec.combo,
        keyCode: spec.keyCode,
        carbonMods: spec.carbonMods,
        winVk: winSpec ? winSpec.winVk : 0,
        winMods: winSpec ? winSpec.winMods : 0
      }) : null;
    })
    .filter(Boolean);
  fs.writeFileSync(hotkeysFile, JSON.stringify(enriched, null, 2), 'utf8');
  return enriched;
}

module.exports = {
  DEFAULT_HOTKEYS_FILE,
  DEFAULT_PREMIERE_SHORTCUTS,
  MAC_VIRTUAL_KEYCODES,
  normalizeShortcutCombo,
  comboToCarbonSpec,
  comboToWindowsSpec,
  detectBeatsFromPcmBuffer,
  detectBeatsFromMedia,
  parseSilenceDetectOutput,
  detectSpeechSegments,
  measureAudioMeanDb,
  parseKysShortcuts,
  checkPremiereShortcutConflicts,
  loadHotkeys,
  saveHotkeys
};
