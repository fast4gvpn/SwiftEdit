'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const engine = require('../extension/js/mediaEngine');
const audioAnalysis = require('../extension/js/audioAnalysis');
const easeCurves = require('../extension/js/easeCurves');
const { createPreviewServer } = require('../preview/preview-server');

const EXTENSION_ROOT = path.resolve(__dirname, '..', 'extension');

test('sanitizeFilename removes unsafe characters and limits length', () => {
  assert.equal(engine.sanitizeFilename('  Nhac/Dan:Toc*2026?  '), 'NhacDanToc2026');
  assert.equal(engine.sanitizeFilename('   '), 'dowstream_media');
  assert.equal(engine.sanitizeFilename('a'.repeat(160)).length, 120);
});

test('parseYtdlpProgress extracts download percentage, speed, ETA, and conversion stages', () => {
  const dl = engine.parseYtdlpProgress('[download]  47.5% of   12.34MiB at    2.10MiB/s ETA 00:03');
  assert.deepEqual(dl, {
    stage: 'downloading',
    percent: 47.5,
    totalSize: '12.34MiB',
    speed: '2.10MiB/s',
    eta: '00:03'
  });

  const extract = engine.parseYtdlpProgress('[ExtractAudio] Destination: track.wav');
  assert.equal(extract.stage, 'converting');
  assert.equal(extract.percent, 96);
});

test('parseFfmpegTimeProgress calculates percentage from out_time_us and end marker', () => {
  const mid = engine.parseFfmpegTimeProgress('out_time_us=5000000', 10);
  assert.deepEqual(mid, { stage: 'converting', percent: 50 });

  const done = engine.parseFfmpegTimeProgress('progress=end', 10);
  assert.deepEqual(done, { stage: 'done', percent: 100 });
});

test('buildFfmpegConvertArgs builds valid WAV 48kHz and MP4 CFR arguments', () => {
  const wavArgs = engine.buildFfmpegConvertArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.wav',
    format: 'wav',
    sampleRate: 48000
  });
  assert.ok(wavArgs.includes('pcm_s16le'));
  assert.ok(wavArgs.includes('48000'));
  assert.equal(wavArgs[wavArgs.length - 1], '/tmp/out.wav');

  const mp4Args = engine.buildFfmpegConvertArgs({
    inputPath: '/tmp/in.mov',
    outputPath: '/tmp/out.mp4',
    format: 'mp4_1080',
    sampleRate: 48000,
    startTime: '00:05',
    endTime: '00:15'
  });
  assert.ok(mp4Args.includes('-fps_mode'));
  assert.ok(mp4Args.includes('cfr'));
  assert.ok(mp4Args.includes('h264_videotoolbox') || mp4Args.includes('libx264'));
  assert.ok(mp4Args.includes('-ss'));
  assert.ok(mp4Args.includes('00:05'));
  assert.ok(mp4Args.includes('-to'));
  assert.ok(mp4Args.includes('00:15'));
});

