/**
 * SwiftEdit Audio AI Engine (HarmoChrono 48kHz + Music Stem Separation + Optional 1-Click Speaker Separation)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { execFile, spawn } = require('child_process');
const { HarmoChronoProcessor, SAMPLE_RATE } = require('./harmoChronoRunner');

const ORT_JS_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/ort.min.js';
const ORT_WASM_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/ort-wasm-simd.wasm';
const HARMO_BASE_URL = 'https://huggingface.co/VoVanPhuc/HarmoChrono/resolve/main/base/model_int8.onnx';
const HARMO_PRO_URL = 'https://huggingface.co/VoVanPhuc/HarmoChrono/resolve/main/pro/model_int8.onnx';
const HARMO_CFG_URL = 'https://huggingface.co/VoVanPhuc/HarmoChrono/resolve/main/config.json';
const MDX_VOCAL_URL = 'https://huggingface.co/Politrees/UVR_resources/resolve/main/models/MDXNet/Kim_Vocal_2.onnx';

function getAudioAiPaths() {
  const baseDir = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'SwiftEdit', 'audio_ai')
    : path.join(os.homedir(), '.swiftedit', 'audio_ai');
  return {
    baseDir,
    ortDir: path.join(baseDir, 'ort'),
    ortJs: path.join(baseDir, 'ort', 'ort.min.js'),
    ortWasm: path.join(baseDir, 'ort', 'ort-wasm-simd.wasm'),
    harmoDir: path.join(baseDir, 'harmochrono'),
    harmoConfig: path.join(baseDir, 'harmochrono', 'config.json'),
    harmoBase: path.join(baseDir, 'harmochrono', 'base_model_int8.onnx'),
    harmoPro: path.join(baseDir, 'harmochrono', 'pro_model_int8.onnx'),
    mdxModel: path.join(baseDir, 'music_sep', 'demucs_ready.json'),
    speakerVenvDir: path.join(baseDir, 'speaker_sep_venv'),
    speakerScript: path.join(baseDir, 'speaker_sep_run.py')
  };
}

function getAudioAiStatus() {
  const p = getAudioAiPaths();
  const pyBin = process.platform === 'win32'
    ? path.join(p.speakerVenvDir, 'Scripts', 'python.exe')
    : path.join(p.speakerVenvDir, 'bin', 'python3');
  return {
    ortReady: fs.existsSync(p.ortJs) && fs.existsSync(p.ortWasm),
    harmoBaseReady: fs.existsSync(p.harmoBase),
    harmoProReady: fs.existsSync(p.harmoPro),
    mdxReady: fs.existsSync(pyBin) && fs.existsSync(p.mdxModel),
    speakerReady: fs.existsSync(pyBin) && fs.existsSync(p.speakerScript),
    paths: p
  };
}

function downloadFileWithRedirects(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = destPath + '.tmp';

    function fetchUrl(targetUrl, depth) {
      if (depth > 6) return reject(new Error('Quá nhiều chuyển hướng khi tải: ' + url));
      https.get(targetUrl, { headers: { 'User-Agent': 'SwiftEdit/2.0' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, targetUrl).toString();
          return fetchUrl(nextUrl, depth + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error('Tải thất bại HTTP ' + res.statusCode + ': ' + targetUrl));
        }
        const total = Number(res.headers['content-length']) || 0;
        let received = 0;
        const out = fs.createWriteStream(tmpPath);
        res.on('data', (chunk) => {
          received += chunk.length;
          if (onProgress && total > 0) {
            onProgress(Math.round((received / total) * 100), received, total);
          }
        });
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => {
            fs.renameSync(tmpPath, destPath);
            resolve(destPath);
          });
        });
        out.on('error', (err) => {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
          reject(err);
        });
      }).on('error', reject);
    }
    fetchUrl(url, 0);
  });
}

async function setupHarmoChrono({ modelTier = 'pro', onProgress } = {}) {
  const p = getAudioAiPaths();
  if (!fs.existsSync(p.ortJs)) {
    if (onProgress) onProgress('⬇️ Đang tải ONNX Runtime Web JS...');
    await downloadFileWithRedirects(ORT_JS_URL, p.ortJs);
  }
  if (!fs.existsSync(p.ortWasm)) {
    if (onProgress) onProgress('⬇️ Đang tải ONNX WASM SIMD (~3MB)...');
    await downloadFileWithRedirects(ORT_WASM_URL, p.ortWasm);
  }
  if (!fs.existsSync(p.harmoConfig)) {
    await downloadFileWithRedirects(HARMO_CFG_URL, p.harmoConfig);
  }
  const isPro = modelTier === 'pro';
  const modelDest = isPro ? p.harmoPro : p.harmoBase;
  const modelUrl = isPro ? HARMO_PRO_URL : HARMO_BASE_URL;
  if (!fs.existsSync(modelDest)) {
    await downloadFileWithRedirects(modelUrl, modelDest, (pct) => {
      if (onProgress) onProgress(`⬇️ Đang tải HarmoChrono ${isPro ? 'Pro (26.5MB)' : 'Base (15.5MB)'}: ${pct}%`);
    });
  }
  if (onProgress) onProgress('🟢 Đã cài xong HarmoChrono 48kHz!');
  return getAudioAiStatus();
}

async function ensurePythonVenv(onProgress) {
  const p = getAudioAiPaths();
  fs.mkdirSync(p.baseDir, { recursive: true });
  const pyCandidates = process.platform === 'win32'
    ? ['python', 'py']
    : ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', 'python3'];
  let sysPy = null;
  for (const cand of pyCandidates) {
    try {
      await runCommandAsync(cand, ['--version']);
      sysPy = cand;
      break;
    } catch (_) {}
  }
  if (!sysPy) {
    throw new Error('Không tìm thấy Python 3 trên máy. Vui lòng cài Python 3.10+ trước khi cài module mở rộng.');
  }
  if (!fs.existsSync(p.speakerVenvDir)) {
    if (onProgress) onProgress('⏳ Đang tạo môi trường AI Audio riêng...');
    await runCommandAsync(sysPy, ['-m', 'venv', p.speakerVenvDir]);
  }
  return process.platform === 'win32'
    ? path.join(p.speakerVenvDir, 'Scripts', 'python.exe')
    : path.join(p.speakerVenvDir, 'bin', 'python3');
}

async function setupMusicSeparation({ onProgress } = {}) {
  const p = getAudioAiPaths();
  const venvPy = await ensurePythonVenv(onProgress);
  if (onProgress) onProgress('⬇️ Đang cài Demucs (Tách Nhạc khỏi Voice chuyên sâu, chỉ tải 1 lần)...');
  await runCommandAsync(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip', 'demucs', 'soundfile']);
  fs.mkdirSync(path.dirname(p.mdxModel), { recursive: true });
  fs.writeFileSync(p.mdxModel, JSON.stringify({ engine: 'demucs', ready: true }), 'utf8');
  if (onProgress) onProgress('🟢 Đã cài xong Tách Nhạc khỏi Voice (Demucs)!');
  return getAudioAiStatus();
}

function runCommandAsync(bin, args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let errBuf = '';
    child.stdout.on('data', (d) => {
      if (onLine) onLine(String(d).trim());
    });
    child.stderr.on('data', (d) => {
      const s = String(d);
      errBuf += s.slice(-600);
      if (onLine) onLine(s.trim());
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(errBuf.trim() || `Lệnh thoát với mã ${code}`));
    });
  });
}

async function setupSpeakerSeparation({ onProgress } = {}) {
  const p = getAudioAiPaths();
  const venvPy = await ensurePythonVenv(onProgress);

  if (onProgress) onProgress('⬇️ Đang cài SpeechBrain + Torch (chỉ tải 1 lần, có thể mất 1–3 phút)...');
  await runCommandAsync(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip', 'torch', 'torchaudio', 'speechbrain', 'soundfile']);

  const pyCode = [
    'import sys, os, torch, soundfile as sf',
    'from speechbrain.inference.separation import SepformerSeparation as separator',
    'in_wav, out_dir = sys.argv[1], sys.argv[2]',
    'os.makedirs(out_dir, exist_ok=True)',
    'model = separator.from_hparams(source="speechbrain/sepformer-wsj02mix", savedir=os.path.join(os.path.dirname(__file__), "sepformer_cache"))',
    'est_sources = model.separate_file(path=in_wav)',
    'for i in range(est_sources.shape[2]):',
    '    sig = est_sources[:, :, i].squeeze().cpu().numpy()',
    '    sf.write(os.path.join(out_dir, f"Speaker_{i+1}.wav"), sig, 8000)',
    'print("DONE_SEP")'
  ].join('\n');
  fs.writeFileSync(p.speakerScript, pyCode, 'utf8');
  if (onProgress) onProgress('🟢 Đã cài xong Module Tách Từng Giọng!');
  return getAudioAiStatus();
}

function readWavMono48kFloat32(wavPath) {
  const buf = fs.readFileSync(wavPath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('File WAV không hợp lệ: ' + wavPath);
  }
  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = buf.readUInt16LE(offset + 10);
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (dataOffset < 0) throw new Error('Không tìm thấy dữ liệu PCM trong WAV.');

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / (bytesPerSample * numChannels));
  const out = new Float32Array(totalFrames);

  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = dataOffset + (i * numChannels + ch) * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sum += buf.readFloatLE(pos);
      } else if (bitsPerSample === 16) {
        sum += buf.readInt16LE(pos) / 32768.0;
      } else if (bitsPerSample === 32) {
        sum += buf.readInt32LE(pos) / 2147483648.0;
      }
    }
    out[i] = sum / numChannels;
  }
  return out;
}

function writeWavMono48kFromFloat32(wavPath, samples, sampleRate = SAMPLE_RATE) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(wavPath), { recursive: true });
  fs.writeFileSync(wavPath, buf);
  return wavPath;
}

function extractAudioToWav48k({ inputPath, ffmpegPath, outWavPath, startSec, durationSec }) {
  return new Promise((resolve, reject) => {
    const args = ['-y'];
    if (typeof startSec === 'number' && startSec > 0) args.push('-ss', String(startSec));
    args.push('-i', inputPath);
    if (typeof durationSec === 'number' && durationSec > 0) args.push('-t', String(durationSec));
    args.push('-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le', outWavPath);

    execFile(ffmpegPath || 'ffmpeg', args, (err, _stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(outWavPath);
    });
  });
}

function applyVoiceWarmthEq({ inputWav, outputWav, ffmpegPath }) {
  return new Promise((resolve, reject) => {
    const filter = 'highpass=f=80,equalizer=f=210:t=q:w=1.2:g=2.5,equalizer=f=3600:t=q:w=1.4:g=2.0,acompressor=threshold=-18dB:ratio=2.4:attack=10:release=120';
    execFile(ffmpegPath || 'ffmpeg', ['-y', '-i', inputWav, '-af', filter, '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le', outputWav], (err, _s, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(outputWav);
    });
  });
}

async function runHarmoChronoOnFile({
  inputWav,
  outCleanWav,
  outResidualWav = null,
  modelTier = 'pro',
  wetRatio = 1.0,
  warmth = false,
  ffmpegPath = 'ffmpeg',
  ortGlobal,
  onProgress
}) {
  const st = getAudioAiStatus();
  const modelPath = modelTier === 'base' ? st.paths.harmoBase : st.paths.harmoPro;
  if (!fs.existsSync(modelPath)) {
    throw new Error('Chưa tải model HarmoChrono (' + modelTier + '). Hãy bấm nút Tải HarmoChrono 1-Click trước.');
  }
  if (!ortGlobal) throw new Error('ONNX Runtime Web chưa được nạp.');

  if (ortGlobal.env && ortGlobal.env.wasm) {
    ortGlobal.env.wasm.simd = true;
    ortGlobal.env.wasm.numThreads = 1;
    ortGlobal.env.wasm.wasmPaths = 'file://' + st.paths.ortDir.replace(/\\/g, '/') + '/';
  }

  let meta = {};
  try {
    if (fs.existsSync(st.paths.harmoConfig)) {
      meta = JSON.parse(fs.readFileSync(st.paths.harmoConfig, 'utf8'));
    }
  } catch (_) {}

  const modelBytes = fs.readFileSync(modelPath);
  const sess = await ortGlobal.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all'
  });

  const proc = new HarmoChronoProcessor(sess, ortGlobal, meta);
  const samples = readWavMono48kFloat32(inputWav);
  const { clean, residual } = await proc.processBuffer(samples, wetRatio, onProgress);

  const rawCleanOut = warmth ? outCleanWav + '.pre_eq.wav' : outCleanWav;
  writeWavMono48kFromFloat32(rawCleanOut, clean, SAMPLE_RATE);
  if (warmth) {
    await applyVoiceWarmthEq({ inputWav: rawCleanOut, outputWav: outCleanWav, ffmpegPath });
    try { fs.unlinkSync(rawCleanOut); } catch (_) {}
  }
  if (outResidualWav) {
    writeWavMono48kFromFloat32(outResidualWav, residual, SAMPLE_RATE);
  }
  return { cleanWav: outCleanWav, residualWav: outResidualWav };
}

async function runSpeakerSeparation({ inputWav, outDir, ffmpegPath = 'ffmpeg', onProgress }) {
  const st = getAudioAiStatus();
  if (!st.speakerReady) {
    throw new Error('Chưa cài Module Tách Từng Giọng. Hãy bấm "⬇️ Cài Tách Từng Giọng (1-Click)" trước.');
  }
  const pyBin = process.platform === 'win32'
    ? path.join(st.paths.speakerVenvDir, 'Scripts', 'python.exe')
    : path.join(st.paths.speakerVenvDir, 'bin', 'python3');

  if (onProgress) onProgress('🗣️ Đang tách từng giọng nói riêng...');
  await runCommandAsync(pyBin, [st.paths.speakerScript, inputWav, outDir], onProgress);

  // Resample outputs back to 48kHz for Premiere Pro consistency
  const outFiles = [];
  for (const name of ['Speaker_1.wav', 'Speaker_2.wav']) {
    const rawP = path.join(outDir, name);
    if (fs.existsSync(rawP)) {
      const upP = path.join(outDir, name.replace('.wav', '_48k.wav'));
      await extractAudioToWav48k({ inputPath: rawP, ffmpegPath, outWavPath: upP });
      outFiles.push(upP);
    }
  }
  return outFiles;
}

async function runMusicSeparation({ inputWav, outDir, ffmpegPath = 'ffmpeg', onProgress }) {
  const st = getAudioAiStatus();
  if (!st.mdxReady) {
    throw new Error('Chưa cài Module Tách Nhạc chuyên sâu (Demucs). Hãy bấm "⬇️ Cài Tách Nhạc (1-Click)" hoặc chọn chế độ HarmoChrono Residual.');
  }
  const pyBin = process.platform === 'win32'
    ? path.join(st.paths.speakerVenvDir, 'Scripts', 'python.exe')
    : path.join(st.paths.speakerVenvDir, 'bin', 'python3');

  fs.mkdirSync(outDir, { recursive: true });
  if (onProgress) onProgress('🎵 Đang tách Nhạc & Voice bằng Demucs...');
  await runCommandAsync(pyBin, ['-m', 'demucs', '--two-stems=vocals', '-n', 'htdemucs', '-o', outDir, inputWav], onProgress);

  const baseName = path.basename(inputWav, path.extname(inputWav));
  const stemDir = path.join(outDir, 'htdemucs', baseName);
  const vocalsRaw = path.join(stemDir, 'vocals.wav');
  const instRaw = path.join(stemDir, 'no_vocals.wav');
  const outVocals = path.join(outDir, baseName + '_Vocals_48k.wav');
  const outInst = path.join(outDir, baseName + '_Music_48k.wav');

  if (fs.existsSync(vocalsRaw)) await extractAudioToWav48k({ inputPath: vocalsRaw, ffmpegPath, outWavPath: outVocals });
  if (fs.existsSync(instRaw)) await extractAudioToWav48k({ inputPath: instRaw, ffmpegPath, outWavPath: outInst });
  return {
    vocalsWav: fs.existsSync(outVocals) ? outVocals : '',
    musicWav: fs.existsSync(outInst) ? outInst : ''
  };
}

module.exports = {
  SAMPLE_RATE,
  getAudioAiPaths,
  getAudioAiStatus,
  setupHarmoChrono,
  setupMusicSeparation,
  setupSpeakerSeparation,
  readWavMono48kFloat32,
  writeWavMono48kFromFloat32,
  extractAudioToWav48k,
  applyVoiceWarmthEq,
  runHarmoChronoOnFile,
  runMusicSeparation,
  runSpeakerSeparation
};
