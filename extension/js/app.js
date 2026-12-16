(function () {
  'use strict';

  var SETTINGS_KEY = 'dowstream.settings.v2';
  var csInterface = typeof CSInterface === 'function' ? new CSInterface() : null;
  var isCEP = Boolean(csInterface && csInterface.isCEP());

  var nodeRequire = (typeof window !== 'undefined' && window.cep_node && typeof window.cep_node.require === 'function')
    ? window.cep_node.require
    : (typeof require === 'function' ? require : null);
  var hasNode = Boolean(nodeRequire);

  var nodePath = null;
  var nodeFs = null;
  var nodeHttp = null;
  var childProcess = null;
  var engine = null;
  var nodeLoadError = '';

  function normalizeCepFsPath(rawPath) {
    var p = String(rawPath || '').trim();
    if (!p) return '';
    if (/^file:\/\//i.test(p)) {
      p = p.replace(/^file:\/\//i, '');
      try { p = decodeURIComponent(p); } catch (_) {}
    }
    // Adobe CEP on Windows returns "/C:/Users/..." -> strip leading slash before Windows drive letter
    if (/^[\/\\]+([A-Za-z]:[\/\\])/.test(p)) {
      p = p.replace(/^[\/\\]+/, '');
    }
    return nodePath ? nodePath.normalize(p) : p;
  }

  function getExtensionRoot() {
    if (isCEP) {
      var extPath = csInterface.getSystemPath(SystemPath.EXTENSION);
      if (extPath) return normalizeCepFsPath(extPath);
    }
    if (typeof __dirname === 'string' && __dirname) {
      return normalizeCepFsPath(nodePath ? nodePath.resolve(__dirname) : __dirname);
    }
    return '';
  }

  if (hasNode) {
    try {
      nodePath = nodeRequire('path');
      nodeFs = nodeRequire('fs');
      nodeHttp = nodeRequire('http');
      childProcess = nodeRequire('child_process');
      var extRoot = getExtensionRoot();
      var enginePath = extRoot
        ? nodePath.join(extRoot, 'js', 'mediaEngine.js')
        : nodePath.resolve('js', 'mediaEngine.js');
      engine = nodeRequire(enginePath);
    } catch (err) {
      nodeLoadError = err && err.message ? err.message : String(err);
    }
  }

  var state = {
    activeTab: 'download',
    downloadFormat: 'wav',
    convertFormat: 'wav',
    currentVideo: null,
    lastResultEntry: null,
    lastResultDismissed: true,
    jobsQueueDismissed: false,
    selectedLocalPath: '',
    inspectSeq: 0,
    streamPromise: null,
    localEmbedPort: 0,
    jobs: [],
    handledDoneJobIds: {},
    pollTimer: null,
    history: [],
    mockTimeline: [],
    settings: {
      outputDir: engine ? engine.DEFAULT_OUTPUT_DIR : '~/Movies/DowStream Downloads',
      preferProjectDir: true,
      binName: 'DowStream Downloads',
      sampleRate: 48000,
      cookiesBrowser: 'none'
    }
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function startLocalEmbedServer() {
    if (!hasNode || !nodeHttp || state.localEmbedPort) return;
    try {
      var srv = nodeHttp.createServer(function (req, res) {
        var reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname === '/embed') {
          var v = String(reqUrl.searchParams.get('v') || '').replace(/[^A-Za-z0-9_-]/g, '');
          var hostOrigin = 'http://' + (req.headers.host || ('127.0.0.1:' + state.localEmbedPort));
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
            'html,body,iframe{margin:0;padding:0;width:100%;height:100%;background:#000;border:0;overflow:hidden;}' +
            '</style></head><body>' +
            '<iframe src="https://www.youtube.com/embed/' + encodeURIComponent(v) +
            '?autoplay=1&playsinline=1&rel=0&origin=' + encodeURIComponent(hostOrigin) +
            '" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>' +
            '</body></html>'
          );
          return;
        }
        if (reqUrl.pathname === '/api/artlist-send') {
          var artUrl = reqUrl.searchParams.get('url') || '';
          var artTitle = reqUrl.searchParams.get('title') || '';
          var autoClose = reqUrl.searchParams.get('autoclose') === '1';
          var corsHeaders = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
          };
          if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
          }
          if (!artUrl || !/^https?:\/\//i.test(artUrl)) {
            res.writeHead(400, Object.assign({ 'Content-Type': 'application/json' }, corsHeaders));
            res.end('{"ok":false,"error":"Missing url"}');
            return;
          }
          setTimeout(function () {
            receiveExternalArtlistTrack(artUrl, artTitle);
          }, 10);
          if (autoClose) {
            res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, corsHeaders));
            res.end('<!DOCTYPE html><html><body style="background:#111;color:#4ade80;font-family:sans-serif;padding:24px;text-align:center;"><h3>✅ Đã gửi sang DowStream trong Premiere Pro!</h3><p style="color:#aaa;font-size:13px;">Cửa sổ này sẽ tự đóng...</p><script>setTimeout(function(){window.close();},1000);</script></body></html>');
          } else {
            res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, corsHeaders));
            res.end('{"ok":true}');
          }
          return;
        }
        if (reqUrl.pathname === '/api/hotkey-fired' && req.method === 'POST') {
          if (req.headers.origin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end('{"error":"Forbidden origin"}');
            return;
          }
          var ctype = String(req.headers['content-type'] || '').toLowerCase();
          if (ctype.indexOf('application/json') === -1) {
            res.writeHead(415, { 'Content-Type': 'application/json' });
            res.end('{"error":"Unsupported Media Type"}');
            return;
          }
          var bodyRaw = '';
          var bodyBytes = 0;
          var tooLarge = false;
          req.on('data', function (c) {
            if (tooLarge) return;
            bodyBytes += (c && c.length) || 0;
            if (bodyBytes > 4096) {
              tooLarge = true;
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end('{"error":"Payload Too Large"}');
              req.destroy();
              return;
            }
            bodyRaw += c;
          });
          req.on('end', function () {
            if (tooLarge) return;
            try {
              var payload = JSON.parse(bodyRaw || '{}');
              var hasId = payload && typeof payload.id === 'string' && payload.id.length > 0 && payload.id.length <= 64;
              var hasCombo = payload && typeof payload.combo === 'string' && payload.combo.length > 0 && payload.combo.length <= 64;
              if (!payload || typeof payload !== 'object' || (!hasId && !hasCombo)) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end('{"error":"Invalid hotkey payload"}');
                return;
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end('{"ok":true}');
              if (window.DowStreamToolkit && window.DowStreamToolkit.onExternalHotkeyFired) {
                window.DowStreamToolkit.onExternalHotkeyFired(payload);
              }
            } catch (_) {
              if (!res.headersSent) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end('{"error":"Invalid JSON"}');
              }
            }
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      var onListening = function () {
        var addr = srv.address();
        if (addr && addr.port) {
          state.localEmbedPort = addr.port;
          try {
            var osMod = nodeRequire('os');
            var bridgeDir = process.platform === 'win32'
              ? nodePath.join(process.env.APPDATA || nodePath.join(osMod.homedir(), 'AppData', 'Roaming'), 'DowStream')
              : nodePath.join(osMod.homedir(), 'Library', 'Application Support', 'DowStream');
            nodeFs.mkdirSync(bridgeDir, { recursive: true });
            nodeFs.writeFileSync(nodePath.join(bridgeDir, 'bridge.json'), JSON.stringify({ port: addr.port }), 'utf8');
          } catch (_) {}
        }
      };
      srv.on('error', function (err) {
        if (err && err.code === 'EADDRINUSE') {
          srv.listen(0, '127.0.0.1', onListening);
        }
      });
      srv.listen(47999, '127.0.0.1', onListening);
    } catch (_) {}
  }

  function getEmbedUrl(youtubeId) {
    if (!youtubeId) return '';
    if (!isCEP) {
      return '/embed?v=' + encodeURIComponent(youtubeId);
    }
    if (state.localEmbedPort) {
      return 'http://127.0.0.1:' + state.localEmbedPort + '/embed?v=' + encodeURIComponent(youtubeId);
    }
    return 'https://www.youtube.com/embed/' + encodeURIComponent(youtubeId) + '?autoplay=1&playsinline=1&rel=0';
  }

  function formatDuration(sec) {
    var total = Math.floor(Number(sec) || 0);
    if (!total) return '00:00';
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }

  function parseTimeText(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.floor(Number(raw));
    var parts = raw.split(':').map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 2) return parts[0] * 60 + Math.floor(parts[1]);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + Math.floor(parts[2]);
    return null;
  }

  function createRangeTrimController(prefix) {
    var rangeStart = $(prefix + 'RangeStart');
    var rangeEnd = $(prefix + 'RangeEnd');
    var rangeFill = $(prefix + 'RangeFill');
    var startInput = $(prefix + 'StartTime');
    var endInput = $(prefix + 'EndTime');
    var summary = $(prefix + 'TrimSummary');
    var resetBtn = $(prefix + 'TrimResetBtn');
    var maxSec = 0;

    function updateVisual() {
      var max = Number(rangeEnd.max) || 100;
      var sVal = Number(rangeStart.value);
      var eVal = Number(rangeEnd.value);
      rangeFill.style.left = ((sVal / max) * 100) + '%';
      rangeFill.style.right = (100 - (eVal / max) * 100) + '%';

      var hasTrim = Boolean(startInput.value.trim() || endInput.value.trim());
      if (!hasTrim) {
        summary.textContent = maxSec > 0 ? 'Toàn bộ (' + formatDuration(maxSec) + ')' : 'Toàn bộ';
      } else {
        var sSec = parseTimeText(startInput.value) || 0;
        var eSec = parseTimeText(endInput.value) || maxSec || sSec;
        var span = Math.max(0, eSec - sSec);
        summary.textContent = span > 0 ? 'Đoạn: ' + formatDuration(span) : 'Đã đặt mốc';
      }
    }

    function syncInputsFromSliders() {
      if (maxSec <= 0) return;
      var sVal = Number(rangeStart.value);
      var eVal = Number(rangeEnd.value);
      startInput.value = sVal > 0 ? formatDuration(sVal) : '';
      endInput.value = eVal < maxSec ? formatDuration(eVal) : '';
      updateVisual();
    }

    rangeStart.addEventListener('input', function () {
      if (Number(rangeStart.value) >= Number(rangeEnd.value)) {
        rangeStart.value = String(Math.max(0, Number(rangeEnd.value) - 1));
      }
      syncInputsFromSliders();
    });

    rangeEnd.addEventListener('input', function () {
      if (Number(rangeEnd.value) <= Number(rangeStart.value)) {
        rangeEnd.value = String(Math.min(Number(rangeEnd.max), Number(rangeStart.value) + 1));
      }
      syncInputsFromSliders();
    });

    function syncSlidersFromInputs() {
      if (maxSec > 0) {
        var sSec = parseTimeText(startInput.value);
        var eSec = parseTimeText(endInput.value);
        rangeStart.value = String(sSec !== null ? Math.min(maxSec - 1, Math.max(0, sSec)) : 0);
        rangeEnd.value = String(eSec !== null ? Math.min(maxSec, Math.max(1, eSec)) : maxSec);
      }
      updateVisual();
    }

    startInput.addEventListener('input', syncSlidersFromInputs);
    endInput.addEventListener('input', syncSlidersFromInputs);

    function reset() {
      startInput.value = '';
      endInput.value = '';
      rangeStart.value = '0';
      rangeEnd.value = rangeEnd.max;
      updateVisual();
    }

    resetBtn.addEventListener('click', reset);

    return {
      setDuration: function (seconds) {
        maxSec = Math.max(0, Math.floor(Number(seconds) || 0));
        var sliderMax = maxSec > 1 ? maxSec : 100;
        rangeStart.max = String(sliderMax);
        rangeEnd.max = String(sliderMax);
        reset();
      },
      getValues: function () {
        return {
          startTime: startInput.value.trim(),
          endTime: endInput.value.trim()
        };
      }
    };
  }

  var downloadTrim = null;
  var convertTrim = null;

  function loadSettings() {
    try {
      var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      state.settings = Object.assign({}, state.settings, saved);
    } catch (_) {}

    $('outputDirInput').value = state.settings.outputDir;
    $('preferProjectDirCheckbox').checked = Boolean(state.settings.preferProjectDir);
    $('binNameInput').value = state.settings.binName || 'DowStream Downloads';
    $('sampleRateSelect').value = String(state.settings.sampleRate || 48000);
    $('cookiesBrowserSelect').value = state.settings.cookiesBrowser || 'none';
  }

  function saveSettings() {
    state.settings.outputDir = $('outputDirInput').value.trim() || state.settings.outputDir;
    state.settings.preferProjectDir = $('preferProjectDirCheckbox').checked;
    state.settings.binName = $('binNameInput').value.trim() || 'DowStream Downloads';
    state.settings.sampleRate = Number($('sampleRateSelect').value) || 48000;
    state.settings.cookiesBrowser = $('cookiesBrowserSelect').value || 'none';
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    showToast('Đã lưu cài đặt DowStream.', 'success');
    $('settingsPanel').classList.add('hidden');
  }

  function showToast(message, type) {
    var box = $('toastBox');
    box.textContent = message;
    box.className = 'toast ' + (type || '');
    box.classList.remove('hidden');
    if (!box._clickBound) {
      box._clickBound = true;
      box.addEventListener('click', function () {
        clearTimeout(showToast._timer);
        box.classList.add('hidden');
      });
    }
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () {
      box.classList.add('hidden');
    }, 4000);
  }

  function formatViews(num) {
    var n = Number(num) || 0;
    if (!n) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M views';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K views';
    return n + ' views';
  }

  function formatRelativeTime(ts) {
    var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'vừa xong';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    return Math.floor(diffSec / 86400) + 'd ago';
  }

  function attachFileDragHandler(el, getFilePath) {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', function (event) {
      var filePath = typeof getFilePath === 'function' ? getFilePath() : getFilePath;
      if (filePath && event.dataTransfer) {
        event.dataTransfer.setData('com.adobe.cep.dnd.file.0', filePath);
        event.dataTransfer.setData('text/plain', filePath);
      }
    });
  }

  async function readClipboardText() {
    if (hasNode && childProcess) {
      var utf8Env = Object.assign({}, process.env, {
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        LC_CTYPE: 'en_US.UTF-8'
      });
      var fromPbpaste = await new Promise(function (resolve) {
        childProcess.execFile('pbpaste', [], { env: utf8Env, encoding: 'utf8' }, function (err, stdout) {
          resolve(!err && stdout ? String(stdout).replace(/[\r\n]+$/, '') : '');
        });
      });
      if (fromPbpaste) return fromPbpaste;
    }
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        var fromNav = await navigator.clipboard.readText();
        if (fromNav) return String(fromNav).replace(/[\r\n]+$/, '');
      } catch (_) {}
    }
    if (!isCEP) {
      try {
        var res = await fetch('/api/clipboard');
        var data = await res.json();
        return String(data.text || '').replace(/[\r\n]+$/, '');
      } catch (_) {}
    }
    return '';
  }

  var BASE_CEP_KEY_EVENTS = [
    // Windows / DOM keyCodes
    { keyCode: 8 }, { keyCode: 8, metaKey: true }, { keyCode: 8, altKey: true },
    { keyCode: 46 }, { keyCode: 35 }, { keyCode: 35, shiftKey: true },
    { keyCode: 36 }, { keyCode: 36, shiftKey: true },
    { keyCode: 37 }, { keyCode: 37, shiftKey: true }, { keyCode: 37, altKey: true }, { keyCode: 37, metaKey: true },
    { keyCode: 38 }, { keyCode: 38, shiftKey: true },
    { keyCode: 39 }, { keyCode: 39, shiftKey: true }, { keyCode: 39, altKey: true }, { keyCode: 39, metaKey: true },
    { keyCode: 40 }, { keyCode: 40, shiftKey: true },
    // macOS Carbon virtual keyCodes (Premiere Pro CEP on macOS)
    { keyCode: 51 }, { keyCode: 51, altKey: true }, { keyCode: 51, metaKey: true },
    { keyCode: 117 }, { keyCode: 115 }, { keyCode: 115, shiftKey: true },
    { keyCode: 119 }, { keyCode: 119, shiftKey: true },
    { keyCode: 123 }, { keyCode: 123, shiftKey: true }, { keyCode: 123, altKey: true }, { keyCode: 123, metaKey: true },
    { keyCode: 124 }, { keyCode: 124, shiftKey: true }, { keyCode: 124, altKey: true }, { keyCode: 124, metaKey: true },
    { keyCode: 125 }, { keyCode: 125, shiftKey: true },
    { keyCode: 126 }, { keyCode: 126, shiftKey: true },
    // Clipboard & Edit shortcuts
    { keyCode: 65, metaKey: true }, { keyCode: 67, metaKey: true }, { keyCode: 86, metaKey: true },
    { keyCode: 88, metaKey: true }, { keyCode: 90, metaKey: true }
  ];

  function buildFullHotkeyCaptureInterest() {
    var list = BASE_CEP_KEY_EVENTS.slice();
    // Keep list compact so macOS Adobe CEP never rejects registerKeyEventsInterest:
    // F1..F12 (Windows DOM 112..123 + macOS Carbon 122,120,99,118,96,97,98,100,101,109,103,111)
    var fCodes = [112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 96, 97, 98, 99, 100, 101, 103, 109, 111];
    for (var i = 0; i < fCodes.length; i++) {
      list.push({ keyCode: fCodes[i] });
      list.push({ keyCode: fCodes[i], shiftKey: true });
      list.push({ keyCode: fCodes[i], altKey: true });
    }
    return list;
  }

  function setHotkeyCaptureMode(active) {
    if (!isCEP || !csInterface.registerKeyEventsInterest) return;
    try {
      var arr = active ? buildFullHotkeyCaptureInterest() : BASE_CEP_KEY_EVENTS;
      csInterface.registerKeyEventsInterest(JSON.stringify(arr));
    } catch (_) {}
  }

  function setupMacCEPShortcuts() {
    if (isCEP && csInterface.registerKeyEventsInterest) {
      try {
        csInterface.registerKeyEventsInterest(JSON.stringify(BASE_CEP_KEY_EVENTS));
      } catch (_) {}
    }

    var nativePasteFired = false;
    document.addEventListener('paste', function (event) {
      var el = event.target;
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      nativePasteFired = true;
      if (el.id === 'urlOrSearchInput') {
        setTimeout(function () {
          var v = el.value.trim();
          if (/^https?:\/\//i.test(v)) handleInspect(v);
        }, 20);
      }
    }, true);

    document.addEventListener('keydown', function (event) {
      var el = event.target;
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      var code = event.keyCode;
      if (code === 37 || code === 38 || code === 39 || code === 40 || code === 35 || code === 36 || code === 8 || code === 46) {
        event.stopPropagation();
      }
      if (!event.metaKey && !event.ctrlKey) return;
      if (code === 65 || code === 67 || code === 86 || code === 88 || code === 90) {
        event.stopPropagation();
      }
      if (code === 86 && event.metaKey) {
        nativePasteFired = false;
        var prevVal = el.value;
        setTimeout(async function () {
          if (nativePasteFired || el.value !== prevVal) return;
          var clip = await readClipboardText();
          if (!clip) return;
          var start = el.selectionStart || 0;
          var end = el.selectionEnd || 0;
          el.value = el.value.slice(0, start) + clip + el.value.slice(end);
          el.setSelectionRange(start + clip.length, start + clip.length);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          if (el.id === 'urlOrSearchInput' && /^https?:\/\//i.test(clip)) {
            handleInspect(clip);
          }
        }, 30);
      }
    }, true);
  }

  function pickFileOrFolder(opts, callback) {
    if (!hasNode || !childProcess) return callback(null);
    var mode = (opts && opts.mode) || 'file';
    var prompt = String((opts && opts.prompt) || 'Chọn file').replace(/"/g, '');
    if (process.platform === 'win32') {
      var psScript = mode === 'folder'
        ? 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "' + prompt + '"; if ($d.ShowDialog() -eq "OK") { Write-Output $d.SelectedPath }'
        : 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = "' + prompt + '"; if ($d.ShowDialog() -eq "OK") { Write-Output $d.FileName }';
      childProcess.execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], { windowsHide: true }, function (err, stdout) {
        callback(!err && stdout && stdout.trim() ? stdout.trim().replace(/[\\/]+$/, '') : '');
      });
    } else {
      var osaCmd = mode === 'folder'
        ? 'POSIX path of (choose folder with prompt "' + prompt + ':")'
        : 'POSIX path of (choose file with prompt "' + prompt + ':")';
      childProcess.execFile('osascript', ['-e', osaCmd], function (err, stdout) {
        callback(!err && stdout && stdout.trim() ? stdout.trim().replace(/\/+$/, '') : '');
      });
    }
  }

  async function revealInFinder(filePath) {
    if (!filePath) return;
    if (hasNode && childProcess) {
      if (process.platform === 'win32') {
        childProcess.execFile('explorer.exe', ['/select,' + filePath]);
      } else {
        childProcess.execFile('open', ['-R', filePath]);
      }
      return;
    }
    await apiCall('/api/reveal-file', { filePath: filePath });
  }

  var toolkitLoadedInCEP = false;

  function evalStringPremiere(scriptCall) {
    return new Promise(function (resolve) {
      if (!isCEP) {
        resolve('');
        return;
      }
      csInterface.evalScript(scriptCall, function (raw) {
        resolve(String(raw === undefined || raw === null ? '' : raw));
      });
    });
  }

  function evalRawPremiere(scriptCall) {
    return evalStringPremiere(scriptCall).then(function (raw) {
      try {
        return JSON.parse(raw);
      } catch (_) {
        return {
          ok: false,
          raw: raw,
          error: 'Lỗi phản hồi ExtendScript: ' + (raw || 'trống')
        };
      }
    });
  }

  async function ensureToolkitJsxLoaded() {
    if (!isCEP || toolkitLoadedInCEP) return true;

    var checkType = await evalStringPremiere('typeof dowstreamApplyZoom');
    if (checkType === 'function') {
      toolkitLoadedInCEP = true;
      return true;
    }

    if (!nodeFs || !nodePath) {
      showToast('Thiếu quyền đọc Node fs để nạp host.jsx. Hãy khởi động lại Premiere Pro.', 'error');
      return false;
    }

    var extRoot = getExtensionRoot();
    var hostJsxPath = nodePath.join(extRoot, 'jsx', 'host.jsx');
    if (!nodeFs.existsSync(hostJsxPath)) {
      showToast('Không tìm thấy file JSX tại: ' + hostJsxPath, 'error');
      return false;
    }

    var jsxCode = nodeFs.readFileSync(hostJsxPath, 'utf8');
    var loadRaw = await evalStringPremiere(jsxCode + '\n"DOWSTREAM_JSX_OK";');
    var verifyType = await evalStringPremiere('typeof dowstreamApplyZoom');

    if (verifyType === 'function') {
      toolkitLoadedInCEP = true;
      return true;
    }

    // Fallback: evaluate chunk-by-chunk to isolate any offending top-level block
    var chunks = jsxCode.split(/\n(?=function\s+|var\s+_ET_)/);
    var failedBlock = '';
    for (var i = 0; i < chunks.length; i++) {
      var resChunk = await evalStringPremiere(chunks[i] + '\n"OK";');
      if (resChunk === 'EvalScript error.' && !failedBlock) {
        failedBlock = chunks[i].split('\n')[0].slice(0, 80);
      }
    }

    if ((await evalStringPremiere('typeof dowstreamApplyZoom')) === 'function') {
      toolkitLoadedInCEP = true;
      return true;
    }

    var esErr = await evalStringPremiere('typeof $ !== "undefined" && $.error ? String($.error) : ""');
    showToast(
      'Lỗi nạp JSX (' + (failedBlock || loadRaw) + ')' + (esErr ? ': ' + esErr : '. Hãy khởi động lại Premiere 1 lần.'),
      'error'
    );
    return false;
  }

  async function evalPremiere(scriptCall) {
    if (!isCEP) {
      return { ok: false, previewMode: true };
    }
    var okLoaded = await ensureToolkitJsxLoaded();
    if (!okLoaded) {
      return { ok: false, error: 'Chưa nạp được bộ hàm ExtendScript vào Premiere.' };
    }
    var result = await evalRawPremiere(scriptCall);
    if (!result.ok && result.raw === 'EvalScript error.') {
      var detail = await evalStringPremiere('typeof $ !== "undefined" && $.error ? String($.error) : ""');
      result.error = 'Lỗi chạy hàm Premiere (' + scriptCall.split('(')[0] + ')' + (detail ? ': ' + detail : '');
    }
    return result;
  }

  async function resolveActiveOutputDir() {
    if (state.settings.preferProjectDir && isCEP) {
      var info = await evalPremiere('dowstreamGetProjectInfo()');
      if (info && info.ok && info.projectDir && nodePath) {
        return nodePath.join(info.projectDir, 'DowStream Downloads');
      }
    }
    return state.settings.outputDir;
  }

  function renderMockPremiereBar() {
    if (isCEP) return;
    var bar = $('mockPremiereBar');
    if (!bar) return;
    bar.classList.remove('hidden');
    var list = $('mockTimelineList');
    if (!state.mockTimeline.length) {
      list.innerHTML = '<span class="hint-text">Chưa có clip giả lập — thử Import / Chèn Timeline để kiểm tra luồng Premiere.</span>';
      return;
    }
    list.innerHTML = '';
    state.mockTimeline.forEach(function (item) {
      var chip = document.createElement('span');
      chip.className = 'mock-clip-chip';
      chip.textContent = (item.mode === 'timeline' ? '🎞️ Timeline: ' : '📁 Bin: ') + item.name;
      list.appendChild(chip);
    });
  }

  async function importIntoPremiere(filePath, insertToTimeline) {
    if (!isCEP) {
      var fileName = filePath.split('/').pop();
      state.mockTimeline.unshift({
        name: fileName,
        mode: insertToTimeline ? 'timeline' : 'bin'
      });
      state.mockTimeline = state.mockTimeline.slice(0, 6);
      renderMockPremiereBar();
      showToast(
        (insertToTimeline ? '[Giả lập Premiere] Đã chèn Timeline: ' : '[Giả lập Premiere] Đã import vào Bin: ') + fileName,
        'success'
      );
      return;
    }
    var fn = insertToTimeline ? 'dowstreamInsertAtPlayhead' : 'dowstreamImportFile';
    var call = fn + '(' + JSON.stringify(filePath) + ',' + JSON.stringify(state.settings.binName) + ')';
    var res = await evalPremiere(call);
    if (res && res.ok) {
      if (insertToTimeline && res.inserted) {
        showToast('Đã chèn "' + res.name + '" vào Timeline (' + res.sequenceName + ')', 'success');
      } else {
        showToast('Đã import "' + res.name + '" vào Bin ' + state.settings.binName, 'success');
      }
    } else {
      showToast((res && (res.error || res.warning)) || 'Không thể import vào Premiere.', 'error');
    }
  }

  async function apiCall(endpoint, body) {
    var res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    var data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Yêu cầu thất bại');
    }
    return data;
  }

  function showLastResultCard(entry) {
    if (!entry) return;
    state.lastResultEntry = entry;
    state.lastResultDismissed = false;
    var fmtClass = String(entry.format || 'wav').toLowerCase().replace(/\s+/g, '-');
    var badge = $('lastResultBadge');
    badge.className = 'fmt-tag ' + fmtClass;
    badge.textContent = entry.format || 'WAV';
    $('lastResultTitle').textContent = entry.fileName || entry.title;
    $('lastResultCard').classList.toggle('hidden', state.activeTab === 'toolkit');
  }

  /* Concurrent Multi-Task Queue Rendering & Handling */
  var MAX_CONCURRENT_JOBS = 2;
  var MAX_STORED_JOBS = 30;
  var renderJobsTimer = null;

  function scheduleRenderJobs() {
    if (renderJobsTimer) return;
    renderJobsTimer = setTimeout(function () {
      renderJobsTimer = null;
      renderJobs();
    }, 150);
  }

  function trimFinishedJobs() {
    while (state.jobs.length > MAX_STORED_JOBS) {
      var dropIdx = -1;
      for (var i = state.jobs.length - 1; i >= 0; i--) {
        if (state.jobs[i].status !== 'running' && state.jobs[i].status !== 'queued') {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx < 0) break;
      state.jobs.splice(dropIdx, 1);
    }
  }

  function renderJobs() {
    if (renderJobsTimer) {
      clearTimeout(renderJobsTimer);
      renderJobsTimer = null;
    }
    var box = $('jobsQueueBox');
    var list = $('jobsList');
    if (!state.jobs.length) {
      box.classList.add('hidden');
      return;
    }
    var activeCount = state.jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; }).length;
    $('activeJobsCount').textContent = String(activeCount);
    if ((state.activeTab === 'toolkit' && activeCount === 0) || (state.jobsQueueDismissed && activeCount === 0)) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    list.innerHTML = '';

    state.jobs.forEach(function (job) {
      var card = document.createElement('div');
      card.className = 'job-card ' + (job.status || '');

      var top = document.createElement('div');
      top.className = 'job-top';
      var title = document.createElement('div');
      title.className = 'job-title';
      title.textContent = job.title;
      var fmt = document.createElement('span');
      var fmtClass = String(job.format || 'wav').toLowerCase().replace(/\s+/g, '-');
      fmt.className = 'fmt-tag ' + fmtClass;
      fmt.textContent = job.format;
      top.appendChild(title);
      top.appendChild(fmt);

      var track = document.createElement('div');
      track.className = 'progress-track';
      var fill = document.createElement('div');
      fill.className = 'progress-fill';
      fill.style.width = Math.max(0, Math.min(100, Math.round(job.percent || 0))) + '%';
      track.appendChild(fill);

      var bottom = document.createElement('div');
      bottom.className = 'job-bottom';
      var meta = document.createElement('span');
      meta.textContent = job.meta || (Math.round(job.percent || 0) + '%');
      bottom.appendChild(meta);

      if (job.status === 'running' || job.status === 'queued') {
        var cancelBtn = document.createElement('button');
        cancelBtn.className = 'link-danger';
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Hủy';
        cancelBtn.addEventListener('click', function () {
          cancelJob(job.id);
        });
        bottom.appendChild(cancelBtn);
      } else {
        var pct = document.createElement('span');
        pct.textContent = job.status === 'done' ? '✓ Xong' : (job.status === 'canceled' ? 'Đã hủy' : 'Lỗi');
        bottom.appendChild(pct);
      }

      card.appendChild(top);
      card.appendChild(track);
      card.appendChild(bottom);
      list.appendChild(card);
    });
  }

  function handleJobCompleted(job) {
    if (!job || job.status !== 'done' || state.handledDoneJobIds[job.id] || !job.entry) return;
    if (job.cancelToken && job.cancelToken.canceled) return;
    state.handledDoneJobIds[job.id] = true;
    showLastResultCard(job.entry);
    refreshHistory();
    importIntoPremiere(job.entry.filePath, job.insertToTimeline);
  }

  function pumpJobQueue() {
    var runningCount = state.jobs.filter(function (j) { return j.status === 'running'; }).length;
    while (runningCount < MAX_CONCURRENT_JOBS) {
      var nextJob = null;
      for (var i = state.jobs.length - 1; i >= 0; i--) {
        if (state.jobs[i].status === 'queued' && typeof state.jobs[i]._runner === 'function') {
          nextJob = state.jobs[i];
          break;
        }
      }
      if (!nextJob) break;
      startLocalJob(nextJob);
      runningCount++;
    }
  }

  function startLocalJob(job) {
    if (!job || job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
      job.status = 'canceled';
      job.meta = 'Đã hủy';
      renderJobs();
      return;
    }
    job.status = 'running';
    job.percent = Math.max(5, job.percent || 5);
    job.meta = 'Đang chuẩn bị...';
    renderJobs();

    Promise.resolve()
      .then(function () {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
          throw new (engine && engine.CancelError ? engine.CancelError : Error)('Đã hủy tác vụ.');
        }
        return job._runner(job);
      })
      .then(function (res) {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled)) {
          job.status = 'canceled';
          job.meta = 'Đã hủy';
          renderJobs();
          return;
        }
        job.status = 'done';
        job.percent = 100;
        job.meta = 'Hoàn tất';
        job.entry = res && res.entry ? res.entry : null;
        renderJobs();
        handleJobCompleted(job);
      })
      .catch(function (err) {
        if (job.status === 'canceled' || (job.cancelToken && job.cancelToken.canceled) || (engine && engine.isCancelError && engine.isCancelError(err))) {
          job.status = 'canceled';
          job.meta = 'Đã hủy';
        } else {
          job.status = 'error';
          job.meta = (err && err.message) || 'Thất bại';
        }
        renderJobs();
      })
      .finally(function () {
        job._runner = null;
        pumpJobQueue();
      });
  }

  function enqueueLocalJob({ title, format, insertToTimeline, runner }) {
    var id = 'job_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    var label = (engine && engine.FORMAT_PRESETS[format] && engine.FORMAT_PRESETS[format].label) || String(format).toUpperCase();
    var token = (engine && typeof engine.createCancelToken === 'function') ? engine.createCancelToken() : null;
    var job = {
      id: id,
      title: title || 'Media Task',
      format: label,
      percent: 0,
      meta: 'Đang chờ...',
      status: 'queued',
      insertToTimeline: Boolean(insertToTimeline),
      child: null,
      cancelToken: token,
      _runner: runner,
      entry: null
    };
    state.jobsQueueDismissed = false;
    state.jobs.unshift(job);
    trimFinishedJobs();
    renderJobs();
    pumpJobQueue();
  }

  function startBrowserJobPolling() {
    if (state.pollTimer || engine) return;
    state.pollTimer = setInterval(async function () {
      try {
        var res = await fetch('/api/jobs');
        var data = await res.json();
        state.jobs = data.jobs || [];
        renderJobs();

        var hasRunning = false;
        state.jobs.forEach(function (job) {
          if (job.status === 'running' || job.status === 'queued') hasRunning = true;
          if (job.status === 'done') handleJobCompleted(job);
        });

        if (!hasRunning) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
        }
      } catch (_) {}
    }, 450);
  }

  async function cancelJob(jobId) {
    var localJob = state.jobs.find(function (j) { return j.id === jobId; });
    if (engine) {
      if (localJob && (localJob.status === 'running' || localJob.status === 'queued')) {
        localJob.status = 'canceled';
        localJob.meta = 'Đã hủy';
        if (localJob.cancelToken && localJob.cancelToken.cancel) {
          localJob.cancelToken.cancel();
        }
        if (localJob.child) {
          try { localJob.child.kill('SIGTERM'); } catch (_) {}
        }
        renderJobs();
        pumpJobQueue();
      }
      return;
    }
    await apiCall('/api/jobs/cancel', { id: jobId });
  }

  async function refreshHistory() {
    if (engine) {
      state.history = engine.loadHistory();
    } else {
      try {
        var r = await fetch('/api/history');
        var data = await r.json();
        state.history = data.items || [];
      } catch (_) {
        state.history = [];
      }
    }
    renderHistory();
  }

  function renderHistory() {
    var list = $('recentList');
    $('recentCount').textContent = String(state.history.length);
    list.innerHTML = '';

    if (state.history.length === 0) {
      list.innerHTML = '<div class="hint-text" style="padding:16px;text-align:center;">Chưa có file nào được tải hoặc convert.</div>';
      return;
    }

    state.history.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'recent-item';
      attachFileDragHandler(row, item.filePath);

      var thumbEl;
      if (item.thumbnail) {
        thumbEl = document.createElement('img');
        thumbEl.className = 'recent-thumb';
        thumbEl.src = item.thumbnail;
        thumbEl.alt = '';
      } else {
        thumbEl = document.createElement('div');
        thumbEl.className = 'recent-thumb';
        thumbEl.textContent = item.sourceType === 'convert' ? '🎛️' : '🎵';
      }

      var info = document.createElement('div');
      info.className = 'recent-info';
      var title = document.createElement('div');
      title.className = 'recent-title';
      title.textContent = item.title || item.fileName;
      var sub = document.createElement('div');
      sub.className = 'recent-sub';
      sub.textContent = (item.format || 'WAV') + ' • ' + formatRelativeTime(item.createdAt);
      info.appendChild(title);
      info.appendChild(sub);

      var badge = document.createElement('span');
      var fmtClass = String(item.format || 'wav').toLowerCase().replace(/\s+/g, '-');
      badge.className = 'fmt-tag ' + fmtClass;
      badge.textContent = item.format || 'WAV';

      var actions = document.createElement('div');
      actions.className = 'recent-actions';

      var btnBin = document.createElement('button');
      btnBin.className = 'mini-btn';
      btnBin.type = 'button';
      btnBin.textContent = '+Bin';
      btnBin.addEventListener('click', function () {
        importIntoPremiere(item.filePath, false);
      });

      var btnTl = document.createElement('button');
      btnTl.className = 'mini-btn';
      btnTl.type = 'button';
      btnTl.textContent = '+TL';
      btnTl.addEventListener('click', function () {
        importIntoPremiere(item.filePath, true);
      });

      var btnFinder = document.createElement('button');
      btnFinder.className = 'mini-btn';
      btnFinder.type = 'button';
      btnFinder.textContent = '📂';
      btnFinder.title = 'Mở file trong Finder';
      btnFinder.addEventListener('click', function () {
        revealInFinder(item.filePath);
      });

      var grip = document.createElement('span');
      grip.className = 'drag-grip';
      grip.textContent = '⋮⋮';
      grip.title = 'Kéo vào Project hoặc Timeline Premiere';

      actions.appendChild(btnBin);
      actions.appendChild(btnTl);
      actions.appendChild(btnFinder);
      actions.appendChild(grip);

      row.appendChild(thumbEl);
      row.appendChild(info);
      row.appendChild(badge);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  function stopPreviewMedia() {
    var player = $('previewPlayer');
    var iframe = $('previewIframe');
    player.pause();
    player.removeAttribute('src');
    player.classList.add('hidden');
    iframe.removeAttribute('src');
    iframe.classList.add('hidden');
    $('previewThumb').classList.remove('hidden');
    $('centerPlayBtn').classList.remove('hidden');
    $('centerPlayBtn').disabled = false;
    $('centerPlayBtn').innerHTML = '<span class="play-triangle">▶</span>';
    $('playerTopActions').classList.add('hidden');
  }

  function preloadStreamForVideo(video) {
    if (!video || !video.webpageUrl) return Promise.resolve('');
    if (video.previewVideoUrl || video.previewAudioUrl) {
      return Promise.resolve(video.previewVideoUrl || video.previewAudioUrl);
    }
    var targetUrl = video.webpageUrl;
    state.streamPromise = (async function () {
      var res = engine
        ? await engine.resolveStreamPreview(targetUrl, {
            extensionRoot: getExtensionRoot(),
            cookiesBrowser: state.settings.cookiesBrowser
          })
        : await apiCall('/api/stream-preview', {
            url: targetUrl,
            cookiesBrowser: state.settings.cookiesBrowser
          });

      var streamUrl = res.previewVideoUrl || res.previewAudioUrl || '';
      if (state.currentVideo && state.currentVideo.webpageUrl === targetUrl) {
        state.currentVideo.previewVideoUrl = res.previewVideoUrl || '';
        state.currentVideo.previewAudioUrl = res.previewAudioUrl || '';
      }
      return streamUrl;
    })();
    return state.streamPromise;
  }

  async function playDirectStream() {
    if (!state.currentVideo) return;
    var centerBtn = $('centerPlayBtn');
    var player = $('previewPlayer');
    var iframe = $('previewIframe');
    centerBtn.disabled = true;
    centerBtn.innerHTML = '<span style="font-size:12px;font-weight:700;">⏳</span>';

    try {
      var streamUrl = state.currentVideo.previewVideoUrl || state.currentVideo.previewAudioUrl;
      if (!streamUrl) {
        streamUrl = await (state.streamPromise || preloadStreamForVideo(state.currentVideo));
      }

      if (streamUrl) {
        iframe.removeAttribute('src');
        iframe.classList.add('hidden');
        $('previewThumb').classList.add('hidden');
        centerBtn.classList.add('hidden');
        $('playerTopActions').classList.remove('hidden');
        player.src = streamUrl;
        player.classList.remove('hidden');
        await player.play().catch(function () {});
        return;
      }
    } catch (err) {
      // Fallback to embed only if direct stream fails and video is YouTube
      if (state.currentVideo.youtubeId) {
        $('previewThumb').classList.add('hidden');
        centerBtn.classList.add('hidden');
        $('playerTopActions').classList.remove('hidden');
        iframe.src = getEmbedUrl(state.currentVideo.youtubeId);
        iframe.classList.remove('hidden');
        return;
      }
      showToast((err && err.message) || 'Không thể phát trực tiếp.', 'error');
    } finally {
      centerBtn.disabled = false;
      centerBtn.innerHTML = '<span class="play-triangle">▶</span>';
    }
  }

  function showVideoPreview(video) {
    state.currentVideo = video;
    state.streamPromise = null;
    $('downloadEmptyState').classList.add('hidden');
    $('searchResultsBox').classList.add('hidden');
    $('previewCard').classList.remove('hidden');

    stopPreviewMedia();
    $('previewPlatform').textContent = video.platform || 'YouTube';
    $('previewThumb').src = video.thumbnail || '';
    $('previewTitle').textContent = video.title || 'Untitled';
    $('previewChannel').textContent = video.uploader || 'Unknown';
    $('previewViews').textContent = formatViews(video.viewCount) || 'Ready';
    $('previewDuration').textContent = formatDuration(video.duration);
    downloadTrim.setDuration(video.duration || 0);

    // Preload stream URL & audio cache silently so Play + WAV download are instant
    preloadStreamForVideo(video).catch(function () {});
  }

  function renderSearchResults(items) {
    var box = $('searchResultsBox');
    box.innerHTML = '';
    if (!items.length) {
      box.classList.add('hidden');
      showToast('Không tìm thấy video phù hợp trên YouTube.', 'error');
      return;
    }

    $('downloadEmptyState').classList.add('hidden');
    $('previewCard').classList.add('hidden');
    box.classList.remove('hidden');

    items.forEach(function (item) {
      var btn = document.createElement('button');
      btn.className = 'search-result-item';
      btn.type = 'button';

      var img = document.createElement('img');
      img.className = 'search-result-thumb';
      img.src = item.thumbnail || '';
      img.alt = '';

      var info = document.createElement('div');
      info.className = 'search-result-info';
      var t = document.createElement('div');
      t.className = 'search-result-title';
      t.textContent = item.title;
      var m = document.createElement('div');
      m.className = 'search-result-meta';
      m.textContent = (item.uploader || 'YouTube') + (item.duration ? ' • ' + formatDuration(item.duration) : '');
      info.appendChild(t);
      info.appendChild(m);

      btn.appendChild(img);
      btn.appendChild(info);
      btn.addEventListener('click', function () {
        $('urlOrSearchInput').value = item.webpageUrl;
        handleInspect(item.webpageUrl);
      });
      box.appendChild(btn);
    });
  }

  function switchTab(target) {
    state.activeTab = target;
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === target);
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.remove('active');
    });
    var panel = $('tab-' + target);
    if (panel) panel.classList.add('active');

    var hideLast = target === 'toolkit' || !state.lastResultEntry || state.lastResultDismissed;
    if ($('lastResultCard')) $('lastResultCard').classList.toggle('hidden', hideLast);
    renderJobs();
  }

  function receiveExternalArtlistTrack(url, title) {
    if (!url) return;
    switchTab('download');
    $('urlOrSearchInput').value = url;
    var cleanTitle = (title || '').trim();
    if (!cleanTitle) {
      try {
        cleanTitle = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'Artlist Track');
      } catch (_) {
        cleanTitle = 'Artlist Track';
      }
    }
    showVideoPreview({
      id: String(Date.now()),
      youtubeId: '',
      platform: 'Artlist',
      title: cleanTitle,
      uploader: 'Artlist.io',
      viewCount: 0,
      duration: 0,
      thumbnail: '',
      webpageUrl: url,
      previewAudioUrl: url,
      previewVideoUrl: /\.(mp4|mov|webm)$/i.test(url) ? url : '',
      isDirectMedia: true
    });
    showToast('🎵 Đã nhận nhạc Artlist: "' + cleanTitle + '" — chọn định dạng rồi bấm Tải!', 'success');
  }

  async function handleInspect(forcedQuery) {
    var query = (forcedQuery || $('urlOrSearchInput').value || '').trim();
    if (!query) {
      showToast('Hãy dán link hoặc nhập từ khóa tìm kiếm.', 'error');
      return;
    }

    var seq = ++state.inspectSeq;
    $('inspectBtn').disabled = true;
    $('inspectBtn').textContent = 'Đang tìm...';

    try {
      var res = engine
        ? await engine.inspectMedia(query, {
            extensionRoot: getExtensionRoot(),
            cookiesBrowser: state.settings.cookiesBrowser
          })
        : await apiCall('/api/inspect', {
            query: query,
            cookiesBrowser: state.settings.cookiesBrowser
          });

      if (seq !== state.inspectSeq) return;

      if (res.mode === 'video' && res.video) {
        showVideoPreview(res.video);
      } else if (res.mode === 'search') {
        renderSearchResults(res.items || []);
      }
    } catch (err) {
      if (seq === state.inspectSeq) {
        showToast(err.message || 'Không lấy được thông tin media.', 'error');
      }
    } finally {
      if (seq === state.inspectSeq) {
        $('inspectBtn').disabled = false;
        $('inspectBtn').textContent = 'Tìm';
      }
    }
  }

  async function handleDownload(insertToTimeline) {
    if (!state.currentVideo || !state.currentVideo.webpageUrl) {
      showToast('Chưa có video nào được chọn.', 'error');
      return;
    }

    var video = Object.assign({}, state.currentVideo);
    var format = state.downloadFormat;
    var trim = downloadTrim.getValues();
    var forceCfr = $('forceCfrCheckbox').checked;
    var outputDir = await resolveActiveOutputDir();

    if (engine) {
      enqueueLocalJob({
        title: video.title,
        format: format,
        insertToTimeline: insertToTimeline,
        runner: function (job) {
          return engine.downloadMedia({
            url: video.webpageUrl,
            format: format,
            sampleRate: state.settings.sampleRate,
            outputDir: outputDir,
            titleHint: video.title,
            thumbnail: video.thumbnail,
            startTime: trim.startTime,
            endTime: trim.endTime,
            forceCfr: forceCfr,
            cookiesBrowser: state.settings.cookiesBrowser,
            extensionRoot: getExtensionRoot(),
            cancelToken: job.cancelToken,
            onSpawn: function (child) { job.child = child; },
            onProgress: function (p) {
              job.percent = p.percent || job.percent;
              job.meta = p.stage === 'converting'
                ? 'Đang convert...'
                : ([p.speed, p.eta ? 'ETA ' + p.eta : ''].filter(Boolean).join(' • ') || 'Đang tải...');
              scheduleRenderJobs();
            }
          });
        }
      });
      showToast('Đã thêm "' + video.title + '" vào hàng đợi tải song song.', 'success');
      return;
    }

    try {
      await apiCall('/api/jobs/download', {
        url: video.webpageUrl,
        format: format,
        sampleRate: state.settings.sampleRate,
        outputDir: outputDir,
        titleHint: video.title,
        thumbnail: video.thumbnail,
        startTime: trim.startTime,
        endTime: trim.endTime,
        forceCfr: forceCfr,
        cookiesBrowser: state.settings.cookiesBrowser,
        insertToTimeline: insertToTimeline
      });
      startBrowserJobPolling();
      showToast('Đã thêm "' + video.title + '" vào hàng đợi tải song song.', 'success');
    } catch (err) {
      showToast(err.message || 'Không thể khởi tạo tác vụ tải.', 'error');
    }
  }

  async function selectLocalFile(filePath) {
    if (!filePath) return;
    state.selectedLocalPath = filePath;
    var name = filePath.split(/[\\\/]/).pop();
    var ext = name.includes('.') ? name.split('.').pop().toUpperCase() : 'FILE';
    $('localFileExt').textContent = ext;
    $('localFileName').textContent = name;
    $('localFilePath').textContent = filePath;
    $('selectedLocalCard').classList.remove('hidden');

    var durationSec = 0;
    try {
      if (engine) {
        var bins = engine.resolveBinaries(getExtensionRoot());
        durationSec = await engine.getFileDurationSec(bins.ffprobe, filePath);
      } else {
        var res = await apiCall('/api/probe-duration', { filePath: filePath });
        durationSec = res.duration || 0;
      }
    } catch (_) {}
    convertTrim.setDuration(durationSec);
  }

  async function handleLocalConvert(insertToTimeline) {
    if (!state.selectedLocalPath) {
      showToast('Hãy chọn file cần convert trước.', 'error');
      return;
    }

    var inputPath = state.selectedLocalPath;
    var fileName = inputPath.split('/').pop();
    var format = state.convertFormat;
    var trim = convertTrim.getValues();
    var outputDir = await resolveActiveOutputDir();

    if (engine) {
      enqueueLocalJob({
        title: fileName,
        format: format,
        insertToTimeline: insertToTimeline,
        runner: function (job) {
          return engine.convertLocalFile({
            inputPath: inputPath,
            format: format,
            sampleRate: state.settings.sampleRate,
            outputDir: outputDir,
            startTime: trim.startTime,
            endTime: trim.endTime,
            extensionRoot: getExtensionRoot(),
            cancelToken: job.cancelToken,
            onSpawn: function (child) { job.child = child; },
            onProgress: function (p) {
              job.percent = p.percent || job.percent;
              job.meta = 'FFmpeg Local Engine';
              scheduleRenderJobs();
            }
          });
        }
      });
      showToast('Đã thêm "' + fileName + '" vào hàng đợi convert song song.', 'success');
      return;
    }

    try {
      await apiCall('/api/jobs/convert', {
        inputPath: inputPath,
        format: format,
        sampleRate: state.settings.sampleRate,
        outputDir: outputDir,
        startTime: trim.startTime,
        endTime: trim.endTime,
        insertToTimeline: insertToTimeline
      });
      startBrowserJobPolling();
      showToast('Đã thêm "' + fileName + '" vào hàng đợi convert song song.', 'success');
    } catch (err) {
      showToast(err.message || 'Không thể khởi tạo convert.', 'error');
    }
  }

  async function updateDiagnostics() {
    var box = $('binaryDiagnostics');
    var bins;
    if (engine) {
      bins = engine.resolveBinaries(getExtensionRoot());
    } else {
      try {
        var r = await fetch('/api/diagnostics');
        bins = await r.json();
      } catch (_) {
        bins = {};
      }
    }
    var row = function (label, val) {
      return '<div>' + (val ? '✅' : '❌') + ' <strong>' + escapeHtml(label) + '</strong>: ' + escapeHtml(val || 'Chưa tìm thấy') + '</div>';
    };
    var extra = nodeLoadError ? '<div style="color:#fca5a5">⚠️ Node error: ' + escapeHtml(nodeLoadError) + '</div>' : '';
    box.innerHTML = extra + row('yt-dlp', bins.ytdlp) + row('ffmpeg', bins.ffmpeg) + row('node', bins.node);
  }

  function setupPills(containerId, selector, attr, onSelect) {
    var container = $(containerId);
    container.addEventListener('click', function (e) {
      var btn = e.target.closest(selector);
      if (!btn) return;
      container.querySelectorAll(selector).forEach(function (el) { el.classList.remove('active'); });
      btn.classList.add('active');
      onSelect(btn.getAttribute(attr));
    });
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
      });
    });

    setupPills('downloadFormatPills', '.pill', 'data-format', function (fmt) {
      state.downloadFormat = fmt;
      $('forceCfrRow').classList.toggle('hidden', fmt.indexOf('mp4') !== 0);
    });
    setupPills('convertFormatPills', '.pill', 'data-format', function (fmt) {
      state.convertFormat = fmt;
    });

    $('toggleTheaterBtn').addEventListener('click', function () {
      var card = $('previewCard');
      var isTheater = card.classList.toggle('theater');
      $('toggleTheaterBtn').textContent = isTheater ? '◫ Chia đôi Trái / Phải' : '🎬 Rạp chiếu phim';
    });

    $('inspectBtn').addEventListener('click', function () { handleInspect(); });
    var copyArtBtn = $('copyArtlistBookmarkBtn');
    if (copyArtBtn) {
      copyArtBtn.addEventListener('click', function () {
        var linkEl = $('artlistBookmarkletLink');
        var code = linkEl ? linkEl.getAttribute('href') : '';
        if (navigator.clipboard && code) {
          navigator.clipboard.writeText(code).then(function () {
            showToast('Đã copy code Bookmarklet Artlist! Hãy dán vào URL của 1 Bookmark trên trình duyệt.', 'success');
          }).catch(function () {
            showToast('Hãy kéo trực tiếp nút vàng lên thanh Bookmarks Bar của trình duyệt.', 'info');
          });
        }
      });
    }
    $('urlOrSearchInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') handleInspect();
    });

    $('pasteBtn').addEventListener('click', async function () {
      var text = await readClipboardText();
      if (text) {
        $('urlOrSearchInput').value = text;
        handleInspect(text);
      } else {
        showToast('Clipboard đang trống hoặc chưa cấp quyền đọc.', 'error');
      }
    });

    $('centerPlayBtn').addEventListener('click', playDirectStream);
    $('closePlayerBtn').addEventListener('click', stopPreviewMedia);

    $('downloadImportBtn').addEventListener('click', function () { handleDownload(false); });
    $('downloadTimelineBtn').addEventListener('click', function () { handleDownload(true); });

    var dropzone = $('localDropzone');
    $('chooseLocalFileBtn').addEventListener('click', async function () {
      if (hasNode && childProcess) {
        pickFileOrFolder({ mode: 'file', prompt: 'Chọn file audio/video để convert' }, function (picked) {
          if (picked) selectLocalFile(picked);
        });
      } else {
        try {
          var res = await apiCall('/api/browse-file', {});
          if (res.filePath) selectLocalFile(res.filePath);
        } catch (_) {
          $('localFileInput').click();
        }
      }
    });

    $('localFileInput').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (file && file.path) {
        selectLocalFile(file.path);
      } else if (file) {
        showToast('Hãy bấm "Chọn file từ máy" để lấy đường dẫn tuyệt đối trên macOS.', 'error');
      }
    });

    dropzone.addEventListener('dragover', function (e) {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', function () {
      dropzone.classList.remove('drag-over');
    });
    dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && file.path) {
        selectLocalFile(file.path);
      }
    });

    $('clearLocalFileBtn').addEventListener('click', function () {
      state.selectedLocalPath = '';
      $('selectedLocalCard').classList.add('hidden');
    });

    $('convertImportBtn').addEventListener('click', function () { handleLocalConvert(false); });
    $('convertTimelineBtn').addEventListener('click', function () { handleLocalConvert(true); });

    $('clearDoneJobsBtn').addEventListener('click', async function () {
      if (engine) {
        state.jobs = state.jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; });
        renderJobs();
      } else {
        await apiCall('/api/jobs/clear-done', {});
        state.jobs = state.jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; });
        renderJobs();
      }
    });
    if ($('closeJobsQueueBtn')) {
      $('closeJobsQueueBtn').addEventListener('click', function () {
        state.jobs = state.jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; });
        state.jobsQueueDismissed = true;
        renderJobs();
        if (!state.jobs.length && $('jobsQueueBox')) $('jobsQueueBox').classList.add('hidden');
      });
    }

    attachFileDragHandler($('lastResultCard'), function () {
      return state.lastResultEntry ? state.lastResultEntry.filePath : '';
    });
    $('lastResultBinBtn').addEventListener('click', function () {
      if (state.lastResultEntry) importIntoPremiere(state.lastResultEntry.filePath, false);
    });
    $('lastResultTlBtn').addEventListener('click', function () {
      if (state.lastResultEntry) importIntoPremiere(state.lastResultEntry.filePath, true);
    });
    $('lastResultFinderBtn').addEventListener('click', function () {
      if (state.lastResultEntry) revealInFinder(state.lastResultEntry.filePath);
    });
    if ($('closeLastResultBtn')) {
      $('closeLastResultBtn').addEventListener('click', function () {
        state.lastResultDismissed = true;
        $('lastResultCard').classList.add('hidden');
      });
    }

    $('recentToggleBtn').addEventListener('click', function () {
      $('settingsPanel').classList.add('hidden');
      $('recentPopover').classList.toggle('hidden');
    });
    $('closeRecentBtn').addEventListener('click', function () {
      $('recentPopover').classList.add('hidden');
    });

    $('settingsToggleBtn').addEventListener('click', function () {
      $('recentPopover').classList.add('hidden');
      $('settingsPanel').classList.toggle('hidden');
      updateDiagnostics();
    });
    $('closeSettingsBtn').addEventListener('click', function () {
      $('settingsPanel').classList.add('hidden');
    });
    $('saveSettingsBtn').addEventListener('click', saveSettings);

    $('clearHistoryBtn').addEventListener('click', async function () {
      if (engine) {
        engine.clearHistory();
      } else {
        await apiCall('/api/history/clear', {});
      }
      await refreshHistory();
    });

    $('openOutputDirBtn').addEventListener('click', async function () {
      var dir = await resolveActiveOutputDir();
      if (hasNode && nodeFs && childProcess) {
        nodeFs.mkdirSync(dir, { recursive: true });
        if (process.platform === 'win32') {
          childProcess.execFile('explorer.exe', [dir]);
        } else {
          childProcess.execFile('open', [dir]);
        }
      } else {
        await apiCall('/api/open-dir', { dir: dir });
      }
    });

    $('browseOutputDirBtn').addEventListener('click', async function () {
      if (hasNode && childProcess) {
        pickFileOrFolder({ mode: 'folder', prompt: 'Chọn thư mục lưu file SwiftEdit / DowStream' }, function (picked) {
          if (picked) $('outputDirInput').value = picked;
        });
      } else {
        try {
          var res = await apiCall('/api/browse-dir', {});
          if (res.dir) $('outputDirInput').value = res.dir;
        } catch (_) {}
      }
    });
  }

  function init() {
    $('envBadge').textContent = isCEP ? 'PPRO CEP' : 'SIMULATOR';
    startLocalEmbedServer();
    downloadTrim = createRangeTrimController('download');
    convertTrim = createRangeTrimController('convert');
    loadSettings();
    setupMacCEPShortcuts();
    bindEvents();
    refreshHistory();
    updateDiagnostics();
    renderMockPremiereBar();
    if (nodeLoadError) {
      showToast('Lỗi nạp Node engine: ' + nodeLoadError, 'error');
    }
  }

  window.DowStreamApp = {
    isCEP: isCEP,
    hasNode: hasNode,
    nodeRequire: nodeRequire,
    getExtensionRoot: getExtensionRoot,
    setHotkeyCaptureMode: setHotkeyCaptureMode,
    pickFileOrFolder: pickFileOrFolder,
    evalPremiere: evalPremiere,
    apiCall: apiCall,
    showToast: showToast,
    addSimulatorAction: function (label) {
      if (isCEP) return;
      state.mockTimeline.unshift({ name: label, mode: 'timeline' });
      state.mockTimeline = state.mockTimeline.slice(0, 6);
      renderMockPremiereBar();
    }
  };

  document.addEventListener('DOMContentLoaded', init);
})();