test('extractYouTubeId, normalizeTimeRange, and buildYtdlpDownloadArgs options work cleanly', () => {
  assert.equal(engine.extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(engine.extractYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
  assert.equal(engine.extractYouTubeId('https://www.youtube.com/shorts/abcDEF12345'), 'abcDEF12345');

  const range = engine.normalizeTimeRange('00:30', '01:15');
  assert.equal(range.ytdlpSection, '*00:30-01:15');
  assert.throws(() => engine.normalizeTimeRange('invalid!', ''), /Thời gian không hợp lệ/);

  const args = engine.buildYtdlpDownloadArgs({
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    outputTemplate: '/tmp/out.%(ext)s',
    format: 'mp4_1080',
    sampleRate: 48000,
    ffmpegPath: '/usr/local/bin/ffmpeg',
    nodePath: '/opt/homebrew/bin/node',
    startTime: '00:10',
    endTime: '00:25',
    forceCfr: true,
    cookiesBrowser: 'chrome'
  });

  assert.ok(args.includes('--cookies-from-browser'));
  assert.ok(args.includes('chrome'));
  assert.ok(args.includes('--download-sections'));
  assert.ok(args.includes('*00:10-00:25'));
  assert.ok(args.includes('--recode-video'));
  assert.ok(args.includes('--concurrent-fragments'));
  assert.ok(args.includes('--js-runtimes'));
  assert.ok(args.some((a) => a.includes('vcodec^=avc1')));

  const args4k = engine.buildYtdlpDownloadArgs({
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    outputTemplate: '/tmp/out.%(ext)s',
    format: 'mp4_2160'
  });
  assert.ok(args4k.some((a) => a.includes('height<=2160')));

  const args720 = engine.buildYtdlpDownloadArgs({
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    outputTemplate: '/tmp/out.%(ext)s',
    format: 'mp4_720'
  });
  assert.ok(args720.some((a) => a.includes('height<=720')));
});

test('isDirectMediaUrl, detectPlatform, and parseDurationTextToSec work cleanly', () => {
  assert.equal(engine.isDirectMediaUrl('https://cdn.example.com/track.mp3?token=1'), true);
  assert.equal(engine.isDirectMediaUrl('https://www.youtube.com/watch?v=abc'), false);
  assert.equal(engine.detectPlatform('https://www.tiktok.com/@user/video/123'), 'TikTok');
  assert.equal(engine.detectPlatform('https://www.facebook.com/watch/?v=123'), 'Facebook');
  assert.equal(engine.detectPlatform('https://www.instagram.com/reel/abc/'), 'Instagram');
  assert.equal(engine.detectPlatform('https://youtu.be/P8m60v4F4kM'), 'YouTube');
  assert.equal(engine.parseDurationTextToSec('03:44'), 224);
  assert.equal(engine.parseDurationTextToSec('1:05:50'), 3950);
});

test('history CRUD persists entries cleanly without duplicates', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dowstream-hist-'));
  const histFile = path.join(tmpDir, 'history.json');

  engine.addHistoryEntry({ id: '1', filePath: '/a/one.wav', title: 'One' }, histFile);
  engine.addHistoryEntry({ id: '2', filePath: '/a/two.mp3', title: 'Two' }, histFile);
  engine.addHistoryEntry({ id: '3', filePath: '/a/one.wav', title: 'One Updated' }, histFile);

  let items = engine.loadHistory(histFile);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'One Updated');

  items = engine.removeHistoryEntry('2', histFile);
  assert.equal(items.length, 1);

  items = engine.clearHistory(histFile);
  assert.equal(items.length, 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('CEP manifest.xml and host.jsx structure are valid', () => {
  const manifestPath = path.join(EXTENSION_ROOT, 'CSXS', 'manifest.xml');
  const jsxPath = path.join(EXTENSION_ROOT, 'jsx', 'host.jsx');

  const manifest = fs.readFileSync(manifestPath, 'utf8');
  assert.match(manifest, /ExtensionBundleId="com\.dowstream\.premiere"/);
  assert.match(manifest, /<Host Name="PPRO" Version="\[22\.0,99\.9\]"/);
  assert.match(manifest, /--enable-nodejs/);
  assert.match(manifest, /--mixed-context/);

  const jsx = fs.readFileSync(jsxPath, 'utf8');
  assert.match(jsx, /function dowstreamImportFile/);
  assert.match(jsx, /function dowstreamInsertAtPlayhead/);
  assert.match(jsx, /function dowstreamApplyZoom/);
  assert.match(jsx, /function dowstreamApplyGridLayout/);
  assert.match(jsx, /function dowstreamSyncColorBySource/);
  assert.match(jsx, /function dowstreamApplyAutoDucking/);

  // Strict ExtendScript ES3 & pure 7-bit ASCII checks
  assert.match(jsx, /^[\x09\x0A\x0D\x20-\x7E]*$/);
  assert.doesNotMatch(jsx, /\b(const|let)\s+/);
  assert.doesNotMatch(jsx, /=>/);
  assert.doesNotMatch(jsx, /\.(forEach|map|filter|includes|find|trim)\s*\(/);
  assert.doesNotMatch(jsx, /Number\.(isFinite|isNaN)|Object\.(keys|assign|entries)/);
  assert.doesNotMatch(jsx, /,\s*[}\]]/);

  // Ensure zero nested named function declarations (illegal inside blocks in strict ES3)
  const nestedNamedFns = jsx.split('\n').filter((line) => {
    return /^\s+function\s+[A-Za-z0-9_$]+/.test(line);
  });
  assert.equal(nestedNamedFns.length, 0, `Found nested functions: ${nestedNamedFns.join('; ')}`);

  // Ensure every chunk in chunk-fallback splits cleanly and compiles
  const chunks = jsx.split(/\n(?=function\s+|var\s+_ET_)/);
  assert.ok(chunks.length > 20);
  for (const ch of chunks) {
    assert.doesNotThrow(() => new Function(ch));
  }
  assert.doesNotThrow(() => new Function(jsx));
  assert.match(jsx, /function dowstreamReadSelectedKeyframes/);
  assert.match(jsx, /function dowstreamWriteKeyframesBatch/);
  assert.match(jsx, /function dowstreamFindBinSelectionOnTimeline/);
});

test('easeCurves evaluates Bezier, Spring overshoot, SVG paths, and array interpolation', () => {
  const linear = easeCurves.evaluateCubicBezier(0.5, 0, 0, 1, 1);
  assert.ok(Math.abs(linear - 0.5) < 0.01);

  const springSpec = { type: 'spring', damping: 6.5, bounce: 18.0 };
  assert.equal(easeCurves.evaluateCurve(springSpec, 0), 0);
  assert.equal(easeCurves.evaluateCurve(springSpec, 1), 1);
  const samples = [0.2, 0.35, 0.5, 0.65].map((t) => easeCurves.evaluateCurve(springSpec, t));
  assert.ok(samples.some((v) => v > 1.0), `Expected spring overshoot > 1.0, got ${samples}`);

  const svg = easeCurves.buildSvgPath(springSpec, 280, 140, 20, 25);
  assert.match(svg, /^M 20\.00 115\.00/);

  assert.deepEqual(easeCurves.interpolateValue([100, 200], [200, 400], 0.5), [150, 300]);
  assert.equal(easeCurves.interpolateValue(100, 150, 0.5), 125);
});

test('beat detector DSP accurately detects 120 BPM and respects beat subdivision', () => {
  const sr = 11025;
  const durationSec = 8;
  const totalSamples = sr * durationSec;
  const buf = Buffer.alloc(totalSamples * 2);

  // Inject 100Hz kick pulses every 0.5s (120 BPM)
  for (let beat = 1; beat < 15; beat++) {
    const startSample = Math.floor(beat * 0.5 * sr);
    for (let i = 0; i < Math.floor(0.06 * sr); i++) {
      const idx = startSample + i;
      if (idx >= totalSamples) break;
      const env = 1 - i / (0.06 * sr);
      const val = Math.round(Math.sin((2 * Math.PI * 100 * i) / sr) * 28000 * env);
      buf.writeInt16LE(val, idx * 2);
    }
  }

  const full = audioAnalysis.detectBeatsFromPcmBuffer(buf, sr, { division: 1, sensitivity: 0.6 });
  assert.ok(full.bpm >= 117 && full.bpm <= 123, `Expected ~120 BPM, got ${full.bpm}`);
  assert.ok(full.beats.length >= 12);

  const quarter = audioAnalysis.detectBeatsFromPcmBuffer(buf, sr, { division: 4, sensitivity: 0.6 });
  assert.equal(quarter.beats.length, Math.ceil(full.beats.length / 4));
});

test('silence parser and Premiere .kys shortcut conflict checker work accurately', () => {
  const fakeLog = [
    '[silencedetect @ 0x1] silence_start: 2.000',
    '[silencedetect @ 0x1] silence_end: 4.500 | silence_duration: 2.500'
  ].join('\n');
  const speech = audioAnalysis.parseSilenceDetectOutput(fakeLog, 8.0);
  assert.deepEqual(speech, [
    { start: 0, end: 2 },
    { start: 4.5, end: 8 }
  ]);

  const conflictC = audioAnalysis.checkPremiereShortcutConflicts('c');
  assert.equal(conflictC.conflict, true);
  assert.equal(conflictC.commandName, 'Razor Tool');

  const safeF2 = audioAnalysis.checkPremiereShortcutConflicts('f2');
  assert.equal(safeF2.conflict, false);
  assert.equal(safeF2.combo, 'F2');
  assert.equal(safeF2.carbonSpec.keyCode, 120);

  // Custom .kys XML file check
  const tmpDocs = fs.mkdtempSync(path.join(os.tmpdir(), 'dowstream-kys-'));
  const macDir = path.join(tmpDocs, 'Premiere Pro 26.0', 'Profile-Test', 'Mac');
  fs.mkdirSync(macDir, { recursive: true });
  fs.writeFileSync(
    path.join(macDir, 'Custom.kys'),
    '<premiere><item><commandname>My Custom Warp</commandname><virtualkey>118</virtualkey></item></premiere>',
    'utf8'
  );
  const customF4 = audioAnalysis.checkPremiereShortcutConflicts('F4', { customDocsDir: tmpDocs });
  assert.equal(customF4.conflict, true);
  assert.equal(customF4.commandName, 'My Custom Warp');
  fs.rmSync(tmpDocs, { recursive: true, force: true });

  const hkBin = path.join(EXTENSION_ROOT, 'binaries', 'dowstream-hotkey');
  assert.ok(fs.existsSync(hkBin));
  const verOut = execFileSync(hkBin, ['--version'], { encoding: 'utf8' }).trim();
  assert.equal(verOut, 'dowstream-hotkey 1.0.0');
});

test('preview server serves UI and diagnostics endpoint', async () => {
  const server = createPreviewServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /DowStream/);

    const diagRes = await fetch(`http://127.0.0.1:${port}/api/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.ok('ytdlp' in diag && 'ffmpeg' in diag);

    const embedRes = await fetch(`http://127.0.0.1:${port}/embed?v=P8m60v4F4kM`);
    assert.equal(embedRes.status, 200);
    const embedHtml = await embedRes.text();
    assert.match(embedHtml, /youtube\.com\/embed\/P8m60v4F4kM/);

    const jobsRes = await fetch(`http://127.0.0.1:${port}/api/jobs`);
    assert.equal(jobsRes.status, 200);
    const jobsJson = await jobsRes.json();
    assert.ok(Array.isArray(jobsJson.jobs));

    const hkCheckRes = await fetch(`http://127.0.0.1:${port}/api/hotkeys/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ combo: 'Cmd+K' })
    });
    assert.equal(hkCheckRes.status, 200);
    const hkCheck = await hkCheckRes.json();
    assert.equal(hkCheck.conflict, true);
    assert.match(hkCheck.commandName, /Add Edit/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('local ffmpeg conversion integration test (when ffmpeg is available)', async (t) => {
  const bins = engine.resolveBinaries(EXTENSION_ROOT);
  if (!bins.ffmpeg) {
    t.skip('ffmpeg binary not installed yet');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dowstream-conv-'));
  const sampleSrc = path.join(tmpDir, 'tone.m4a');
  const outDir = path.join(tmpDir, 'out');
  const histFile = path.join(tmpDir, 'history.json');

  try {
    // Generate a 3-second 440Hz sine tone m4a file using ffmpeg
    execFileSync(bins.ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
      '-c:a', 'aac', sampleSrc
    ], { stdio: 'ignore' });

    const wavRes = await engine.convertLocalFile({
      inputPath: sampleSrc,
      format: 'wav',
      sampleRate: 48000,
      startTime: '00:01',
      endTime: '00:02',
      outputDir: outDir,
      extensionRoot: EXTENSION_ROOT,
      historyFile: histFile
    });

    assert.equal(wavRes.ok, true);
    assert.ok(fs.existsSync(wavRes.entry.filePath));
    assert.ok(wavRes.entry.filePath.endsWith('.wav'));
    assert.ok(wavRes.entry.fileSize > 10000);

    if (bins.ffprobe) {
      const probe = execFileSync(bins.ffprobe, [
        '-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=codec_name,sample_rate:format=duration',
        '-of', 'default=noprint_wrappers=1',
        wavRes.entry.filePath
      ], { encoding: 'utf8' });
      assert.match(probe, /codec_name=pcm_s16le/);
      assert.match(probe, /sample_rate=48000/);
      const durMatch = probe.match(/duration=([\d.]+)/);
      assert.ok(durMatch && Number(durMatch[1]) >= 0.8 && Number(durMatch[1]) <= 1.2);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('speechEngine parses SRT, splits long captions, and mixes timeline clips via ffmpeg', async () => {
  const speech = require('../extension/js/speechEngine');
  const sampleSrt = [
    '1',
    '00:00:01,000 --> 00:00:05,000',
    'Day la mot cau phu de rat dai can duoc tach thanh hai dong ngan hon cho de doc tren video',
    '',
    '2',
    '00:00:06,250 --> 00:00:08,500',
    'Cau thu hai ngan gon'
  ].join('\n');

  const parsed = speech.parseSrtToSegments(sampleSrt, 10.0);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].start, 11.0);
  assert.equal(parsed[0].end, 15.0);

  const split = speech.splitLongCaptions(parsed, 36);
  assert.ok(split.length >= 3);
  assert.ok(split.every((s) => s.text.length <= 36));
  assert.equal(split[0].start, 11.0);

  const exportedSrt = speech.segmentsToSrt(parsed, 10.0);
  assert.match(exportedSrt, /00:00:01,000 --> 00:00:05,000/);

  const fonts = await speech.listSystemFonts();
  assert.ok(Array.isArray(fonts) && fonts.length > 0);

  const bins = engine.resolveBinaries(EXTENSION_ROOT);
  if (bins.ffmpeg) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftedit-stt-'));
    try {
      const srcWav = path.join(tmpDir, 'voice.wav');
      const mixWav = path.join(tmpDir, 'mix16k.wav');
      execFileSync(bins.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=2', srcWav], { stdio: 'ignore' });
      await speech.buildTimelineAudioMix({
        clips: [
          { filePath: srcWav, clipStartSec: 10.0, clipEndSec: 11.0, inPointSec: 0 },
          { filePath: srcWav, clipStartSec: 12.5, clipEndSec: 13.5, inPointSec: 0.5 }
        ],
        ffmpegPath: bins.ffmpeg,
        outWavPath: mixWav,
        originSec: 10.0
      });
      assert.ok(fs.existsSync(mixWav));
      assert.ok(fs.statSync(mixWav).size > 20000);

      const mix48k = path.join(tmpDir, 'mix48k.wav');
      await speech.buildTimelineAudioMix({
        clips: [
          { filePath: srcWav, clipStartSec: 10.0, clipEndSec: 11.0, inPointSec: 0 },
          { filePath: srcWav, clipStartSec: 12.5, clipEndSec: 13.5, inPointSec: 0.5 }
        ],
        ffmpegPath: bins.ffmpeg,
        outWavPath: mix48k,
        originSec: 10.0,
        sampleRate: 48000
      });
      const audioAi = require('../extension/js/audioAiEngine');
      const samples48 = audioAi.readWavMono48kFloat32(mix48k);
      assert.ok(samples48.length >= 3.4 * 48000 && samples48.length <= 3.6 * 48000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('audioAiEngine WAV 48kHz roundtrip & HarmoChronoRunner module exports', async () => {
  const runner = require('../extension/js/harmoChronoRunner');
  const audioAi = require('../extension/js/audioAiEngine');

  assert.equal(runner.SAMPLE_RATE, 48000);
  assert.equal(typeof runner.HarmoChronoProcessor, 'function');

  const st = audioAi.getAudioAiStatus();
  assert.ok(st && st.paths && st.paths.harmoPro.endsWith('pro_model_int8.onnx'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftedit-audioai-'));
  try {
    const wavPath = path.join(tmpDir, 'tone_48k.wav');
    const samples = new Float32Array(4800);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    audioAi.writeWavMono48kFromFloat32(wavPath, samples, 48000);
    const decoded = audioAi.readWavMono48kFloat32(wavPath);
    assert.equal(decoded.length, samples.length);
    assert.ok(Math.abs(decoded[100] - samples[100]) < 0.001);

    if (st.ortReady && st.harmoProReady) {
      const ort = require(st.paths.ortJs);
      const outClean = path.join(tmpDir, 'clean.wav');
      const outRes = path.join(tmpDir, 'res.wav');
      const bins = engine.resolveBinaries(EXTENSION_ROOT);
      await audioAi.runHarmoChronoOnFile({
        inputWav: wavPath,
        outCleanWav: outClean,
        outResidualWav: outRes,
        modelTier: 'pro',
        wetRatio: 0.7,
        warmth: false,
        ffmpegPath: bins.ffmpeg || 'ffmpeg',
        ortGlobal: ort
      });
      assert.ok(fs.existsSync(outClean) && fs.statSync(outClean).size > 44);
      assert.ok(fs.existsSync(outRes) && fs.statSync(outRes).size > 44);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host.jsx _etStringify safely escapes binary Lumetri Curve/LUT control bytes & post-EQ works', async () => {
  const vm = require('vm');
  const jsxSrc = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(jsxSrc, ctx);

  // Simulate binary Lumetri Color Curve / LUT blob containing NUL and control characters
  const binaryCurveBlob = 'LUMETRI\x00\x01\x02\x07\x08\x0b\x0c\x1f"\\CurveData\u2028\u2029END';
  const payload = {
    ok: true,
    clipName: 'Adjustment Layer',
    values: [{ idx: 14, name: 'RGB Curves', val: binaryCurveBlob }]
  };
  const jsonStr = ctx._etStringify(payload);
  assert.equal(jsonStr.indexOf('\x00'), -1, 'Serialized JSON must contain zero raw NUL bytes');
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.values[0].val, binaryCurveBlob);
  assert.equal(typeof ctx.dowstreamResetSelectedLumetri, 'function');

  // Verify detailed EQ + highpass + gain post-processing
  const audioAi = require('../extension/js/audioAiEngine');
  const bins = engine.resolveBinaries(EXTENSION_ROOT);
  if (bins.ffmpeg) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftedit-eq-'));
    try {
      const inWav = path.join(tmpDir, 'in.wav');
      const outWav = path.join(tmpDir, 'out.wav');
      const samples = new Float32Array(24000);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * 300 * i) / 48000) * 0.3;
      audioAi.writeWavMono48kFromFloat32(inWav, samples, 48000);
      await audioAi.applyVoiceWarmthEq({
        inputWav: inWav,
        outputWav: outWav,
        ffmpegPath: bins.ffmpeg,
        warmth: true,
        highpassHz: 120,
        presenceDb: 2.5,
        loudnessMode: 'gain3'
      });
      const outSamples = audioAi.readWavMono48kFloat32(outWav);
      assert.equal(outSamples.length, 24000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('Color Vault + Nest-aware & Adjustment-Layer-aware Source Sync (ignoring overlays/meme/film burn)', () => {
  const vm = require('node:vm');
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = { JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean, Object: Object, Array: Array, Date: Date, Error: Error, app: {} };
  vm.runInNewContext(hostCode, ctx);

  // Mock video clips: V1 has L7626.MP4, V2 has meme.png, V3 has film_burn.mp4 (Screen blend), V5 has Master AL, V6 has Shot AL
  const baseClip1 = {
    name: 'L7626.MP4',
    start: { seconds: 10, ticks: '100' },
    end: { seconds: 20, ticks: '200' },
    projectItem: { nodeId: 'node-7626', name: 'L7626.MP4', isSequence: () => false, getMediaPath: () => '/vid/L7626.MP4' },
    components: { numItems: 0 }
  };
  const memeOverlay = {
    name: 'meme.png',
    start: { seconds: 12, ticks: '120' },
    end: { seconds: 15, ticks: '150' },
    projectItem: { nodeId: 'node-meme', name: 'meme.png', isSequence: () => false, getMediaPath: () => '/gfx/meme.png' },
    components: { numItems: 0 }
  };
  const filmBurnOverlay = {
    name: 'film_burn.mp4',
    start: { seconds: 10, ticks: '100' },
    end: { seconds: 20, ticks: '200' },
    projectItem: { nodeId: 'node-burn', name: 'film_burn.mp4', isSequence: () => false, getMediaPath: () => '/fx/film_burn.mp4' },
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE Opacity',
        displayName: 'Opacity',
        properties: { numItems: 1, 0: { displayName: 'Blend Mode', getValue: () => 4 } }
      }
    }
  };
  const masterAL = {
    name: 'Adjustment Layer',
    start: { seconds: 0, ticks: '0' },
    end: { seconds: 60, ticks: '600' },
    isAdjustmentLayer: () => true,
    projectItem: { nodeId: 'node-al', name: 'Adjustment Layer', isSequence: () => false, getMediaPath: () => '' },
    components: { numItems: 0 }
  };
  const shotAL = {
    name: 'Adjustment Layer',
    start: { seconds: 10, ticks: '100' },
    end: { seconds: 20, ticks: '200' },
    isAdjustmentLayer: () => true,
    projectItem: { nodeId: 'node-al', name: 'Adjustment Layer', isSequence: () => false, getMediaPath: () => '' },
    components: { numItems: 0 }
  };

  const mockSeq = {
    videoTracks: {
      numTracks: 6,
      0: { clips: { numItems: 1, 0: baseClip1 } },
      1: { clips: { numItems: 1, 0: memeOverlay } },
      2: { clips: { numItems: 1, 0: filmBurnOverlay } },
      3: { clips: { numItems: 0 } },
      4: { clips: { numItems: 1, 0: masterAL } },
      5: { clips: { numItems: 1, 0: shotAL } }
    }
  };

  assert.equal(ctx._etIsOverlayClip(memeOverlay), true);
  assert.equal(ctx._etIsOverlayClip(filmBurnOverlay), true);
  assert.equal(ctx._etIsAdjustmentLayerClip(masterAL), true);

  const foundBase = ctx._etFindDominantVideoUnderClip(mockSeq, shotAL, 5);
  assert.equal(foundBase, baseClip1, 'Must pick base L7626.MP4 instead of Master AL, meme.png, or Screen film burn');

  // Verify Nest penetration matches raw L7626.MP4
  const nestedSeq = {
    sequenceID: 'seq-nest-7626',
    name: 'Nest_Stabilize_L7626.MP4',
    projectItem: { nodeId: 'node-nest-seq' },
    videoTracks: {
      numTracks: 1,
      0: { clips: { numItems: 1, 0: baseClip1 } }
    }
  };
  ctx.app = { project: { sequences: { numItems: 1, 0: nestedSeq } } };
  const nestTrackClip = {
    name: 'Nest_Stabilize_L7626.MP4',
    projectItem: { nodeId: 'node-nest-seq', name: 'Nest_Stabilize_L7626.MP4', isSequence: () => true, getMediaPath: () => '' },
    components: { numItems: 0 }
  };
  const srcRaw = ctx._etResolveClipSourceKeys(baseClip1);
  const srcNest = ctx._etResolveClipSourceKeys(nestTrackClip);
  assert.equal(ctx._etSourcesMatch(srcRaw, srcNest), true, 'Raw clip and Nest clip containing it must match');

  const bridge = require('../extension/js/nativeClipboardBridge');
  assert.ok(bridge.buildMacPremiereScript('delay 0.1').includes('Adobe Premiere Pro'));
  assert.ok(bridge.buildWinSendKeysScript('$wshell.SendKeys("^c")').includes('Premiere'));
});

test('Bin Finder penetrates Nests & cycles, Step Clip skips AL/overlays, Zoom +10% additive & Fill Frame work', () => {
  const vm = require('node:vm');
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = { $: { global: {} }, JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean, Object: Object, Array: Array, Date: Date, Error: Error, Time: function () { this.seconds = 0; this.ticks = '0'; }, app: {} };
  vm.runInNewContext(hostCode, ctx);

  // Normal clip in Premiere 2026 has numeric Blend Mode = 16 (not 0!), must NOT be treated as overlay
  const normalOpacity = {
    numItems: 1,
    0: { matchName: 'AE.ADBE Opacity', displayName: 'Opacity', properties: { numItems: 1, 0: { displayName: 'Blend Mode', getValue: () => 16 } } }
  };
  const binItem = { nodeId: 'n-7283', name: 'L7283.MP4', isSequence: () => false, getMediaPath: () => '/vid/L7283.MP4', getProjectMetadata: () => '<VideoInfo>3840 x 2160</VideoInfo>' };
  const c1 = { name: 'L7283.MP4 [50%]', start: { seconds: 5, ticks: '50' }, end: { seconds: 10, ticks: '100' }, projectItem: binItem, components: normalOpacity, setSelected: () => {}, isSelected: () => false };
  const c2 = { name: 'L7283.MP4 [60%]', start: { seconds: 20, ticks: '200' }, end: { seconds: 25, ticks: '250' }, projectItem: binItem, components: normalOpacity, setSelected: () => {}, isSelected: () => false };
  const nestedInner = { name: 'L7283.MP4', start: { seconds: 0, ticks: '0' }, end: { seconds: 4, ticks: '40' }, projectItem: binItem, components: { numItems: 0 } };
  const nestSeq = { sequenceID: 'seq-nest', name: 'Nest_Stabilize_L7283.MP4', projectItem: { nodeId: 'n-nest' }, videoTracks: { numTracks: 1, 0: { clips: { numItems: 1, 0: nestedInner } } } };
  const c3Nest = { name: 'Nest_Stabilize_L7283.MP4', start: { seconds: 35, ticks: '350' }, end: { seconds: 39, ticks: '390' }, projectItem: { nodeId: 'n-nest', name: 'Nest_Stabilize_L7283.MP4', isSequence: () => true, getMediaPath: () => '' }, components: { numItems: 0 }, setSelected: () => {}, isSelected: () => false };

  const alClip = { name: 'Adjustment Layer', start: { seconds: 0, ticks: '0' }, end: { seconds: 50, ticks: '500' }, isAdjustmentLayer: () => true, projectItem: { nodeId: 'n-al', name: 'Adjustment Layer', isSequence: () => false, getMediaPath: () => '' }, components: { numItems: 0 }, setSelected: () => {}, isSelected: () => false };
  const filmBurn = { name: 'burn.mp4', start: { seconds: 8, ticks: '80' }, end: { seconds: 12, ticks: '120' }, projectItem: { nodeId: 'n-burn', name: 'burn.mp4', isSequence: () => false, getMediaPath: () => '/fx/burn.mp4' }, components: { numItems: 1, 0: { matchName: 'AE.ADBE Opacity', displayName: 'Opacity', properties: { numItems: 1, 0: { displayName: 'Blend Mode', getValue: () => 4 } } } }, setSelected: () => {}, isSelected: () => false };

  let playerPos = '0';
  const mainSeq = {
    sequenceID: 'seq-main',
    frameSizeHorizontal: 1920,
    frameSizeVertical: 1080,
    setPlayerPosition: (t) => { playerPos = String(t); },
    getPlayerPosition: () => ({ seconds: Number(playerPos) / 10, ticks: playerPos }),
    videoTracks: {
      numTracks: 3,
      0: { clips: { numItems: 3, 0: c1, 1: c2, 2: c3Nest } },
      1: { clips: { numItems: 1, 0: filmBurn } },
      2: { clips: { numItems: 1, 0: alClip } }
    },
    audioTracks: { numTracks: 0 }
  };

  ctx.app = {
    project: { activeSequence: mainSeq, sequences: { numItems: 2, 0: mainSeq, 1: nestSeq } },
    getCurrentProjectViewSelection: () => [binItem]
  };

  const f1 = JSON.parse(ctx.dowstreamFindBinSelectionOnTimeline());
  assert.equal(f1.totalMatches, 3, 'Must find 2 raw clips + 1 Nest clip');
  assert.equal(f1.jumpedIndex, 0);
  const f2 = JSON.parse(ctx.dowstreamFindBinSelectionOnTimeline());
  assert.equal(f2.jumpedIndex, 1);
  const f3 = JSON.parse(ctx.dowstreamFindBinSelectionOnTimeline());
  assert.equal(f3.jumpedIndex, 2);

  // Step clip must skip Adjustment Layer & Film Burn
  const stepRes = JSON.parse(ctx.dowstreamStepTimelineClip(JSON.stringify({ direction: 'next' })));
  assert.equal(stepRes.ok, true);
  assert.ok(!/Adjustment|burn/i.test(stepRes.clipName));

  // Additive +10% Zoom: 55% -> 65%
  let writtenKeys = [];
  const scaleProp = {
    displayName: 'Scale',
    getValue: () => 55,
    setValue: () => {},
    isTimeVarying: () => false,
    setTimeVarying: () => {},
    addKey: () => {},
    setValueAtKey: (_t, v) => { writtenKeys.push(v); }
  };
  const zoomClip = {
    name: 'ZoomMe',
    inPoint: { seconds: 0 },
    outPoint: { seconds: 5 },
    start: { seconds: 0 },
    end: { seconds: 5 },
    isSelected: () => true,
    components: { numItems: 1, 0: { matchName: 'AE.ADBE Motion', displayName: 'Motion', properties: { numItems: 1, 0: scaleProp } } }
  };
  mainSeq.videoTracks[0].clips = { numItems: 1, 0: zoomClip };
  mainSeq.videoTracks.numTracks = 1;
  const zRes = JSON.parse(ctx.dowstreamApplyZoom(JSON.stringify({ mode: 'full', direction: 'in', amountPct: 10, keyStyle: 'two' })));
  assert.equal(zRes.ok, true);
  assert.deepEqual(writtenKeys, [55, 65]);

  // Verify Grid Layout always adds Transform BEFORE Crop even when 16:9 clip fits 2x2 cell cleanly
  const addedEffects = [];
  const gridClip = {
    name: 'CellClip',
    start: { seconds: 0, ticks: '0' },
    isSelected: () => true,
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE Motion',
        displayName: 'Motion',
        properties: {
          numItems: 2,
          0: { displayName: 'Scale', setValue: () => {}, isTimeVarying: () => false },
          1: { displayName: 'Position', getValue: () => [0.5, 0.5], setValue: () => {}, isTimeVarying: () => false }
        }
      }
    }
  };
  mainSeq.videoTracks[0].clips = { numItems: 1, 0: gridClip };
  ctx.qe = {
    project: {
      getActiveSequence: () => ({
        getVideoTrackAt: () => ({
          numItems: 1,
          getItemAt: () => ({
            start: { ticks: '0' },
            numComponents: 1,
            addVideoEffect: (eff) => {
              addedEffects.push(eff.name);
              const idx = gridClip.components.numItems++;
              gridClip.components[idx] = {
                matchName: eff.name === 'Transform' ? 'AE.ADBE Geometry2' : 'AE.ADBE Crop',
                displayName: eff.name,
                properties: { numItems: 0 }
              };
            }
          })
        })
      }),
      getVideoEffectByName: (name) => ({ name })
    }
  };
  ctx.app.enableQE = () => {};
  const gRes = JSON.parse(ctx.dowstreamApplyGridLayout(JSON.stringify({ rows: 2, cols: 2, gapPx: 0 })));
  assert.equal(gRes.ok, true, gRes.error || 'dowstreamApplyGridLayout failed');
  assert.deepEqual(addedEffects, ['Transform', 'Crop']);

  // Verify Auto Fill Frame scales 4K (3840x2160) clip at 100% down to 50% on 1080p sequence
  let autoFilledScale = 100;
  const clip4k = {
    name: 'L7302.MP4',
    start: { seconds: 10, ticks: '100' },
    projectItem: binItem,
    components: {
      numItems: 2,
      0: normalOpacity[0],
      1: {
        matchName: 'AE.ADBE Motion',
        displayName: 'Motion',
        properties: {
          numItems: 1,
          0: { displayName: 'Scale', getValue: () => autoFilledScale, setValue: (v) => { autoFilledScale = v; }, isTimeVarying: () => false }
        }
      }
    }
  };
  mainSeq.videoTracks[0].clips = { numItems: 1, 0: clip4k };
  const fillRes = JSON.parse(ctx.dowstreamFillFrameNow(JSON.stringify({ autoOnly: true })));
  assert.equal(fillRes.ok, true);
  assert.equal(fillRes.filled, 1);
  assert.equal(autoFilledScale, 50);

  // Verify Restore Clip Video sets mediaType=4 (All) and deletes scratch audio clip spawned by overwriteClip
  let inMediaType = null;
  let removedScratchAudio = false;
  const pItemRestore = {
    nodeId: 'n-restore',
    setInPoint: (_t, m) => { inMediaType = m; },
    setOutPoint: () => {}
  };
  const selAudClip = {
    name: 'L7301.MP4',
    start: { seconds: 10, ticks: '100' },
    end: { seconds: 13, ticks: '130' },
    inPoint: { seconds: 5, ticks: '50' },
    outPoint: { seconds: 8, ticks: '80' },
    isSelected: () => true,
    projectItem: pItemRestore
  };
  const scratchAudioClips = [];
  const restoreSeq = {
    videoTracks: {
      numTracks: 1,
      0: { clips: { numItems: 0 }, overwriteClip: () => {} }
    },
    audioTracks: {
      numTracks: 2,
      0: { clips: { numItems: 1, 0: selAudClip }, setLocked: () => {}, isLocked: () => false },
      1: {
        clips: {
          get numItems() { return scratchAudioClips.length; },
          0: null
        },
        setLocked: () => {},
        isLocked: () => false
      }
    }
  };
  restoreSeq.videoTracks[0].overwriteClip = () => {
    const spawned = {
      start: { seconds: 10, ticks: '100' },
      projectItem: pItemRestore,
      remove: () => { removedScratchAudio = true; scratchAudioClips.length = 0; }
    };
    scratchAudioClips.push(spawned);
    restoreSeq.audioTracks[1].clips[0] = spawned;
  };
  ctx.app.project.activeSequence = restoreSeq;
  const rVidRes = JSON.parse(ctx.dowstreamRestoreClipVideo(JSON.stringify({ videoTrack: 1 })));
  assert.equal(rVidRes.ok, true);
  assert.equal(inMediaType, 4);
  assert.equal(removedScratchAudio, true);

  // Verify _etHasTimeRemapping detects speed-ramped clip even when isTimeVarying()=false & getValue()=100
  const trMismatchClip = {
    start: { seconds: 0 },
    end: { seconds: 4.0 },
    inPoint: { seconds: 0 },
    outPoint: { seconds: 2.5 },
    getSpeed: () => 1,
    components: { numItems: 0 }
  };
  assert.equal(ctx._etHasTimeRemapping(trMismatchClip), true, 'Must detect Time Remapping via timeline/media duration mismatch');

  const trMidSampleClip = {
    start: { seconds: 0 },
    end: { seconds: 2.5 },
    inPoint: { seconds: 0 },
    outPoint: { seconds: 2.5 },
    getSpeed: () => 1,
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE TimeRemapping',
        displayName: 'Time Remapping',
        properties: {
          numItems: 1,
          0: {
            displayName: 'Speed',
            isTimeVarying: () => false,
            getValue: () => 100,
            getValueAtTime: (t) => (t.seconds > 1.0 && t.seconds < 2.0 ? 55 : 100)
          }
        }
      }
    }
  };
  assert.equal(ctx._etHasTimeRemapping(trMidSampleClip), true, 'Must detect Time Remapping via mid-clip Speed=55% sample');

  const normalSpeedClip = {
    start: { seconds: 0 },
    end: { seconds: 2.5 },
    inPoint: { seconds: 0 },
    outPoint: { seconds: 2.5 },
    getSpeed: () => 1,
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE TimeRemapping',
        displayName: 'Time Remapping',
        properties: {
          numItems: 1,
          0: { displayName: 'Speed', isTimeVarying: () => false, getValue: () => 100, getValueAtTime: () => 100 }
        }
      }
    }
  };
  assert.equal(ctx._etHasTimeRemapping(normalSpeedClip), false);
});

test('v2.2.0 Color Vault multi-track + openSequence + Pro Editing Utilities', () => {
  const vm = require('node:vm');
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = {
    $: { global: {} },
    JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean,
    Object: Object, Array: Array, Date: Date, Error: Error,
    ProjectItemType: { BIN: 2, CLIP: 1 },
    Time: function () { this.seconds = 0; this.ticks = '0'; },
    app: {}
  };
  vm.runInNewContext(hostCode, ctx);

  // 1. Verify Color Vault finds Adjustment Layer pasted on V5 (trackIndex 4), trims to 2s, and calls openSequence
  const openedSeqs = [];
  const vaultAL = {
    name: 'Adjustment Layer',
    start: { seconds: 10.0, ticks: '100' },
    end: { seconds: 35.0, ticks: '350' },
    isAdjustmentLayer: () => true,
    setSelected: () => {},
    projectItem: { nodeId: 'al-1', name: 'Adjustment Layer', isSequence: () => false, getMediaPath: () => '' },
    components: { numItems: 0 }
  };
  const vaultSeq = {
    sequenceID: 'seq-vault',
    name: '_SwiftEdit_Color_Vault',
    setPlayerPosition: () => {},
    videoTracks: {
      numTracks: 5,
      0: { clips: { numItems: 0 } },
      1: { clips: { numItems: 0 } },
      2: { clips: { numItems: 0 } },
      3: { clips: { numItems: 0 } },
      4: { clips: { numItems: 1, 0: vaultAL } }
    },
    audioTracks: { numTracks: 0 }
  };
  const origSeq = {
    sequenceID: 'seq-orig',
    name: 'Main',
    frameSizeHorizontal: 1920,
    frameSizeVertical: 1080,
    inSet: null,
    outSet: null,
    setInPoint: (t) => { origSeq.inSet = t; },
    setOutPoint: (t) => { origSeq.outSet = t; },
    setPlayerPosition: () => {},
    videoTracks: { numTracks: 1, 0: { clips: { numItems: 0 } } },
    audioTracks: { numTracks: 0 }
  };
  ctx.app = {
    enableQE: () => {},
    project: {
      activeSequence: origSeq,
      openSequence: (id) => { openedSeqs.push(id); },
      sequences: { numItems: 2, 0: origSeq, 1: vaultSeq },
      rootItem: { children: { numItems: 0 }, createBin: () => ({ children: { numItems: 0 } }) },
      importFiles: () => {}
    }
  };

  ctx.$.global._dsVaultSaveCtx = { origSeqId: 'seq-orig', vaultSeqId: 'seq-vault', slotIndex: 1, isAL: true };
  const finSave = JSON.parse(ctx.dowstreamVaultFinishSave());
  assert.equal(finSave.ok, true);
  assert.equal(finSave.savedVerified, true, 'Must find saved AL on V5 inside Vault');
  assert.equal(vaultAL.end.seconds, 12.0, 'Must trim long Vault clip to 2s');
  assert.ok(openedSeqs.includes('seq-orig'), 'Must call app.project.openSequence when returning');

  // 2. Verify Set In/Out & Toggle Enable/Disable
  const cA = { name: 'A', start: { seconds: 2, ticks: '20' }, end: { seconds: 6, ticks: '60' }, isSelected: () => true, disabled: false, components: { numItems: 0 } };
  const cB = { name: 'B', start: { seconds: 8, ticks: '80' }, end: { seconds: 15, ticks: '150' }, isSelected: () => true, disabled: false, components: { numItems: 0 } };
  origSeq.videoTracks[0].clips = { numItems: 2, 0: cA, 1: cB };
  const ioRes = JSON.parse(ctx.dowstreamSetInOutFromSelection());
  assert.equal(ioRes.ok, true);
  assert.equal(ioRes.inSec, 2);
  assert.equal(ioRes.outSec, 15);
  assert.equal(origSeq.inSet, '20');
  assert.equal(origSeq.outSet, '150');

  const togRes = JSON.parse(ctx.dowstreamToggleClipEnabled());
  assert.equal(togRes.ok, true);
  assert.equal(togRes.disabled, true);
  assert.equal(cA.disabled, true);
  assert.equal(cB.disabled, true);

  // 3. Verify Copy/Paste Motion
  let dstScale = 100;
  cA.components = {
    numItems: 1,
    0: { matchName: 'AE.ADBE Motion', displayName: 'Motion', properties: { numItems: 1, 0: { displayName: 'Scale', isTimeVarying: () => false, getValue: () => 62.5 } } }
  };
  cB.components = {
    numItems: 1,
    0: { matchName: 'AE.ADBE Motion', displayName: 'Motion', properties: { numItems: 1, 0: { displayName: 'Scale', isTimeVarying: () => false, setTimeVarying: () => {}, setValue: (v) => { dstScale = v; } } } }
  };
  cB.isSelected = () => false;
  const cmRes = JSON.parse(ctx.dowstreamCopyMotionParams());
  assert.equal(cmRes.ok, true);
  cA.isSelected = () => false;
  cB.isSelected = () => true;
  const pmRes = JSON.parse(ctx.dowstreamPasteMotionParams());
  assert.equal(pmRes.ok, true);
  assert.equal(dstScale, 62.5);

  // 4. Verify Cinema Letterbox 2.35:1 on 1920x1080 (~12.16% Top & Bottom) & Export Frame PNG & Batch Transitions
  let topCrop = 0;
  let botCrop = 0;
  cB.components = {
    numItems: 1,
    0: {
      matchName: 'AE.ADBE Crop',
      displayName: 'Crop',
      properties: {
        numItems: 2,
        0: { displayName: 'Top', setValue: (v) => { topCrop = v; } },
        1: { displayName: 'Bottom', setValue: (v) => { botCrop = v; } }
      }
    }
  };
  const addedTrans = [];
  let exportedFrame = null;
  ctx.qe = {
    project: {
      getActiveSequence: () => ({
        CTI: { timecode: '00:01:02:03' },
        exportFramePNG: (tc, fp) => { exportedFrame = { tc, fp }; },
        getVideoTrackAt: () => ({
          numItems: 1,
          getItemAt: () => ({
            start: { ticks: '80' },
            addTransition: (tObj, isStart, tc) => { addedTrans.push({ name: tObj.name, isStart, tc }); }
          })
        })
      }),
      getVideoTransitionByName: (name) => ({ name })
    }
  };
  const lbRes = JSON.parse(ctx.dowstreamApplyCinemaLetterbox(JSON.stringify({ ratio: 2.35 })));
  assert.equal(lbRes.ok, true);
  assert.ok(topCrop > 12.0 && topCrop < 12.3);
  assert.equal(topCrop, botCrop);

  const trRes = JSON.parse(ctx.dowstreamApplyBatchTransitions(JSON.stringify({ kind: 'video', videoTransition: 'Cross Dissolve', edge: 'both', frames: 12 })));
  assert.equal(trRes.ok, true);
  assert.equal(trRes.appliedVideo, 2);
  assert.equal(addedTrans.length, 2);

  const exRes = JSON.parse(ctx.dowstreamExportCurrentFramePNG(JSON.stringify({ outputPath: '/tmp/frame.png', importToBin: false })));
  assert.equal(exRes.ok, true);
  assert.deepEqual(exportedFrame, { tc: '00:01:02:03', fp: '/tmp/frame.png' });

  // 5. Verify nativeClipboardBridge exports health check & uses physical key code 20
  const bridge = require('../extension/js/nativeClipboardBridge');
  assert.equal(typeof bridge.checkAutomationHealth, 'function');
  const macScript = bridge.buildMacPremiereScript('  key code 20 using {shift down}');
  assert.ok(macScript.includes('key code 20'));
  assert.ok(!macScript.includes('keystroke "3"'));

  // 6. Verify Zoom In/Out on Slow-mo (83%) clip places keyframes at inPoint/speed .. (inPoint/speed + tlDur)
  const slowKeyTimes = [];
  const slowScaleProp = {
    displayName: 'Scale',
    getValue: () => 50,
    setValue: () => {},
    isTimeVarying: () => false,
    setTimeVarying: () => {},
    addKey: (t) => { slowKeyTimes.push(Number(t.seconds.toFixed(2))); },
    setValueAtKey: () => {}
  };
  const slowClip = {
    name: 'L7785.MP4 [83%]',
    inPoint: { seconds: 20.0 },
    outPoint: { seconds: 22.49 },
    start: { seconds: 100.0 },
    end: { seconds: 103.0 },
    getSpeed: () => 0.83,
    isSelected: () => true,
    components: {
      numItems: 1,
      0: { matchName: 'AE.ADBE Motion', displayName: 'Motion', properties: { numItems: 1, 0: slowScaleProp } }
    }
  };
  origSeq.videoTracks[0].clips = { numItems: 1, 0: slowClip };
  const szRes = JSON.parse(ctx.dowstreamApplyZoom(JSON.stringify({ mode: 'full', direction: 'out', amountPct: 10, keyStyle: 'two' })));
  assert.equal(szRes.ok, true);
  assert.deepEqual(slowKeyTimes, [24.1, 27.1], 'Slow-mo 83% keyframes must use speed-scaled time (20/0.83=24.10 .. +3.0=27.10)');

  // 7. Verify FCP XML Time Remapping parser distinguishes speed-ramped clip at 54s from normal clip of same name at 10s
  const sampleXml = `
    <xmeml><sequence><rate><timebase>25</timebase></rate><media><video><track>
      <clipitem><name>L7785.MP4</name><start>250</start><end>350</end></clipitem>
      <clipitem><name>L7785.MP4</name><start>1350</start><end>1450</end>
        <filter><effect><effectid>timeremap</effectid>
          <parameter><parameterid>variablespeed</parameterid><value>TRUE</value></parameter>
          <parameter><parameterid>speed</parameterid><value>65</value></parameter>
        </effect></filter>
      </clipitem>
    </track></video></media></sequence></xmeml>`;
  assert.equal(ctx._etExtractTimeRemapFromFcpXml(sampleXml, 'L7785.MP4', 10.0), false, 'Normal clip at 10s must not trigger Time Remap');
  assert.equal(ctx._etExtractTimeRemapFromFcpXml(sampleXml, 'L7785.MP4', 54.0), true, 'Time-remapped clip at 54s must trigger Auto-Nest');
});

test('v2.2.9 Color Vault never duplicates sequence & Auto-Ducking holds duckDb across split music cuts', () => {
  const vm = require('node:vm');
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = {
    $: { global: {} },
    JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean,
    Object: Object, Array: Array, Date: Date, Error: Error,
    ProjectItemType: { BIN: 2, CLIP: 1 },
    Time: function () { this.seconds = 0; this.ticks = '0'; },
    app: {}
  };
  vm.runInNewContext(hostCode, ctx);

  // 1. Color Vault must create via createNewSequenceFromClips (never calling templateSeq.clone()) and reuse across saves
  let cloneCalled = 0;
  let createFromClipsCalls = 0;
  let seedRemoved = false;
  const seqList = [];
  const rootBins = [];
  const vaultBinChildren = [];
  const vaultBin = {
    name: 'SwiftEdit Color Vault',
    type: 2,
    children: {
      get numItems() { return vaultBinChildren.length; }
    }
  };
  const rootItem = {
    children: {
      get numItems() { return rootBins.length; }
    },
    createBin: (name) => {
      if (name === 'SwiftEdit Color Vault') {
        rootBins.push(vaultBin);
        rootItem.children[rootBins.length - 1] = vaultBin;
        return vaultBin;
      }
      return null;
    }
  };
  const mainSeq = {
    sequenceID: 'main-seq-1',
    name: 'tiec-nha-gai',
    clone: () => { cloneCalled++; return true; },
    videoTracks: { numTracks: 0 },
    audioTracks: { numTracks: 0 }
  };
  seqList.push(mainSeq);
  const sequencesCol = {
    get numItems() { return seqList.length; },
    0: mainSeq
  };
  const seedItem = { name: 'Adjustment Layer', type: 1, isSequence: () => false };

  ctx.app = {
    project: {
      rootItem: rootItem,
      sequences: sequencesCol,
      activeSequence: mainSeq,
      createNewSequenceFromClips: (name, items, bin) => {
        createFromClipsCalls++;
        const vProjItem = { name: name, nodeId: 'vault-node-1', isSequence: () => true, moveBin: () => {} };
        const vSeq = {
          sequenceID: 'vault-seq-1',
          name: name,
          projectItem: vProjItem,
          videoTracks: {
            numTracks: 1,
            0: {
              clips: {
                numItems: 1,
                0: { remove: () => { seedRemoved = true; } }
              }
            }
          },
          audioTracks: { numTracks: 0 }
        };
        seqList.push(vSeq);
        sequencesCol[seqList.length - 1] = vSeq;
        if (bin === vaultBin) {
          vaultBinChildren.push(vProjItem);
          vaultBin.children[vaultBinChildren.length - 1] = vProjItem;
        }
        return vSeq;
      }
    }
  };

  const v1 = ctx._etFindOrCreateColorVaultSequence(mainSeq, seedItem);
  assert.ok(v1, 'Must create Color Vault sequence');
  assert.equal(v1.sequenceID, 'vault-seq-1');
  assert.equal(cloneCalled, 0, 'Must NEVER call templateSeq.clone() when createNewSequenceFromClips is available');
  assert.equal(createFromClipsCalls, 1);
  assert.equal(seedRemoved, true, 'Seed clip must be cleared from Vault sequence');

  // Second save must reuse existing Vault without creating another sequence
  const v2 = ctx._etFindOrCreateColorVaultSequence(mainSeq, seedItem);
  assert.equal(v2, v1, 'Must reuse existing Color Vault');
  assert.equal(createFromClipsCalls, 1);
  assert.equal(cloneCalled, 0);

  // 2. Auto-Ducking across 3 consecutive split music pieces [0..25], [25..35], [35..50] under voice [10..40]
  const REF_ZERO_DB = 0.17782794;
  const toDb = (lin) => Number((20 * Math.log10(lin / REF_ZERO_DB)).toFixed(2));
  const makeMusicClip = (startSec, endSec, inSec) => {
    const keys = [];
    let curVal = REF_ZERO_DB;
    let tv = false;
    const lvlProp = {
      displayName: 'Level',
      isTimeVarying: () => tv,
      setTimeVarying: (v) => { tv = Boolean(v); if (!v) keys.length = 0; },
      getValue: () => curVal,
      setValue: (v) => { curVal = v; },
      getKeys: () => keys.map((k) => ({ seconds: k.sec })),
      getValueAtKey: (t) => {
        const hit = keys.find((k) => Math.abs(k.sec - t.seconds) < 0.001);
        return hit ? hit.val : curVal;
      },
      removeKey: () => {},
      addKey: (t) => {
        if (!keys.find((k) => Math.abs(k.sec - t.seconds) < 0.001)) {
          keys.push({ sec: Number(t.seconds.toFixed(3)), val: curVal });
        }
      },
      setValueAtKey: (t, v) => {
        const hit = keys.find((k) => Math.abs(k.sec - t.seconds) < 0.001);
        if (hit) hit.val = v;
        else keys.push({ sec: Number(t.seconds.toFixed(3)), val: v });
      }
    };
    return {
      start: { seconds: startSec, ticks: String(startSec * 1000) },
      end: { seconds: endSec, ticks: String(endSec * 1000) },
      inPoint: { seconds: inSec },
      isSelected: () => true,
      components: {
        numItems: 1,
        0: { matchName: 'ADBE Volume', displayName: 'Volume', properties: { numItems: 1, 0: lvlProp } }
      },
      _keys: keys,
      _getVal: () => curVal,
      _isTv: () => tv
    };
  };

  const m1 = makeMusicClip(0, 25, 0);
  const m2 = makeMusicClip(25, 35, 25);
  const m3 = makeMusicClip(35, 50, 35);
  const duckSeq = {
    audioTracks: {
      numTracks: 2,
      0: { clips: { numItems: 1, 0: { start: { seconds: 10 }, end: { seconds: 40 } } } },
      1: { clips: { numItems: 3, 0: m1, 1: m2, 2: m3 } }
    }
  };
  ctx.app.project.activeSequence = duckSeq;

  const duckRes = JSON.parse(ctx.dowstreamApplyAutoDucking(JSON.stringify({
    voiceTrack: 1,
    musicTrack: 2,
    selectedOnly: false,
    baseDb: 0,
    duckDb: -12,
    fadeSec: 1.0,
    fadeKeys: 3,
    voiceAlign: 'center'
  })));
  assert.equal(duckRes.ok, true);
  assert.equal(duckRes.duckedClips, 3);

  // Piece 1 [0..25]: fades down 9.5 (0dB) -> 10.0 (-6dB) -> 10.5 (-12dB), holds -12dB into cut at 25s (NO jump to 0dB!)
  assert.deepEqual(
    m1._keys.map((k) => [k.sec, toDb(k.val)]),
    [[9.5, 0], [10, -6], [10.5, -12]],
    'Clip 1 must fade down and hold -12dB at cut without jumping back up to 0dB'
  );

  // Piece 2 [25..35] completely under voice: flat -12dB (zero jump up to 0dB)
  assert.equal(m2._isTv(), false);
  assert.equal(toDb(m2._getVal()), -12, 'Split middle piece completely under voice must stay flat at -12dB');

  // Piece 3 [35..50]: holds -12dB from cut until 39.5s, then fades smoothly up to 0dB
  assert.deepEqual(
    m3._keys.map((k) => [k.sec, toDb(k.val)]),
    [[39.5, -12], [40, -6], [40.5, 0]],
    'Clip 3 must start at -12dB across the cut and only fade up when voice ends'
  );

  // 3. Cut right in the middle of fade-down (at 10.0s): seamless -6dB on both sides of the cut
  const mcA = makeMusicClip(0, 10, 0);
  const mcB = makeMusicClip(10, 25, 10);
  ctx.app.project.activeSequence = {
    audioTracks: {
      numTracks: 2,
      0: { clips: { numItems: 1, 0: { start: { seconds: 10 }, end: { seconds: 40 } } } },
      1: { clips: { numItems: 2, 0: mcA, 1: mcB } }
    }
  };
  const midCutRes = JSON.parse(ctx.dowstreamApplyAutoDucking(JSON.stringify({
    voiceTrack: 1, musicTrack: 2, selectedOnly: false, baseDb: 0, duckDb: -12, fadeSec: 1.0, fadeKeys: 3, voiceAlign: 'center'
  })));
  assert.equal(midCutRes.ok, true);
  assert.deepEqual(mcA._keys.map((k) => [k.sec, toDb(k.val)]), [[9.5, 0], [10, -6]]);
  assert.deepEqual(mcB._keys.map((k) => [k.sec, toDb(k.val)]), [[10, -6], [10.5, -12]]);
});

test('v2.3.0 P1/P2 audit fixes: path reservation, cancel tokens, HTTP downloader, subtitles, audio AI & stabilize', async () => {
  const http = require('node:http');
  const vm = require('node:vm');
  const speech = require('../extension/js/speechEngine');
  const harmoWorker = require('../extension/js/harmoWorker');

  // 1. reserveOutputPath + parallel convertLocalFile
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftedit-v230-'));
  try {
    const outDir = path.join(tmpDir, 'out');
    const r1 = engine.reserveOutputPath(outDir, 'Track Name', 'wav');
    const r2 = engine.reserveOutputPath(outDir, 'Track Name', 'wav');
    assert.notEqual(r1, r2);
    assert.ok(fs.existsSync(r1));
    assert.ok(fs.existsSync(r2));
    fs.unlinkSync(r1);
    fs.unlinkSync(r2);

    const bins = engine.resolveBinaries(EXTENSION_ROOT);
    if (bins.ffmpeg) {
      const sampleSrc = path.join(tmpDir, 'tone.m4a');
      execFileSync(bins.ffmpeg, [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:a', 'aac', sampleSrc
      ], { stdio: 'ignore' });

      const histFile = path.join(tmpDir, 'history.json');
      const [c1, c2] = await Promise.all([
        engine.convertLocalFile({
          inputPath: sampleSrc,
          format: 'wav',
          sampleRate: 48000,
          outputDir: outDir,
          extensionRoot: EXTENSION_ROOT,
          historyFile: histFile
        }),
        engine.convertLocalFile({
          inputPath: sampleSrc,
          format: 'wav',
          sampleRate: 48000,
          outputDir: outDir,
          extensionRoot: EXTENSION_ROOT,
          historyFile: histFile
        })
      ]);
      assert.notEqual(c1.entry.filePath, c2.entry.filePath);
      assert.ok(fs.existsSync(c1.entry.filePath));
      assert.ok(fs.existsSync(c2.entry.filePath));
      const leftoverParts = fs.readdirSync(outDir).filter((f) => f.includes('.part.'));
      assert.equal(leftoverParts.length, 0);

      // Pre-canceled token -> rejects CancelError and writes nothing to history
      const histPre = path.join(tmpDir, 'hist_cancel.json');
      const preTok = engine.createCancelToken();
      preTok.cancel();
      await assert.rejects(
        () => engine.convertLocalFile({
          inputPath: sampleSrc,
          format: 'wav',
          outputDir: outDir,
          extensionRoot: EXTENSION_ROOT,
          historyFile: histPre,
          cancelToken: preTok
        }),
        (err) => engine.isCancelError(err)
      );
      assert.equal(engine.loadHistory(histPre).length, 0);
    }

    // 2. HTTP downloader: slow stream cancellation, idle timeout, redirect loop, truncated body
    let mode = 'slow';
    const srv = http.createServer((req, res) => {
      if (mode === 'slow') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '100000' });
        res.write(Buffer.alloc(1024, 65));
        const iv = setInterval(() => {
          if (!res.destroyed) res.write(Buffer.alloc(1024, 65));
        }, 120);
        res.on('close', () => clearInterval(iv));
      } else if (mode === 'hang') {
        // intentionally never send headers/data
      } else if (mode === 'loop') {
        res.writeHead(302, { Location: '/loop' });
        res.end();
      } else if (mode === 'short') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': '5000' });
        res.end(Buffer.from('short-body'));
      }
    });

    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
      const dlCancel = path.join(tmpDir, 'dl_cancel.bin');
      const dlTok = engine.createCancelToken();
      setTimeout(() => dlTok.cancel(), 80);
      await assert.rejects(
        () => engine.downloadDirectFile(`http://127.0.0.1:${port}/file`, dlCancel, null, {}, 5, { cancelToken: dlTok }),
        (err) => engine.isCancelError(err)
      );
      assert.equal(fs.existsSync(dlCancel), false);
      assert.equal(fs.existsSync(dlCancel + '.part'), false);

      mode = 'hang';
      const dlTimeout = path.join(tmpDir, 'dl_timeout.bin');
      await assert.rejects(
        () => engine.downloadDirectFile(`http://127.0.0.1:${port}/hang`, dlTimeout, null, {}, 5, { idleTimeoutMs: 250 }),
        /Hết thời gian chờ/
      );
      assert.equal(fs.existsSync(dlTimeout + '.part'), false);

      mode = 'loop';
      await assert.rejects(
        () => engine.downloadDirectFile(`http://127.0.0.1:${port}/loop`, path.join(tmpDir, 'dl_loop.bin'), null, {}, 2),
        /Quá nhiều chuyển hướng/
      );

      mode = 'short';
      const dlShort = path.join(tmpDir, 'dl_short.bin');
      await assert.rejects(
        () => engine.downloadDirectFile(`http://127.0.0.1:${port}/short`, dlShort, null, {}, 5),
        /ngắt giữa chừng/
      );
      assert.equal(fs.existsSync(dlShort), false);
      assert.equal(fs.existsSync(dlShort + '.part'), false);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. looksLikeAbsolutePath & createLineSplitter
  assert.equal(engine.looksLikeAbsolutePath('C:\\Users\\a\\b.wav'), true);
  assert.equal(engine.looksLikeAbsolutePath('/Users/a.wav'), true);
  assert.equal(engine.looksLikeAbsolutePath('\\\\srv\\x.wav'), true);
  assert.equal(engine.looksLikeAbsolutePath('[download] 5% of 10MiB'), false);

  const collectedLines = [];
  const splitter = engine.createLineSplitter((l) => collectedLines.push(l));
  splitter.push('first\nsec');
  splitter.push('ond\nC:\\Out\\my_track');
  splitter.push('.wav');
  splitter.flush();
  assert.deepEqual(collectedLines, ['first', 'second', 'C:\\Out\\my_track.wav']);

  // 4. splitLongCaptions strict bounds + monotonic non-overlapping
  const shortCues = speech.splitLongCaptions([{
    id: 1,
    start: 2.0,
    end: 2.2,
    text: 'Mot hai ba bon nam sau bay tam chin muoi'
  }], 12);
  assert.equal(shortCues.length, 1);
  assert.equal(shortCues[0].start, 2.0);
  assert.equal(shortCues[0].end, 2.2);

  const tightCues = speech.splitLongCaptions([{
    id: 1,
    start: 10.0,
    end: 10.45,
    text: 'Doan thoai hoi nhanh chia ba phan ngan gon hop ly'
  }], 16);
  assert.ok(tightCues.length <= 3);
  for (let i = 0; i < tightCues.length; i++) {
    assert.ok(tightCues[i].start >= 10.0 && tightCues[i].end <= 10.45);
    assert.ok(tightCues[i].start <= tightCues[i].end);
    if (i > 0) assert.equal(tightCues[i].start, tightCues[i - 1].end);
  }
  assert.equal(tightCues[tightCues.length - 1].end, 10.45);

  // 5. buildAtempoChain & harmoWorker.num
  assert.deepEqual(speech.buildAtempoChain(4), ['atempo=2', 'atempo=2']);
  assert.deepEqual(speech.buildAtempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepEqual(speech.buildAtempoChain(1), []);
  assert.equal(harmoWorker.num('0', 0.85), 0);

  // 6. host.jsx VM tests for Audio AI track insertion + Smart Stabilize In/Out restore
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = {
    $: { global: {} },
    JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean,
    Date: Date, Error: Error,
    ProjectItemType: { BIN: 2, CLIP: 1 },
    Time: function () { this.seconds = 0; this.ticks = '0'; },
    app: {}
  };
  vm.runInNewContext(hostCode, ctx);

  // 6a. Insufficient tracks & no QE -> ok:false, overwriteClip not called, original clip not muted
  const origClip = {
    name: 'Voice.wav',
    start: { seconds: 5, ticks: '5000' },
    end: { seconds: 9, ticks: '9000' },
    disabled: false,
    isSelected: () => true,
    projectItem: { getMediaPath: () => '/tmp/Voice.wav' }
  };
  let overwriteCallsFail = 0;
  const seq1Track = {
    videoTracks: { numTracks: 1, 0: { clips: { numItems: 0 } } },
    audioTracks: {
      numTracks: 1,
      0: {
        clips: { numItems: 1, 0: origClip },
        isLocked: () => false,
        overwriteClip: () => { overwriteCallsFail++; }
      }
    }
  };
  const aiBinChildren = [
    { getMediaPath: () => '/tmp/stem1.wav', nodeId: 'n1', getInPoint: () => ({ seconds: 0 }), getOutPoint: () => ({ seconds: 3 }) },
    { getMediaPath: () => '/tmp/stem2.wav', nodeId: 'n2', getInPoint: () => ({ seconds: 0 }), getOutPoint: () => ({ seconds: 3 }) }
  ];
  const aiBin = {
    name: 'SwiftEdit Audio AI',
    type: 2,
    children: { numItems: 2, 0: aiBinChildren[0], 1: aiBinChildren[1] }
  };
  ctx.app = {
    enableQE: () => {},
    project: {
      activeSequence: seq1Track,
      rootItem: { children: { numItems: 1, 0: aiBin } },
      importFiles: () => {}
    }
  };
  const insFail = JSON.parse(ctx.dowstreamInsertAudioAiTracks(JSON.stringify({
    files: ['/tmp/stem1.wav', '/tmp/stem2.wav'],
    durationsSec: [3, 3],
    startSec: 5,
    baseTrackNumber: 2,
    muteOriginalClips: true
  })));
  assert.equal(insFail.ok, false);
  assert.match(insFail.error, /Không đủ track Audio trống/);
  assert.equal(overwriteCallsFail, 0);
  assert.equal(origClip.disabled, false);

  // 6b. 4 free tracks -> inserts A2 & A3 separately, original clip muted AFTER insertion
  const events = [];
  const makeAudioTr = (idx) => {
    const trackClips = idx === 0 ? [origClip] : [];
    return {
      isLocked: () => false,
      clips: {
        get numItems() { return trackClips.length; },
        0: trackClips[0] || null
      },
      overwriteClip: (item, ticks) => {
        events.push(`overwrite:A${idx + 1}:disabled=${origClip.disabled}`);
        const newCl = {
          start: { seconds: 5, ticks: String(ticks) },
          end: { seconds: 8, ticks: '8000' },
          projectItem: item,
          remove: () => {}
        };
        trackClips.push(newCl);
        seq4Tracks.audioTracks[idx].clips[trackClips.length - 1] = newCl;
      }
    };
  };
  const seq4Tracks = {
    videoTracks: { numTracks: 1, 0: { clips: { numItems: 0 } } },
    audioTracks: { numTracks: 4 }
  };
  seq4Tracks.audioTracks[0] = makeAudioTr(0);
  seq4Tracks.audioTracks[1] = makeAudioTr(1);
  seq4Tracks.audioTracks[2] = makeAudioTr(2);
  seq4Tracks.audioTracks[3] = makeAudioTr(3);
  ctx.app.project.activeSequence = seq4Tracks;

  const insOk = JSON.parse(ctx.dowstreamInsertAudioAiTracks(JSON.stringify({
    files: ['/tmp/stem1.wav', '/tmp/stem2.wav'],
    durationsSec: [3, 3],
    startSec: 5,
    baseTrackNumber: 2,
    muteOriginalClips: true
  })));
  assert.equal(insOk.ok, true, JSON.stringify(insOk));
  assert.deepEqual(insOk.tracks, ['A2', 'A3']);
  assert.equal(insOk.mutedOriginal, 1);
  assert.equal(origClip.disabled, true);
  assert.deepEqual(events, ['overwrite:A2:disabled=false', 'overwrite:A3:disabled=false']);

  // 6c. dowstreamSmartStabilize when createSubsequence throws -> In/Out & track targets restored
  let curInTicks = '1000';
  let curOutTicks = '9000';
  let v0Target = false;
  let a0Target = true;
  const stabSeq = {
    getInPointAsTime: () => ({ ticks: curInTicks }),
    getOutPointAsTime: () => ({ ticks: curOutTicks }),
    setInPoint: (t) => { curInTicks = String(t); },
    setOutPoint: (t) => { curOutTicks = String(t); },
    createSubsequence: () => { throw new Error('Simulated nest failure'); },
    videoTracks: {
      numTracks: 1,
      0: {
        isTargeted: () => v0Target,
        setTargeted: (v) => { v0Target = Boolean(v); },
        clips: {
          numItems: 1,
          0: {
            name: 'SlowClip.MP4',
            start: { seconds: 2, ticks: '2000' },
            end: { seconds: 4, ticks: '4000' },
            inPoint: { seconds: 0 },
            outPoint: { seconds: 1 },
            getSpeed: () => 0.5,
            isSelected: () => true,
            components: { numItems: 0 }
          }
        }
      }
    },
    audioTracks: {
      numTracks: 1,
      0: {
        isTargeted: () => a0Target,
        setTargeted: (v) => { a0Target = Boolean(v); },
        clips: { numItems: 0 }
      }
    }
  };
  ctx.app.project.activeSequence = stabSeq;
  const stabErr = JSON.parse(ctx.dowstreamSmartStabilize(JSON.stringify({ smoothness: 50 })));
  assert.equal(stabErr.ok, false);
  assert.equal(curInTicks, '1000', 'Sequence InPoint must be restored on createSubsequence failure');
  assert.equal(curOutTicks, '9000', 'Sequence OutPoint must be restored on createSubsequence failure');
  assert.equal(v0Target, false, 'Video track target must be restored on createSubsequence failure');
  assert.equal(a0Target, true, 'Audio track target must be restored on createSubsequence failure');

  // 7. Version sync + zero unsafe innerHTML interpolation in toolkitController.js
  const pkg = JSON.parse(fs.readFileSync(path.join(EXTENSION_ROOT, '..', 'package.json'), 'utf8'));
  const manifestXml = fs.readFileSync(path.join(EXTENSION_ROOT, 'CSXS', 'manifest.xml'), 'utf8');
  const mVer = manifestXml.match(/ExtensionBundleVersion="([^"]+)"/);
  assert.ok(mVer && mVer[1] === pkg.version, `manifest version (${mVer && mVer[1]}) must match package.json (${pkg.version})`);

  const tkSrc = fs.readFileSync(path.join(EXTENSION_ROOT, 'js', 'toolkitController.js'), 'utf8');
  assert.equal(/innerHTML\s*=[^\n]*(\+\s*m\.name|\+\s*it\.name|\+\s*res\.itemName)/.test(tkSrc), false);
});

test('v2.4.0 Auto-Nest false-positive fix & Source-AL Look Gallery + LUT .cube', () => {
  const vm = require('node:vm');
  const hostCode = fs.readFileSync(path.join(EXTENSION_ROOT, 'jsx', 'host.jsx'), 'utf8');
  const ctx = {
    $: { global: {} },
    JSON: JSON, Math: Math, RegExp: RegExp, String: String, Number: Number, Boolean: Boolean,
    Date: Date, Error: Error,
    ProjectItemType: { BIN: 2, CLIP: 1 },
    Time: function () { this.seconds = 0; this.ticks = '0'; },
    app: {}
  };
  vm.runInNewContext(hostCode, ctx);

  // 1. Normal 100% clip with default Premiere Time Remapping stopwatch ON + getValue()=0/false + 1-frame rounding MUST NOT trigger Nest
  const normalPremiereClip = {
    name: 'L7445.MP4',
    start: { seconds: 46.0 },
    end: { seconds: 48.04 }, // 0.04s (1 frame) rounding
    inPoint: { seconds: 10.0 },
    outPoint: { seconds: 12.0 },
    getSpeed: () => 1,
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE TimeRemapping',
        displayName: 'Time Remapping',
        properties: {
          numItems: 1,
          0: {
            displayName: 'Speed',
            isTimeVarying: () => true, // Premiere enables this by default on normal clips!
            getKeys: () => [{ seconds: 10.0 }], // 1 keyframe is not a speed ramp
            getValue: () => false, // Premiere returns 0/false/null on non-scalar TimeRemapping
            getValueAtTime: () => 0
          }
        }
      }
    }
  };
  assert.equal(ctx._etHasTimeRemapping(normalPremiereClip), false, 'Normal 100% clip with default TimeRemap stopwatch must NOT trigger Auto-Nest');

  // Real Speed Ramp with >=2 keyframes MUST trigger Nest
  const realSpeedRampClip = {
    name: 'Ramp.MP4',
    start: { seconds: 0 },
    end: { seconds: 3 },
    inPoint: { seconds: 0 },
    outPoint: { seconds: 3 },
    getSpeed: () => 1,
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE TimeRemapping',
        displayName: 'Time Remapping',
        properties: {
          numItems: 1,
          0: { displayName: 'Speed', isTimeVarying: () => true, getKeys: () => [{ seconds: 0.5 }, { seconds: 2.0 }] }
        }
      }
    }
  };
  assert.equal(ctx._etHasTimeRemapping(realSpeedRampClip), true, 'Real Speed Ramp with 2+ keys must trigger Auto-Nest');

  // 2. Source-AL Look Gallery: create Look, place below Overlay on V3 (so lands on V2), apply & swap, jump uncolored
  let al1Label = 0;
  const al1Item = {
    name: 'Adjustment Layer',
    nodeId: 'al-node-1',
    type: 1,
    isSequence: () => false,
    setColorLabel: (c) => { al1Label = c; },
    getColorLabel: () => al1Label
  };
  const al2Item = {
    name: 'Adjustment Layer',
    nodeId: 'al-node-2',
    type: 1,
    isSequence: () => false,
    setColorLabel: () => {},
    getColorLabel: () => 3
  };
  const looksBin = {
    name: 'SwiftEdit Looks',
    type: 2,
    children: { numItems: 2, 0: al1Item, 1: al2Item }
  };

  const makeClip = (name, start, end, opts) => Object.assign({
    name,
    start: { seconds: start, ticks: String(start * 1000) },
    end: { seconds: end, ticks: String(end * 1000) },
    inPoint: { seconds: 0 },
    outPoint: { seconds: end - start },
    isSelected: () => false,
    setSelected: function (v) { this._sel = Boolean(v); },
    isAdjustmentLayer: () => false,
    projectItem: { nodeId: 'src-' + name, name, getMediaPath: () => '/tmp/' + name, isSequence: () => false },
    components: { numItems: 0 },
    _sel: false
  }, opts || {});

  const clipA = makeClip('L7701.MP4', 0, 4, { isSelected: () => true });
  const clipB = makeClip('L7702.MP4', 4, 8);
  const clipC = makeClip('L7703.MP4', 12, 16);
  const filmBurnOverlay = makeClip('FilmBurn.mov', 0, 10, {
    components: {
      numItems: 1,
      0: {
        matchName: 'AE.ADBE Opacity',
        displayName: 'Opacity',
        properties: { numItems: 1, 0: { displayName: 'Blend Mode', getValue: () => 9 } } // Screen blend
      }
    }
  });

  const v1Clips = [clipA, clipB, clipC];
  const v2Clips = [];
  const v3Clips = [filmBurnOverlay];

  const makeVTrack = (arr) => ({
    isLocked: () => false,
    clips: {
      get numItems() { return arr.length; },
      0: arr[0], 1: arr[1], 2: arr[2], 3: arr[3]
    },
    overwriteClip: (item, ticks) => {
      const startSec = Number(ticks) / 1000 || 0;
      const newAl = {
        name: item.name,
        start: { seconds: startSec, ticks: String(ticks) },
        end: { seconds: startSec + 5, ticks: String((startSec + 5) * 1000) },
        inPoint: { seconds: 0 },
        outPoint: { seconds: 5 },
        isAdjustmentLayer: () => true,
        isSelected: () => false,
        setSelected: () => {},
        projectItem: item,
        components: { numItems: 0 },
        remove: function () {
          const i = arr.indexOf(this);
          if (i >= 0) {
            arr.splice(i, 1);
            for (let k = 0; k < 5; k++) trackObj.clips[k] = arr[k];
          }
        }
      };
      arr.push(newAl);
      for (let k = 0; k < arr.length; k++) trackObj.clips[k] = arr[k];
    }
  });

  let trackObj;
  const vt1 = (trackObj = makeVTrack(v1Clips));
  const vt2 = makeVTrack(v2Clips);
  // fix closure reference for vt2 remove()
  vt2.overwriteClip = (item, ticks) => {
    const startSec = Number(ticks) / 1000 || 0;
    const newAl = {
      name: item.name,
      start: { seconds: startSec, ticks: String(ticks) },
      end: { seconds: startSec + 5, ticks: String((startSec + 5) * 1000) },
      inPoint: { seconds: 0 },
      outPoint: { seconds: 5 },
      isAdjustmentLayer: () => true,
      isSelected: () => false,
      setSelected: () => {},
      projectItem: item,
      components: { numItems: 0 },
      remove: function () {
        const i = v2Clips.indexOf(this);
        if (i >= 0) {
          v2Clips.splice(i, 1);
          for (let k = 0; k < 5; k++) vt2.clips[k] = v2Clips[k];
        }
      }
    };
    v2Clips.push(newAl);
    for (let k = 0; k < v2Clips.length; k++) vt2.clips[k] = v2Clips[k];
  };
  const vt3 = makeVTrack(v3Clips);

  let phSec = 0;
  const seq = {
    getPlayerPosition: () => ({ seconds: phSec }),
    setPlayerPosition: (ticks) => { phSec = Number(ticks) / 1000 || 0; },
    videoTracks: { numTracks: 3, 0: vt1, 1: vt2, 2: vt3 },
    audioTracks: { numTracks: 0 }
  };

  // Override _etMakeTime ticks scale in mock so ticks === seconds*1000 for clean roundtrip
  ctx._etMakeTime = (sec) => ({ seconds: sec, ticks: String(Math.round(sec * 1000)) });

  ctx.app = {
    project: {
      activeSequence: seq,
      rootItem: { children: { numItems: 1, 0: looksBin } }
    }
  };

  const cRes = JSON.parse(ctx.dowstreamCreateLookFromSelection(JSON.stringify({
    name: 'CongHoa',
    labelColorIndex: 5,
    usedNodeIds: []
  })));
  assert.equal(cRes.ok, true);
  assert.equal(cRes.nodeId, 'al-node-1');
  assert.equal(al1Item.name, 'Look_CongHoa');
  assert.equal(al1Label, 5);
  assert.deepEqual(cRes.tracks, ['V2'], 'Must place Look AL on V2 (strictly below FilmBurn overlay on V3!)');
  assert.equal(v2Clips.length, 1);
  assert.equal(v2Clips[0].end.seconds, 4);

  // Jump to next uncolored clip: clipA [0..4] is covered by V2 AL, so must jump to clipB [4..8]!
  phSec = 0;
  const jump1 = JSON.parse(ctx.dowstreamJumpToNextUncoloredClip('{}'));
  assert.equal(jump1.ok, true);
  assert.equal(jump1.found, true);
  assert.equal(jump1.clipName, 'L7702.MP4');
  assert.equal(jump1.remaining, 2);

  // Select clipA & clipB (adjacent) and apply Look 2 -> merges into 1 clean AL [0..8] replacing Look 1!
  clipA.isSelected = () => true;
  clipB.isSelected = () => true;
  const appRes = JSON.parse(ctx.dowstreamApplyLookToSelection(JSON.stringify({
    nodeId: 'al-node-2',
    mergeAdjacent: true,
    knownLookNodeIds: ['al-node-1', 'al-node-2']
  })));
  assert.equal(appRes.ok, true);
  assert.equal(appRes.appliedCount, 1);
  assert.equal(v2Clips.length, 1, 'Old Look AL on [0..4] must be replaced, not double-stacked');
  assert.equal(v2Clips[0].projectItem.nodeId, 'al-node-2');
  assert.equal(v2Clips[0].end.seconds, 8);

  // 3. Apply LUT .cube sets Look & Intensity on Lumetri Color
  let setLutVal = '';
  let setIntVal = 0;
  clipC.isSelected = () => true;
  clipA.isSelected = () => false;
  clipB.isSelected = () => false;
  clipC.components = {
    numItems: 1,
    0: {
      matchName: 'AE.ADBE Lumetri',
      displayName: 'Lumetri Color',
      properties: {
        numItems: 2,
        0: { displayName: 'Look', setValue: (v) => { setLutVal = v; } },
        1: { displayName: 'Intensity', setValue: (v) => { setIntVal = v; } }
      }
    }
  };
  const lutRes = JSON.parse(ctx.dowstreamApplyLutToSelection(JSON.stringify({
    lutPath: '/tmp/Wedding_Warm.cube',
    intensity: 75,
    slot: 'creative'
  })));
  assert.equal(lutRes.ok, true);
  assert.equal(setLutVal, '/tmp/Wedding_Warm.cube');
  assert.equal(setIntVal, 75);
});






