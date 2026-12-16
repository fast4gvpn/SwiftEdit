'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const engine = require('../extension/js/mediaEngine');
const audioAnalysis = require('../extension/js/audioAnalysis');

const EXTENSION_ROOT = path.resolve(__dirname, '..', 'extension');
const PORT = Number(process.env.PORT || 4799);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function renderYouTubeEmbedHtml(videoId, origin) {
  const safeId = encodeURIComponent(String(videoId || '').replace(/[^A-Za-z0-9_-]/g, ''));
  const originParam = origin ? `&origin=${encodeURIComponent(origin)}` : '';
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
html,body,iframe{margin:0;padding:0;width:100%;height:100%;background:#000;border:0;overflow:hidden;}
</style></head>
<body>
<iframe src="https://www.youtube.com/embed/${safeId}?autoplay=1&playsinline=1&rel=0${originParam}"
  referrerpolicy="strict-origin-when-cross-origin"
  allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>
</body></html>`;
}

function createPreviewServer() {
  const jobs = new Map();

  const MAX_CONCURRENT_JOBS = 2;

  function serializeJob(job) {
    return {
      id: job.id,
      title: job.title,
      format: job.format,
      stage: job.stage,
      percent: job.percent,
      meta: job.meta,
      status: job.status,
      error: job.error || '',
      entry: job.entry || null,
      insertToTimeline: Boolean(job.insertToTimeline),
      createdAt: job.createdAt
    };
  }

  function runJob(job) {
    if (!job || job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
      job.status = 'canceled';
      job.meta = 'Đã hủy';
      return;
    }
    job.status = 'running';
    job.percent = Math.max(4, job.percent || 4);
    job.meta = 'Đang khởi tạo...';

    Promise.resolve()
      .then(() => {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
          throw new engine.CancelError('Đã hủy tác vụ.');
        }
        return job._runner(job);
      })
      .then((res) => {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
          job.status = 'canceled';
          job.meta = 'Đã hủy';
          return;
        }
        job.status = 'done';
        job.percent = 100;
        job.stage = 'done';
        job.meta = 'Hoàn tất';
        job.entry = res && res.entry ? res.entry : null;
      })
      .catch((err) => {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled) || engine.isCancelError(err)) {
          job.status = 'canceled';
          job.meta = 'Đã hủy';
        } else {
          job.status = 'error';
          job.error = err.message || 'Thất bại';
          job.meta = job.error;
        }
      })
      .finally(() => {
        job._runner = null;
        pumpQueue();
      });
  }

  function pumpQueue() {
    let runningCount = 0;
    for (const j of jobs.values()) {
      if (j.status === 'running') runningCount += 1;
    }
    if (runningCount >= MAX_CONCURRENT_JOBS) return;
    for (const j of jobs.values()) {
      if (runningCount >= MAX_CONCURRENT_JOBS) break;
      if (j.status === 'queued' && typeof j._runner === 'function') {
        runJob(j);
        runningCount += 1;
      }
    }
  }

  function startJob({ title, format, insertToTimeline, runner }) {
    const id = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const job = {
      id,
      title: title || 'Media Task',
      format: (engine.FORMAT_PRESETS[format]?.label) || String(format || 'WAV').toUpperCase(),
      stage: 'queued',
      percent: 0,
      meta: 'Đang chờ...',
      status: 'queued',
      insertToTimeline: Boolean(insertToTimeline),
      child: null,
      cancelToken: engine.createCancelToken(),
      _runner: runner,
      entry: null,
      error: '',
      createdAt: Date.now()
    };
    jobs.set(id, job);
    pumpQueue();
    return serializeJob(job);
  }

  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/embed') {
        const videoId = reqUrl.searchParams.get('v') || '';
        const reqOrigin = `http://${req.headers.host || `127.0.0.1:${PORT}`}`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderYouTubeEmbedHtml(videoId, reqOrigin));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/diagnostics') {
        return sendJson(res, 200, engine.resolveBinaries(EXTENSION_ROOT));
      }

      if (req.method === 'GET' && pathname === '/api/history') {
        return sendJson(res, 200, { items: engine.loadHistory() });
      }

      if (req.method === 'POST' && pathname === '/api/history/clear') {
        return sendJson(res, 200, { items: engine.clearHistory() });
      }

      if (req.method === 'POST' && pathname === '/api/inspect') {
        const body = await readJsonBody(req);
        const result = await engine.inspectMedia(body.query, {
          extensionRoot: EXTENSION_ROOT,
          cookiesBrowser: body.cookiesBrowser
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/stream-preview') {
        const body = await readJsonBody(req);
        const result = await engine.resolveStreamPreview(body.url, {
          extensionRoot: EXTENSION_ROOT,
          cookiesBrowser: body.cookiesBrowser
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/probe-duration') {
        const body = await readJsonBody(req);
        const bins = engine.resolveBinaries(EXTENSION_ROOT);
        const duration = body.filePath ? await engine.getFileDurationSec(bins.ffprobe, body.filePath) : 0;
        return sendJson(res, 200, { duration });
      }

      if (req.method === 'POST' && pathname === '/api/audio/detect-beats') {
        const body = await readJsonBody(req);
        const bins = engine.resolveBinaries(EXTENSION_ROOT);
        const resBeats = await audioAnalysis.detectBeatsFromMedia({
          filePath: body.filePath,
          ffmpegPath: bins.ffmpeg,
          inSec: Number(body.inSec) || 0,
          outSec: Number(body.outSec) || 0,
          division: Number(body.division) || 2,
          sensitivity: Number(body.sensitivity) || 0.55
        });
        return sendJson(res, 200, resBeats);
      }

      if (req.method === 'POST' && pathname === '/api/audio/detect-speech') {
        const body = await readJsonBody(req);
        const bins = engine.resolveBinaries(EXTENSION_ROOT);
        const resSpeech = await audioAnalysis.detectSpeechSegments({
          filePath: body.filePath,
          ffmpegPath: bins.ffmpeg,
          inSec: Number(body.inSec) || 0,
          outSec: Number(body.outSec) || 0
        });
        return sendJson(res, 200, resSpeech);
      }

      if (req.method === 'POST' && pathname === '/api/hotkeys/check') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, audioAnalysis.checkPremiereShortcutConflicts(body.combo));
      }

      if (req.method === 'GET' && pathname === '/api/hotkeys') {
        return sendJson(res, 200, { bindings: audioAnalysis.loadHotkeys() });
      }

      if (req.method === 'POST' && pathname === '/api/hotkeys/save') {
        const body = await readJsonBody(req);
        const saved = audioAnalysis.saveHotkeys(body.bindings || []);
        return sendJson(res, 200, { bindings: saved });
      }

      if (req.method === 'POST' && pathname === '/api/hotkey-fired') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, received: body });
      }

      if (req.method === 'GET' && pathname === '/api/jobs') {
        const list = Array.from(jobs.values())
          .sort((a, b) => b.createdAt - a.createdAt)
          .map(serializeJob);
        return sendJson(res, 200, { jobs: list });
      }

      if (req.method === 'POST' && pathname === '/api/jobs/download') {
        const body = await readJsonBody(req);
        const job = startJob({
          title: body.titleHint || body.url,
          format: body.format,
          insertToTimeline: body.insertToTimeline,
          runner: (j) => engine.downloadMedia({
            url: body.url,
            format: body.format,
            sampleRate: body.sampleRate,
            outputDir: body.outputDir || engine.DEFAULT_OUTPUT_DIR,
            titleHint: body.titleHint,
            thumbnail: body.thumbnail,
            startTime: body.startTime,
            endTime: body.endTime,
            forceCfr: Boolean(body.forceCfr),
            cookiesBrowser: body.cookiesBrowser,
            extensionRoot: EXTENSION_ROOT,
            cancelToken: j.cancelToken,
            onSpawn: (child) => { j.child = child; },
            onProgress: (p) => {
              j.stage = p.stage || 'downloading';
              j.percent = p.percent || j.percent;
              j.meta = p.stage === 'converting'
                ? 'Đang convert...'
                : ([p.speed, p.eta ? `ETA ${p.eta}` : ''].filter(Boolean).join(' • ') || 'Đang tải...');
            }
          })
        });
        return sendJson(res, 200, { job });
      }

      if (req.method === 'POST' && pathname === '/api/jobs/convert') {
        const body = await readJsonBody(req);
        const job = startJob({
          title: path.basename(body.inputPath || 'Convert'),
          format: body.format,
          insertToTimeline: body.insertToTimeline,
          runner: (j) => engine.convertLocalFile({
            inputPath: body.inputPath,
            format: body.format,
            sampleRate: body.sampleRate,
            outputDir: body.outputDir || engine.DEFAULT_OUTPUT_DIR,
            startTime: body.startTime,
            endTime: body.endTime,
            extensionRoot: EXTENSION_ROOT,
            cancelToken: j.cancelToken,
            onSpawn: (child) => { j.child = child; },
            onProgress: (p) => {
              j.stage = p.stage || 'converting';
              j.percent = p.percent || j.percent;
              j.meta = 'FFmpeg Local Engine';
            }
          })
        });
        return sendJson(res, 200, { job });
      }

      if (req.method === 'POST' && pathname === '/api/jobs/cancel') {
        const body = await readJsonBody(req);
        const job = jobs.get(body.id);
        if (job && (job.status === 'running' || job.status === 'queued')) {
          job.status = 'canceled';
          job.meta = 'Đã hủy';
          if (job.cancelToken) job.cancelToken.cancel();
          if (job.child) {
            try { job.child.kill('SIGTERM'); } catch (_) {}
          }
          pumpQueue();
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/jobs/clear-done') {
        for (const [id, job] of jobs.entries()) {
          if (job.status !== 'running' && job.status !== 'queued') jobs.delete(id);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/open-dir') {
        const body = await readJsonBody(req);
        const target = body.dir || engine.DEFAULT_OUTPUT_DIR;
        fs.mkdirSync(target, { recursive: true });
        execFile('open', [target]);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/reveal-file') {
        const body = await readJsonBody(req);
        if (body.filePath && fs.existsSync(body.filePath)) {
          execFile('open', ['-R', body.filePath]);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/api/clipboard') {
        return execFile('pbpaste', (err, stdout) => {
          sendJson(res, 200, { text: !err && stdout ? stdout.trim() : '' });
        });
      }

      if (req.method === 'POST' && pathname === '/api/browse-file') {
        return execFile(
          'osascript',
          ['-e', 'POSIX path of (choose file with prompt "Chọn file audio/video để convert:")'],
          (err, stdout) => {
            sendJson(res, 200, { filePath: !err && stdout ? stdout.trim() : '' });
          }
        );
      }

      if (req.method === 'POST' && pathname === '/api/browse-dir') {
        return execFile(
          'osascript',
          ['-e', 'POSIX path of (choose folder with prompt "Chọn thư mục lưu file DowStream:")'],
          (err, stdout) => {
            sendJson(res, 200, { dir: !err && stdout ? stdout.trim().replace(/\/+$/, '') : '' });
          }
        );
      }

      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(EXTENSION_ROOT, safeRel);
      if (!fullPath.startsWith(EXTENSION_ROOT) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Server error' });
    }
  });
}

if (require.main === module) {
  const server = createPreviewServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`DowStream preview server running at http://127.0.0.1:${PORT}`);
  });
}

module.exports = { createPreviewServer, renderYouTubeEmbedHtml };
