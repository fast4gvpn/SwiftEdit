(function () {
  'use strict';

  var LOOK_GALLERY_KEY = 'swiftedit.lookGallery.v1';
  var LOOK_AL_TPL_KEY = 'swiftedit.lookAlTemplate.v1';
  var LUT_PRESETS_KEY = 'swiftedit.lutPresets.v1';
  var MASK_TPL_KEY = 'dowstream.maskTemplate.v1';
  var MOGRT_TPL_KEY = 'dowstream.mogrtTemplate.v1';
  var SUB_SETTINGS_KEY = 'swiftedit.subSettings.v1';

  var appBridge = null;
  var nodePath = null;
  var childProcess = null;
  var mediaEngine = null;
  var audioAnalysis = null;
  var speechEngine = null;
  var audioAiEngine = null;
  var clipboardBridge = null;
  var hotkeyDaemonProc = null;

  var tkState = {
    lookGallery: [],
    lutPresets: [],
    lookAlTemplatePath: '',
    maskTemplatePath: '',
    lastBeatPlan: null,
    capturedCombo: '',
    hotkeys: [],
    effectsLoaded: false,
    duckUndoSnapshot: null,
    subtitles: [],
    subClipTextMap: {},
    subSyncBusy: false,
    subAutoSyncArmed: false,
    subDemoTransform: null,
    audioAiFilePath: '',
    audioAiLastOutDir: '',
    systemFonts: ['Helvetica Neue', 'Arial', 'Times New Roman', 'Georgia'],
    ease: {
      category: 'Apple',
      spec: { id: 'spring', name: 'Spring', type: 'spring', damping: 9.19, bounce: 16.03 },
      samples: 16,
      properties: ['Position', 'Scale', 'Rotation'],
      undoSnapshot: null,
      rawOriginals: {}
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

  function getSwiftEditDataDir() {
    if (!appBridge || !appBridge.hasNode || !nodePath) return '';
    try {
      var os = appBridge.nodeRequire('os');
      return process.platform === 'win32'
        ? nodePath.join(process.env.LOCALAPPDATA || nodePath.join(os.homedir(), 'AppData', 'Local'), 'SwiftEdit')
        : nodePath.join(os.homedir(), '.swiftedit');
    } catch (_) {
      return '';
    }
  }

  function getSecretsFilePath() {
    var dir = getSwiftEditDataDir();
    return dir && nodePath ? nodePath.join(dir, 'secrets.json') : '';
  }

  function loadSecretSubApiKey() {
    var fp = getSecretsFilePath();
    if (!fp || !appBridge || !appBridge.hasNode) return null;
    try {
      var fs = appBridge.nodeRequire('fs');
      if (!fs.existsSync(fp)) return '';
      var obj = JSON.parse(fs.readFileSync(fp, 'utf8') || '{}');
      return String(obj.subApiKey || '');
    } catch (_) {
      return '';
    }
  }

  function saveSecretSubApiKey(key) {
    var fp = getSecretsFilePath();
    if (!fp || !appBridge || !appBridge.hasNode) return false;
    try {
      var fs = appBridge.nodeRequire('fs');
      fs.mkdirSync(nodePath.dirname(fp), { recursive: true });
      var obj = {};
      if (fs.existsSync(fp)) {
        try { obj = JSON.parse(fs.readFileSync(fp, 'utf8') || '{}') || {}; } catch (_) { obj = {}; }
      }
      obj.subApiKey = String(key || '').trim();
      fs.writeFileSync(fp, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(fp, 0o600); } catch (_) {}
      return true;
    } catch (_) {
      return false;
    }
  }

  function initNodeModules() {
    if (!appBridge || !appBridge.hasNode || !appBridge.nodeRequire) return;
    try {
      nodePath = appBridge.nodeRequire('path');
      childProcess = appBridge.nodeRequire('child_process');
      var root = appBridge.getExtensionRoot();
      mediaEngine = appBridge.nodeRequire(root ? nodePath.join(root, 'js', 'mediaEngine.js') : './js/mediaEngine.js');
      audioAnalysis = appBridge.nodeRequire(root ? nodePath.join(root, 'js', 'audioAnalysis.js') : './js/audioAnalysis.js');
      speechEngine = appBridge.nodeRequire(root ? nodePath.join(root, 'js', 'speechEngine.js') : './js/speechEngine.js');
      audioAiEngine = appBridge.nodeRequire(root ? nodePath.join(root, 'js', 'audioAiEngine.js') : './js/audioAiEngine.js');
      clipboardBridge = appBridge.nodeRequire(root ? nodePath.join(root, 'js', 'nativeClipboardBridge.js') : './js/nativeClipboardBridge.js');
    } catch (_) {}
  }

  function startNativeHotkeyDaemon() {
    var badge = $('hotkeyDaemonBadge');
    if (!badge) return;
    if (!appBridge.isCEP || !childProcess || !nodePath) {
      badge.textContent = 'Simulator Mode (Test phím ngay trên web)';
      return;
    }
    try {
      var nodeProc = (typeof process !== 'undefined' && process) || (window.cep_node && window.cep_node.process) || { platform: 'darwin' };
      var isWin = nodeProc.platform === 'win32';
      var binName = isWin ? 'dowstream-hotkey.exe' : 'dowstream-hotkey';
      var helperPath = nodePath.join(appBridge.getExtensionRoot(), 'binaries', binName);
      var fs = appBridge.nodeRequire('fs');
      if (!fs.existsSync(helperPath)) {
        badge.textContent = '⚠️ Chưa có binary hotkey (' + binName + ')';
        return;
      }

      var spawned = false;
      var spawnHelper = function () {
        if (spawned) return;
        spawned = true;
        try {
          if (hotkeyDaemonProc) {
            try { hotkeyDaemonProc.kill('SIGTERM'); } catch (_) {}
            hotkeyDaemonProc = null;
          }
          hotkeyDaemonProc = childProcess.spawn(helperPath, [], {
            detached: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
          });
          var errBuf = '';
          if (hotkeyDaemonProc.stderr) {
            hotkeyDaemonProc.stderr.on('data', function (chunk) {
              errBuf += String(chunk || '');
              if (/accessibility|trusted|assistive|permission/i.test(errBuf)) {
                badge.textContent = '⚠️ Cần cấp quyền Accessibility cho dowstream-hotkey';
              }
            });
          }
          hotkeyDaemonProc.on('error', function (err) {
            badge.textContent = '❌ Lỗi chạy Hotkey Helper: ' + (err && err.message ? err.message : 'unknown');
          });
          hotkeyDaemonProc.on('exit', function (code) {
            if (code && code !== 0 && badge.textContent.indexOf('Accessibility') === -1) {
              badge.textContent = '⚠️ Hotkey Helper dừng (mã ' + code + ') — bấm để chạy lại';
            }
          });
          badge.textContent = '🟢 Đang chạy ngầm cho Premiere';
        } catch (spErr) {
          badge.textContent = '❌ Không khởi động được Hotkey Helper: ' + (spErr && spErr.message ? spErr.message : '');
        }
      };

      // Guarantee spawn even if pkill/taskkill hangs or is unavailable in CEP PATH
      var fallbackTimer = setTimeout(spawnHelper, 900);
      var afterKill = function () {
        clearTimeout(fallbackTimer);
        spawnHelper();
      };

      if (isWin) {
        childProcess.execFile('taskkill', ['/F', '/IM', binName], { windowsHide: true, timeout: 1200 }, afterKill);
      } else {
        // Use -x (exact process name), NEVER -f (which matches pkill's own command line!)
        childProcess.execFile('/usr/bin/pkill', ['-x', 'dowstream-hotkey'], { timeout: 1200 }, afterKill);
      }

      if (!badge._dsBoundRestart) {
        badge._dsBoundRestart = true;
        badge.style.cursor = 'pointer';
        badge.title = 'Bấm để khởi động lại Hotkey Helper';
        badge.addEventListener('click', function () {
          badge.textContent = '⏳ Đang khởi động lại...';
          startNativeHotkeyDaemon();
        });
      }

      window.addEventListener('beforeunload', function () {
        if (hotkeyDaemonProc) {
          try { hotkeyDaemonProc.kill('SIGTERM'); } catch (_) {}
        }
      });
    } catch (e) {
      badge.textContent = '❌ Lỗi khởi tạo Hotkey Helper: ' + (e && e.message ? e.message : '');
    }
  }

  async function callExtendScript(fnName, payloadObj, simLabel) {
    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction(simLabel || fnName);
      appBridge.showToast('[Giả lập Premiere] Đã thực thi: ' + (simLabel || fnName), 'success');
      return { ok: true, simulated: true };
    }
    var argStr = payloadObj !== undefined ? JSON.stringify(JSON.stringify(payloadObj)) : '';
    var script = fnName + '(' + argStr + ')';
    var res = await appBridge.evalPremiere(script);
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Thao tác Premiere thất bại.', 'error');
    }
    return res || { ok: false };
  }

  /* 1. Visual: Zoom, Grid, Blur, Stabilize, Bin Finder */
  function updateZoomModeUI() {
    var mode = $('zoomModeSelect').value;
    $('zoomDurWrap').classList.toggle('hidden', mode !== 'start' && mode !== 'end');
  }

  async function runZoom(direction, reset) {
    var opts = {
      mode: $('zoomModeSelect').value,
      direction: direction,
      amountPct: Number($('zoomPctInput').value) || 10,
      durationSec: Number($('zoomDurInput').value) || 2.5,
      rotateDeg: Number($('zoomRotInput').value) || 0,
      keyStyle: $('zoomKeyStyleSelect').value || 'two',
      reset: Boolean(reset)
    };
    var label = reset ? 'Reset Keyframe Zoom/Xoay' : ('Zoom ' + direction.toUpperCase() + ' ' + opts.amountPct + '%');
    var res = await callExtendScript('dowstreamApplyZoom', opts, label);
    if (res.ok && !res.simulated) {
      appBridge.showToast('Đã áp dụng ' + label + ' cho ' + res.updated + ' clip.', 'success');
    }
  }

  async function runGrid(rows, cols) {
    var r = rows || Number($('gridRowsInput').value) || 2;
    var c = cols || Number($('gridColsInput').value) || 2;
    var gap = Number($('gridGapInput').value) || 0;
    var res = await callExtendScript(
      'dowstreamApplyGridLayout',
      { rows: r, cols: c, gapPx: gap },
      'Chia khung ' + r + 'x' + c + (gap ? ' (viền ' + gap + 'px)' : '')
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('Đã chia đều khung ' + res.grid + ' cho ' + res.arranged + ' clip.', 'success');
    }
  }

  async function runVerticalBlur() {
    var amt = Number($('blurFillAmountInput').value) || 65;
    var res = await callExtendScript('dowstreamApplyVerticalBlurFill', { blurAmount: amt }, 'Blur nền 2 bên (' + amt + ')');
    if (res.ok && !res.simulated) {
      appBridge.showToast('Đã tạo nền Blur 2 bên cho ' + res.processed + ' clip.', 'success');
    }
  }

  async function runDropRegion(kind) {
    var tpl = $('maskTemplateInput').value.trim();
    localStorage.setItem(MASK_TPL_KEY, tpl);
    var label = kind === 'blur' ? 'Thả Vùng Blur' : 'Thả Vùng Chỉnh Màu';
    var res = await callExtendScript('dowstreamDropRegionLayer', { kind: kind, templatePrprojPath: tpl }, label);
    if (res.ok && !res.simulated) {
      appBridge.showToast(
        res.usedTemplate ? ('Đã thả mẫu Mask "' + res.name + '" lên Playhead.') : ('Đã tạo lớp ' + label + ' kèm Crop mềm viền.'),
        'success'
      );
    }
  }

  async function runSmartStabilize(forceNestOverride) {
    var sm = Number($('warpSmoothInput').value) || 50;
    var forceNest = typeof forceNestOverride === 'boolean'
      ? forceNestOverride
      : Boolean($('warpForceNestCheck') && $('warpForceNestCheck').checked);
    var res = await callExtendScript('dowstreamSmartStabilize', { smoothness: sm, forceNest: forceNest }, 'Chống rung thông minh (Smooth ' + sm + '%)');
    if (res.ok && !res.simulated) {
      appBridge.showToast(
        'Đã gắn chống rung (' + sm + '%): ' + res.directCount + ' clip thường, tự động Nest ' + res.nestedCount + ' clip Slow-mo/TimeRemap.',
        'success'
      );
    }
  }

  async function runFindBinSelectionOnTimeline() {
    var box = $('auditResultsList');
    if (!appBridge.isCEP) {
      box.classList.remove('hidden');
      box.innerHTML = '<div class="audit-row"><span>[V1] Clip_Tu_Bin.MP4</span><span>00:12.50 → 00:18.00</span></div>';
      appBridge.showToast('[Giả lập] Đã nhảy tới vị trí clip đang chọn ở Bin!', 'success');
      return;
    }
    var res = await appBridge.evalPremiere('dowstreamFindBinSelectionOnTimeline()');
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không tìm thấy clip đang chọn ở Bin.', 'error');
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    if (!res.matches || !res.matches.length) {
      var emptyHint = document.createElement('div');
      emptyHint.className = 'hint-text';
      emptyHint.textContent = 'Clip "' + (res.itemName || '') + '" chưa được kéo vào Sequence hiện tại.';
      box.appendChild(emptyHint);
      return;
    }
    var jumpedIdx = Number(res.jumpedIndex) || 0;
    var jumpedRow = res.matches[jumpedIdx] || res.matches[0];
    appBridge.showToast(
      'Tìm thấy ' + res.matches.length + ' vị trí của "' + res.itemName + '" — đang ở ' + (jumpedIdx + 1) + '/' + res.matches.length + ' (' + jumpedRow.track + ' @ ' + jumpedRow.startSec + 's)!',
      'success'
    );
    res.matches.forEach(function (m, mIdx) {
      var row = document.createElement('div');
      row.className = 'audit-row';
      if (mIdx === jumpedIdx) row.style.borderColor = '#4fa8ff';
      var leftSpan = document.createElement('span');
      leftSpan.textContent = '#' + (mIdx + 1) + ' [' + m.track + '] ' + (m.name || '');
      var rightSpan = document.createElement('span');
      rightSpan.textContent = m.startSec + 's → ' + m.endSec + 's';
      row.appendChild(leftSpan);
      row.appendChild(rightSpan);
      row.addEventListener('click', function () {
        appBridge.evalPremiere('dowstreamJumpToTime(' + Number(m.startSec) + ')');
      });
      box.appendChild(row);
    });
  }

  async function runAuditTimeline() {
    var box = $('auditResultsList');
    if (!appBridge.isCEP) {
      box.classList.remove('hidden');
      box.innerHTML =
        '<div class="audit-row"><span>[V1] C0012.MP4 (00:08)</span><span>Slow 50% • Chưa chống rung</span></div>' +
        '<div class="audit-row"><span>[V1] C0015.MP4 (00:24)</span><span>100% • Đã có Warp</span></div>';
      return;
    }
    var res = await appBridge.evalPremiere('dowstreamAuditTimeline()');
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không đọc được Timeline.', 'error');
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    if (!res.items || !res.items.length) {
      box.innerHTML = '<div class="hint-text">Timeline chưa có clip video nào.</div>';
      return;
    }
    res.items.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'audit-row';
      var status = (it.speedPct !== 100 ? '⚡ ' + it.speedPct + '% • ' : '') + (it.hasWarp ? '✅ Đã Warp' : '⚪ Chưa Warp');
      var leftSpan = document.createElement('span');
      leftSpan.textContent = '[' + it.track + '] ' + (it.name || '') + ' (' + it.startSec + 's)';
      var rightSpan = document.createElement('span');
      rightSpan.textContent = status;
      row.appendChild(leftSpan);
      row.appendChild(rightSpan);
      row.addEventListener('click', function () {
        appBridge.evalPremiere('dowstreamJumpToTime(' + Number(it.startSec) + ')');
      });
      box.appendChild(row);
    });
  }

  /* 2. Visual Look Gallery (Source Adjustment Layer • 100% Curves / Live Sync) & LUT .cube Library */
  var LOOK_LABEL_PALETTE = [
    { idx: 4, hex: '#a855f7' }, // Violet
    { idx: 3, hex: '#38bdf8' }, // Cerulean
    { idx: 5, hex: '#22c55e' }, // Forest
    { idx: 2, hex: '#f59e0b' }, // Mango
    { idx: 1, hex: '#f43f5e' }, // Rose
    { idx: 8, hex: '#14b8a6' }, // Teal
    { idx: 7, hex: '#eab308' }, // Yellow
    { idx: 9, hex: '#3b82f6' }, // Blue
    { idx: 6, hex: '#ec4899' }, // Magenta
    { idx: 10, hex: '#818cf8' } // Lavender
  ];

  function getLabelColorHex(labelIdx) {
    for (var i = 0; i < LOOK_LABEL_PALETTE.length; i++) {
      if (LOOK_LABEL_PALETTE[i].idx === Number(labelIdx)) return LOOK_LABEL_PALETTE[i].hex;
    }
    return LOOK_LABEL_PALETTE[Math.abs(Number(labelIdx) || 0) % LOOK_LABEL_PALETTE.length].hex;
  }

  function getLookGalleryFilePath() {
    var dir = getSwiftEditDataDir();
    return dir && nodePath ? nodePath.join(dir, 'look_gallery.json') : '';
  }

  function getLutPresetsFilePath() {
    var dir = getSwiftEditDataDir();
    return dir && nodePath ? nodePath.join(dir, 'lut_presets.json') : '';
  }

  function persistLookGallery() {
    var json = JSON.stringify(tkState.lookGallery || []);
    var fp = getLookGalleryFilePath();
    if (fp && appBridge && appBridge.hasNode) {
      try {
        var fs = appBridge.nodeRequire('fs');
        fs.mkdirSync(nodePath.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, json, 'utf8');
      } catch (_) {}
    }
    try { localStorage.setItem(LOOK_GALLERY_KEY, json); } catch (_) {}
  }

  function persistLutPresets() {
    var json = JSON.stringify(tkState.lutPresets || []);
    var fp = getLutPresetsFilePath();
    if (fp && appBridge && appBridge.hasNode) {
      try {
        var fs = appBridge.nodeRequire('fs');
        fs.mkdirSync(nodePath.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, json, 'utf8');
      } catch (_) {}
    }
    try { localStorage.setItem(LUT_PRESETS_KEY, json); } catch (_) {}
  }

  function loadLookGalleryAndLuts() {
    var loadedLooks = null;
    var fpLooks = getLookGalleryFilePath();
    if (fpLooks && appBridge && appBridge.hasNode) {
      try {
        var fs = appBridge.nodeRequire('fs');
        if (fs.existsSync(fpLooks)) loadedLooks = JSON.parse(fs.readFileSync(fpLooks, 'utf8'));
      } catch (_) {}
    }
    if (!loadedLooks) {
      try { loadedLooks = JSON.parse(localStorage.getItem(LOOK_GALLERY_KEY) || '[]'); } catch (_) {}
    }
    tkState.lookGallery = Array.isArray(loadedLooks) ? loadedLooks : [];

    var loadedLuts = null;
    var fpLuts = getLutPresetsFilePath();
    if (fpLuts && appBridge && appBridge.hasNode) {
      try {
        var fs2 = appBridge.nodeRequire('fs');
        if (fs2.existsSync(fpLuts)) loadedLuts = JSON.parse(fs2.readFileSync(fpLuts, 'utf8'));
      } catch (_) {}
    }
    if (!loadedLuts) {
      try { loadedLuts = JSON.parse(localStorage.getItem(LUT_PRESETS_KEY) || '[]'); } catch (_) {}
    }
    tkState.lutPresets = Array.isArray(loadedLuts) ? loadedLuts : [];

    try {
      tkState.lookAlTemplatePath = localStorage.getItem(LOOK_AL_TPL_KEY) || '';
      if ($('lookAlTemplateInput')) $('lookAlTemplateInput').value = tkState.lookAlTemplatePath;
    } catch (_) {}

    renderLookGallery();
    renderLutPresets();
  }

  function toThumbFileUrl(filePath) {
    if (!filePath) return '';
    var normalized = String(filePath).replace(/\\/g, '/');
    if (/^[A-Za-z]:\//.test(normalized)) normalized = '/' + normalized;
    return 'file://' + encodeURI(normalized).replace(/#/g, '%23') + '?t=' + Date.now();
  }

  async function capturePlayheadThumbnail(prefix) {
    if (!appBridge || !appBridge.isCEP || !appBridge.hasNode || !nodePath) return '';
    try {
      var fs = appBridge.nodeRequire('fs');
      var dir = nodePath.join(getSwiftEditDataDir(), 'look_thumbs');
      fs.mkdirSync(dir, { recursive: true });
      var stamp = Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      var rawPng = nodePath.join(dir, (prefix || 'look') + '_' + stamp + '.png');
      var exp = await appBridge.evalPremiere(
        'dowstreamExportCurrentFramePNG(' + JSON.stringify(JSON.stringify({ outputPath: rawPng, importToBin: false })) + ')'
      );
      if (!exp || !exp.ok) return '';

      var actualRaw = '';
      if (fs.existsSync(rawPng)) actualRaw = rawPng;
      else if (fs.existsSync(rawPng + '.png')) actualRaw = rawPng + '.png';
      if (!actualRaw) return '';

      if (mediaEngine && childProcess) {
        var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
        if (bins && bins.ffmpeg) {
          var jpgOut = nodePath.join(dir, (prefix || 'look') + '_' + stamp + '.jpg');
          var okJpg = await new Promise(function (resolve) {
            childProcess.execFile(
              bins.ffmpeg,
              ['-y', '-v', 'error', '-i', actualRaw, '-vf', 'scale=320:-2', '-q:v', '4', jpgOut],
              { timeout: 6000 },
              function (err) { resolve(!err && fs.existsSync(jpgOut)); }
            );
          });
          if (okJpg) {
            try { fs.unlinkSync(actualRaw); } catch (_) {}
            return jpgOut;
          }
        }
      }
      return actualRaw;
    } catch (_) {
      return '';
    }
  }

  function renderLookGallery() {
    var grid = $('lookGalleryGrid');
    if (!grid) return;
    grid.innerHTML = '';

    var q = ($('lookSearchInput') ? $('lookSearchInput').value : '').trim().toLowerCase();
    var filtered = (tkState.lookGallery || []).filter(function (lk) {
      if (!q) return true;
      var hay = (String(lk.displayName || '') + ' ' + String(lk.binName || '')).toLowerCase();
      return hay.indexOf(q) >= 0;
    });

    if (!filtered.length) {
      var empty = document.createElement('div');
      empty.className = 'hint-text';
      empty.style.gridColumn = '1 / -1';
      empty.style.padding = '8px 4px';
      empty.textContent = q
        ? 'Không tìm thấy bối cảnh nào khớp "' + q + '".'
        : 'Chưa có bối cảnh nào. Chọn 1 clip trên Timeline rồi bấm "+ Lưu Bối Cảnh" (hoặc bấm "🔄 Quét Bin")!';
      grid.appendChild(empty);
      return;
    }

    var fs = (appBridge && appBridge.hasNode) ? appBridge.nodeRequire('fs') : null;
    filtered.forEach(function (lk) {
      var card = document.createElement('div');
      card.className = 'look-card';

      var thumbWrap = document.createElement('div');
      thumbWrap.className = 'look-thumb-wrap';
      thumbWrap.title = 'Click để Áp bối cảnh "' + (lk.displayName || lk.binName || '') + '" lên các clip đang chọn';

      var strip = document.createElement('div');
      strip.className = 'look-label-strip';
      strip.style.background = getLabelColorHex(lk.labelColorIndex);
      thumbWrap.appendChild(strip);

      var hasThumb = Boolean(lk.thumbPath && (!fs || fs.existsSync(lk.thumbPath)));
      if (hasThumb) {
        var img = document.createElement('img');
        img.src = toThumbFileUrl(lk.thumbPath);
        img.alt = lk.displayName || '';
        thumbWrap.appendChild(img);
      } else {
        var ph = document.createElement('div');
        ph.className = 'look-thumb-empty';
        ph.textContent = '🎨 ' + (lk.displayName || lk.binName || 'Look');
        thumbWrap.appendChild(ph);
      }

      if (Number(lk.usageCount) > 0) {
        var badge = document.createElement('span');
        badge.className = 'look-usage-badge';
        badge.textContent = lk.usageCount + ' đoạn';
        thumbWrap.appendChild(badge);
      }

      var ov = document.createElement('div');
      ov.className = 'look-apply-overlay';
      ov.textContent = '⚡ Bấm để Áp';
      thumbWrap.appendChild(ov);

      thumbWrap.addEventListener('click', function () {
        applyLookCard(lk.id);
      });

      var body = document.createElement('div');
      body.className = 'look-card-body';

      var nameEl = document.createElement('div');
      nameEl.className = 'look-card-name';
      nameEl.title = 'Nháy đúp để đổi tên bối cảnh';
      nameEl.textContent = lk.displayName || lk.binName || 'Bối cảnh';
      nameEl.addEventListener('dblclick', function () {
        var next = window.prompt('Đổi tên bối cảnh:', lk.displayName || '');
        if (next && next.trim()) {
          lk.displayName = next.trim();
          persistLookGallery();
          renderLookGallery();
        }
      });

      var acts = document.createElement('div');
      acts.className = 'look-card-actions';

      var applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'mini-btn look-apply-btn';
      applyBtn.textContent = 'Áp';
      applyBtn.title = 'Thả Adjustment Layer bối cảnh này lên các clip đang chọn (100% Curves)';
      applyBtn.addEventListener('click', function () { applyLookCard(lk.id); });

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = '🎨';
      editBtn.title = 'Nhảy tới 1 đoạn đang dùng bối cảnh này để sửa màu ở tab Source';
      editBtn.addEventListener('click', function () { focusLookCard(lk.id, false); });

      var selBtn = document.createElement('button');
      selBtn.type = 'button';
      selBtn.className = 'mini-btn';
      selBtn.textContent = '🎯';
      selBtn.title = 'Bôi chọn tất cả các đoạn đang dùng bối cảnh này trên Timeline';
      selBtn.addEventListener('click', function () { focusLookCard(lk.id, true); });

      var camBtn = document.createElement('button');
      camBtn.type = 'button';
      camBtn.className = 'mini-btn';
      camBtn.textContent = '📷';
      camBtn.title = 'Chụp lại ảnh Thumbnail từ khung hình tại Playhead';
      camBtn.addEventListener('click', function () { resnapLookThumbnail(lk.id); });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn';
      delBtn.textContent = '✕';
      delBtn.title = 'Gỡ thẻ này khỏi Gallery (không xóa clip trên Timeline)';
      delBtn.addEventListener('click', function () {
        tkState.lookGallery = tkState.lookGallery.filter(function (x) { return x.id !== lk.id; });
        persistLookGallery();
        renderLookGallery();
      });

      acts.appendChild(applyBtn);
      acts.appendChild(editBtn);
      acts.appendChild(selBtn);
      acts.appendChild(camBtn);
      acts.appendChild(delBtn);

      body.appendChild(nameEl);
      body.appendChild(acts);
      card.appendChild(thumbWrap);
      card.appendChild(body);
      grid.appendChild(card);
    });
  }

  function renderLutPresets() {
    var box = $('lutPresetsBox');
    if (!box) return;
    box.innerHTML = '';

    if (!tkState.lutPresets || !tkState.lutPresets.length) {
      var empty = document.createElement('div');
      empty.className = 'hint-text';
      empty.textContent = 'Chưa có LUT .cube nào. Bấm "+ Thêm .cube" để lưu bộ màu dùng xuyên suốt mọi Project!';
      box.appendChild(empty);
      return;
    }

    var fs = (appBridge && appBridge.hasNode) ? appBridge.nodeRequire('fs') : null;
    tkState.lutPresets.forEach(function (lut) {
      var row = document.createElement('div');
      row.className = 'slot-item';

      var left = document.createElement('div');
      left.style.display = 'flex';
      left.style.alignItems = 'center';
      left.style.gap = '6px';
      left.style.minWidth = '0';
      left.style.flex = '1';

      if (lut.thumbPath && (!fs || fs.existsSync(lut.thumbPath))) {
        var img = document.createElement('img');
        img.className = 'lut-thumb-mini';
        img.src = toThumbFileUrl(lut.thumbPath);
        img.alt = lut.name || '';
        left.appendChild(img);
      }

      var label = document.createElement('span');
      label.className = 'slot-name';
      label.title = lut.filePath || '';
      label.textContent = lut.name || 'LUT';
      left.appendChild(label);

      var acts = document.createElement('div');
      acts.className = 'recent-actions';

      var applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'mini-btn';
      applyBtn.textContent = 'Áp LUT';
      applyBtn.addEventListener('click', function () { applyLutPreset(lut.id); });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn';
      delBtn.textContent = '✕';
      delBtn.title = 'Xóa LUT này khỏi thư viện';
      delBtn.addEventListener('click', function () {
        tkState.lutPresets = tkState.lutPresets.filter(function (x) { return x.id !== lut.id; });
        persistLutPresets();
        renderLutPresets();
      });

      acts.appendChild(applyBtn);
      acts.appendChild(delBtn);
      row.appendChild(left);
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function createNewLookCard() {
    var rawName = ($('lookNameInput') ? $('lookNameInput').value : '').trim();
    var slotNum = (tkState.lookGallery ? tkState.lookGallery.length : 0) + 1;
    var displayName = rawName || ('Bối cảnh ' + (slotNum < 10 ? ('0' + slotNum) : slotNum));
    var pal = LOOK_LABEL_PALETTE[(slotNum - 1) % LOOK_LABEL_PALETTE.length];
    var includeSame = Boolean($('lookIncludeSameSourceCheck') && $('lookIncludeSameSourceCheck').checked);
    var mergeAdj = $('lookMergeAdjacentCheck') ? $('lookMergeAdjacentCheck').checked : true;
    var tplPath = ($('lookAlTemplateInput') ? $('lookAlTemplateInput').value : tkState.lookAlTemplatePath || '').trim();
    var usedNodeIds = (tkState.lookGallery || []).map(function (x) { return x.nodeId; }).filter(Boolean);

    if (!appBridge.isCEP) {
      tkState.lookGallery.unshift({
        id: 'look_' + Date.now(),
        nodeId: 'mock_node_' + slotNum,
        binName: 'Look_' + displayName,
        displayName: displayName,
        labelColorIndex: pal.idx,
        thumbPath: '',
        usageCount: 1
      });
      if ($('lookNameInput')) $('lookNameInput').value = '';
      persistLookGallery();
      renderLookGallery();
      appBridge.showToast('[Giả lập] Đã tạo bối cảnh "' + displayName + '"!', 'success');
      return;
    }

    var res = await appBridge.evalPremiere(
      'dowstreamCreateLookFromSelection(' + JSON.stringify(JSON.stringify({
        name: displayName,
        slotNumber: slotNum,
        labelColorIndex: pal.idx,
        templatePrprojPath: tplPath,
        usedNodeIds: usedNodeIds,
        includeSameSource: includeSame,
        mergeAdjacent: mergeAdj
      })) + ')'
    );
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không tạo được bối cảnh mới.', 'error');
      return;
    }

    var thumb = await capturePlayheadThumbnail('look');
    tkState.lookGallery.unshift({
      id: 'look_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      nodeId: res.nodeId || '',
      binName: res.name || ('Look_' + displayName),
      displayName: displayName,
      labelColorIndex: res.labelColorIndex,
      thumbPath: thumb,
      usageCount: Number(res.placedCount) || 0
    });
    if ($('lookNameInput')) $('lookNameInput').value = '';
    persistLookGallery();
    renderLookGallery();
    appBridge.showToast(
      '🎨 Đã tạo "' + displayName + '" (phủ ' + (res.placedCount || 0) + ' đoạn) — hãy chỉnh màu ở tab Source trong Effect Controls!',
      'success'
    );
  }

  async function applyLookCard(lookId) {
    var lk = (tkState.lookGallery || []).find(function (x) { return x.id === lookId; });
    if (!lk) return;
    var includeSame = Boolean($('lookIncludeSameSourceCheck') && $('lookIncludeSameSourceCheck').checked);
    var mergeAdj = $('lookMergeAdjacentCheck') ? $('lookMergeAdjacentCheck').checked : true;
    var knownIds = (tkState.lookGallery || []).map(function (x) { return x.nodeId; }).filter(Boolean);

    if (!appBridge.isCEP) {
      lk.usageCount = (Number(lk.usageCount) || 0) + 1;
      persistLookGallery();
      renderLookGallery();
      appBridge.showToast('[Giả lập] Đã áp bối cảnh "' + lk.displayName + '"!', 'success');
      return;
    }

    var res = await appBridge.evalPremiere(
      'dowstreamApplyLookToSelection(' + JSON.stringify(JSON.stringify({
        nodeId: lk.nodeId || '',
        lookName: lk.binName || '',
        includeSameSource: includeSame,
        mergeAdjacent: mergeAdj,
        knownLookNodeIds: knownIds
      })) + ')'
    );
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không áp được bối cảnh màu.', 'error');
      return;
    }

    if (res.nodeId) lk.nodeId = res.nodeId;
    var msg = '✅ Đã áp "' + lk.displayName + '" lên ' + res.appliedCount + ' đoạn (' + (res.tracks || []).join(', ') + ')!';
    if (res.blockedCount > 0) msg += ' (' + res.blockedCount + ' đoạn bị chặn bởi Overlay phía trên)';
    appBridge.showToast(msg, 'success');
    await scanLooksFromProjectBin(true);
  }

  async function focusLookCard(lookId, selectAll) {
    var lk = (tkState.lookGallery || []).find(function (x) { return x.id === lookId; });
    if (!lk) return;
    if (!appBridge.isCEP) {
      appBridge.showToast('[Giả lập] Đã nhảy tới "' + lk.displayName + '"!', 'info');
      return;
    }
    var res = await appBridge.evalPremiere(
      'dowstreamFocusLookOnTimeline(' + JSON.stringify(JSON.stringify({ nodeId: lk.nodeId || '', selectAll: Boolean(selectAll) })) + ')'
    );
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Chưa tìm thấy đoạn nào dùng bối cảnh này.', 'error');
      return;
    }
    if (selectAll) {
      appBridge.showToast('🎯 Đã bôi chọn ' + res.count + ' đoạn đang dùng "' + lk.displayName + '"!', 'success');
    } else {
      appBridge.showToast('🎨 Đã chọn "' + lk.displayName + '" @ ' + res.jumpedSec + 's — chỉnh Curves ở tab Source để cập nhật cả nhóm!', 'success');
    }
  }

  async function resnapLookThumbnail(lookId) {
    var lk = (tkState.lookGallery || []).find(function (x) { return x.id === lookId; });
    if (!lk || !appBridge.isCEP) return;
    var thumb = await capturePlayheadThumbnail('look');
    if (thumb) {
      lk.thumbPath = thumb;
      persistLookGallery();
      renderLookGallery();
      appBridge.showToast('📷 Đã cập nhật ảnh Thumbnail cho "' + lk.displayName + '"!', 'success');
    } else {
      appBridge.showToast('Không chụp được khung hình tại Playhead.', 'error');
    }
  }

  async function scanLooksFromProjectBin(silent) {
    if (!appBridge.isCEP) {
      if (!silent) appBridge.showToast('[Giả lập] Đã đồng bộ Bin SwiftEdit Looks.', 'info');
      return;
    }
    var res = await appBridge.evalPremiere('dowstreamScanLooksBin()');
    if (!res || !res.ok) {
      if (!silent) appBridge.showToast((res && res.error) || 'Không quét được Bin SwiftEdit Looks.', 'error');
      return;
    }
    var items = res.items || [];
    var byNodeId = {};
    (tkState.lookGallery || []).forEach(function (x) {
      if (x.nodeId) byNodeId[x.nodeId] = x;
    });

    var updated = [];
    var seen = {};
    items.forEach(function (it) {
      seen[it.nodeId] = true;
      var ex = byNodeId[it.nodeId];
      if (ex) {
        ex.binName = it.name;
        ex.usageCount = Number(it.usageCount) || 0;
        if (isFinite(Number(it.colorLabel))) ex.labelColorIndex = Number(it.colorLabel);
        updated.push(ex);
      } else if (/^Look_/i.test(it.name || '') || Number(it.usageCount) > 0) {
        updated.push({
          id: 'look_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
          nodeId: it.nodeId,
          binName: it.name,
          displayName: String(it.name || '').replace(/^Look_/i, '') || it.name,
          labelColorIndex: Number(it.colorLabel) || 4,
          thumbPath: '',
          usageCount: Number(it.usageCount) || 0
        });
      }
    });

    // Keep any existing look cards from other projects only if silent wasn't removing them;
    // wait: showing looks in current project first keeps Gallery accurate for the active project!
    if (updated.length > 0 || items.length > 0) {
      (tkState.lookGallery || []).forEach(function (oldLk) {
        if (oldLk.nodeId && !seen[oldLk.nodeId] && Number(oldLk.usageCount) === 0) {
          // Drop stale unlinked cards from another project
        }
      });
      tkState.lookGallery = updated;
      persistLookGallery();
      renderLookGallery();
    }
    if (!silent) {
      var freeCount = items.filter(function (it) { return !(/^Look_/i.test(it.name || '')) && Number(it.usageCount) === 0; }).length;
      appBridge.showToast('🔄 Đã đồng bộ ' + updated.length + ' bối cảnh (còn ' + freeCount + ' AL trống trong Bin SwiftEdit Looks).', 'success');
    }
  }

  async function jumpToUncoloredClip() {
    if (!appBridge.isCEP) {
      appBridge.showToast('[Giả lập] Đã nhảy tới clip chưa có màu!', 'info');
      return;
    }
    var res = await appBridge.evalPremiere('dowstreamJumpToNextUncoloredClip("{}")');
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không quét được clip chưa màu.', 'error');
      return;
    }
    if (!res.found) {
      appBridge.showToast('✅ Tuyệt vời! 100% clip Video trên Timeline đã được phủ màu!', 'success');
      return;
    }
    appBridge.showToast(
      '⏭️ Clip chưa màu: [' + res.track + '] ' + res.clipName + ' @ ' + res.startSec + 's (còn ' + res.remaining + ' clip)',
      'info'
    );
  }

  async function addLutPreset() {
    var pickedPath = '';
    if (appBridge.hasNode && appBridge.pickFileOrFolder) {
      pickedPath = await new Promise(function (resolve) {
        appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file LUT màu (.cube)' }, function (p) { resolve(p || ''); });
      });
    } else {
      var r = await appBridge.apiCall('/api/browse-file', {});
      pickedPath = (r && r.filePath) || '';
    }
    if (!pickedPath) return;
    if (!/\.cube$/i.test(pickedPath)) {
      appBridge.showToast('Hãy chọn đúng file LUT định dạng .cube!', 'error');
      return;
    }
    var baseName = pickedPath.split(/[\\\/]/).pop().replace(/\.cube$/i, '');
    var thumb = await capturePlayheadThumbnail('lut');
    tkState.lutPresets.unshift({
      id: 'lut_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      name: baseName,
      filePath: pickedPath,
      thumbPath: thumb
    });
    persistLutPresets();
    renderLutPresets();
    appBridge.showToast('🎞️ Đã thêm LUT "' + baseName + '" vào thư viện!', 'success');
  }

  async function applyLutPreset(lutId) {
    var lut = (tkState.lutPresets || []).find(function (x) { return x.id === lutId; });
    if (!lut) return;
    var intensityStr = $('lutIntensityInput') ? $('lutIntensityInput').value : '100';
    var intensity = isFinite(Number(intensityStr)) ? Number(intensityStr) : 100;
    var slot = $('lutSlotSelect') ? $('lutSlotSelect').value : 'creative';

    var res = await callExtendScript(
      'dowstreamApplyLutToSelection',
      { lutPath: lut.filePath, intensity: intensity, slot: slot },
      'Áp LUT ' + lut.name + ' (' + intensity + '%)'
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('🎞️ Đã gắn LUT "' + lut.name + '" (' + intensity + '%) cho ' + res.applied + ' clip!', 'success');
    }
  }

  async function runSourceColorSync(fromPh) {
    if (!appBridge.isCEP) {
      return callExtendScript('dowstreamSyncColorBySource', { fromPlayheadOnly: fromPh }, 'Đồng bộ màu cùng Source');
    }
    var prep = await appBridge.evalPremiere('dowstreamPrepareSourceSync(' + JSON.stringify(JSON.stringify({ fromPlayheadOnly: Boolean(fromPh) })) + ')');
    if (!prep || !prep.ok) {
      appBridge.showToast((prep && prep.error) || 'Không đồng bộ được màu.', 'error');
      return prep || { ok: false };
    }

    var bridgeErr = '';
    if (clipboardBridge) {
      await sleepMs(100);
      var cpRes = await clipboardBridge.focusAndCopy();
      if (cpRes && cpRes.ok) {
        var selRes = await appBridge.evalPremiere('dowstreamSelectSyncTargets(' + JSON.stringify(JSON.stringify({ clearExistingLumetri: true })) + ')');
        if (selRes && selRes.ok) {
          await sleepMs(120);
          var paRes = await clipboardBridge.focusAndPasteAttributes();
          await sleepMs(120);
          var finRes = await appBridge.evalPremiere('dowstreamFinishColorPaste()');
          if (paRes && paRes.ok && finRes && finRes.ok && finRes.verifiedCount > 0) {
            var modeLabel = prep.mode === 'adjustment_layer' ? 'Adjustment Layer cùng nguồn' : 'mảnh cắt';
            appBridge.showToast(
              'Đã đồng bộ 100% màu (Curves, Wheels, LUT) của "' + prep.sourceName + '" cho ' + finRes.verifiedCount + ' ' + modeLabel + '!',
              'success'
            );
            return finRes;
          }
          bridgeErr = (paRes && paRes.error) || 'Paste Attributes chưa dán được (hãy kiểm tra quyền Accessibility hoặc bấm "🎯 Chỉ Chọn Cùng Source" rồi Cmd+Option+V).';
        }
      } else {
        await appBridge.evalPremiere('dowstreamFinishColorPaste()');
        bridgeErr = (cpRes && cpRes.error) || 'Copy từ Timeline thất bại.';
      }
    }

    if (bridgeErr) {
      appBridge.showToast(bridgeErr, 'error');
      return { ok: false, error: bridgeErr };
    }
    var fallbackRes = await callExtendScript('dowstreamSyncColorBySource', { fromPlayheadOnly: fromPh }, 'Đồng bộ màu cùng Source');
    if (fallbackRes.ok && !fallbackRes.simulated) {
      appBridge.showToast('Đã đồng bộ Lumetri của "' + fallbackRes.sourceName + '" cho ' + fallbackRes.synced + ' mảnh cắt!', 'success');
    }
    return fallbackRes;
  }

  async function runExportCurrentFrame() {
    if (!appBridge.isCEP) {
      appBridge.showToast('[Giả lập] Đã chụp khung hình PNG tại Playhead!', 'success');
      return;
    }
    try {
      var os = appBridge.nodeRequire('os');
      var fs = appBridge.nodeRequire('fs');
      var outDir = nodePath.join(os.homedir(), 'Desktop', 'SwiftEdit_Frames');
      fs.mkdirSync(outDir, { recursive: true });
      var stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      var outPath = nodePath.join(outDir, 'Frame_' + stamp + '.png');
      var res = await callExtendScript('dowstreamExportCurrentFramePNG', { outputPath: outPath, importToBin: true }, 'Chụp Frame PNG');
      if (res.ok) {
        appBridge.showToast('📸 Đã xuất PNG vào Desktop/SwiftEdit_Frames & nạp vào Bin!', 'success');
      }
    } catch (e) {
      appBridge.showToast('Lỗi xuất Frame PNG: ' + e.message, 'error');
    }
  }

  /* 3. Beat Detection & Auto-Ducking */
  async function handleAnalyzeBeats() {
    var division = Number($('beatDivisionSelect').value) || 2;
    var sensitivity = Number($('beatSensInput').value) || 0.55;
    var btn = $('analyzeBeatBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang dò nhịp...';

    try {
      var audioInfo;
      if (appBridge.isCEP) {
        var fallbackMusicTrack = Number($('duckMusicTrackInput').value) || 2;
        audioInfo = await appBridge.evalPremiere('dowstreamGetSelectedAudioInfo(' + fallbackMusicTrack + ')');
        if (!audioInfo || !audioInfo.ok) {
          throw new Error((audioInfo && audioInfo.error) || 'Hãy chọn clip nhạc trên Timeline.');
        }
      } else {
        var picked = await appBridge.apiCall('/api/browse-file', {});
        if (!picked || !picked.filePath) {
          btn.disabled = false;
          btn.textContent = '🎧 Dò Beat Nhạc Đang Chọn';
          return;
        }
        audioInfo = {
          ok: true,
          name: picked.filePath.split('/').pop(),
          filePath: picked.filePath,
          clipStartSec: 0,
          clipEndSec: 99999,
          inPointSec: 0,
          outPointSec: 0
        };
      }

      var beatRes;
      if (audioAnalysis && mediaEngine) {
        var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
        beatRes = await audioAnalysis.detectBeatsFromMedia({
          filePath: audioInfo.filePath,
          ffmpegPath: bins.ffmpeg,
          inSec: audioInfo.inPointSec || 0,
          outSec: audioInfo.outPointSec || 0,
          division: division,
          sensitivity: sensitivity
        });
      } else {
        beatRes = await appBridge.apiCall('/api/audio/detect-beats', {
          filePath: audioInfo.filePath,
          inSec: audioInfo.inPointSec || 0,
          outSec: audioInfo.outPointSec || 0,
          division: division,
          sensitivity: sensitivity
        });
      }

      tkState.lastBeatPlan = {
        beats: beatRes.beats || [],
        bpm: beatRes.bpm || 0,
        clipStartSec: audioInfo.clipStartSec || 0,
        clipEndSec: audioInfo.clipEndSec || 99999,
        name: audioInfo.name
      };

      $('beatSummaryText').textContent =
        '~' + (beatRes.bpm || '?') + ' BPM • ' + tkState.lastBeatPlan.beats.length + ' markers (' + audioInfo.name + ')';
      $('beatPreviewBar').classList.remove('hidden');
    } catch (err) {
      appBridge.showToast(err.message || 'Phân tích Beat thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🎧 Dò Beat Nhạc Đang Chọn';
    }
  }

  async function handleInsertBeatMarkers() {
    if (!tkState.lastBeatPlan || !tkState.lastBeatPlan.beats.length) {
      appBridge.showToast('Chưa có dữ liệu Beat để chèn.', 'error');
      return;
    }
    var res = await callExtendScript(
      'dowstreamAddBeatMarkers',
      {
        beats: tkState.lastBeatPlan.beats,
        clipStartSec: tkState.lastBeatPlan.clipStartSec,
        clipEndSec: tkState.lastBeatPlan.clipEndSec,
        colorIndex: 0,
        replaceExisting: true
      },
      'Chèn ' + tkState.lastBeatPlan.beats.length + ' Beat Markers (' + tkState.lastBeatPlan.bpm + ' BPM)'
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('Đã chèn ' + res.added + ' Beat Markers lên Sequence!', 'success');
    }
  }

  async function runScanFrameIssues() {
    var box = $('auditResultsList');
    if (!appBridge.isCEP) {
      box.classList.remove('hidden');
      box.innerHTML = '<div class="audit-row"><span>[V1] Clip_720p.MP4 (00:05)</span><span>Hụt khung 100% → cần 150%</span></div>';
      appBridge.showToast('[Giả lập] Tìm thấy 1 clip bị hụt khung.', 'info');
      return;
    }
    var res = await appBridge.evalPremiere('dowstreamScanFrameIssues()');
    if (!res || !res.ok) {
      appBridge.showToast((res && res.error) || 'Không quét được khung hình.', 'error');
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    if (!res.issues || !res.issues.length) {
      var okHint = document.createElement('div');
      okHint.className = 'hint-text';
      okHint.textContent = '✅ Toàn bộ clip đều khớp khung (' + Number(res.seqW) + 'x' + Number(res.seqH) + ')!';
      box.appendChild(okHint);
      appBridge.showToast('Không có clip nào bị hụt khung hoặc 4K chưa Fit!', 'success');
      return;
    }
    appBridge.showToast('Phát hiện ' + res.issues.length + ' clip lệch khung. Bấm "Tự Sửa Khung" để cân lại!', 'info');
    res.issues.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'audit-row';
      var msg = it.issue === 'oversized_4k' ? ('4K ' + it.curScale + '% → Fill ' + it.recommendedScale + '%') : ('Hụt ' + it.curScale + '% → Fill ' + it.recommendedScale + '%');
      var leftSpan = document.createElement('span');
      leftSpan.textContent = '[' + it.track + '] ' + (it.name || '') + ' (' + it.startSec + 's)';
      var rightSpan = document.createElement('span');
      rightSpan.textContent = msg;
      row.appendChild(leftSpan);
      row.appendChild(rightSpan);
      row.addEventListener('click', function () {
        appBridge.evalPremiere('dowstreamJumpToTime(' + Number(it.startSec) + ')');
      });
      box.appendChild(row);
    });
  }

  async function runFixFrameIssues() {
    var res = await callExtendScript('dowstreamFixFrameIssues', {}, 'Tự sửa các clip hụt khung / 4K chưa Fit');
    if (res.ok && !res.simulated) {
      appBridge.showToast('✨ Đã tự cân lại Scale cho ' + res.fixed + ' clip bị lệch khung!', 'success');
      runScanFrameIssues();
    }
  }

  async function runRestoreClipAudio() {
    var trackNum = Number($('restoreAudioTrackInput').value) || 1;
    var res = await callExtendScript(
      'dowstreamRestoreClipAudio',
      { audioTrack: trackNum },
      'Nhập lại Audio gốc vào Track A' + trackNum
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('🔊 Đã nhập lại Audio đúng khớp thời gian cho ' + res.restored + ' clip vào A' + trackNum + '!', 'success');
    }
  }

  async function runRestoreClipVideo() {
    var trackNum = Number($('restoreVideoTrackInput').value) || 1;
    var res = await callExtendScript(
      'dowstreamRestoreClipVideo',
      { videoTrack: trackNum },
      'Nhập lại Video gốc vào Track V' + trackNum
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('🎬 Đã nhập lại Video đúng khớp thời gian cho ' + res.restored + ' clip vào V' + trackNum + '!', 'success');
    }
  }

  async function runStepClip(direction) {
    var res = await callExtendScript(
      'dowstreamStepTimelineClip',
      { direction: direction },
      direction === 'prev' ? 'Nhảy về clip trước' : 'Nhảy tới clip kế tiếp'
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('⏭️ [' + res.track + '] ' + res.name + ' (' + res.index + '/' + res.total + ')', 'info');
    }
  }

  async function runStabilizeAndNext() {
    var sm = Number($('warpSmoothInput').value) || 50;
    var forceNest = Boolean($('warpForceNestCheck') && $('warpForceNestCheck').checked);
    var res = await callExtendScript('dowstreamSmartStabilize', { smoothness: sm, forceNest: forceNest }, 'Chống rung & nhảy tiếp');
    if (res.ok && !res.simulated) {
      var stepRes = await appBridge.evalPremiere('dowstreamStepTimelineClip(' + JSON.stringify(JSON.stringify({ direction: 'next' })) + ')');
      if (stepRes && stepRes.ok) {
        appBridge.showToast('🛡️ Đã chống rung xong → nhảy tới [' + stepRes.track + '] ' + stepRes.name + ' (' + stepRes.index + '/' + stepRes.total + ')', 'success');
      } else {
        appBridge.showToast('🛡️ Đã chống rung clip hiện tại!', 'success');
      }
    }
  }

  function renderLowerThirdPng(preset, mainText, subText) {
    var canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 1920, 1080);

    var title = (mainText || '').trim() || 'TIÊU ĐỀ CHÍNH';
    var sub = (subText || '').trim();

    if (preset === 'center_cinematic') {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect(0, 440, 1920, 200);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 72px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
      ctx.fillText(title.toUpperCase(), 960, sub ? 525 : 560);
      if (sub) {
        ctx.fillStyle = '#facc15';
        ctx.font = '500 34px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
        ctx.fillText(sub, 960, 595);
      }
    } else if (preset === 'lower_glass') {
      var bx = 110;
      var by = 820;
      var bw = Math.max(460, Math.min(1150, Math.max(title.length * 32, sub.length * 22) + 120));
      var bh = sub ? 148 : 104;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.7)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 16) : ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#3b82f6';
      ctx.fillRect(bx + 22, by + 22, 8, bh - 44);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 46px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
      ctx.fillText(title, bx + 52, by + 68);
      if (sub) {
        ctx.fillStyle = '#93c5fd';
        ctx.font = '500 28px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
        ctx.fillText(sub, bx + 52, by + 118);
      }
    } else {
      var gx = 110;
      var gy = 830;
      var gw = Math.max(440, Math.min(1150, Math.max(title.length * 32, sub.length * 22) + 110));
      var gh = sub ? 140 : 96;
      ctx.fillStyle = 'rgba(17, 17, 20, 0.88)';
      ctx.fillRect(gx, gy, gw, gh);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(gx, gy, 12, gh);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 46px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
      ctx.fillText(title, gx + 36, gy + 64);
      if (sub) {
        ctx.fillStyle = '#e5e7eb';
        ctx.font = '500 27px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
        ctx.fillText(sub, gx + 36, gy + 112);
      }
    }

    var dataUrl = canvas.toDataURL('image/png');
    return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
  }

  async function runInsertTitleOrMogrt() {
    var preset = $('titlePresetSelect').value;
    var mainText = $('titleMainInput').value.trim();
    var subText = $('titleSubInput').value.trim();
    var durSec = Math.max(1, Number($('titleDurInput').value) || 4);
    var mogrtPath = $('mogrtPathInput').value.trim();
    localStorage.setItem(MOGRT_TPL_KEY, mogrtPath);

    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('Chèn Khung chữ "' + (mainText || preset) + '" (' + durSec + 's)');
      appBridge.showToast('[Giả lập] Đã chèn Khung chữ tại Playhead.', 'success');
      return;
    }

    var pngPath = '';
    if (!mogrtPath) {
      var fs = appBridge.nodeRequire('fs');
      var os = appBridge.nodeRequire('os');
      var outDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'Graphics');
      fs.mkdirSync(outDir, { recursive: true });
      pngPath = nodePath.join(outDir, 'LowerThird_' + preset + '_' + Date.now() + '.png');
      fs.writeFileSync(pngPath, renderLowerThirdPng(preset, mainText, subText));
    }

    var res = await callExtendScript(
      'dowstreamInsertLowerThirdOrMogrt',
      {
        mogrtPath: mogrtPath,
        pngPath: pngPath,
        titleText: mainText,
        subText: subText,
        durationSec: durSec
      },
      'Chèn Khung chữ / Lower Third'
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('🏷️ Đã chèn Khung chữ lên Track ' + res.track + ' ngay tại Playhead!', 'success');
    }
  }

  async function handleSilenceJumpCut() {
    var noiseDb = Number($('silNoiseDbInput').value);
    if (!isFinite(noiseDb)) noiseDb = -32;
    var minSil = Math.max(0.15, Number($('silMinDurInput').value) || 0.45);
    var padding = Math.max(0.02, Number($('silPaddingInput').value) || 0.15);
    var useWindFilter = $('silWindFilterCheck').checked;
    var doRipple = $('silRippleCheck').checked;

    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('Cắt khoảng lặng (' + noiseDb + 'dB, lặng ' + minSil + 's, biên ' + padding + 's)');
      appBridge.showToast('[Giả lập] Đã cắt khoảng lặng & dồn khít clip thoại!', 'success');
      return;
    }

    var btn = $('applyJumpCutBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang dò & cắt...';

    try {
      var silScope = $('silScopeSelect') ? $('silScopeSelect').value : 'selected';
      var info = await appBridge.evalPremiere('dowstreamGetSelectedClipForSilence(' + JSON.stringify(JSON.stringify({ scope: silScope })) + ')');
      if (!info || !info.ok || (!info.filePath && !(info.clips && info.clips.length))) {
        throw new Error((info && info.error) || 'Hãy chọn 1 clip thoại trên Timeline.');
      }
      var clipList = (info.clips && info.clips.length) ? info.clips : [info];
      var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
      var totalRemoved = 0;
      var totalKept = 0;

      for (var ci = 0; ci < clipList.length; ci++) {
        var cItem = clipList[ci];
        if (!cItem || !cItem.filePath) continue;
        btn.textContent = '⏳ Đang xử lý ' + (ci + 1) + '/' + clipList.length + '...';
        var detected = await audioAnalysis.detectSpeechSegments({
          filePath: cItem.filePath,
          ffmpegPath: bins.ffmpeg,
          inSec: cItem.inPointSec || 0,
          outSec: cItem.outPointSec || 0,
          noiseDb: noiseDb,
          minSilenceSec: minSil,
          paddingSec: padding,
          highpassHz: useWindFilter ? 90 : 0
        });

        var res = await appBridge.evalPremiere(
          'dowstreamApplyJumpCutSegments(' + JSON.stringify(JSON.stringify({
            keepSegments: detected.segments || [],
            clipStartSec: cItem.clipStartSec,
            clipEndSec: cItem.clipEndSec,
            isAudio: cItem.isAudio,
            trackIndex: cItem.trackIndex,
            rippleDelete: doRipple,
            applyCleanup: useWindFilter
          })) + ')'
        );
        if (res && res.ok) {
          totalRemoved += Number(res.removedSilences) || 0;
          totalKept += Number(res.keptSegments) || 0;
        }
      }
      appBridge.showToast(
        '✂️ Đã cắt bỏ ' + totalRemoved + ' khoảng lặng (' + clipList.length + ' clip), giữ lại ' + totalKept + ' đoạn thoại!',
        'success'
      );
    } catch (err) {
      appBridge.showToast(err.message || 'Cắt khoảng lặng thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '✂️ Cắt Khoảng Lặng Clip Chọn';
    }
  }

  async function handleVoiceCleanup() {
    var res = await callExtendScript('dowstreamApplyVoiceCleanup', {}, 'Lọc gió 90Hz + DeNoise cho clip đang chọn');
    if (res.ok && !res.simulated) {
      appBridge.showToast('🌬️ Đã gắn Highpass 90Hz + DeNoise cho ' + res.cleaned + ' clip Audio!', 'success');
    }
  }

  async function handleNormalizeTrackLevels() {
    var vTrack = Number($('normVoiceTrackInput').value) || 1;
    var vDb = Number($('normVoiceDbInput').value);
    if (!isFinite(vDb)) vDb = -6;
    var mTrack = Number($('normMusicTrackInput').value) || 2;
    var mDb = Number($('normMusicDbInput').value);
    if (!isFinite(mDb)) mDb = -18;
    var mode = $('normModeSelect').value;
    var normScope = $('normScopeSelect') ? $('normScopeSelect').value : 'selected';

    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('Chuẩn hóa âm lượng (' + normScope + ') Voice ' + vDb + 'dB / Nhạc ' + mDb + 'dB');
      appBridge.showToast('[Giả lập] Đã chuẩn hóa âm lượng theo phạm vi "' + normScope + '"!', 'success');
      return;
    }

    var btn = $('applyNormalizeBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang đo & cân bằng...';

    try {
      var perVoiceDb = {};
      if (mode === 'measure') {
        var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
        var vInfo = await appBridge.evalPremiere(
          'dowstreamGetTrackClipsMedia(' + JSON.stringify(JSON.stringify({ trackNumber: vTrack, scope: normScope })) + ')'
        );
        if (vInfo && !vInfo.ok) throw new Error(vInfo.error || 'Không đọc được danh sách clip Audio.');
        if (vInfo && vInfo.ok && vInfo.clips) {
          if (normScope === 'selected' && !vInfo.clips.length) {
            throw new Error('Hãy chọn ít nhất 1 clip Audio trên Timeline trước (hoặc đổi phạm vi sang In/Out / Toàn bộ Track).');
          }
          for (var i = 0; i < vInfo.clips.length; i++) {
            var vc = vInfo.clips[i];
            if (!vc.filePath) continue;
            var stats = await audioAnalysis.measureAudioMeanDb({
              filePath: vc.filePath,
              ffmpegPath: bins.ffmpeg,
              inSec: vc.inPointSec || 0,
              outSec: vc.outPointSec || 0
            });
            var delta = vDb - (stats.meanDb || -18);
            var key = vc.key || String(vc.clipIndex);
            perVoiceDb[key] = Math.max(-18, Math.min(12, Number(delta.toFixed(1))));
          }
        }
      }

      if (normScope === 'selected') {
        var rSel = await appBridge.evalPremiere(
          'dowstreamApplyTrackLevels(' + JSON.stringify(JSON.stringify({
            scope: 'selected',
            trackNumber: vTrack,
            targetDb: vDb,
            perClipDb: perVoiceDb
          })) + ')'
        );
        if (!rSel || !rSel.ok) throw new Error((rSel && rSel.error) || 'Chuẩn hóa thất bại.');
        if (!rSel.updated) throw new Error('Hãy chọn ít nhất 1 clip Audio trên Timeline để chuẩn hóa.');
        appBridge.showToast('🎚️ Đã cân bằng âm lượng cho ' + rSel.updated + ' clip Audio đang chọn!', 'success');
      } else {
        var r1 = await appBridge.evalPremiere(
          'dowstreamApplyTrackLevels(' + JSON.stringify(JSON.stringify({
            scope: normScope,
            trackNumber: vTrack,
            targetDb: vDb,
            perClipDb: perVoiceDb
          })) + ')'
        );
        if (r1 && !r1.ok) throw new Error(r1.error || 'Chuẩn hóa Voice thất bại.');
        var r2 = await appBridge.evalPremiere(
          'dowstreamApplyTrackLevels(' + JSON.stringify(JSON.stringify({
            scope: normScope,
            trackNumber: mTrack,
            targetDb: mDb
          })) + ')'
        );
        var total = ((r1 && r1.updated) || 0) + ((r2 && r2.updated) || 0);
        var scopeLbl = normScope === 'inout' ? ' (vùng In/Out)' : ' (toàn Track)';
        appBridge.showToast('🎚️ Đã cân bằng âm lượng cho ' + total + ' clip trên A' + vTrack + ' & A' + mTrack + scopeLbl + '!', 'success');
      }
    } catch (err) {
      appBridge.showToast(err.message || 'Chuẩn hóa âm lượng thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🎚️ Cân Đều Âm Lượng Voice & Nhạc';
    }
  }

  async function handleUndoAutoDucking() {
    if (!tkState.duckUndoSnapshot) return;
    var res = await appBridge.evalPremiere(
      'dowstreamRestoreDuckSnapshot(' + JSON.stringify(JSON.stringify(tkState.duckUndoSnapshot)) + ')'
    );
    if (res && res.ok) {
      tkState.duckUndoSnapshot = null;
      $('undoAutoDuckBtn').classList.add('hidden');
      appBridge.showToast('↺ Đã hoàn tác keyframe giảm nhạc về trạng thái trước đó!', 'success');
    } else {
      appBridge.showToast((res && res.error) || 'Không thể hoàn tác giảm nhạc.', 'error');
    }
  }

  async function handleAutoDucking() {
    var voiceTrack = Number($('duckVoiceTrackInput').value) || 1;
    var musicTrack = Number($('duckMusicTrackInput').value) || 2;
    var selectedOnly = $('duckSelectedOnlyCheck') ? $('duckSelectedOnlyCheck').checked : true;
    var baseDb = Number($('duckBaseDbInput').value);
    if (!isFinite(baseDb)) baseDb = 0;
    var duckDb = Number($('duckDbInput').value);
    if (!isFinite(duckDb)) duckDb = -12;
    var fadeSec = Math.max(0.08, Number($('duckFadeInput').value) || 1);
    var fadeKeys = Math.max(2, Math.min(6, Math.round(Number($('duckFadeKeysInput').value) || 3)));
    var voiceAlign = $('duckAlignSelect') ? $('duckAlignSelect').value : 'center';
    var mode = $('duckModeSelect').value;

    var btn = $('applyAutoDuckBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang xử lý Ducking...';

    try {
      var customIntervals = [];
      if (mode === 'waveform' && appBridge.isCEP) {
        var vInfo = await appBridge.evalPremiere('dowstreamGetVoiceTrackMedia(' + voiceTrack + ')');
        if (!vInfo || !vInfo.ok || !vInfo.clips || !vInfo.clips.length) {
          throw new Error((vInfo && vInfo.error) || 'Không tìm thấy clip trên Track Voice A' + voiceTrack);
        }
        var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
        for (var i = 0; i < vInfo.clips.length; i++) {
          var vc = vInfo.clips[i];
          if (!vc.filePath) continue;
          var sp = await audioAnalysis.detectSpeechSegments({
            filePath: vc.filePath,
            ffmpegPath: bins.ffmpeg,
            inSec: vc.inPointSec || 0,
            outSec: vc.outPointSec || 0
          });
          (sp.segments || []).forEach(function (seg) {
            customIntervals.push({
              start: vc.clipStartSec + seg.start,
              end: Math.min(vc.clipEndSec, vc.clipStartSec + seg.end)
            });
          });
        }
      }

      var res = await callExtendScript(
        'dowstreamApplyAutoDucking',
        {
          voiceTrack: voiceTrack,
          musicTrack: musicTrack,
          selectedOnly: selectedOnly,
          baseDb: baseDb,
          duckDb: duckDb,
          fadeSec: fadeSec,
          fadeKeys: fadeKeys,
          voiceAlign: voiceAlign,
          customIntervals: customIntervals
        },
        'Auto-Ducking (' + (selectedOnly ? 'Clip chọn' : ('Track A' + musicTrack)) + ': ' + baseDb + 'dB → ' + duckDb + 'dB)'
      );
      if (res.ok && !res.simulated) {
        if (res.snapshot && res.snapshot.length) {
          tkState.duckUndoSnapshot = res.snapshot;
          $('undoAutoDuckBtn').classList.remove('hidden');
        }
        appBridge.showToast(
          'Đã tạo keyframe hạ nhạc (' + baseDb + 'dB ↔ ' + duckDb + 'dB, ' + fadeKeys + ' neo) cho ' + res.duckedClips + ' clip nhạc (' + res.segmentsCount + ' đoạn thoại)!',
          'success'
        );
      }
    } catch (err) {
      appBridge.showToast(err.message || 'Auto-Ducking thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tự Động Hạ Nhạc Khi Có Tiếng Nói';
    }
  }

  /* 4. Hotkeys & Premiere .kys Conflict Checker */
  function keyEventToCombo(e) {
    if (['Meta', 'Control', 'Alt', 'Shift'].indexOf(e.key) !== -1) return '';
    if ([16, 17, 18, 91, 93].indexOf(e.keyCode) !== -1) return '';
    var mods = [];
    if (e.metaKey) mods.push('Cmd');
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');

    var code = String(e.code || '');
    var kc = Number(e.keyCode) || 0;
    var key = '';
    if (/^Key([A-Z])$/.test(code)) key = code.slice(3);
    else if (/^Digit([0-9])$/.test(code)) key = code.slice(5);
    else if (/^Numpad([0-9])$/.test(code)) key = code.slice(6);
    else if (/^F(\d{1,2})$/.test(code)) key = code.toUpperCase();
    else if (code === 'Space' || e.key === ' ' || kc === 32) key = 'Space';
    else if (/^F\d{1,2}$/i.test(String(e.key || ''))) key = String(e.key).toUpperCase();
    else if (kc >= 112 && kc <= 123) key = 'F' + (kc - 111);
    else if (kc >= 48 && kc <= 57) key = String(kc - 48);
    else if (kc >= 65 && kc <= 90) key = String.fromCharCode(kc);
    else if (e.key && e.key.length === 1) key = e.key.toUpperCase();

    if (!key) return '';
    return mods.concat([key]).join('+');
  }

  async function checkComboConflict(combo) {
    var box = $('hotkeyConflictStatus');
    if (!combo) {
      box.classList.add('hidden');
      return;
    }
    var res = audioAnalysis
      ? audioAnalysis.checkPremiereShortcutConflicts(combo)
      : await appBridge.apiCall('/api/hotkeys/check', { combo: combo });

    box.classList.remove('hidden');
    if (res.conflict) {
      box.className = 'conflict-status warn';
      box.textContent = '⚠️ Phím "' + res.combo + '" đang trùng với lệnh "' + res.commandName + '" (' + res.source + '). Vẫn có thể gán đè nếu muốn.';
    } else {
      box.className = 'conflict-status ok';
      box.textContent = '✅ Phím "' + res.combo + '" đang trống trong Premiere Pro — an toàn để gán!';
    }
  }

  async function refreshHotkeysList() {
    if (audioAnalysis) {
      tkState.hotkeys = audioAnalysis.loadHotkeys();
    } else {
      try {
        var r = await fetch('/api/hotkeys');
        var d = await r.json();
        tkState.hotkeys = d.bindings || [];
      } catch (_) {
        tkState.hotkeys = [];
      }
    }
    renderHotkeysList();
  }

  async function persistHotkeys(nextList) {
    if (audioAnalysis) {
      tkState.hotkeys = audioAnalysis.saveHotkeys(nextList);
    } else {
      var res = await appBridge.apiCall('/api/hotkeys/save', { bindings: nextList });
      tkState.hotkeys = res.bindings || [];
    }
    renderHotkeysList();
  }

  function renderHotkeysList() {
    var box = $('hotkeysListBox');
    box.innerHTML = '';
    if (!tkState.hotkeys.length) {
      box.innerHTML = '<div class="hint-text">Chưa gán phím tắt nhanh nào. Thử gán F2 → Chống rung thông minh!</div>';
      return;
    }

    tkState.hotkeys.forEach(function (hk) {
      var row = document.createElement('div');
      row.className = 'slot-item';
      var title = document.createElement('span');
      title.className = 'slot-name';
      var comboStrong = document.createElement('strong');
      comboStrong.textContent = '[' + (hk.combo || '') + ']';
      title.appendChild(comboStrong);
      title.appendChild(document.createTextNode(' → ' + (hk.label || hk.action || '')));

      var actions = document.createElement('div');
      actions.className = 'recent-actions';

      var runBtn = document.createElement('button');
      runBtn.className = 'mini-btn';
      runBtn.type = 'button';
      runBtn.textContent = '▶ Thử';
      runBtn.addEventListener('click', function () {
        executeHotkeyAction(hk.action, hk.label);
      });

      var delBtn = document.createElement('button');
      delBtn.className = 'mini-btn';
      delBtn.type = 'button';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', function () {
        var filtered = tkState.hotkeys.filter(function (x) { return x.id !== hk.id; });
        persistHotkeys(filtered);
      });

      actions.appendChild(runBtn);
      actions.appendChild(delBtn);
      row.appendChild(title);
      row.appendChild(actions);
      box.appendChild(row);
    });
  }

  async function executeHotkeyAction(actionSpec, label) {
    var parts = String(actionSpec || '').split(':');
    var kind = parts[0];
    var target = parts.slice(1).join(':');

    if (kind === 'tool') {
      if (target === 'smartStabilize') return runSmartStabilize();
      if (target === 'forceNestStabilize') return runSmartStabilize(true);
      if (target === 'stabilizeAndNext') return runStabilizeAndNext();
      if (target === 'stepNextClip') return runStepClip('next');
      if (target === 'zoomIn') return runZoom('in', false);
      if (target === 'zoomOut') return runZoom('out', false);
      if (target === 'syncColor') {
        return runSourceColorSync(false);
      }
      if (target === 'createLookFromSelection') return createNewLookCard();
      if (target === 'jumpUncoloredClip') return jumpToUncoloredClip();
      if (target === 'grid2x2') return runGrid(2, 2);
      if (target === 'fillFrame') {
        var rFill = await callExtendScript('dowstreamFillFrameNow', { autoOnly: false }, 'Fill Frame đầy khung');
        if (rFill.ok && !rFill.simulated) appBridge.showToast('🖼️ Đã Fill Frame cho ' + rFill.filled + ' clip!', 'success');
        return;
      }
      if (target === 'verticalBlur') return runVerticalBlur();
      if (target === 'dropBlurRegion') return runDropRegion('blur');
      if (target === 'closeGaps') {
        var rGaps = await callExtendScript('dowstreamCloseAllGaps', {}, 'Dồn khít khoảng trống');
        if (rGaps.ok && !rGaps.simulated) appBridge.showToast('Đã dồn khít ' + rGaps.movedClips + ' clip.', 'success');
        return;
      }
      if (target === 'dropAdj') return callExtendScript('dowstreamDropAdjustmentLayer', {}, 'Thả Adjustment Layer');
      if (target === 'batchCrossDissolve') {
        var rCd = await callExtendScript('dowstreamApplyBatchTransitions', { kind: 'video', videoTransition: 'Cross Dissolve', edge: 'both', frames: 12 }, 'Cross Dissolve 2 đầu');
        if (rCd.ok && !rCd.simulated) appBridge.showToast('✨ Đã thêm ' + rCd.appliedVideo + ' chuyển cảnh Cross Dissolve!', 'success');
        return;
      }
      if (target === 'batchAudioFade') {
        var rAf = await callExtendScript('dowstreamApplyBatchTransitions', { kind: 'audio', audioTransition: 'Constant Power', edge: 'both', frames: 12 }, 'Constant Power Audio');
        if (rAf.ok && !rAf.simulated) appBridge.showToast('🔊 Đã thêm ' + rAf.appliedAudio + ' fade Constant Power!', 'success');
        return;
      }
      if (target === 'copyMotion') {
        var rCm = await callExtendScript('dowstreamCopyMotionParams', {}, 'Copy Motion');
        if (rCm.ok && !rCm.simulated) appBridge.showToast('📋 Đã copy Motion từ "' + rCm.clipName + '"!', 'success');
        return;
      }
      if (target === 'pasteMotion') {
        var rPm = await callExtendScript('dowstreamPasteMotionParams', {}, 'Paste Motion');
        if (rPm.ok && !rPm.simulated) appBridge.showToast('📌 Đã dán Motion cho ' + rPm.applied + ' clip!', 'success');
        return;
      }
      if (target === 'setInOut') {
        var rIo = await callExtendScript('dowstreamSetInOutFromSelection', {}, 'Đặt In/Out khớp clip chọn');
        if (rIo.ok && !rIo.simulated) appBridge.showToast('[ ] Đã đặt In/Out: ' + rIo.inSec + 's → ' + rIo.outSec + 's (' + rIo.durationSec + 's)!', 'success');
        return;
      }
      if (target === 'toggleDisable') {
        var rTd = await callExtendScript('dowstreamToggleClipEnabled', {}, 'Bật/Tắt clip chọn');
        if (rTd.ok && !rTd.simulated) appBridge.showToast((rTd.disabled ? '🔇 Đã tắt ' : '👁️ Đã bật ') + rTd.count + ' clip!', 'success');
        return;
      }
      if (target === 'exportFramePng') return runExportCurrentFrame();
    }

    var res = await callExtendScript(
      'dowstreamApplyNamedEffectOrTransition',
      { category: kind, name: target },
      label || (kind + ': ' + target)
    );
    if (res.ok && !res.simulated) {
      appBridge.showToast('⚡ Đã gắn "' + res.name + '" cho ' + res.applied + ' clip!', 'success');
    }
  }

  async function loadInstalledPremiereEffectsOnce() {
    if (tkState.effectsLoaded || !appBridge.isCEP) return;
    tkState.effectsLoaded = true;
    var res = await appBridge.evalPremiere('dowstreamListAvailableEffects()');
    if (!res || !res.ok) return;

    var select = $('hotkeyActionSelect');
    var appendGroup = function (label, category, names) {
      if (!names || !names.length) return;
      var grp = document.createElement('optgroup');
      grp.label = label;
      names.slice(0, 120).forEach(function (n) {
        if (!n) return;
        var opt = document.createElement('option');
        opt.value = category + ':' + n;
        opt.textContent = n;
        grp.appendChild(opt);
      });
      select.appendChild(grp);
    };

    appendGroup('Tất cả Video Effects trên máy', 'videoEffect', res.videoEffects);
    appendGroup('Tất cả Audio Effects trên máy', 'audioEffect', res.audioEffects);
    rebuildHotkeyPickerList($('hotkeyPickerSearch') ? $('hotkeyPickerSearch').value : '');
  }

  function rebuildHotkeyPickerList(filterText) {
    var select = $('hotkeyActionSelect');
    var list = $('hotkeyPickerList');
    var btnLabel = $('hotkeyPickerBtnLabel');
    if (!select || !list) return;
    if (btnLabel && select.selectedIndex >= 0 && select.options[select.selectedIndex]) {
      btnLabel.textContent = select.options[select.selectedIndex].text;
    }
    var q = String(filterText || '').trim().toLowerCase();
    list.innerHTML = '';

    var groups = select.querySelectorAll('optgroup');
    var totalShown = 0;
    groups.forEach(function (grp) {
      var opts = Array.prototype.slice.call(grp.querySelectorAll('option'));
      var matched = q
        ? opts.filter(function (o) {
            return (o.textContent || '').toLowerCase().indexOf(q) !== -1 || (o.value || '').toLowerCase().indexOf(q) !== -1;
          })
        : opts;
      if (!matched.length) return;
      var header = document.createElement('div');
      header.className = 'hotkey-picker-group';
      header.textContent = grp.label || '';
      list.appendChild(header);

      matched.forEach(function (o) {
        var item = document.createElement('button');
        item.type = 'button';
        item.className = 'hotkey-picker-opt' + (select.value === o.value ? ' active' : '');
        item.textContent = o.textContent;
        item.setAttribute('data-value', o.value);
        item.addEventListener('click', function () {
          select.value = o.value;
          if (btnLabel) btnLabel.textContent = o.textContent;
          var pop = $('hotkeyPickerPopover');
          if (pop) pop.classList.add('hidden');
          rebuildHotkeyPickerList('');
          if ($('hotkeyPickerSearch')) $('hotkeyPickerSearch').value = '';
        });
        list.appendChild(item);
        totalShown++;
      });
    });

    if (totalShown === 0) {
      var empty = document.createElement('div');
      empty.className = 'hint-text';
      empty.style.padding = '8px';
      empty.textContent = 'Không tìm thấy chức năng/hiệu ứng khớp "' + filterText + '".';
      list.appendChild(empty);
    }
  }

  function initHotkeyActionPicker() {
    var btn = $('hotkeyPickerBtn');
    var pop = $('hotkeyPickerPopover');
    var search = $('hotkeyPickerSearch');
    var wrap = $('hotkeyPickerWrap');
    if (!btn || !pop || !wrap) return;

    rebuildHotkeyPickerList('');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var willOpen = pop.classList.contains('hidden');
      pop.classList.toggle('hidden');
      if (willOpen) {
        rebuildHotkeyPickerList(search ? search.value : '');
        if (search) setTimeout(function () { search.focus(); }, 20);
      }
    });
    if (search) {
      search.addEventListener('input', function () {
        rebuildHotkeyPickerList(search.value);
      });
      search.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') pop.classList.add('hidden');
      });
    }
    document.addEventListener('click', function (e) {
      if (!wrap.contains(e.target)) {
        pop.classList.add('hidden');
      }
    });
  }

  function bindToolkitEvents() {
    // Subtabs
    $('toolkitSubtabs').addEventListener('click', function (e) {
      var btn = e.target.closest('.subtab-btn');
      if (!btn) return;
      var sub = btn.getAttribute('data-subtab');
      document.querySelectorAll('#toolkitSubtabs .subtab-btn').forEach(function (b) { b.classList.remove('active'); });
      document.querySelectorAll('.toolkit-pane').forEach(function (p) { p.classList.remove('active'); });
      btn.classList.add('active');
      $('subtab-' + sub).classList.add('active');
      if (sub === 'hotkeys') loadInstalledPremiereEffectsOnce();
      if (sub === 'color') scanLooksFromProjectBin(true);
    });

    // Zoom
    updateZoomModeUI();
    $('zoomModeSelect').addEventListener('change', updateZoomModeUI);
    $('applyZoomInBtn').addEventListener('click', function () { runZoom('in', false); });
    $('applyZoomOutBtn').addEventListener('click', function () { runZoom('out', false); });
    $('resetZoomBtn').addEventListener('click', function () { runZoom('in', true); });

    // Grid
    $('gridPresetPills').addEventListener('click', function (e) {
      var pill = e.target.closest('.pill');
      if (!pill) return;
      $('gridPresetPills').querySelectorAll('.pill').forEach(function (el) { el.classList.remove('active'); });
      pill.classList.add('active');
      var parts = pill.getAttribute('data-grid').split('x');
      $('gridRowsInput').value = parts[0];
      $('gridColsInput').value = parts[1];
    });
    $('applyGridBtn').addEventListener('click', function () { runGrid(); });

    // Blur & Region
    $('applyVerticalBlurBtn').addEventListener('click', runVerticalBlur);
    $('dropBlurRegionBtn').addEventListener('click', function () { runDropRegion('blur'); });
    $('dropColorRegionBtn').addEventListener('click', function () { runDropRegion('lumetri'); });
    $('browseMaskTemplateBtn').addEventListener('click', async function () {
      if (appBridge.hasNode && appBridge.pickFileOrFolder) {
        appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file MaskMau.prproj chứa sẵn Mask 2026' }, function (picked) {
          if (picked) {
            $('maskTemplateInput').value = picked;
            localStorage.setItem(MASK_TPL_KEY, picked);
          }
        });
      } else {
        var r = await appBridge.apiCall('/api/browse-file', {});
        if (r && r.filePath) {
          $('maskTemplateInput').value = r.filePath;
          localStorage.setItem(MASK_TPL_KEY, r.filePath);
        }
      }
    });

    // Stabilize, Audit, Bin Finder, Gaps, Adj
    $('smartStabilizeBtn').addEventListener('click', function () { runSmartStabilize(); });
    if ($('forceNestStabilizeBtn')) {
      $('forceNestStabilizeBtn').addEventListener('click', function () { runSmartStabilize(true); });
    }
    if ($('warpForceNestCheck')) {
      var FORCE_NEST_KEY = 'swiftedit.warpForceNest.v1';
      try { $('warpForceNestCheck').checked = localStorage.getItem(FORCE_NEST_KEY) === '1'; } catch (_) {}
      $('warpForceNestCheck').addEventListener('change', function () {
        try { localStorage.setItem(FORCE_NEST_KEY, $('warpForceNestCheck').checked ? '1' : '0'); } catch (_) {}
      });
    }
    $('auditTimelineBtn').addEventListener('click', runAuditTimeline);
    $('findBinClipBtn').addEventListener('click', runFindBinSelectionOnTimeline);
    $('closeGapsBtn').addEventListener('click', async function () {
      var res = await callExtendScript('dowstreamCloseAllGaps', {}, 'Dồn khít khoảng trống Timeline');
      if (res.ok && !res.simulated) {
        appBridge.showToast('Đã dồn khít ' + res.movedClips + ' clip trên Timeline.', 'success');
      }
    });
    $('dropAdjLayerBtn').addEventListener('click', async function () {
      var res = await callExtendScript('dowstreamDropAdjustmentLayer', {}, 'Thả Adjustment Layer');
      if (res.ok && !res.simulated) {
        appBridge.showToast('Đã thả "' + res.name + '" ngay tại Playhead!', 'success');
      }
    });
    if ($('fillFrameNowBtn')) {
      $('fillFrameNowBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamFillFrameNow', { autoOnly: false }, 'Fill Frame đầy khung');
        if (res.ok && !res.simulated) {
          appBridge.showToast('🖼️ Đã Fill Frame đầy khung cho ' + res.filled + ' clip!', 'success');
        }
      });
    }
    if ($('autoFillFrameCheck')) {
      var autoFillBusy = false;
      var autoFillTimer = null;
      var AUTO_FILL_KEY = 'swiftedit.autoFillFrame.v1';
      try { $('autoFillFrameCheck').checked = localStorage.getItem(AUTO_FILL_KEY) === '1'; } catch (_) {}
      var runAutoFillPass = async function () {
        if (autoFillBusy || !appBridge.isCEP) return;
        autoFillBusy = true;
        try {
          await appBridge.evalPremiere('dowstreamFillFrameNow(' + JSON.stringify(JSON.stringify({ autoOnly: true })) + ')');
        } catch (_) {}
        autoFillBusy = false;
      };
      var syncAutoFillLoop = function () {
        if (autoFillTimer) { clearInterval(autoFillTimer); autoFillTimer = null; }
        if ($('autoFillFrameCheck').checked && appBridge.isCEP) {
          runAutoFillPass();
          autoFillTimer = setInterval(runAutoFillPass, 1000);
        }
      };
      $('autoFillFrameCheck').addEventListener('change', function () {
        try { localStorage.setItem(AUTO_FILL_KEY, $('autoFillFrameCheck').checked ? '1' : '0'); } catch (_) {}
        syncAutoFillLoop();
        if ($('autoFillFrameCheck').checked) {
          appBridge.showToast('🖼️ Đã bật Tự động Fill Frame cho clip mới kéo vào Timeline!', 'success');
        }
      });
      syncAutoFillLoop();
    }

    // Color Sync & Slots
    $('syncColorSourceBtn').addEventListener('click', async function () {
      var fromPh = $('syncFromPlayheadCheck').checked;
      await runSourceColorSync(fromPh);
    });
    if ($('selectSameSourceBtn')) {
      $('selectSameSourceBtn').addEventListener('click', async function () {
        var fromPh = $('syncFromPlayheadCheck').checked;
        var res = await callExtendScript('dowstreamSelectSameSourceOnly', { fromPlayheadOnly: fromPh }, 'Chọn mọi mảnh cùng Source');
        if (res.ok && !res.simulated) {
          appBridge.showToast('🎯 Đã bôi chọn ' + res.selectedCount + ' mảnh cùng nguồn "' + res.sourceName + '"! (Có thể bấm Cmd+Option+V ngay)', 'success');
        }
      });
    }
    if ($('checkColorBridgeBtn')) {
      $('checkColorBridgeBtn').addEventListener('click', async function () {
        if (!clipboardBridge) {
          appBridge.showToast('Không có nativeClipboardBridge trong chế độ Simulator.', 'error');
          return;
        }
        var chk = await clipboardBridge.checkAutomationHealth();
        if (chk && chk.ok) {
          appBridge.showToast('✅ Quyền Accessibility & kết nối menu Premiere OK (' + (chk.stdout || 'Ready') + ')!', 'success');
        } else {
          appBridge.showToast((chk && chk.error) || 'Chưa cấp quyền Accessibility cho Premiere / osascript.', 'error');
        }
      });
    }

    // Pro Editing Utilities
    if ($('applyBatchVideoTransBtn')) {
      $('applyBatchVideoTransBtn').addEventListener('click', async function () {
        var trans = $('batchTransSelect').value || 'Cross Dissolve';
        var edge = $('batchTransEdgeSelect').value || 'both';
        var frames = Number($('batchTransFramesInput').value) || 12;
        var res = await callExtendScript('dowstreamApplyBatchTransitions', { kind: 'video', videoTransition: trans, edge: edge, frames: frames }, 'Thêm chuyển cảnh Video');
        if (res.ok && !res.simulated) {
          appBridge.showToast('✨ Đã thêm ' + res.appliedVideo + ' chuyển cảnh ' + trans + ' (' + frames + 'f)!', 'success');
        }
      });
    }
    if ($('applyBatchAudioTransBtn')) {
      $('applyBatchAudioTransBtn').addEventListener('click', async function () {
        var edge = $('batchTransEdgeSelect').value || 'both';
        var frames = Number($('batchTransFramesInput').value) || 12;
        var res = await callExtendScript('dowstreamApplyBatchTransitions', { kind: 'audio', audioTransition: 'Constant Power', edge: edge, frames: frames }, 'Thêm Constant Power Audio');
        if (res.ok && !res.simulated) {
          appBridge.showToast('🔊 Đã thêm ' + res.appliedAudio + ' fade mượt Audio Constant Power!', 'success');
        }
      });
    }
    if ($('copyMotionBtn')) {
      $('copyMotionBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamCopyMotionParams', {}, 'Copy Motion');
        if (res.ok && !res.simulated) {
          appBridge.showToast('📋 Đã copy Motion' + (res.hasCrop ? ' + Crop' : '') + ' của "' + res.clipName + '"!', 'success');
        }
      });
    }
    if ($('pasteMotionBtn')) {
      $('pasteMotionBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamPasteMotionParams', {}, 'Paste Motion');
        if (res.ok && !res.simulated) {
          appBridge.showToast('📌 Đã dán Motion của "' + res.fromName + '" cho ' + res.applied + ' clip!', 'success');
        }
      });
    }
    if ($('setInOutSelBtn')) {
      $('setInOutSelBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamSetInOutFromSelection', {}, 'Đặt In/Out khớp clip chọn');
        if (res.ok && !res.simulated) {
          appBridge.showToast('[ ] Đã đặt In/Out: ' + res.inSec + 's → ' + res.outSec + 's (dài ' + res.durationSec + 's)!', 'success');
        }
      });
    }
    if ($('toggleDisableClipBtn')) {
      $('toggleDisableClipBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamToggleClipEnabled', {}, 'Bật/Tắt clip chọn');
        if (res.ok && !res.simulated) {
          appBridge.showToast((res.disabled ? '🔇 Đã tắt ' : '👁️ Đã bật ') + res.count + ' clip!', 'success');
        }
      });
    }
    if ($('exportFramePngBtn')) {
      $('exportFramePngBtn').addEventListener('click', runExportCurrentFrame);
    }
    if ($('applyLetterboxBtn')) {
      $('applyLetterboxBtn').addEventListener('click', async function () {
        var ratio = Number($('letterboxRatioSelect').value) || 0;
        var res = await callExtendScript('dowstreamApplyCinemaLetterbox', { ratio: ratio }, 'Áp khung Letterbox');
        if (res.ok && !res.simulated) {
          appBridge.showToast(
            ratio > 0
              ? '🎬 Đã áp khung điện ảnh ' + ratio + ':1 (Crop ' + res.cropPct + '%) cho ' + res.count + ' clip!'
              : '🎬 Đã gỡ viền Letterbox (Crop 0%) cho ' + res.count + ' clip!',
            'success'
          );
        }
      });
    }
    $('autoLabelSourceBtn').addEventListener('click', async function () {
      var res = await callExtendScript('dowstreamAutoLabelBySource', {}, 'Tô màu Label theo Source');
      if (res.ok && !res.simulated) {
        appBridge.showToast('Đã phân màu Label cho ' + res.sourcesLabeled + ' file video gốc!', 'success');
      }
    });
    if ($('resetClipColorBtn')) {
      $('resetClipColorBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamResetSelectedLumetri', {}, 'Reset màu Lumetri trên clip đang chọn');
        if (res.ok && !res.simulated) {
          appBridge.showToast('🧹 Đã xóa / reset Lumetri Color cho ' + res.resetCount + ' clip về gốc!', 'success');
        }
      });
    }
    if ($('createLookBtn')) {
      $('createLookBtn').addEventListener('click', createNewLookCard);
    }
    if ($('scanLooksBinBtn')) {
      $('scanLooksBinBtn').addEventListener('click', function () { scanLooksFromProjectBin(false); });
    }
    if ($('jumpUncoloredClipBtn')) {
      $('jumpUncoloredClipBtn').addEventListener('click', jumpToUncoloredClip);
    }
    if ($('lookSearchInput')) {
      $('lookSearchInput').addEventListener('input', renderLookGallery);
    }
    if ($('browseLookAlTemplateBtn')) {
      $('browseLookAlTemplateBtn').addEventListener('click', async function () {
        var picked = '';
        if (appBridge.hasNode && appBridge.pickFileOrFolder) {
          picked = await new Promise(function (resolve) {
            appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file .prproj chứa 1 Adjustment Layer mẫu' }, function (p) { resolve(p || ''); });
          });
        } else {
          var r = await appBridge.apiCall('/api/browse-file', {});
          picked = (r && r.filePath) || '';
        }
        if (picked) {
          tkState.lookAlTemplatePath = picked;
          if ($('lookAlTemplateInput')) $('lookAlTemplateInput').value = picked;
          try { localStorage.setItem(LOOK_AL_TPL_KEY, picked); } catch (_) {}
          appBridge.showToast('✅ Đã lưu file .prproj mẫu để tự sinh Adjustment Layer mới!', 'success');
        }
      });
    }
    if ($('lookAlTemplateInput')) {
      $('lookAlTemplateInput').addEventListener('change', function () {
        tkState.lookAlTemplatePath = $('lookAlTemplateInput').value.trim();
        try { localStorage.setItem(LOOK_AL_TPL_KEY, tkState.lookAlTemplatePath); } catch (_) {}
      });
    }
    if ($('addLutPresetBtn')) {
      $('addLutPresetBtn').addEventListener('click', addLutPreset);
    }

    // Beat & Auto-Ducking
    $('analyzeBeatBtn').addEventListener('click', handleAnalyzeBeats);
    $('insertBeatMarkersBtn').addEventListener('click', handleInsertBeatMarkers);
    $('razorAtBeatsBtn').addEventListener('click', async function () {
      var res = await callExtendScript('dowstreamRazorAtBeatMarkers', { videoTrack: 0 }, 'Cắt Razor theo Beat');
      if (res.ok && !res.simulated) {
        appBridge.showToast('Đã cắt ' + res.cuts + ' điểm theo Beat trên ' + (res.track || 'V1') + '!', 'success');
      }
    });
    $('clearBeatMarkersBtn').addEventListener('click', async function () {
      var res = await callExtendScript('dowstreamClearBeatMarkers', {}, 'Xóa riêng Marker Beat');
      $('beatPreviewBar').classList.add('hidden');
      if (res.ok && !res.simulated) {
        appBridge.showToast('Đã xóa ' + res.removed + ' Marker Beat (giữ nguyên các marker khác).', 'success');
      }
    });
    $('applyAutoDuckBtn').addEventListener('click', handleAutoDucking);
    $('undoAutoDuckBtn').addEventListener('click', handleUndoAutoDucking);
    $('scanFrameIssuesBtn').addEventListener('click', runScanFrameIssues);
    $('fixFrameIssuesBtn').addEventListener('click', runFixFrameIssues);
    $('restoreClipAudioBtn').addEventListener('click', runRestoreClipAudio);
    $('restoreClipVideoBtn').addEventListener('click', runRestoreClipVideo);
    $('stepPrevClipBtn').addEventListener('click', function () { runStepClip('prev'); });
    $('stepNextClipBtn').addEventListener('click', function () { runStepClip('next'); });
    $('stabilizeAndNextBtn').addEventListener('click', runStabilizeAndNext);
    $('insertTitleBtn').addEventListener('click', runInsertTitleOrMogrt);
    $('browseMogrtBtn').addEventListener('click', async function () {
      if (appBridge.hasNode && appBridge.pickFileOrFolder) {
        appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file .mogrt mẫu' }, function (picked) {
          if (picked) {
            $('mogrtPathInput').value = picked;
            localStorage.setItem(MOGRT_TPL_KEY, picked);
          }
        });
      } else {
        var r = await appBridge.apiCall('/api/browse-file', {});
        if (r && r.filePath) {
          $('mogrtPathInput').value = r.filePath;
          localStorage.setItem(MOGRT_TPL_KEY, r.filePath);
        }
      }
    });
    $('applyJumpCutBtn').addEventListener('click', handleSilenceJumpCut);
    $('applyVoiceCleanBtn').addEventListener('click', handleVoiceCleanup);
    $('applyNormalizeBtn').addEventListener('click', handleNormalizeTrackLevels);

    // Subtitles AI
    loadSubtitleSettings();
    initSystemFonts();
    renderSubtitleLivePreview();
    function stepFontSelection(delta) {
      var sel = $('subFontSelect');
      if (!sel || !sel.options.length) return;
      var next = sel.selectedIndex + delta;
      if (next < 0) next = sel.options.length - 1;
      if (next >= sel.options.length) next = 0;
      sel.selectedIndex = next;
      renderSubtitleLivePreview();
      saveSubtitleSettings();
    }

    if ($('subFontSearchInput')) {
      $('subFontSearchInput').addEventListener('input', function () {
        populateFontSelect($('subFontSearchInput').value);
        renderSubtitleLivePreview();
      });
      $('subFontSearchInput').addEventListener('keydown', function (e) {
        if (e.key === 'ArrowUp') { e.preventDefault(); stepFontSelection(-1); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); stepFontSelection(1); }
      });
    }
    if ($('subFontSelect')) {
      $('subFontSelect').addEventListener('keyup', function (e) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          renderSubtitleLivePreview();
          saveSubtitleSettings();
        }
      });
    }
    if ($('subFontPrevBtn')) {
      $('subFontPrevBtn').addEventListener('click', function () { stepFontSelection(-1); });
    }
    if ($('subFontNextBtn')) {
      $('subFontNextBtn').addEventListener('click', function () { stepFontSelection(1); });
    }

    ['subFontSelect', 'subAlignSelect', 'subFontSizeInput', 'subPosXInput', 'subPosYInput', 'subOpacityInput', 'subTextColorInput', 'subAccentColorInput', 'subStrokeWidthInput', 'subLetterSpacingInput', 'subLineHeightInput', 'subBoldCheck', 'subItalicCheck', 'subUpperCheck', 'subShadowCheck', 'subShadowBlurInput', 'subShadowOffsetInput', 'subShadowOpacityInput', 'subShadowColorInput', 'subBgBoxCheck', 'subBgOpacityInput', 'subBgRadiusInput', 'subBgPadInput', 'subFadeInCheck', 'subFadeOutCheck', 'subFadeFramesInput', 'subPreviewSampleInput', 'subVideoTrackInput', 'subOutputFormatSelect'].forEach(function (id) {
      if ($(id)) {
        var onSubStyleChange = function () {
          if (id === 'subShadowCheck' && $('subShadowSettingsRow')) {
            $('subShadowSettingsRow').classList.toggle('hidden', !$('subShadowCheck').checked);
          }
          if (id === 'subBgBoxCheck' && $('subBgSettingsRow')) {
            $('subBgSettingsRow').classList.toggle('hidden', !$('subBgBoxCheck').checked);
          }
          renderSubtitleLivePreview();
          saveSubtitleSettings();
        };
        $(id).addEventListener('input', onSubStyleChange);
        $(id).addEventListener('change', onSubStyleChange);
      }
    });

    // Drag 2D (X% and Y%) on Live Preview, double-click to recenter X=50%
    var previewCanvas = $('subLivePreviewCanvas');
    if (previewCanvas) {
      var previewDragging = false;
      var updatePosFromPointer = function (clientX, clientY) {
        var rect = previewCanvas.getBoundingClientRect();
        if (!rect.height || !rect.width) return;
        var pctX = Math.max(10, Math.min(90, Math.round(((clientX - rect.left) / rect.width) * 100)));
        var pctY = Math.max(15, Math.min(95, Math.round(((clientY - rect.top) / rect.height) * 100)));
        if ($('subPosXInput')) $('subPosXInput').value = String(pctX);
        if ($('subPosYInput')) $('subPosYInput').value = String(pctY);
        renderSubtitleLivePreview();
        saveSubtitleSettings();
      };
      previewCanvas.addEventListener('mousedown', function (e) {
        previewDragging = true;
        updatePosFromPointer(e.clientX, e.clientY);
      });
      previewCanvas.addEventListener('dblclick', function () {
        if ($('subPosXInput')) $('subPosXInput').value = '50';
        renderSubtitleLivePreview();
        saveSubtitleSettings();
      });
      window.addEventListener('mousemove', function (e) {
        if (previewDragging) updatePosFromPointer(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', function () {
        previewDragging = false;
      });
    }

    // Custom Spectrum Color Picker Popover (reliable inside Premiere CEP)
    var cpState = { targetId: 'subTextColorInput', h: 0, s: 0, v: 1 };
    function hsvToHex(h, s, v) {
      var c = v * s;
      var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
      var m = v - c;
      var r = 0, g = 0, b = 0;
      if (h < 60) { r = c; g = x; }
      else if (h < 120) { r = x; g = c; }
      else if (h < 180) { g = c; b = x; }
      else if (h < 240) { g = x; b = c; }
      else if (h < 300) { r = x; b = c; }
      else { r = c; b = x; }
      var toHex = function (n) { return Math.round((n + m) * 255).toString(16).padStart(2, '0'); };
      return ('#' + toHex(r) + toHex(g) + toHex(b)).toUpperCase();
    }
    function hexToHsv(hex) {
      var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!m) return { h: 0, s: 0, v: 1 };
      var intVal = parseInt(m[1], 16);
      var r = ((intVal >> 16) & 255) / 255;
      var g = ((intVal >> 8) & 255) / 255;
      var b = (intVal & 255) / 255;
      var max = Math.max(r, g, b), min = Math.min(r, g, b);
      var d = max - min;
      var h = 0;
      if (d > 0) {
        if (max === r) h = 60 * (((g - b) / d) % 6);
        else if (max === g) h = 60 * ((b - r) / d + 2);
        else h = 60 * ((r - g) / d + 4);
      }
      if (h < 0) h += 360;
      return { h: h, s: max === 0 ? 0 : d / max, v: max };
    }
    function syncColorButtonUI(targetId, hex) {
      var up = String(hex || '#FFFFFF').toUpperCase();
      if ($(targetId)) $(targetId).value = up;
      var dotId = targetId === 'subTextColorInput'
        ? 'subTextColorDot'
        : (targetId === 'subShadowColorInput' ? 'subShadowColorDot' : 'subAccentColorDot');
      var lblId = targetId === 'subTextColorInput'
        ? 'subTextColorHex'
        : (targetId === 'subShadowColorInput' ? '' : 'subAccentColorHex');
      if ($(dotId)) $(dotId).style.background = up;
      if (lblId && $(lblId)) $(lblId).textContent = up;
    }
    function drawColorPickerCanvases() {
      var svCv = $('subCpSvCanvas');
      var hueCv = $('subCpHueCanvas');
      if (!svCv || !hueCv) return;
      var sctx = svCv.getContext('2d');
      var w = svCv.width, h = svCv.height;
      sctx.fillStyle = hsvToHex(cpState.h, 1, 1);
      sctx.fillRect(0, 0, w, h);
      var whiteGrad = sctx.createLinearGradient(0, 0, w, 0);
      whiteGrad.addColorStop(0, 'rgba(255,255,255,1)');
      whiteGrad.addColorStop(1, 'rgba(255,255,255,0)');
      sctx.fillStyle = whiteGrad;
      sctx.fillRect(0, 0, w, h);
      var blackGrad = sctx.createLinearGradient(0, 0, 0, h);
      blackGrad.addColorStop(0, 'rgba(0,0,0,0)');
      blackGrad.addColorStop(1, 'rgba(0,0,0,1)');
      sctx.fillStyle = blackGrad;
      sctx.fillRect(0, 0, w, h);
      var cx = cpState.s * w;
      var cy = (1 - cpState.v) * h;
      sctx.beginPath();
      sctx.arc(cx, cy, 5, 0, Math.PI * 2);
      sctx.strokeStyle = cpState.v > 0.5 && cpState.s < 0.5 ? '#000' : '#fff';
      sctx.lineWidth = 2;
      sctx.stroke();

      var hctx = hueCv.getContext('2d');
      var hw = hueCv.width, hh = hueCv.height;
      var hGrad = hctx.createLinearGradient(0, 0, 0, hh);
      [0, 60, 120, 180, 240, 300, 360].forEach(function (deg, idx) {
        hGrad.addColorStop(idx / 6, 'hsl(' + deg + ',100%,50%)');
      });
      hctx.fillStyle = hGrad;
      hctx.fillRect(0, 0, hw, hh);
      var hy = (cpState.h / 360) * hh;
      hctx.fillStyle = '#fff';
      hctx.fillRect(0, Math.max(0, hy - 2), hw, 4);
    }
    function applyPickedColor() {
      var hex = hsvToHex(cpState.h, cpState.s, cpState.v);
      syncColorButtonUI(cpState.targetId, hex);
      if ($('subCpPreviewDot')) $('subCpPreviewDot').style.background = hex;
      if ($('subCpHexInput')) $('subCpHexInput').value = hex;
      drawColorPickerCanvases();
      renderSubtitleLivePreview();
      saveSubtitleSettings();
    }
    function openColorPopover(targetId, titleText) {
      var pop = $('subColorPickerPopover');
      if (!pop) return;
      var wasOpenSame = !pop.classList.contains('hidden') && cpState.targetId === targetId;
      if (wasOpenSame) {
        pop.classList.add('hidden');
        return;
      }
      cpState.targetId = targetId;
      var curHex = ($(targetId) && $(targetId).value) || '#FFFFFF';
      var hsv = hexToHsv(curHex);
      cpState.h = hsv.h;
      cpState.s = hsv.s;
      cpState.v = hsv.v;
      if ($('subCpTitle')) $('subCpTitle').textContent = titleText;
      if ($('subCpPreviewDot')) $('subCpPreviewDot').style.background = curHex;
      if ($('subCpHexInput')) $('subCpHexInput').value = curHex.toUpperCase();
      pop.classList.remove('hidden');
      drawColorPickerCanvases();
    }
    if ($('subTextColorBtn')) {
      $('subTextColorBtn').addEventListener('click', function () { openColorPopover('subTextColorInput', 'Bảng màu chữ'); });
    }
    if ($('subAccentColorBtn')) {
      $('subAccentColorBtn').addEventListener('click', function () { openColorPopover('subAccentColorInput', 'Bảng màu viền / nền'); });
    }
    if ($('subShadowColorBtn')) {
      $('subShadowColorBtn').addEventListener('click', function () { openColorPopover('subShadowColorInput', 'Bảng màu bóng đổ'); });
    }
    if ($('subCpCloseBtn')) {
      $('subCpCloseBtn').addEventListener('click', function () {
        if ($('subColorPickerPopover')) $('subColorPickerPopover').classList.add('hidden');
      });
    }
    var svDrag = false, hueDrag = false;
    var pickSvFromEvent = function (e) {
      var cv = $('subCpSvCanvas');
      if (!cv) return;
      var r = cv.getBoundingClientRect();
      cpState.s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      cpState.v = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
      applyPickedColor();
    };
    var pickHueFromEvent = function (e) {
      var cv = $('subCpHueCanvas');
      if (!cv) return;
      var r = cv.getBoundingClientRect();
      cpState.h = Math.max(0, Math.min(359, ((e.clientY - r.top) / r.height) * 360));
      applyPickedColor();
    };
    if ($('subCpSvCanvas')) {
      $('subCpSvCanvas').addEventListener('mousedown', function (e) { svDrag = true; pickSvFromEvent(e); });
    }
    if ($('subCpHueCanvas')) {
      $('subCpHueCanvas').addEventListener('mousedown', function (e) { hueDrag = true; pickHueFromEvent(e); });
    }
    window.addEventListener('mousemove', function (e) {
      if (svDrag) pickSvFromEvent(e);
      if (hueDrag) pickHueFromEvent(e);
    });
    window.addEventListener('mouseup', function () {
      svDrag = false;
      hueDrag = false;
    });
    if ($('subCpHexInput')) {
      $('subCpHexInput').addEventListener('input', function () {
        var val = $('subCpHexInput').value.trim();
        if (/^#[0-9a-f]{6}$/i.test(val)) {
          var hsv = hexToHsv(val);
          cpState.h = hsv.h;
          cpState.s = hsv.s;
          cpState.v = hsv.v;
          syncColorButtonUI(cpState.targetId, val);
          if ($('subCpPreviewDot')) $('subCpPreviewDot').style.background = val;
          drawColorPickerCanvases();
          renderSubtitleLivePreview();
          saveSubtitleSettings();
        }
      });
    }

    document.querySelectorAll('.sub-swatch-bar').forEach(function (bar) {
      bar.addEventListener('click', function (e) {
        var sw = e.target.closest('.sub-swatch');
        if (!sw) return;
        var targetId = bar.getAttribute('data-target');
        var color = sw.getAttribute('data-color');
        if (targetId && color && $(targetId)) {
          syncColorButtonUI(targetId, color);
          if ($('subColorPickerPopover') && !$('subColorPickerPopover').classList.contains('hidden') && cpState.targetId === targetId) {
            var hsv = hexToHsv(color);
            cpState.h = hsv.h;
            cpState.s = hsv.s;
            cpState.v = hsv.v;
            if ($('subCpPreviewDot')) $('subCpPreviewDot').style.background = color;
            if ($('subCpHexInput')) $('subCpHexInput').value = color.toUpperCase();
            drawColorPickerCanvases();
          }
          renderSubtitleLivePreview();
          saveSubtitleSettings();
        }
      });
    });
    var LAYOUT_KEY = 'swiftedit.globalLayout.v1';
    var applyGlobalLayout = function (mode) {
      var m = mode || 'auto';
      document.body.setAttribute('data-layout', m);
      if ($('globalLayoutSelect')) $('globalLayoutSelect').value = m;
    };
    try { applyGlobalLayout(localStorage.getItem(LAYOUT_KEY) || 'auto'); } catch (_) { applyGlobalLayout('auto'); }
    if ($('globalLayoutSelect')) {
      $('globalLayoutSelect').addEventListener('change', function () {
        var val = $('globalLayoutSelect').value || 'auto';
        applyGlobalLayout(val);
        try { localStorage.setItem(LAYOUT_KEY, val); } catch (_) {}
      });
    }

    if ($('subSyncTimelineBtn')) {
      $('subSyncTimelineBtn').addEventListener('click', function () {
        syncSubtitlesFromTimeline(false);
      });
    }
    setInterval(function () {
      var chk = $('subAutoSyncCheck');
      var tab = $('subtab-subtitles');
      if (!chk || !chk.checked || !tkState.subAutoSyncArmed || !tab || tab.classList.contains('hidden')) return;
      if (!tkState.subtitles.length && !Object.keys(tkState.subClipTextMap).length) return;
      syncSubtitlesFromTimeline(true);
    }, 2500);
    if ($('subAddCueBtn')) {
      $('subAddCueBtn').addEventListener('click', function () {
        var lastEnd = tkState.subtitles.length ? tkState.subtitles[tkState.subtitles.length - 1].end : 0;
        var st = Number((lastEnd + 0.2).toFixed(2));
        tkState.subtitles.push({ id: Date.now(), start: st, end: Number((st + 2.0).toFixed(2)), text: 'Câu phụ đề mới...' });
        renderSubtitleCues();
        renderSubtitleLivePreview();
      });
    }
    if ($('subPosAllMinusBtn')) {
      $('subPosAllMinusBtn').addEventListener('click', function () {
        if (!tkState.subtitles.length) return;
        tkState.subtitles.forEach(function (c) {
          var dur = Math.max(0.2, c.end - c.start);
          c.start = Math.max(0, Number((c.start - 0.3).toFixed(2)));
          c.end = Number((c.start + dur).toFixed(2));
        });
        renderSubtitleCues();
        appBridge.showToast('◀ Đã dịch toàn bộ vị trí Timeline lùi 0.3s.', 'info');
      });
    }
    if ($('subPosAllPlusBtn')) {
      $('subPosAllPlusBtn').addEventListener('click', function () {
        if (!tkState.subtitles.length) return;
        tkState.subtitles.forEach(function (c) {
          var dur = Math.max(0.2, c.end - c.start);
          c.start = Number((c.start + 0.3).toFixed(2));
          c.end = Number((c.start + dur).toFixed(2));
        });
        renderSubtitleCues();
        appBridge.showToast('▶ Đã dịch toàn bộ vị trí Timeline tiến 0.3s.', 'info');
      });
    }
    if ($('subShiftAllMinusBtn')) {
      $('subShiftAllMinusBtn').addEventListener('click', function () {
        if (!tkState.subtitles.length) return;
        tkState.subtitles.forEach(function (c) {
          c.end = Math.max(Number((c.start + 0.2).toFixed(2)), Number((c.end - 0.3).toFixed(2)));
        });
        renderSubtitleCues();
        appBridge.showToast('⏱️ Đã giảm độ dài toàn bộ câu 0.3s.', 'info');
      });
    }
    if ($('subShiftAllPlusBtn')) {
      $('subShiftAllPlusBtn').addEventListener('click', function () {
        if (!tkState.subtitles.length) return;
        tkState.subtitles.forEach(function (c) {
          c.end = Number((c.end + 0.3).toFixed(2));
        });
        renderSubtitleCues();
        appBridge.showToast('⏱️ Đã tăng độ dài toàn bộ câu 0.3s.', 'info');
      });
    }
    $('subEngineSelect').addEventListener('change', function () {
      saveSubtitleSettings();
      updateSubtitleEngineUI();
    });
    if ($('saveSubApiKeyBtn')) {
      $('saveSubApiKeyBtn').addEventListener('click', function () {
        saveSubtitleSettings();
        updateSubtitleEngineUI();
        if ($('subEngineDetails')) $('subEngineDetails').open = false;
        appBridge.showToast('🔑 Đã lưu API Key & thu gọn phần cài đặt!', 'success');
      });
    }
    if ($('clearSubGraphicsBtn')) {
      $('clearSubGraphicsBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamClearGeneratedSubtitles', { trackNumber: 0, clearBin: true, selectedOnly: true }, 'Xóa phụ đề đang chọn');
        if (res.ok && !res.simulated && res.removed === 0) {
          if (tkState.subtitles.length) {
            var minS = Math.min.apply(null, tkState.subtitles.map(function (c) { return c.start; }));
            var maxE = Math.max.apply(null, tkState.subtitles.map(function (c) { return c.end; }));
            res = await callExtendScript('dowstreamClearGeneratedSubtitles', { trackNumber: 0, clearBin: true, rangeStartSec: minS, rangeEndSec: maxE }, 'Xóa phụ đề trong vùng hiện tại');
          } else if (window.confirm('Không có clip phụ đề nào đang được chọn trên Timeline. Bạn có chắc muốn xóa TOÀN BỘ phụ đề SwiftSub_ trên Sequence không?')) {
            res = await callExtendScript('dowstreamClearGeneratedSubtitles', { trackNumber: 0, clearBin: true }, 'Xóa toàn bộ phụ đề SwiftSub_');
          } else {
            return;
          }
        }
        if (res.ok && !res.simulated) {
          if (res.deletedPaths && res.deletedPaths.length) {
            cleanupDeletedSubtitleFiles(res.deletedPaths);
          }
          appBridge.showToast('🗑️ Đã xóa ' + res.removed + ' phụ đề trong vùng chọn!', 'success');
        }
      });
    }
    var SUB_CUSTOM_PRESETS_KEY = 'swiftedit_sub_custom_presets_v1';
    function loadCustomSubPresets() {
      try { return JSON.parse(localStorage.getItem(SUB_CUSTOM_PRESETS_KEY) || '{}'); } catch (_) { return {}; }
    }
    function saveCustomSubPresets(map) {
      try { localStorage.setItem(SUB_CUSTOM_PRESETS_KEY, JSON.stringify(map || {})); } catch (_) {}
    }
    function renderSubStyleOptions(selectedVal) {
      var sel = $('subStyleSelect');
      if (!sel) return;
      var cur = selectedVal || sel.value || 'cinematic_soft';
      sel.innerHTML =
        '<option value="cinematic_soft">Mẫu: Chữ Trắng Bóng Mờ (Cinematic)</option>' +
        '<option value="outline">Mẫu: Trắng Viền Mỏng (Chuẩn)</option>' +
        '<option value="yellow_shadow">Mẫu: Chữ Vàng Bóng Đổ (Nổi Bật)</option>' +
        '<option value="pill_dark">Mẫu: Nền Đen Bo Góc (Chữ Vàng)</option>' +
        '<option value="pill_light">Mẫu: Nền Trắng Chữ Đen (Tối Giản)</option>';
      var custom = loadCustomSubPresets();
      var names = Object.keys(custom);
      if (names.length) {
        var grp = document.createElement('optgroup');
        grp.label = 'Preset đã lưu';
        names.forEach(function (nm) {
          var opt = document.createElement('option');
          opt.value = 'custom:' + nm;
          opt.textContent = '⭐ ' + nm;
          grp.appendChild(opt);
        });
        sel.appendChild(grp);
      }
      if ([].some.call(sel.options, function (o) { return o.value === cur; })) sel.value = cur;
      if ($('subDeletePresetBtn')) $('subDeletePresetBtn').classList.toggle('hidden', sel.value.indexOf('custom:') !== 0);
    }
    renderSubStyleOptions();

    if ($('subStyleSelect')) {
      $('subStyleSelect').addEventListener('change', function () {
        var v = $('subStyleSelect').value;
        if ($('subDeletePresetBtn')) $('subDeletePresetBtn').classList.toggle('hidden', v.indexOf('custom:') !== 0);
        applySubtitleStylePresetDefaults(v);
      });
    }
    if ($('subSavePresetBtn')) {
      $('subSavePresetBtn').addEventListener('click', function () {
        var name = window.prompt('Nhập tên Preset muốn lưu:', 'Preset của tôi');
        if (!name || !name.trim()) return;
        name = name.trim();
        var custom = loadCustomSubPresets();
        var opts = getSubtitleStyleOptions();
        opts.fadeIn = $('subFadeInCheck') ? $('subFadeInCheck').checked : true;
        opts.fadeOut = $('subFadeOutCheck') ? $('subFadeOutCheck').checked : true;
        opts.videoTrack = Number($('subVideoTrackInput') && $('subVideoTrackInput').value) || 4;
        opts.outputFormat = $('subOutputFormatSelect') ? $('subOutputFormatSelect').value : 'png';
        custom[name] = opts;
        saveCustomSubPresets(custom);
        renderSubStyleOptions('custom:' + name);
        saveSubtitleSettings();
        appBridge.showToast('💾 Đã lưu Preset "' + name + '"!', 'success');
      });
    }
    if ($('subDeletePresetBtn')) {
      $('subDeletePresetBtn').addEventListener('click', function () {
        var v = $('subStyleSelect') ? $('subStyleSelect').value : '';
        if (v.indexOf('custom:') !== 0) return;
        var name = v.slice(7);
        var custom = loadCustomSubPresets();
        delete custom[name];
        saveCustomSubPresets(custom);
        renderSubStyleOptions('cinematic_soft');
        applySubtitleStylePresetDefaults('cinematic_soft');
        appBridge.showToast('🗑️ Đã xóa Preset "' + name + '".', 'info');
      });
    }
    if ($('captureSubDemoBtn')) {
      $('captureSubDemoBtn').addEventListener('click', async function () {
        var res = await callExtendScript('dowstreamCaptureSubtitleDemo', undefined, 'Copy thuộc tính từ Clip Demo');
        if (res.ok && res.demo) {
          tkState.subDemoTransform = res.demo;
          appBridge.showToast('📋 Đã copy Position/Scale/Opacity từ "' + res.demo.clipName + '" cho tất cả câu sub!', 'success');
        }
      });
    }
    if ($('previewOneSubBtn')) {
      $('previewOneSubBtn').addEventListener('click', function () {
        handleApplySubtitleGraphics(true);
      });
    }
    $('setupOfflineWhisperBtn').addEventListener('click', async function () {
      if (!appBridge.isCEP || !speechEngine) {
        appBridge.showToast('Chức năng cài Offline chạy khi mở trong Premiere Pro.', 'info');
        return;
      }
      var btn = $('setupOfflineWhisperBtn');
      var st = $('subOfflineStatus');
      var modelSize = $('subOfflineModelSelect') ? $('subOfflineModelSelect').value : 'base';
      btn.disabled = true;
      btn.textContent = '⏳ Đang cài...';
      try {
        await speechEngine.setupOfflineWhisper({
          modelSize: modelSize,
          extensionRoot: appBridge.getExtensionRoot(),
          onProgress: function (msg) {
            if (st) st.textContent = msg;
          }
        });
        updateSubtitleEngineUI();
        appBridge.showToast('🟢 Đã cài xong Whisper Offline! Từ giờ bạn dùng miễn phí không cần API.', 'success');
      } catch (err) {
        appBridge.showToast(err.message || 'Cài Whisper Offline thất bại.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇️ Cài Offline (1-Click)';
      }
    });
    $('runTranscribeBtn').addEventListener('click', handleTranscribeAudio);
    $('applySubGraphicsBtn').addEventListener('click', function () { handleApplySubtitleGraphics(false); });
    $('subSplitBtn').addEventListener('click', function () {
      if (!tkState.subtitles.length || !speechEngine) return;
      var maxC = Math.max(16, Number($('subMaxCharsInput').value) || 42);
      tkState.subtitles = speechEngine.splitLongCaptions(tkState.subtitles, maxC);
      renderSubtitleCues();
      appBridge.showToast('✂️ Đã tách gọn thành ' + tkState.subtitles.length + ' câu phụ đề!', 'success');
    });
    if ($('subToggleReplaceBtn')) {
      $('subToggleReplaceBtn').addEventListener('click', function () {
        if ($('subReplaceBar')) {
          $('subReplaceBar').classList.toggle('hidden');
          if (!$('subReplaceBar').classList.contains('hidden') && $('subFindTextInput')) {
            $('subFindTextInput').focus();
          }
        }
      });
    }
    if ($('subApplyReplaceBtn')) {
      $('subApplyReplaceBtn').addEventListener('click', function () {
        var findStr = $('subFindTextInput') ? $('subFindTextInput').value : '';
        var repStr = $('subReplaceTextInput') ? $('subReplaceTextInput').value : '';
        if (!findStr) {
          appBridge.showToast('Hãy nhập từ cần tìm trước.', 'error');
          return;
        }
        var hits = 0;
        tkState.subtitles.forEach(function (c) {
          if (c.text && c.text.indexOf(findStr) >= 0) {
            c.text = c.text.split(findStr).join(repStr);
            hits++;
          }
        });
        renderSubtitleCues();
        renderSubtitleLivePreview();
        appBridge.showToast('🔍 Đã thay thế trong ' + hits + ' câu phụ đề!', 'success');
      });
    }
    if ($('subImportSrtBtn')) {
      $('subImportSrtBtn').addEventListener('click', function () {
        if (!speechEngine) return;
        if (appBridge.hasNode && appBridge.pickFileOrFolder) {
          appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file phụ đề .SRT cần nhập' }, function (picked) {
            if (!picked) return;
            try {
              var fs = appBridge.nodeRequire('fs');
              var rawSrt = fs.readFileSync(picked, 'utf8');
              var segs = speechEngine.parseSrtToSegments(rawSrt, 0);
              if (!segs.length) {
                appBridge.showToast('File .SRT không có câu phụ đề hợp lệ.', 'error');
                return;
              }
              tkState.subtitles = segs;
              tkState.subAutoSyncArmed = false;
              renderSubtitleCues();
              renderSubtitleLivePreview();
              appBridge.showToast('📂 Đã nhập ' + segs.length + ' câu từ file .SRT!', 'success');
            } catch (err) {
              appBridge.showToast(err.message || 'Lỗi đọc file .SRT.', 'error');
            }
          });
        }
      });
    }
    $('subExportSrtBtn').addEventListener('click', function () {
      if (!tkState.subtitles.length || !speechEngine) {
        appBridge.showToast('Chưa có câu phụ đề nào để xuất .SRT.', 'error');
        return;
      }
      var srt = speechEngine.segmentsToSrt(tkState.subtitles, 0);
      if (appBridge.hasNode) {
        var fs = appBridge.nodeRequire('fs');
        var os = appBridge.nodeRequire('os');
        var srtDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'Subtitles');
        fs.mkdirSync(srtDir, { recursive: true });
        var srtPath = nodePath.join(srtDir, 'Subtitles_' + Date.now() + '.srt');
        fs.writeFileSync(srtPath, srt, 'utf8');
        appBridge.showToast('📄 Đã lưu file .SRT tại: ' + srtPath, 'success');
      } else {
        navigator.clipboard && navigator.clipboard.writeText(srt);
        appBridge.showToast('📄 Đã copy nội dung .SRT vào Clipboard!', 'success');
      }
    });
    $('browseSubMogrtBtn').addEventListener('click', function () {
      if (appBridge.hasNode && appBridge.pickFileOrFolder) {
        appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file .mogrt phụ đề' }, function (picked) {
          if (picked) {
            $('subMogrtInput').value = picked;
            saveSubtitleSettings();
          }
        });
      }
    });

    // Hotkey events are initialized in standalone initHotkeyBindingUI() so nothing can block them
  }

  function normalizeTypedHotkeyText(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    return s.split('+').map(function (part) {
      var p = part.trim();
      if (!p) return '';
      if (/^(cmd|command|meta)$/i.test(p)) return 'Cmd';
      if (/^(ctrl|control)$/i.test(p)) return 'Ctrl';
      if (/^(alt|opt|option)$/i.test(p)) return 'Alt';
      if (/^shift$/i.test(p)) return 'Shift';
      if (/^space$/i.test(p)) return 'Space';
      return p.toUpperCase();
    }).filter(Boolean).join('+');
  }

  function initHotkeyBindingUI() {
    var hkInput = $('hotkeyCaptureInput');
    var addBtn = $('addHotkeyBtn');
    var chipsBox = $('hotkeyQuickChips');
    if (!hkInput || !addBtn) return;

    var setCaptured = function (combo) {
      var norm = normalizeTypedHotkeyText(combo);
      tkState.capturedCombo = norm;
      hkInput.value = norm;
      if (chipsBox) {
        chipsBox.querySelectorAll('.hk-chip').forEach(function (c) {
          c.style.borderColor = (c.getAttribute('data-combo') === norm) ? '#3b82f6' : '';
          c.style.color = (c.getAttribute('data-combo') === norm) ? '#93c5fd' : '';
        });
      }
      if (norm) checkComboConflict(norm);
    };

    hkInput.addEventListener('focus', function () {
      if (appBridge && appBridge.setHotkeyCaptureMode) appBridge.setHotkeyCaptureMode(true);
      hkInput.placeholder = 'Đang nghe phím... (nhấn F2, F3 hoặc chọn nút bên dưới)';
    });
    hkInput.addEventListener('blur', function () {
      if (appBridge && appBridge.setHotkeyCaptureMode) appBridge.setHotkeyCaptureMode(false);
      hkInput.placeholder = 'Nhấn phím hoặc gõ (VD: F2, F3, Alt+1)...';
    });

    // Capture-phase keydown so Premiere/app.js listeners never swallow F1-F12 / Alt / Ctrl combos
    window.addEventListener('keydown', function (e) {
      if (document.activeElement !== hkInput) return;
      // Allow Backspace/Delete/typing if user wants to edit text manually
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'Backspace' || e.key === 'Delete')) {
        setTimeout(function () {
          tkState.capturedCombo = normalizeTypedHotkeyText(hkInput.value);
        }, 0);
        return;
      }
      // Intercept F-keys and any modifier combo (Alt/Ctrl/Cmd/Shift + key) immediately
      var isFnKey = /^F\d{1,2}$/i.test(String(e.key || '')) || (e.keyCode >= 112 && e.keyCode <= 123);
      if (isFnKey || e.metaKey || e.ctrlKey || e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        var combo = keyEventToCombo(e);
        if (combo) setCaptured(combo);
      }
    }, true);

    hkInput.addEventListener('input', function () {
      var norm = normalizeTypedHotkeyText(hkInput.value);
      tkState.capturedCombo = norm;
      if (norm) checkComboConflict(norm);
    });

    if (chipsBox) {
      chipsBox.addEventListener('click', function (e) {
        var chip = e.target.closest('.hk-chip');
        if (!chip) return;
        var combo = chip.getAttribute('data-combo');
        if (combo) setCaptured(combo);
      });
    }

    addBtn.addEventListener('click', async function () {
      var combo = tkState.capturedCombo || normalizeTypedHotkeyText(hkInput.value);
      if (!combo) {
        appBridge.showToast('Hãy nhấn phím, gõ tên phím (VD: F3) hoặc bấm nút Chọn nhanh bên dưới trước.', 'error');
        return;
      }
      var sel = $('hotkeyActionSelect');
      var action = sel ? sel.value : 'tool:smartStabilize';
      var label = (sel && sel.options && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex])
        ? sel.options[sel.selectedIndex].text
        : action;
      try {
        var next = tkState.hotkeys.filter(function (x) { return x.combo !== combo; });
        next.unshift({
          id: 'hk_' + Date.now(),
          combo: combo,
          action: action,
          label: label
        });
        await persistHotkeys(next);
        appBridge.showToast('✅ Đã gán phím [' + combo + '] → ' + label, 'success');
      } catch (err) {
        appBridge.showToast('❌ Lỗi lưu phím tắt: ' + (err && err.message ? err.message : String(err)), 'error');
      }
    });

    // Also listen for bound hotkeys inside Simulator / focused panel
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      var combo = keyEventToCombo(e);
      if (!combo) return;
      var matched = tkState.hotkeys.find(function (x) { return x.combo === combo; });
      if (matched) {
        e.preventDefault();
        executeHotkeyAction(matched.action, matched.label);
      }
    });
  }

  window.DowStreamToolkit = {
    onExternalHotkeyFired: function (payload) {
      var matched = tkState.hotkeys.find(function (x) {
        return x.id === payload.id || x.combo === payload.combo;
      });
      if (matched) {
        executeHotkeyAction(matched.action, matched.label);
      }
    }
  };

  /* 6. AI Subtitles (CapCut-Style Audio -> Text -> Timeline Graphics) */
  function updateSubtitleEngineUI() {
    var eng = $('subEngineSelect') ? $('subEngineSelect').value : 'local';
    if ($('subOfflineBox')) $('subOfflineBox').classList.toggle('hidden', eng !== 'local');
    if ($('subCloudBox')) $('subCloudBox').classList.toggle('hidden', eng === 'local');

    var summary = $('subEngineSummary');
    if (summary) {
      if (eng === 'groq') {
        var hasKey = $('subApiKeyInput') && $('subApiKeyInput').value.trim().length > 8;
        summary.textContent = hasKey ? '⚙️ Engine: Groq Cloud (🟢 Đã lưu API Key — bấm để đổi)' : '⚙️ Engine: Groq Cloud (⚪ Chưa lưu API Key)';
      } else if (eng === 'openai') {
        summary.textContent = '⚙️ Engine: OpenAI Whisper (bấm để xem API Key)';
      } else {
        summary.textContent = '⚙️ Engine: Offline Local Whisper (Miễn phí — bấm để cài)';
      }
    }

    var st = $('subOfflineStatus');
    if (st && eng === 'local') {
      if (!appBridge || !appBridge.isCEP || !speechEngine) {
        st.textContent = 'Chế độ giả lập web — chạy thật trên Premiere sẽ dùng whisper-cli Offline.';
        return;
      }
      var info = speechEngine.findLocalWhisperEngine(appBridge.getExtensionRoot());
      if (info.cli && info.modelPath) {
        st.textContent = '🟢 Đã sẵn sàng Offline (' + nodePath.basename(info.modelPath) + ') — Không cần API!';
      } else if (info.cli) {
        st.textContent = '🟡 Đã có whisper-cli, bấm "⬇️ Cài Offline (1-Click)" để tải file ngôn ngữ.';
      } else {
        st.textContent = '⚪ Chưa cài Whisper Offline — bấm "⬇️ Cài Offline (1-Click)" để tự tải (1 lần duy nhất).';
      }
    }
  }

  function loadSubtitleSettings() {
    try {
      var saved = JSON.parse(localStorage.getItem(SUB_SETTINGS_KEY) || '{}');
      if (saved.engine && $('subEngineSelect')) $('subEngineSelect').value = saved.engine;
      var secretKey = loadSecretSubApiKey();
      if (secretKey !== null) {
        if (saved.apiKey) {
          if (!secretKey) {
            saveSecretSubApiKey(saved.apiKey);
            secretKey = saved.apiKey;
          }
          delete saved.apiKey;
          localStorage.setItem(SUB_SETTINGS_KEY, JSON.stringify(saved));
        }
        if (secretKey && $('subApiKeyInput')) $('subApiKeyInput').value = secretKey;
      } else if (saved.apiKey && $('subApiKeyInput')) {
        $('subApiKeyInput').value = saved.apiKey;
      }
      if (saved.lang && $('subLangSelect')) $('subLangSelect').value = saved.lang;
      if (saved.maxChars && $('subMaxCharsInput')) $('subMaxCharsInput').value = saved.maxChars;
      if (saved.style && $('subStyleSelect')) $('subStyleSelect').value = saved.style;
      if (saved.align && $('subAlignSelect')) $('subAlignSelect').value = saved.align;
      if (saved.fontFamily && $('subFontSelect')) $('subFontSelect').value = saved.fontFamily;
      if (saved.fontSize && $('subFontSizeInput')) $('subFontSizeInput').value = saved.fontSize;
      if (saved.posX && $('subPosXInput')) $('subPosXInput').value = saved.posX;
      if (saved.posY && $('subPosYInput')) $('subPosYInput').value = saved.posY;
      if (saved.opacityPct && $('subOpacityInput')) $('subOpacityInput').value = saved.opacityPct;
      if (saved.strokeWidth !== undefined && $('subStrokeWidthInput')) $('subStrokeWidthInput').value = saved.strokeWidth;
      if (saved.letterSpacing !== undefined && $('subLetterSpacingInput')) $('subLetterSpacingInput').value = saved.letterSpacing;
      if (saved.lineHeight && $('subLineHeightInput')) $('subLineHeightInput').value = saved.lineHeight;
      if (saved.textColor && $('subTextColorInput')) {
        $('subTextColorInput').value = saved.textColor;
        if ($('subTextColorDot')) $('subTextColorDot').style.background = saved.textColor;
        if ($('subTextColorHex')) $('subTextColorHex').textContent = String(saved.textColor).toUpperCase();
      }
      if (saved.accentColor && $('subAccentColorInput')) {
        $('subAccentColorInput').value = saved.accentColor;
        if ($('subAccentColorDot')) $('subAccentColorDot').style.background = saved.accentColor;
        if ($('subAccentColorHex')) $('subAccentColorHex').textContent = String(saved.accentColor).toUpperCase();
      }
      if (typeof saved.bold === 'boolean' && $('subBoldCheck')) $('subBoldCheck').checked = saved.bold;
      if (typeof saved.italic === 'boolean' && $('subItalicCheck')) $('subItalicCheck').checked = saved.italic;
      if (typeof saved.uppercase === 'boolean' && $('subUpperCheck')) $('subUpperCheck').checked = saved.uppercase;
      if (typeof saved.shadow === 'boolean' && $('subShadowCheck')) $('subShadowCheck').checked = saved.shadow;
      if (saved.shadowBlur !== undefined && $('subShadowBlurInput')) $('subShadowBlurInput').value = saved.shadowBlur;
      if (saved.shadowOffsetY !== undefined && $('subShadowOffsetInput')) $('subShadowOffsetInput').value = saved.shadowOffsetY;
      if (saved.shadowOpacity !== undefined && $('subShadowOpacityInput')) $('subShadowOpacityInput').value = saved.shadowOpacity;
      if (saved.shadowColor && $('subShadowColorInput')) {
        $('subShadowColorInput').value = saved.shadowColor;
        if ($('subShadowColorDot')) $('subShadowColorDot').style.background = saved.shadowColor;
      }
      if ($('subShadowSettingsRow') && $('subShadowCheck')) {
        $('subShadowSettingsRow').classList.toggle('hidden', !$('subShadowCheck').checked);
      }
      if (typeof saved.bgBox === 'boolean' && $('subBgBoxCheck')) $('subBgBoxCheck').checked = saved.bgBox;
      if (saved.bgOpacity !== undefined && $('subBgOpacityInput')) $('subBgOpacityInput').value = saved.bgOpacity;
      if (saved.bgRadius !== undefined && $('subBgRadiusInput')) $('subBgRadiusInput').value = saved.bgRadius;
      if (saved.bgPad !== undefined && $('subBgPadInput')) $('subBgPadInput').value = saved.bgPad;
      if ($('subBgSettingsRow') && $('subBgBoxCheck')) {
        $('subBgSettingsRow').classList.toggle('hidden', !$('subBgBoxCheck').checked);
      }
      if (typeof saved.fadeIn === 'boolean' && $('subFadeInCheck')) $('subFadeInCheck').checked = saved.fadeIn;
      if (typeof saved.fadeOut === 'boolean' && $('subFadeOutCheck')) $('subFadeOutCheck').checked = saved.fadeOut;
      if (saved.fadeFrames && $('subFadeFramesInput')) $('subFadeFramesInput').value = saved.fadeFrames;
      if (saved.videoTrack && $('subVideoTrackInput')) $('subVideoTrackInput').value = saved.videoTrack;
      if (saved.outputFormat && $('subOutputFormatSelect')) $('subOutputFormatSelect').value = saved.outputFormat;
      if (saved.mogrtPath && $('subMogrtInput')) $('subMogrtInput').value = saved.mogrtPath;
    } catch (_) {}
    updateSubtitleEngineUI();
  }

  function saveSubtitleSettings() {
    try {
      var apiKeyVal = $('subApiKeyInput') ? $('subApiKeyInput').value.trim() : '';
      var storedInSecrets = saveSecretSubApiKey(apiKeyVal);
      var settingsPayload = {
        engine: $('subEngineSelect').value,
        lang: $('subLangSelect').value,
        maxChars: Number($('subMaxCharsInput').value) || 42,
        style: $('subStyleSelect').value,
        align: $('subAlignSelect') ? $('subAlignSelect').value : 'center',
        fontFamily: $('subFontSelect') ? $('subFontSelect').value : 'Helvetica Neue',
        fontSize: Number($('subFontSizeInput').value) || 30,
        posX: Number($('subPosXInput') && $('subPosXInput').value) || 50,
        posY: Number($('subPosYInput') && $('subPosYInput').value) || 86,
        opacityPct: Number($('subOpacityInput') && $('subOpacityInput').value) || 100,
        strokeWidth: Number($('subStrokeWidthInput') && $('subStrokeWidthInput').value) || 0,
        letterSpacing: Number($('subLetterSpacingInput') && $('subLetterSpacingInput').value) || 0,
        lineHeight: Number($('subLineHeightInput') && $('subLineHeightInput').value) || 1.28,
        textColor: ($('subTextColorInput') && $('subTextColorInput').value) || '#ffffff',
        accentColor: ($('subAccentColorInput') && $('subAccentColorInput').value) || '#000000',
        bold: $('subBoldCheck') ? $('subBoldCheck').checked : false,
        italic: $('subItalicCheck') ? $('subItalicCheck').checked : false,
        uppercase: $('subUpperCheck') ? $('subUpperCheck').checked : false,
        shadow: $('subShadowCheck') ? $('subShadowCheck').checked : true,
        shadowBlur: Number($('subShadowBlurInput') && $('subShadowBlurInput').value) || 0,
        shadowOffsetY: Number($('subShadowOffsetInput') && $('subShadowOffsetInput').value) || 0,
        shadowOpacity: Number($('subShadowOpacityInput') && $('subShadowOpacityInput').value) || 85,
        shadowColor: ($('subShadowColorInput') && $('subShadowColorInput').value) || '#000000',
        bgBox: $('subBgBoxCheck') ? $('subBgBoxCheck').checked : false,
        bgOpacity: Number($('subBgOpacityInput') && $('subBgOpacityInput').value) || 84,
        bgRadius: Number($('subBgRadiusInput') && $('subBgRadiusInput').value) || 10,
        bgPad: Number($('subBgPadInput') && $('subBgPadInput').value) || 20,
        fadeIn: $('subFadeInCheck') ? $('subFadeInCheck').checked : true,
        fadeOut: $('subFadeOutCheck') ? $('subFadeOutCheck').checked : true,
        fadeFrames: Number($('subFadeFramesInput') && $('subFadeFramesInput').value) || 6,
        videoTrack: Number($('subVideoTrackInput') && $('subVideoTrackInput').value) || 4,
        outputFormat: $('subOutputFormatSelect') ? $('subOutputFormatSelect').value : 'png',
        mogrtPath: $('subMogrtInput').value.trim()
      };
      if (!storedInSecrets) {
        settingsPayload.apiKey = apiKeyVal;
      }
      localStorage.setItem(SUB_SETTINGS_KEY, JSON.stringify(settingsPayload));
    } catch (_) {}
  }

  function populateFontSelect(filterText) {
    var sel = $('subFontSelect');
    if (!sel) return;
    var cur = sel.value || 'Helvetica Neue';
    var q = String(filterText || '').trim().toLowerCase();
    var fonts = tkState.systemFonts.filter(function (f) {
      return !q || f.toLowerCase().indexOf(q) >= 0;
    });
    if (!fonts.length) fonts = tkState.systemFonts.slice(0, 30);
    sel.innerHTML = '';
    fonts.slice(0, 250).forEach(function (f) {
      var opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f;
      sel.appendChild(opt);
    });
    if (fonts.indexOf(cur) >= 0) sel.value = cur;
  }

  async function initSystemFonts() {
    if (!speechEngine || !speechEngine.listSystemFonts) return;
    try {
      var list = await speechEngine.listSystemFonts();
      if (list && list.length) {
        tkState.systemFonts = list;
        populateFontSelect('');
        loadSubtitleSettings();
        renderSubtitleLivePreview();
      }
    } catch (_) {}
  }

  function renderSubtitleCues() {
    var box = $('subCueList');
    if (!box) return;
    box.innerHTML = '';
    if (!tkState.subtitles.length) {
      box.innerHTML = '<div class="hint-text">Chưa có câu phụ đề nào. Chọn đoạn Audio thoại rồi bấm "Chuyển Giọng Nói Thành Text" hoặc bấm "+ Thêm".</div>';
      return;
    }
    var dragFromIdx = -1;
    tkState.subtitles.forEach(function (cue, idx) {
      var row = document.createElement('div');
      row.className = 'sub-cue-row';
      row.draggable = true;

      row.addEventListener('dragstart', function (e) {
        dragFromIdx = idx;
        row.classList.add('dragging');
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', function () {
        row.classList.remove('dragging');
        box.querySelectorAll('.drag-over').forEach(function (el) { el.classList.remove('drag-over'); });
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (dragFromIdx >= 0 && dragFromIdx !== idx) row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', function () {
        row.classList.remove('drag-over');
      });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        row.classList.remove('drag-over');
        if (dragFromIdx < 0 || dragFromIdx === idx) return;
        // Swap/move text across chronological time slots so Timeline order stays clean
        var texts = tkState.subtitles.map(function (c) { return c.text; });
        var movedText = texts.splice(dragFromIdx, 1)[0];
        texts.splice(idx, 0, movedText);
        tkState.subtitles.forEach(function (c, i) { c.text = texts[i]; });
        dragFromIdx = -1;
        renderSubtitleCues();
        renderSubtitleLivePreview();
      });

      var handle = document.createElement('span');
      handle.className = 'sub-drag-handle';
      handle.title = 'Kéo lên/xuống để đổi thứ tự chữ vào khung giờ mới';
      handle.textContent = '⋮⋮';

      var timeSpan = document.createElement('span');
      timeSpan.className = 'sub-cue-time';
      timeSpan.title = 'Bấm để nhảy Playhead Premiere tới câu này (' + cue.start.toFixed(2) + 's)';
      timeSpan.textContent = cue.start.toFixed(1) + '→' + cue.end.toFixed(1) + 's';
      timeSpan.addEventListener('click', function () {
        if (appBridge && appBridge.isCEP) {
          appBridge.evalPremiere('dowstreamJumpToTime(' + Number(cue.start) + ')');
        }
      });

      var durSpan = document.createElement('span');
      durSpan.className = 'sub-cue-dur';
      durSpan.textContent = '(' + Math.max(0.2, cue.end - cue.start).toFixed(1) + 's)';

      // Timeline position shift (±0.3s)
      var posGroup = document.createElement('span');
      posGroup.className = 'sub-cue-group';
      posGroup.title = 'Dịch vị trí xuất hiện trên Timeline (±0.3s)';

      var posMinusBtn = document.createElement('button');
      posMinusBtn.type = 'button';
      posMinusBtn.className = 'mini-btn';
      posMinusBtn.title = 'Dịch vị trí Timeline lùi 0.3s';
      posMinusBtn.textContent = '◀';
      posMinusBtn.addEventListener('click', function () {
        var dur = Math.max(0.2, cue.end - cue.start);
        cue.start = Math.max(0, Number((cue.start - 0.3).toFixed(2)));
        cue.end = Number((cue.start + dur).toFixed(2));
        renderSubtitleCues();
      });

      var posPlusBtn = document.createElement('button');
      posPlusBtn.type = 'button';
      posPlusBtn.className = 'mini-btn';
      posPlusBtn.title = 'Dịch vị trí Timeline tiến 0.3s';
      posPlusBtn.textContent = '▶';
      posPlusBtn.addEventListener('click', function () {
        var dur = Math.max(0.2, cue.end - cue.start);
        cue.start = Number((cue.start + 0.3).toFixed(2));
        cue.end = Number((cue.start + dur).toFixed(2));
        renderSubtitleCues();
      });
      posGroup.appendChild(posMinusBtn);
      posGroup.appendChild(posPlusBtn);

      // Display duration (±0.3s)
      var durGroup = document.createElement('span');
      durGroup.className = 'sub-cue-group';
      durGroup.title = 'Tăng/giảm độ dài hiển thị (±0.3s)';

      var minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'mini-btn';
      minusBtn.title = 'Giảm độ dài câu này 0.3s';
      minusBtn.textContent = '−';
      minusBtn.addEventListener('click', function () {
        cue.end = Math.max(Number((cue.start + 0.2).toFixed(2)), Number((cue.end - 0.3).toFixed(2)));
        renderSubtitleCues();
      });

      var plusBtn = document.createElement('button');
      plusBtn.type = 'button';
      plusBtn.className = 'mini-btn';
      plusBtn.title = 'Tăng độ dài câu này 0.3s';
      plusBtn.textContent = '+';
      plusBtn.addEventListener('click', function () {
        cue.end = Number((cue.end + 0.3).toFixed(2));
        renderSubtitleCues();
      });
      durGroup.appendChild(minusBtn);
      durGroup.appendChild(plusBtn);

      var input = document.createElement('input');
      input.type = 'text';
      input.className = 'text-input small flex-1';
      input.value = cue.text;
      input.addEventListener('mousedown', function () { row.draggable = false; });
      input.addEventListener('blur', function () { row.draggable = true; });
      input.addEventListener('input', function () {
        tkState.subtitles[idx].text = input.value;
        if (idx === 0) renderSubtitleLivePreview();
      });

      var insBtn = document.createElement('button');
      insBtn.type = 'button';
      insBtn.className = 'mini-btn';
      insBtn.title = 'Chèn thêm 1 câu mới ngay dưới câu này';
      insBtn.textContent = '+';
      insBtn.addEventListener('click', function () {
        var nextCue = tkState.subtitles[idx + 1];
        var newStart = Number((cue.end + 0.05).toFixed(2));
        var newEnd = nextCue
          ? Math.max(Number((newStart + 0.4).toFixed(2)), Number((nextCue.start - 0.05).toFixed(2)))
          : Number((newStart + 1.5).toFixed(2));
        if (nextCue && newStart >= nextCue.start - 0.15) {
          newStart = Number(((cue.start + cue.end) / 2).toFixed(2));
          newEnd = Number((cue.end).toFixed(2));
          cue.end = Math.max(Number((cue.start + 0.2).toFixed(2)), Number((newStart - 0.05).toFixed(2)));
        }
        tkState.subtitles.splice(idx + 1, 0, {
          id: Date.now(),
          start: newStart,
          end: newEnd,
          text: ''
        });
        renderSubtitleCues();
        var inputs = box.querySelectorAll('input[type="text"]');
        if (inputs[idx + 1]) inputs[idx + 1].focus();
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn';
      delBtn.title = 'Xóa câu này';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', function () {
        tkState.subtitles.splice(idx, 1);
        renderSubtitleCues();
        renderSubtitleLivePreview();
      });

      row.appendChild(handle);
      row.appendChild(timeSpan);
      row.appendChild(durSpan);
      row.appendChild(posGroup);
      row.appendChild(durGroup);
      row.appendChild(input);
      if (idx < tkState.subtitles.length - 1) {
        var mergeBtn = document.createElement('button');
        mergeBtn.type = 'button';
        mergeBtn.className = 'mini-btn';
        mergeBtn.title = 'Gộp câu này với câu kế tiếp bên dưới';
        mergeBtn.textContent = '🔗';
        mergeBtn.addEventListener('click', function () {
          var nxt = tkState.subtitles[idx + 1];
          if (!nxt) return;
          cue.end = Math.max(cue.end, nxt.end);
          cue.text = (String(cue.text || '').trim() + ' ' + String(nxt.text || '').trim()).trim();
          tkState.subtitles.splice(idx + 1, 1);
          renderSubtitleCues();
          renderSubtitleLivePreview();
        });
        row.appendChild(mergeBtn);
      }
      row.appendChild(insBtn);
      row.appendChild(delBtn);
      box.appendChild(row);
    });
  }

  function cleanupDeletedSubtitleFiles(deletedPaths) {
    if (!appBridge.hasNode || !deletedPaths || !deletedPaths.length) return;
    try {
      var fs = appBridge.nodeRequire('fs');
      var dirs = {};
      deletedPaths.forEach(function (fp) {
        if (!fp) return;
        try {
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
          dirs[nodePath.dirname(fp)] = true;
        } catch (_) {}
      });
      Object.keys(dirs).forEach(function (d) {
        try {
          if (fs.existsSync(d) && nodePath.basename(d).indexOf('Batch_') === 0) {
            var left = fs.readdirSync(d);
            if (!left.length) fs.rmdirSync(d);
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  function applySubtitleStylePresetDefaults(style) {
    var setColors = function (txtCol, accCol, shCol) {
      if ($('subTextColorInput')) $('subTextColorInput').value = txtCol;
      if ($('subTextColorDot')) $('subTextColorDot').style.background = txtCol;
      if ($('subTextColorHex')) $('subTextColorHex').textContent = txtCol.toUpperCase();
      if ($('subAccentColorInput')) $('subAccentColorInput').value = accCol;
      if ($('subAccentColorDot')) $('subAccentColorDot').style.background = accCol;
      if ($('subAccentColorHex')) $('subAccentColorHex').textContent = accCol.toUpperCase();
      if (shCol && $('subShadowColorInput')) {
        $('subShadowColorInput').value = shCol;
        if ($('subShadowColorDot')) $('subShadowColorDot').style.background = shCol;
      }
    };

    if (String(style).indexOf('custom:') === 0) {
      try {
        var customMap = JSON.parse(localStorage.getItem('swiftedit_sub_custom_presets_v1') || '{}');
        var p = customMap[style.slice(7)];
        if (p) {
          setColors(p.textColor || '#ffffff', p.accentColor || '#000000', p.shadowColor || '#000000');
          if (p.fontFamily && $('subFontSelect')) $('subFontSelect').value = p.fontFamily;
          if (p.fontSize && $('subFontSizeInput')) $('subFontSizeInput').value = p.fontSize;
          if (p.posX && $('subPosXInput')) $('subPosXInput').value = p.posX;
          if (p.posY && $('subPosYInput')) $('subPosYInput').value = p.posY;
          if (p.opacityPct && $('subOpacityInput')) $('subOpacityInput').value = p.opacityPct;
          if (p.strokeWidth !== undefined && $('subStrokeWidthInput')) $('subStrokeWidthInput').value = p.strokeWidth;
          if (p.letterSpacing !== undefined && $('subLetterSpacingInput')) $('subLetterSpacingInput').value = p.letterSpacing;
          if (p.lineHeight && $('subLineHeightInput')) $('subLineHeightInput').value = p.lineHeight;
          if (p.align && $('subAlignSelect')) $('subAlignSelect').value = p.align;
          if ($('subBoldCheck')) $('subBoldCheck').checked = Boolean(p.bold);
          if ($('subItalicCheck')) $('subItalicCheck').checked = Boolean(p.italic);
          if ($('subUpperCheck')) $('subUpperCheck').checked = Boolean(p.uppercase);
          if ($('subShadowCheck')) $('subShadowCheck').checked = Boolean(p.shadow);
          if (p.shadowBlur !== undefined && $('subShadowBlurInput')) $('subShadowBlurInput').value = p.shadowBlur;
          if (p.shadowOffsetY !== undefined && $('subShadowOffsetInput')) $('subShadowOffsetInput').value = p.shadowOffsetY;
          if (p.shadowOpacity !== undefined && $('subShadowOpacityInput')) $('subShadowOpacityInput').value = p.shadowOpacity;
          if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = Boolean(p.bgBox);
          if (p.bgOpacity !== undefined && $('subBgOpacityInput')) $('subBgOpacityInput').value = p.bgOpacity;
          if (p.bgRadius !== undefined && $('subBgRadiusInput')) $('subBgRadiusInput').value = p.bgRadius;
          if (p.bgPad !== undefined && $('subBgPadInput')) $('subBgPadInput').value = p.bgPad;
          if (typeof p.fadeIn === 'boolean' && $('subFadeInCheck')) $('subFadeInCheck').checked = p.fadeIn;
          if (typeof p.fadeOut === 'boolean' && $('subFadeOutCheck')) $('subFadeOutCheck').checked = p.fadeOut;
          if (p.fadeFrames && $('subFadeFramesInput')) $('subFadeFramesInput').value = p.fadeFrames;
          if (p.videoTrack && $('subVideoTrackInput')) $('subVideoTrackInput').value = p.videoTrack;
          if (p.outputFormat && $('subOutputFormatSelect')) $('subOutputFormatSelect').value = p.outputFormat;
          if ($('subShadowSettingsRow') && $('subShadowCheck')) {
            $('subShadowSettingsRow').classList.toggle('hidden', !$('subShadowCheck').checked);
          }
          if ($('subBgSettingsRow') && $('subBgBoxCheck')) {
            $('subBgSettingsRow').classList.toggle('hidden', !$('subBgBoxCheck').checked);
          }
          renderSubtitleLivePreview();
          saveSubtitleSettings();
          return;
        }
      } catch (_) {}
    }

    if (style === 'pill_dark') {
      setColors('#fde047', '#0c0c10', '#000000');
      $('subStrokeWidthInput').value = '0';
      $('subShadowCheck').checked = false;
      if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = true;
    } else if (style === 'yellow_shadow') {
      setColors('#facc15', '#111111', '#000000');
      $('subStrokeWidthInput').value = '2';
      $('subShadowCheck').checked = true;
      if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = false;
    } else if (style === 'pill_light') {
      setColors('#111115', '#ffffff', '#000000');
      $('subStrokeWidthInput').value = '0';
      $('subShadowCheck').checked = false;
      if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = true;
    } else if (style === 'cinematic_soft') {
      setColors('#ffffff', '#000000', '#000000');
      $('subStrokeWidthInput').value = '1';
      $('subShadowCheck').checked = true;
      if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = false;
    } else {
      setColors('#ffffff', '#000000', '#000000');
      $('subStrokeWidthInput').value = '2';
      $('subShadowCheck').checked = true;
      if ($('subBgBoxCheck')) $('subBgBoxCheck').checked = false;
    }
    if ($('subShadowSettingsRow') && $('subShadowCheck')) {
      $('subShadowSettingsRow').classList.toggle('hidden', !$('subShadowCheck').checked);
    }
    if ($('subBgSettingsRow') && $('subBgBoxCheck')) {
      $('subBgSettingsRow').classList.toggle('hidden', !$('subBgBoxCheck').checked);
    }
    renderSubtitleLivePreview();
    saveSubtitleSettings();
  }

  function getSubtitleStyleOptions() {
    return {
      style: $('subStyleSelect') ? $('subStyleSelect').value : 'cinematic_soft',
      align: $('subAlignSelect') ? $('subAlignSelect').value : 'center',
      fontFamily: ($('subFontSelect') && $('subFontSelect').value) || 'Helvetica Neue',
      fontSize: Number($('subFontSizeInput') && $('subFontSizeInput').value) || 30,
      posX: Number($('subPosXInput') && $('subPosXInput').value) || 50,
      posY: Number($('subPosYInput') && $('subPosYInput').value) || 86,
      opacityPct: Number($('subOpacityInput') && $('subOpacityInput').value) || 100,
      textColor: ($('subTextColorInput') && $('subTextColorInput').value) || '#ffffff',
      accentColor: ($('subAccentColorInput') && $('subAccentColorInput').value) || '#000000',
      strokeWidth: Number($('subStrokeWidthInput') && $('subStrokeWidthInput').value) || 0,
      letterSpacing: Number($('subLetterSpacingInput') && $('subLetterSpacingInput').value) || 0,
      lineHeight: Number($('subLineHeightInput') && $('subLineHeightInput').value) || 1.28,
      bold: $('subBoldCheck') ? $('subBoldCheck').checked : false,
      italic: $('subItalicCheck') ? $('subItalicCheck').checked : false,
      uppercase: $('subUpperCheck') ? $('subUpperCheck').checked : false,
      shadow: $('subShadowCheck') ? $('subShadowCheck').checked : true,
      shadowBlur: Number($('subShadowBlurInput') && $('subShadowBlurInput').value) || 0,
      shadowOffsetY: Number($('subShadowOffsetInput') && $('subShadowOffsetInput').value) || 0,
      shadowOpacity: Number($('subShadowOpacityInput') && $('subShadowOpacityInput').value) || 85,
      shadowColor: ($('subShadowColorInput') && $('subShadowColorInput').value) || '#000000',
      bgBox: $('subBgBoxCheck') ? $('subBgBoxCheck').checked : false,
      bgOpacity: Number($('subBgOpacityInput') && $('subBgOpacityInput').value) || 84,
      bgRadius: Number($('subBgRadiusInput') && $('subBgRadiusInput').value) || 10,
      bgPad: Number($('subBgPadInput') && $('subBgPadInput').value) || 20
    };
  }

  function drawStyledSubtitleCanvas(canvas, text, styleOpts, previewScale) {
    var w = canvas.width;
    var h = canvas.height;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    var opts = styleOpts || {};
    var scale = previewScale || 1;
    var sz = Math.max(12, Math.min(120, Number(opts.fontSize) || 30)) * scale;
    var posXPct = Math.max(10, Math.min(90, Number(opts.posX) || 50));
    var posYPct = Math.max(15, Math.min(95, Number(opts.posY) || 86));
    var yCenter = (posYPct / 100) * h;
    if (scale !== 1) {
      yCenter = Math.max(sz * 0.9, Math.min(h - sz * 0.9, (posYPct / 100) * h));
    }
    var alpha = Math.max(0.15, Math.min(1, (Number(opts.opacityPct) || 100) / 100));
    var weight = opts.bold ? '700' : '400';
    var slant = opts.italic ? 'italic ' : '';
    var family = '"' + String(opts.fontFamily || 'Helvetica Neue').replace(/"/g, '') + '", -apple-system, BlinkMacSystemFont, sans-serif';
    var txt = opts.uppercase ? String(text || '').trim().toUpperCase() : String(text || '').trim();
    var textColor = opts.textColor || '#ffffff';
    var accentColor = opts.accentColor || '#000000';
    var strokeW = Math.max(0, Number(opts.strokeWidth) || 0) * scale;
    var spacing = Math.max(0, Number(opts.letterSpacing) || 0) * scale;
    var lhRatio = Math.max(0.9, Math.min(2.2, Number(opts.lineHeight) || 1.28));
    var style = opts.style || 'cinematic_soft';
    var align = opts.align || 'center';
    var hasBgBox = Boolean(opts.bgBox) || style === 'pill_dark' || style === 'pill_light';

    ctx.globalAlpha = alpha;
    ctx.font = slant + weight + ' ' + sz + 'px ' + family;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';

    var maxLineW = w * 0.86;
    var words = txt.split(/\s+/);
    var lines = [];
    var cur = '';
    for (var i = 0; i < words.length; i++) {
      var test = cur ? (cur + ' ' + words[i]) : words[i];
      if (ctx.measureText(test).width > maxLineW && cur) {
        lines.push(cur);
        cur = words[i];
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);

    var lineHeight = sz * lhRatio;
    var startY = yCenter - ((lines.length - 1) * lineHeight) / 2;
    var defaultX = align === 'left' ? w * 0.08 : (align === 'right' ? w * 0.92 : w / 2);
    var drawX = Math.abs(posXPct - 50) > 0.5 ? ((posXPct / 100) * w) : defaultX;

    if (hasBgBox) {
      var maxW = 0;
      lines.forEach(function (ln) { maxW = Math.max(maxW, ctx.measureText(ln).width); });
      var padX = Math.max(6, Number(opts.bgPad) !== undefined ? Number(opts.bgPad) : 20) * scale;
      var bgRad = Math.max(0, Number(opts.bgRadius) !== undefined ? Number(opts.bgRadius) : 10) * scale;
      var bgAlpha = Math.max(0.1, Math.min(1, (Number(opts.bgOpacity) || 84) / 100));
      var pw = maxW + padX * 2;
      var ph = lines.length * lineHeight + 16 * scale;
      var px = align === 'left' ? (drawX - padX) : (align === 'right' ? (drawX - pw + padX) : (drawX - pw / 2));
      var py = yCenter - ph / 2;
      ctx.save();
      ctx.globalAlpha = alpha * bgAlpha;
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(px, py, pw, ph, bgRad) : ctx.rect(px, py, pw, ph);
      ctx.fill();
      ctx.restore();
    }

    lines.forEach(function (ln, idx) {
      var ly = startY + idx * lineHeight;
      if (opts.shadow) {
        var shHex = String(opts.shadowColor || '#000000').replace('#', '');
        var shR = parseInt(shHex.slice(0, 2), 16) || 0;
        var shG = parseInt(shHex.slice(2, 4), 16) || 0;
        var shB = parseInt(shHex.slice(4, 6), 16) || 0;
        var shA = Math.max(0.05, Math.min(1, (Number(opts.shadowOpacity) || 85) / 100));
        ctx.shadowColor = 'rgba(' + shR + ',' + shG + ',' + shB + ',' + shA.toFixed(2) + ')';
        ctx.shadowBlur = Math.max(0, Number(opts.shadowBlur) !== undefined ? Number(opts.shadowBlur) : 12) * scale;
        ctx.shadowOffsetY = (Number(opts.shadowOffsetY) || 0) * scale;
      } else {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
      if (strokeW > 0 && !hasBgBox) {
        ctx.lineWidth = strokeW * 2;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = accentColor;
        ctx.strokeText(ln, drawX, ly);
      }
      ctx.fillStyle = textColor;
      ctx.fillText(ln, drawX, ly);
    });

    if (scale !== 1) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#9ca3af';
      ctx.font = '11px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('X: ' + posXPct + '% • Y: ' + posYPct + '%', w - 10, 14);
      ctx.restore();
    }
  }

  function renderSubtitleLivePreview() {
    var cv = $('subLivePreviewCanvas');
    if (!cv) return;
    var typed = $('subPreviewSampleInput') ? $('subPreviewSampleInput').value.trim() : '';
    var sample = typed || ((tkState.subtitles.length && tkState.subtitles[0].text)
      ? tkState.subtitles[0].text
      : 'Hôm nay là một ngày thật đáng nhớ');
    drawStyledSubtitleCanvas(cv, sample, getSubtitleStyleOptions(), 0.72);
  }

  function renderSubtitlePng(text, styleOpts) {
    var canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    drawStyledSubtitleCanvas(canvas, text, styleOpts, 1);
    var dataUrl = canvas.toDataURL('image/png');
    return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
  }

  async function handleTranscribeAudio() {
    tkState.subAutoSyncArmed = false;
    saveSubtitleSettings();
    var scope = $('subSourceScopeSelect').value;
    var trackNum = Number($('subTrackInput').value) || 1;
    var inOutOnly = $('subInOutCheck').checked;
    var lang = $('subLangSelect').value;
    var maxChars = Math.max(16, Number($('subMaxCharsInput').value) || 42);
    var engineMode = $('subEngineSelect').value;
    var apiKey = $('subApiKeyInput').value.trim();

    if (!appBridge.isCEP) {
      tkState.subtitles = [
        { id: 1, start: 1.0, end: 3.4, text: 'Chào mừng các bạn đến với ngày kỷ yếu' },
        { id: 2, start: 3.6, end: 6.2, text: 'Hôm nay là một kỷ niệm thật đáng nhớ' }
      ];
      renderSubtitleCues();
      appBridge.showToast('[Giả lập] Đã chuyển giọng nói thành 2 câu phụ đề!', 'success');
      return;
    }

    var btn = $('runTranscribeBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Đang trích xuất & nhận diện giọng nói...';

    var os = appBridge.nodeRequire('os');
    var fs = appBridge.nodeRequire('fs');
    var tmpWav = nodePath.join(os.tmpdir(), 'swiftedit_stt_' + Date.now() + '.wav');

    try {
      var info = await appBridge.evalPremiere(
        'dowstreamGetAudioForSubtitles(' + JSON.stringify(JSON.stringify({
          scope: scope,
          trackNumber: trackNum,
          inOutOnly: inOutOnly
        })) + ')'
      );
      if (!info || !info.ok || !info.clips || !info.clips.length) {
        throw new Error((info && info.error) || 'Không tìm thấy clip Audio để nhận diện.');
      }

      var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
      await speechEngine.buildTimelineAudioMix({
        clips: info.clips,
        ffmpegPath: bins.ffmpeg,
        outWavPath: tmpWav,
        originSec: info.originSec || 0,
        onWarning: function (msg) { appBridge.showToast(msg, 'info'); }
      });

      var res = engineMode === 'local'
        ? await speechEngine.transcribeWithLocalWhisper({
            audioPath: tmpWav,
            extensionRoot: appBridge.getExtensionRoot(),
            language: lang,
            offsetSec: info.originSec || 0
          })
        : await speechEngine.transcribeWithCloudWhisper({
            audioPath: tmpWav,
            provider: engineMode,
            apiKey: apiKey,
            language: lang,
            offsetSec: info.originSec || 0
          });

      tkState.subtitles = speechEngine.splitLongCaptions(res.segments || [], maxChars);
      tkState.subAutoSyncArmed = false;
      renderSubtitleCues();
      appBridge.showToast('🎙️ Đã nhận diện xong ' + tkState.subtitles.length + ' câu phụ đề!', 'success');
    } catch (err) {
      appBridge.showToast(err.message || 'Nhận diện giọng nói thất bại.', 'error');
    } finally {
      try { if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav); } catch (_) {}
      btn.disabled = false;
      btn.textContent = '🎙️ Chuyển Giọng Nói Thành Text';
    }
  }

  async function handleApplySubtitleGraphics(previewOneOnly) {
    if (!tkState.subtitles.length) {
      appBridge.showToast('Chưa có câu phụ đề nào để tạo Graphic.', 'error');
      return;
    }
    saveSubtitleSettings();
    var styleOpts = getSubtitleStyleOptions();
    var outFmt = $('subOutputFormatSelect') ? $('subOutputFormatSelect').value : 'png';
    var trackNum = Number($('subVideoTrackInput').value) || 4;
    var mogrtPath = outFmt === 'mogrt' ? $('subMogrtInput').value.trim() : '';
    if (outFmt === 'mogrt' && !mogrtPath) {
      appBridge.showToast('Bạn đang chọn xuất dạng Graphic / MOGRT — hãy chọn file .mogrt mẫu trước (hoặc đổi về PNG).', 'error');
      return;
    }
    var fadeIn = $('subFadeInCheck') ? $('subFadeInCheck').checked : true;
    var fadeOut = $('subFadeOutCheck') ? $('subFadeOutCheck').checked : true;
    var targetList = previewOneOnly ? [tkState.subtitles[0]] : tkState.subtitles;

    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('Tạo ' + targetList.length + ' Graphic Phụ đề lên V' + trackNum);
      appBridge.showToast('[Giả lập] Đã chèn ' + targetList.length + ' Graphic phụ đề lên V' + trackNum + '!', 'success');
      return;
    }

    var btn = previewOneOnly ? $('previewOneSubBtn') : $('applySubGraphicsBtn');
    btn.disabled = true;
    var oldLabel = btn.textContent;
    btn.textContent = '⏳ Đang xử lý...';

    try {
      var items = [];
      if (mogrtPath) {
        targetList.forEach(function (cue) {
          items.push({ startSec: cue.start, endSec: cue.end, text: cue.text, pngPath: '' });
        });
      } else {
        var fs = appBridge.nodeRequire('fs');
        var os = appBridge.nodeRequire('os');
        var batchId = Date.now();
        var outDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'Subtitles', 'Batch_' + batchId);
        fs.mkdirSync(outDir, { recursive: true });
        targetList.forEach(function (cue, i) {
          var fileName = 'SwiftSub_' + batchId + '_' + String(i + 1).padStart(3, '0') + '.png';
          var p = nodePath.join(outDir, fileName);
          fs.writeFileSync(p, renderSubtitlePng(cue.text, styleOpts));
          cue.clipName = fileName;
          tkState.subClipTextMap[fileName] = cue.text;
          items.push({ startSec: cue.start, endSec: cue.end, text: cue.text, pngPath: p });
        });
      }

      var replacePrev = $('subReplaceOldCheck') ? $('subReplaceOldCheck').checked : true;
      var res = await appBridge.evalPremiere(
        'dowstreamInsertSubtitleGraphicsBatch(' + JSON.stringify(JSON.stringify({
          trackNumber: trackNum,
          mogrtPath: mogrtPath,
          replacePrevious: replacePrev,
          demoTransform: tkState.subDemoTransform,
          fadeIn: fadeIn,
          fadeOut: fadeOut,
          fadeFrames: Number($('subFadeFramesInput') && $('subFadeFramesInput').value) || 6,
          items: items
        })) + ')'
      );
      if (!res || !res.ok) {
        throw new Error((res && res.error) || 'Chèn Graphic phụ đề thất bại.');
      }
      if (res.deletedPaths && res.deletedPaths.length) {
        cleanupDeletedSubtitleFiles(res.deletedPaths);
      }
      tkState.subAutoSyncArmed = true;
      appBridge.showToast('✨ Đã chèn ' + res.inserted + ' Graphic phụ đề lên Track ' + res.track + '!', 'success');
    } catch (err) {
      appBridge.showToast(err.message || 'Tạo Graphic phụ đề thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = oldLabel;
    }
  }

  async function syncSubtitlesFromTimeline(silent) {
    if (!appBridge || !appBridge.isCEP || tkState.subSyncBusy) return;
    if (silent) {
      var activeEl = document.activeElement;
      var cueBox = $('subCueList');
      if (activeEl && cueBox && cueBox.contains(activeEl)) return;
    }
    tkState.subSyncBusy = true;
    try {
      var trackNum = Number($('subVideoTrackInput') && $('subVideoTrackInput').value) || 0;
      var res = await appBridge.evalPremiere(
        'dowstreamSyncSubtitlesFromTimeline(' + JSON.stringify(JSON.stringify({ trackNumber: trackNum })) + ')'
      );
      if (!res || !res.ok || !res.clips) {
        if (!silent) appBridge.showToast((res && res.error) || 'Không đọc được phụ đề trên Timeline.', 'error');
        return;
      }
      if (!res.clips.length) {
        if (!silent) appBridge.showToast('Không tìm thấy clip SwiftSub_ nào trên Timeline.', 'info');
        return;
      }

      var clips = res.clips;
      if (silent && tkState.subtitles.length) {
        var minS = Math.min.apply(null, tkState.subtitles.map(function (c) { return c.start; })) - 5;
        var maxE = Math.max.apply(null, tkState.subtitles.map(function (c) { return c.end; })) + 5;
        var scoped = clips.filter(function (cl) {
          return cl.endSec > minS && cl.startSec < maxE;
        });
        if (scoped.length) clips = scoped;
      }

      var oldByName = {};
      tkState.subtitles.forEach(function (c) {
        if (c.clipName) oldByName[c.clipName] = c.text;
      });

      var next = clips.map(function (cl, idx) {
        var txt = oldByName[cl.name] !== undefined
          ? oldByName[cl.name]
          : (tkState.subClipTextMap[cl.name] !== undefined
              ? tkState.subClipTextMap[cl.name]
              : (tkState.subtitles[idx] ? tkState.subtitles[idx].text : cl.name));
        return {
          id: idx + 1,
          start: Number(cl.startSec.toFixed(2)),
          end: Number(cl.endSec.toFixed(2)),
          text: txt,
          clipName: cl.name
        };
      });

      var changed = next.length !== tkState.subtitles.length || next.some(function (n, i) {
        var o = tkState.subtitles[i];
        return !o || Math.abs(n.start - o.start) > 0.04 || Math.abs(n.end - o.end) > 0.04 || n.clipName !== o.clipName;
      });

      if (changed) {
        tkState.subtitles = next;
        renderSubtitleCues();
        renderSubtitleLivePreview();
        if (!silent) appBridge.showToast('🔄 Đã đồng bộ ' + next.length + ' câu từ Timeline!', 'success');
      } else if (!silent) {
        appBridge.showToast('✅ Bảng câu đã khớp với Timeline (' + next.length + ' câu).', 'info');
      }
      if (!silent) tkState.subAutoSyncArmed = true;
    } catch (err) {
      if (!silent) appBridge.showToast(err.message || 'Đồng bộ Timeline thất bại.', 'error');
    } finally {
      tkState.subSyncBusy = false;
    }
  }

  /* 5. EaseFlow Clone Controller */
  function renderEaseFlowGraph() {
    var easeLib = window.DowStreamEase;
    if (!easeLib) return;
    var spec = tkState.ease.spec;
    $('easeFormulaLabel').textContent = easeLib.formatSpecLabel(spec);
    $('easeCurvePath').setAttribute('d', easeLib.buildSvgPath(spec, 280, 140, 20, 25));

    var isSpring = spec.type === 'spring';
    $('easeModeBezierBtn').classList.toggle('active', !isSpring);
    $('easeModeSpringBtn').classList.toggle('active', isSpring);
    $('easeSpringSliders').classList.toggle('hidden', !isSpring);

    var h1 = $('easeHandle1');
    var h2 = $('easeHandle2');
    var l1 = $('easeHandleLine1');
    var l2 = $('easeHandleLine2');
    h1.classList.toggle('hidden', isSpring);
    h2.classList.toggle('hidden', isSpring);
    l1.classList.toggle('hidden', isSpring);
    l2.classList.toggle('hidden', isSpring);

    if (!isSpring) {
      var p = spec.p || [0.25, 0.1, 0.25, 1.0];
      var hx1 = 20 + p[0] * 240;
      var hy1 = 25 + (1 - p[1]) * 90;
      var hx2 = 20 + p[2] * 240;
      var hy2 = 25 + (1 - p[3]) * 90;
      h1.setAttribute('cx', hx1.toFixed(1));
      h1.setAttribute('cy', hy1.toFixed(1));
      h2.setAttribute('cx', hx2.toFixed(1));
      h2.setAttribute('cy', hy2.toFixed(1));
      l1.setAttribute('x2', hx1.toFixed(1));
      l1.setAttribute('y2', hy1.toFixed(1));
      l2.setAttribute('x2', hx2.toFixed(1));
      l2.setAttribute('y2', hy2.toFixed(1));
    } else {
      $('easeDampingRange').value = String(spec.damping || 9.19);
      $('easeBounceRange').value = String(spec.bounce || 16.03);
    }
  }

  function renderEasePresets() {
    var easeLib = window.DowStreamEase;
    if (!easeLib) return;
    var grid = $('easePresetsGrid');
    var list = easeLib.PRESETS[tkState.ease.category] || [];
    grid.innerHTML = '';

    list.forEach(function (preset) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'ease-preset-card' + (tkState.ease.spec.id === preset.id ? ' active' : '');
      var pathD = easeLib.buildSvgPath(preset, 62, 34, 4, 6);
      card.innerHTML =
        '<svg viewBox="0 0 62 34" width="62" height="34">' +
        '<path d="' + escapeHtml(pathD) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />' +
        '</svg>' +
        '<span class="ease-preset-name">' + escapeHtml(preset.name) + '</span>';
      card.addEventListener('click', function () {
        tkState.ease.spec = JSON.parse(JSON.stringify(preset));
        renderEasePresets();
        renderEaseFlowGraph();
      });
      grid.appendChild(card);
    });
  }

  async function applyEaseFlowToSelection() {
    var easeLib = window.DowStreamEase;
    if (!easeLib) return;
    var props = tkState.ease.properties;
    if (!props.length) {
      appBridge.showToast('Hãy bật ít nhất 1 thuộc tính (Position / Scale / Rotation / Opacity).', 'error');
      return;
    }

    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('EaseFlow: ' + (tkState.ease.spec.name || 'Custom') + ' (' + props.join(', ') + ')');
      appBridge.showToast('[Giả lập EaseFlow] Đã làm mượt ' + props.join(', '), 'success');
      return;
    }

    var btn = $('easeApplyBtn');
    btn.disabled = true;
    btn.textContent = 'Đang áp...';

    try {
      var readRes = await appBridge.evalPremiere(
        'dowstreamReadSelectedKeyframes(' + JSON.stringify(JSON.stringify({ properties: props })) + ')'
      );
      if (!readRes || !readRes.ok || !readRes.clips || !readRes.clips.length) {
        throw new Error((readRes && readRes.error) || 'Không tìm thấy keyframe trên clip đang chọn.');
      }

      // Store exact original keyframes for 1-click Undo
      tkState.ease.undoSnapshot = { clips: JSON.parse(JSON.stringify(readRes.clips)) };
      var samplesPerSeg = Number(tkState.ease.samples) || 16;
      var sampledClips = [];

      readRes.clips.forEach(function (clip) {
        var sampledProps = [];
        clip.props.forEach(function (propData) {
          var origKeys = propData.keys;
          if (!origKeys || origKeys.length < 2) return;

          var cacheKey = clip.trackIndex + ':' + clip.clipStartTicks + ':' + propData.propKey;
          var cached = tkState.ease.rawOriginals[cacheKey];
          var firstSec = origKeys[0].sec;
          var lastSec = origKeys[origKeys.length - 1].sec;
          var cacheValid = cached && cached.length >= 2 &&
            Math.abs(cached[0].sec - firstSec) < 0.03 &&
            Math.abs(cached[cached.length - 1].sec - lastSec) < 0.03;

          if (!cacheValid) {
            cached = origKeys.length === 2
              ? JSON.parse(JSON.stringify(origKeys))
              : [JSON.parse(JSON.stringify(origKeys[0])), JSON.parse(JSON.stringify(origKeys[origKeys.length - 1]))];
            tkState.ease.rawOriginals[cacheKey] = cached;
          }

          var sourceKeys = cached;
          var newKeys = [];

          for (var seg = 0; seg < sourceKeys.length - 1; seg++) {
            var kA = sourceKeys[seg];
            var kB = sourceKeys[seg + 1];
            var dt = kB.sec - kA.sec;
            if (dt <= 0.001) continue;
            var count = seg === sourceKeys.length - 2 ? samplesPerSeg : samplesPerSeg - 1;
            for (var s = 0; s <= count; s++) {
              var frac = s / samplesPerSeg;
              var eased = easeLib.evaluateCurve(tkState.ease.spec, frac);
              newKeys.push({
                sec: Number((kA.sec + dt * frac).toFixed(4)),
                val: easeLib.interpolateValue(kA.val, kB.val, eased)
              });
            }
          }
          sampledProps.push({ propKey: propData.propKey, keys: newKeys });
        });
        sampledClips.push({
          trackIndex: clip.trackIndex,
          clipStartTicks: clip.clipStartTicks,
          props: sampledProps
        });
      });

      var writeRes = await appBridge.evalPremiere(
        'dowstreamWriteKeyframesBatch(' + JSON.stringify(JSON.stringify({ clips: sampledClips })) + ')'
      );
      if (!writeRes || !writeRes.ok) {
        throw new Error((writeRes && writeRes.error) || 'Không ghi được keyframe EaseFlow.');
      }

      $('easeUndoBtn').classList.remove('hidden');
      appBridge.showToast('✓ Eased ' + props.join(', ') + ' (' + writeRes.writtenProps + ' thuộc tính)!', 'success');
    } catch (err) {
      appBridge.showToast(err.message || 'EaseFlow thất bại.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Apply';
    }
  }

  async function resetEaseFlowKeys() {
    var props = tkState.ease.properties;
    if (!props.length) {
      appBridge.showToast('Hãy bật ít nhất 1 thuộc tính (Position / Scale / Rotation / Opacity).', 'error');
      return;
    }
    if (!appBridge.isCEP) {
      appBridge.addSimulatorAction('Reset EaseFlow về 2 keyframe gốc (' + props.join(', ') + ')');
      appBridge.showToast('[Giả lập] Đã reset về 2 keyframe đầu – cuối.', 'success');
      return;
    }

    var readRes = await appBridge.evalPremiere(
      'dowstreamReadSelectedKeyframes(' + JSON.stringify(JSON.stringify({ properties: props })) + ')'
    );
    if (!readRes || !readRes.ok || !readRes.clips || !readRes.clips.length) {
      appBridge.showToast((readRes && readRes.error) || 'Không tìm thấy keyframe trên clip đang chọn.', 'error');
      return;
    }

    var resetClips = [];
    readRes.clips.forEach(function (clip) {
      var resetProps = [];
      clip.props.forEach(function (propData) {
        var keys = propData.keys;
        if (!keys || keys.length < 2) return;
        var cacheKey = clip.trackIndex + ':' + clip.clipStartTicks + ':' + propData.propKey;
        var cached = tkState.ease.rawOriginals[cacheKey];
        var cleanKeys = (cached && cached.length >= 2)
          ? cached
          : [keys[0], keys[keys.length - 1]];
        delete tkState.ease.rawOriginals[cacheKey];
        resetProps.push({ propKey: propData.propKey, keys: cleanKeys });
      });
      resetClips.push({
        trackIndex: clip.trackIndex,
        clipStartTicks: clip.clipStartTicks,
        props: resetProps
      });
    });

    var writeRes = await appBridge.evalPremiere(
      'dowstreamWriteKeyframesBatch(' + JSON.stringify(JSON.stringify({ clips: resetClips })) + ')'
    );
    if (writeRes && writeRes.ok) {
      appBridge.showToast('↺ Đã reset về 2 keyframe gốc (' + writeRes.writtenProps + ' thuộc tính).', 'success');
    } else {
      appBridge.showToast((writeRes && writeRes.error) || 'Reset EaseFlow thất bại.', 'error');
    }
  }

  async function undoEaseFlow() {
    if (!tkState.ease.undoSnapshot) return;
    var res = await appBridge.evalPremiere(
      'dowstreamWriteKeyframesBatch(' + JSON.stringify(JSON.stringify(tkState.ease.undoSnapshot)) + ')'
    );
    if (res && res.ok) {
      tkState.ease.undoSnapshot = null;
      $('easeUndoBtn').classList.add('hidden');
      appBridge.showToast('Đã khôi phục keyframe gốc trước khi Ease.', 'success');
    }
  }

  function initEaseFlowUI() {
    renderEasePresets();
    renderEaseFlowGraph();

    $('easeCatTabs').addEventListener('click', function (e) {
      var btn = e.target.closest('.ease-cat-btn');
      if (!btn) return;
      tkState.ease.category = btn.getAttribute('data-cat');
      $('easeCatTabs').querySelectorAll('.ease-cat-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      renderEasePresets();
    });

    $('easeModeBezierBtn').addEventListener('click', function () {
      tkState.ease.spec = { id: 'custom_bezier', name: 'Custom', type: 'bezier', p: [0.25, 0.1, 0.25, 1.0] };
      renderEaseFlowGraph();
    });

    $('easeModeSpringBtn').addEventListener('click', function () {
      tkState.ease.spec = { id: 'custom_spring', name: 'Spring', type: 'spring', damping: 9.19, bounce: 16.03 };
      renderEaseFlowGraph();
    });

    $('easeDampingRange').addEventListener('input', function () {
      tkState.ease.spec.damping = Number($('easeDampingRange').value);
      renderEaseFlowGraph();
    });
    $('easeBounceRange').addEventListener('input', function () {
      tkState.ease.spec.bounce = Number($('easeBounceRange').value);
      renderEaseFlowGraph();
    });
    $('easeSamplesRange').addEventListener('input', function () {
      tkState.ease.samples = Number($('easeSamplesRange').value);
      $('easeSamplesVal').textContent = String(tkState.ease.samples);
    });

    // Interactive SVG Bezier Handle Dragging (mouse events + getScreenCTM for CEP compatibility)
    var svg = $('easeGraphSvg');
    var draggingHandle = 0;

    function clientToSvgCoords(clientX, clientY) {
      var ctm = svg.getScreenCTM && svg.getScreenCTM();
      if (ctm && svg.createSVGPoint) {
        var pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        var mapped = pt.matrixTransform(ctm.inverse());
        return { x: mapped.x, y: mapped.y };
      }
      var rect = svg.getBoundingClientRect();
      return {
        x: ((clientX - rect.left) / Math.max(1, rect.width)) * 280,
        y: ((clientY - rect.top) / Math.max(1, rect.height)) * 140
      };
    }

    function updateHandleFromClient(clientX, clientY) {
      if (!draggingHandle || tkState.ease.spec.type !== 'bezier') return;
      var pos = clientToSvgCoords(clientX, clientY);
      var nx = Math.max(0.01, Math.min(0.99, (pos.x - 20) / 240));
      var ny = Math.max(-0.5, Math.min(1.6, 1 - (pos.y - 25) / 90));
      if (!tkState.ease.spec.p) tkState.ease.spec.p = [0.25, 0.1, 0.25, 1.0];
      tkState.ease.spec.id = 'custom_bezier';
      tkState.ease.spec.name = 'Custom';
      if (draggingHandle === 1) {
        tkState.ease.spec.p[0] = Number(nx.toFixed(2));
        tkState.ease.spec.p[1] = Number(ny.toFixed(2));
      } else {
        tkState.ease.spec.p[2] = Number(nx.toFixed(2));
        tkState.ease.spec.p[3] = Number(ny.toFixed(2));
      }
      renderEaseFlowGraph();
    }

    $('easeHandle1').addEventListener('mousedown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      draggingHandle = 1;
    });
    $('easeHandle2').addEventListener('mousedown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      draggingHandle = 2;
    });
    svg.addEventListener('mousedown', function (e) {
      if (tkState.ease.spec.type !== 'bezier') return;
      var pos = clientToSvgCoords(e.clientX, e.clientY);
      var h1x = Number($('easeHandle1').getAttribute('cx')) || 80;
      var h1y = Number($('easeHandle1').getAttribute('cy')) || 106;
      var h2x = Number($('easeHandle2').getAttribute('cx')) || 180;
      var h2y = Number($('easeHandle2').getAttribute('cy')) || 25;
      var d1 = Math.hypot(pos.x - h1x, pos.y - h1y);
      var d2 = Math.hypot(pos.x - h2x, pos.y - h2y);
      if (Math.min(d1, d2) <= 28) {
        e.preventDefault();
        draggingHandle = d1 <= d2 ? 1 : 2;
        updateHandleFromClient(e.clientX, e.clientY);
      }
    });
    document.addEventListener('mousemove', function (e) {
      if (!draggingHandle) return;
      updateHandleFromClient(e.clientX, e.clientY);
    });
    document.addEventListener('mouseup', function () { draggingHandle = 0; });
    window.addEventListener('blur', function () { draggingHandle = 0; });

    $('easePropsBar').addEventListener('click', function (e) {
      var pill = e.target.closest('.ease-prop-pill');
      if (!pill) return;
      pill.classList.toggle('active');
      var active = [];
      $('easePropsBar').querySelectorAll('.ease-prop-pill.active').forEach(function (el) {
        active.push(el.getAttribute('data-prop'));
      });
      tkState.ease.properties = active;
    });

    $('easeAutoBtn').addEventListener('click', function () {
      tkState.ease.category = 'Apple';
      tkState.ease.spec = JSON.parse(JSON.stringify(window.DowStreamEase.PRESETS.Apple[1])); // Smooth Quick
      renderEasePresets();
      renderEaseFlowGraph();
      applyEaseFlowToSelection();
    });
    $('easeApplyBtn').addEventListener('click', applyEaseFlowToSelection);
    $('easeResetBtn').addEventListener('click', resetEaseFlowKeys);
    $('easeUndoBtn').addEventListener('click', undoEaseFlow);
  }

  /* 7. Audio AI (HarmoChrono 48kHz + Music Stem + Optional 1-Click Speaker Separation) */
  function loadOrtWebRuntime(ortJsPath) {
    if (appBridge && appBridge.hasNode && appBridge.nodeRequire) {
      try {
        var mod = appBridge.nodeRequire(ortJsPath);
        if (mod && mod.InferenceSession) return Promise.resolve(mod);
      } catch (e) {
        return Promise.reject(e);
      }
    }
    return new Promise(function (resolve, reject) {
      if (window.ort) return resolve(window.ort);
      var s = document.createElement('script');
      s.src = 'file://' + ortJsPath.replace(/\\/g, '/');
      s.onload = function () {
        if (window.ort) resolve(window.ort);
        else reject(new Error('Không khởi tạo được ONNX Runtime Web.'));
      };
      s.onerror = function () { reject(new Error('Lỗi nạp file ort.min.js.')); };
      document.head.appendChild(s);
    });
  }

  function updateAudioAiStatusUI() {
    if (!appBridge || !appBridge.isCEP || !audioAiEngine) return;
    try {
      var st = audioAiEngine.getAudioAiStatus();
      var tier = $('harmoModelSelect') ? $('harmoModelSelect').value : 'pro';
      var modelOk = tier === 'base' ? st.harmoBaseReady : st.harmoProReady;
      if ($('harmoStatusText')) {
        $('harmoStatusText').textContent = (st.ortReady && modelOk)
          ? '🟢 HarmoChrono (' + tier.toUpperCase() + ') đã sẵn sàng 100% Offline!'
          : '⚪ Chưa tải HarmoChrono (' + tier.toUpperCase() + ') — bấm "⬇️ Tải HarmoChrono" (1 lần duy nhất).';
      }
      if ($('musicSepStatusText')) {
        $('musicSepStatusText').textContent = st.mdxReady
          ? '🟢 Demucs Tách Nhạc chuyên sâu đã sẵn sàng!'
          : 'Chế độ Nhanh sẵn sàng (bấm "⬇️ Cài Demucs" nếu muốn tách nhạc hát/beat mạnh).';
      }
      if ($('speakerSepStatusText')) {
        $('speakerSepStatusText').textContent = st.speakerReady
          ? '🟢 Module Tách Từng Giọng đã sẵn sàng!'
          : 'Chưa cài Module Tách Từng Giọng (chỉ tải khi bạn bấm cài).';
      }
    } catch (_) {}
  }

  var audioAiPreviewPlayer = null;
  var audioAiPreviewActivePath = '';

  function showAudioAiResults(files, outDir, startSec) {
    tkState.audioAiLastOutDir = outDir || '';
    var card = $('audioAiResultsCard');
    var list = $('audioAiResultsList');
    if (!card || !list) return;
    card.style.display = files.length ? 'block' : 'none';
    list.innerHTML = '';

    files.forEach(function (fp) {
      var row = document.createElement('div');
      row.className = 'audio-ai-res-row';

      var nameEl = document.createElement('code');
      nameEl.style.wordBreak = 'break-all';
      nameEl.textContent = nodePath ? nodePath.basename(fp) : fp;

      var acts = document.createElement('div');
      acts.className = 'recent-actions';

      var playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'mini-btn';
      playBtn.textContent = '▶ Nghe';
      playBtn.addEventListener('click', function () {
        if (audioAiPreviewPlayer && audioAiPreviewActivePath === fp && !audioAiPreviewPlayer.paused) {
          audioAiPreviewPlayer.pause();
          playBtn.textContent = '▶ Nghe';
          return;
        }
        if (audioAiPreviewPlayer) {
          try { audioAiPreviewPlayer.pause(); } catch (_) {}
        }
        list.querySelectorAll('.audio-ai-play-btn').forEach(function (b) { b.textContent = '▶ Nghe'; });
        var fileUrl = 'file://' + String(fp).replace(/\\/g, '/');
        audioAiPreviewPlayer = new Audio(fileUrl);
        audioAiPreviewActivePath = fp;
        playBtn.textContent = '⏸ Dừng';
        audioAiPreviewPlayer.onended = function () { playBtn.textContent = '▶ Nghe'; };
        audioAiPreviewPlayer.play().catch(function () { playBtn.textContent = '▶ Nghe'; });
      });
      playBtn.classList.add('audio-ai-play-btn');

      var tlBtn = document.createElement('button');
      tlBtn.type = 'button';
      tlBtn.className = 'mini-btn';
      tlBtn.title = 'Chèn riêng file này lên Timeline';
      tlBtn.textContent = '+TL';
      tlBtn.addEventListener('click', async function () {
        if (!appBridge.isCEP) return;
        var baseTrack = Number($('audioAiTargetTrackInput') && $('audioAiTargetTrackInput').value) || 2;
        var durs = [];
        try {
          var binsDur = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
          durs.push(await mediaEngine.getFileDurationSec(binsDur.ffprobe, fp));
        } catch (_) {
          durs.push(0);
        }
        var r = await appBridge.evalPremiere(
          'dowstreamInsertAudioAiTracks(' + JSON.stringify(JSON.stringify({
            files: [fp],
            durationsSec: durs,
            startSec: Number(startSec) || 0,
            baseTrackNumber: baseTrack,
            muteOriginalClips: false
          })) + ')'
        );
        if (r && r.ok) {
          appBridge.showToast('📥 Đã chèn lên ' + (r.tracks || []).join(', ') + '!', 'success');
        } else {
          appBridge.showToast((r && r.error) || 'Không thể chèn file âm thanh lên Timeline.', 'error');
        }
      });

      acts.appendChild(playBtn);
      acts.appendChild(tlBtn);
      row.appendChild(nameEl);
      row.appendChild(acts);
      list.appendChild(row);
    });
  }

  async function prepareAudioAiSource(outDir) {
    var mode = $('audioAiSourceMode') ? $('audioAiSourceMode').value : 'timeline';
    var bins = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
    var fs = appBridge.nodeRequire('fs');
    fs.mkdirSync(outDir, { recursive: true });
    var srcWav = nodePath.join(outDir, 'Source_48k.wav');

    if (mode === 'file' || (!appBridge.isCEP && tkState.audioAiFilePath)) {
      if (!tkState.audioAiFilePath) {
        throw new Error('Hãy kéo thả hoặc bấm "📂 Chọn File" âm thanh/video trước.');
      }
      await audioAiEngine.extractAudioToWav48k({
        inputPath: tkState.audioAiFilePath,
        ffmpegPath: bins.ffmpeg,
        outWavPath: srcWav
      });
      var base = nodePath.basename(tkState.audioAiFilePath, nodePath.extname(tkState.audioAiFilePath)).replace(/[^\w\-]+/g, '_');
      return { wavPath: srcWav, baseName: base || 'Audio', startSec: 0, fromTimeline: false, ffmpegPath: bins.ffmpeg, nodePath: bins.node || '' };
    }

    var info = await appBridge.evalPremiere(
      'dowstreamGetAudioForSubtitles(' + JSON.stringify(JSON.stringify({ scope: 'selected', trackNumber: 1, inOutOnly: false })) + ')'
    );
    if (!info || !info.ok || !info.clips || !info.clips.length) {
      throw new Error((info && info.error) || 'Hãy chọn 1 hoặc nhiều clip Audio trên Timeline (hoặc đổi nguồn sang File từ máy).');
    }
    await speechEngine.buildTimelineAudioMix({
      clips: info.clips,
      ffmpegPath: bins.ffmpeg,
      outWavPath: srcWav,
      originSec: info.originSec || 0,
      sampleRate: 48000,
      onWarning: function (msg) { appBridge.showToast(msg, 'info'); }
    });
    return { wavPath: srcWav, baseName: 'TimelineAudio', startSec: info.originSec || 0, fromTimeline: true, ffmpegPath: bins.ffmpeg, nodePath: bins.node || '' };
  }

  async function maybeInsertAudioAiToTimeline(files, startSec) {
    var shouldInsert = $('audioAiInsertTimelineCheck') && $('audioAiInsertTimelineCheck').checked;
    if (!shouldInsert || !appBridge.isCEP || !files.length) return;
    var baseTrack = Number($('audioAiTargetTrackInput') && $('audioAiTargetTrackInput').value) || 2;
    var muteOrig = $('audioAiMuteOrigCheck') ? $('audioAiMuteOrigCheck').checked : false;
    var durs = [];
    try {
      var binsDur = mediaEngine.resolveBinaries(appBridge.getExtensionRoot());
      for (var i = 0; i < files.length; i++) {
        durs.push(await mediaEngine.getFileDurationSec(binsDur.ffprobe, files[i]));
      }
    } catch (_) {}
    var res = await appBridge.evalPremiere(
      'dowstreamInsertAudioAiTracks(' + JSON.stringify(JSON.stringify({
        files: files,
        durationsSec: durs,
        startSec: startSec,
        baseTrackNumber: baseTrack,
        muteOriginalClips: muteOrig
      })) + ')'
    );
    if (res && res.ok) {
      appBridge.showToast('✅ Đã chèn ' + res.inserted + ' track lên ' + (res.tracks || []).join(', ') + '!', 'success');
    } else {
      appBridge.showToast((res && res.error) || 'Không thể chèn track AI lên Timeline.', 'error');
    }
  }

  function initAudioAiTab() {
    if (!$('subtab-audioai')) return;

    if ($('harmoWetRange')) {
      $('harmoWetRange').addEventListener('input', function () {
        if ($('harmoWetLabel')) $('harmoWetLabel').textContent = $('harmoWetRange').value + '%';
      });
    }
    document.querySelectorAll('.harmo-preset-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var wet = btn.getAttribute('data-wet') || '85';
        if ($('harmoWetRange')) $('harmoWetRange').value = wet;
        if ($('harmoWetLabel')) $('harmoWetLabel').textContent = wet + '%';
      });
    });
    if ($('harmoModelSelect')) {
      $('harmoModelSelect').addEventListener('change', updateAudioAiStatusUI);
    }

    // Drag & Drop or Browse external file
    var dropZone = $('audioAiDropZone');
    if (dropZone) {
      dropZone.addEventListener('dragover', function (e) {
        e.preventDefault();
        dropZone.classList.add('drag-active');
      });
      dropZone.addEventListener('dragleave', function () {
        dropZone.classList.remove('drag-active');
      });
      dropZone.addEventListener('drop', function (e) {
        e.preventDefault();
        dropZone.classList.remove('drag-active');
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length && files[0].path) {
          tkState.audioAiFilePath = files[0].path;
          if ($('audioAiSourceMode')) $('audioAiSourceMode').value = 'file';
          if ($('audioAiFileLabel')) $('audioAiFileLabel').textContent = nodePath.basename(files[0].path);
          appBridge.showToast('📥 Đã nạp file: ' + nodePath.basename(files[0].path), 'info');
        }
      });
    }
    if ($('audioAiBrowseBtn')) {
      $('audioAiBrowseBtn').addEventListener('click', function () {
        if (appBridge.hasNode && appBridge.pickFileOrFolder) {
          appBridge.pickFileOrFolder({ mode: 'file', prompt: 'Chọn file âm thanh hoặc video cần lọc ồn / tách nhạc' }, function (picked) {
            if (picked) {
              tkState.audioAiFilePath = picked;
              if ($('audioAiSourceMode')) $('audioAiSourceMode').value = 'file';
              if ($('audioAiFileLabel')) $('audioAiFileLabel').textContent = nodePath.basename(picked);
            }
          });
        }
      });
    }

    if ($('openAudioAiFolderBtn')) {
      $('openAudioAiFolderBtn').addEventListener('click', function () {
        if (tkState.audioAiLastOutDir && appBridge.openPath) {
          appBridge.openPath(tkState.audioAiLastOutDir);
        }
      });
    }

    if ($('setupHarmoBtn')) {
      $('setupHarmoBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) {
          appBridge.showToast('Cài đặt chạy khi mở trong Premiere Pro.', 'info');
          return;
        }
        var btn = $('setupHarmoBtn');
        var tier = $('harmoModelSelect') ? $('harmoModelSelect').value : 'pro';
        btn.disabled = true;
        try {
          await audioAiEngine.setupHarmoChrono({
            modelTier: tier,
            onProgress: function (msg) { if ($('harmoStatusText')) $('harmoStatusText').textContent = msg; }
          });
          updateAudioAiStatusUI();
          appBridge.showToast('🟢 Đã cài xong HarmoChrono (' + tier.toUpperCase() + ')!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Tải HarmoChrono thất bại.', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($('runHarmoBtn')) {
      $('runHarmoBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) {
          appBridge.showToast('[Giả lập] Đã lọc tạp âm HarmoChrono!', 'success');
          return;
        }
        var btn = $('runHarmoBtn');
        btn.disabled = true;
        var oldTxt = btn.textContent;
        btn.textContent = '⏳ Đang lọc âm thanh HarmoChrono...';
        try {
          var os = appBridge.nodeRequire('os');
          var stamp = Date.now();
          var outDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'AudioAI', 'Harmo_' + stamp);
          var src = await prepareAudioAiSource(outDir);
          var tier = $('harmoModelSelect') ? $('harmoModelSelect').value : 'pro';
          var wetStr = $('harmoWetRange') ? $('harmoWetRange').value : '';
          var wetRaw = wetStr !== '' ? Number(wetStr) : NaN;
          var wet = Math.max(0, Math.min(1, (isFinite(wetRaw) ? wetRaw : 85) / 100));
          var warmth = $('harmoWarmthCheck') ? $('harmoWarmthCheck').checked : false;
          var twoTrack = $('harmoOutputModeSelect') && $('harmoOutputModeSelect').value === 'voice_and_residual';

          var st = audioAiEngine.getAudioAiStatus();
          if (!st.ortReady || !(tier === 'base' ? st.harmoBaseReady : st.harmoProReady)) {
            btn.textContent = '⬇️ Đang tải HarmoChrono lần đầu...';
            await audioAiEngine.setupHarmoChrono({
              modelTier: tier,
              onProgress: function (m) { if ($('harmoStatusText')) $('harmoStatusText').textContent = m; }
            });
            st = audioAiEngine.getAudioAiStatus();
          }

          var cleanWav = nodePath.join(outDir, src.baseName + '_VoiceClean.wav');
          var resWav = twoTrack ? nodePath.join(outDir, src.baseName + '_NoiseResidual.wav') : null;

          var highpassHz = Number($('harmoHighpassSelect') && $('harmoHighpassSelect').value) || 0;
          var presenceDb = Number($('harmoPresenceInput') && $('harmoPresenceInput').value) || 0;
          var loudnessMode = ($('harmoLoudnessSelect') && $('harmoLoudnessSelect').value) || 'none';

          await audioAiEngine.runHarmoChronoAsync({
            inputWav: src.wavPath,
            outCleanWav: cleanWav,
            outResidualWav: resWav,
            modelTier: tier,
            wetRatio: wet,
            warmth: warmth,
            highpassHz: highpassHz,
            presenceDb: presenceDb,
            loudnessMode: loudnessMode,
            ffmpegPath: src.ffmpegPath,
            nodePath: src.nodePath || mediaEngine.resolveBinaries(appBridge.getExtensionRoot()).node || '',
            loadOrtFallback: function () { return loadOrtWebRuntime(st.paths.ortJs); },
            onProgress: function (pct) { btn.textContent = '⏳ Đang lọc HarmoChrono: ' + pct + '%'; }
          });

          var outs = [cleanWav];
          if (resWav) outs.push(resWav);
          showAudioAiResults(outs, outDir, src.startSec);
          await maybeInsertAudioAiToTimeline(outs, src.startSec);
          updateAudioAiStatusUI();
          appBridge.showToast('✨ Lọc tạp âm HarmoChrono hoàn tất!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Lọc âm thanh thất bại.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = oldTxt;
        }
      });
    }

    if ($('setupMusicSepBtn')) {
      $('setupMusicSepBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) return;
        var btn = $('setupMusicSepBtn');
        btn.disabled = true;
        try {
          await audioAiEngine.setupMusicSeparation({
            onProgress: function (m) { if ($('musicSepStatusText')) $('musicSepStatusText').textContent = m; }
          });
          updateAudioAiStatusUI();
          appBridge.showToast('🟢 Đã cài xong Demucs Tách Nhạc!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Cài Demucs thất bại.', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($('runMusicSepBtn')) {
      $('runMusicSepBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) {
          appBridge.showToast('[Giả lập] Đã tách 2 track Nhạc & Voice!', 'success');
          return;
        }
        var btn = $('runMusicSepBtn');
        btn.disabled = true;
        var oldTxt = btn.textContent;
        btn.textContent = '⏳ Đang tách Nhạc & Voice...';
        try {
          var os = appBridge.nodeRequire('os');
          var outDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'AudioAI', 'MusicSep_' + Date.now());
          var src = await prepareAudioAiSource(outDir);
          var mode = $('musicSepModeSelect') ? $('musicSepModeSelect').value : 'fast';
          var cleanVocal = $('musicCleanVocalCheck') ? $('musicCleanVocalCheck').checked : true;
          var outs = [];

          if (mode === 'demucs') {
            var sep = await audioAiEngine.runMusicSeparation({
              inputWav: src.wavPath,
              outDir: outDir,
              ffmpegPath: src.ffmpegPath,
              onProgress: function (m) { if ($('musicSepStatusText')) $('musicSepStatusText').textContent = m; }
            });
            if (cleanVocal && sep.vocalsWav) {
              var st = audioAiEngine.getAudioAiStatus();
              var mTier = $('harmoModelSelect') ? $('harmoModelSelect').value : 'base';
              if (!st.ortReady || !(mTier === 'base' ? st.harmoBaseReady : st.harmoProReady)) {
                await audioAiEngine.setupHarmoChrono({ modelTier: mTier });
                st = audioAiEngine.getAudioAiStatus();
              }
              var vClean = nodePath.join(outDir, src.baseName + '_Vocals_Clean.wav');
              await audioAiEngine.runHarmoChronoAsync({
                inputWav: sep.vocalsWav,
                outCleanWav: vClean,
                modelTier: mTier,
                wetRatio: 0.85,
                ffmpegPath: src.ffmpegPath,
                nodePath: src.nodePath || mediaEngine.resolveBinaries(appBridge.getExtensionRoot()).node || '',
                loadOrtFallback: function () { return loadOrtWebRuntime(st.paths.ortJs); }
              });
              outs.push(vClean);
            } else if (sep.vocalsWav) {
              outs.push(sep.vocalsWav);
            }
            if (sep.musicWav) outs.push(sep.musicWav);
          } else {
            var st2 = audioAiEngine.getAudioAiStatus();
            var mTier2 = $('harmoModelSelect') ? $('harmoModelSelect').value : 'base';
            if (!st2.ortReady || !(mTier2 === 'base' ? st2.harmoBaseReady : st2.harmoProReady)) {
              await audioAiEngine.setupHarmoChrono({ modelTier: mTier2 });
              st2 = audioAiEngine.getAudioAiStatus();
            }
            var vOut = nodePath.join(outDir, src.baseName + '_Voice.wav');
            var mOut = nodePath.join(outDir, src.baseName + '_Music_BG.wav');
            await audioAiEngine.runHarmoChronoAsync({
              inputWav: src.wavPath,
              outCleanWav: vOut,
              outResidualWav: mOut,
              modelTier: mTier2,
              wetRatio: 1.0,
              ffmpegPath: src.ffmpegPath,
              nodePath: src.nodePath || mediaEngine.resolveBinaries(appBridge.getExtensionRoot()).node || '',
              loadOrtFallback: function () { return loadOrtWebRuntime(st2.paths.ortJs); }
            });
            outs = [vOut, mOut];
          }

          showAudioAiResults(outs, outDir, src.startSec);
          await maybeInsertAudioAiToTimeline(outs, src.startSec);
          appBridge.showToast('🎵 Đã tách xong Voice & Nhạc nền!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Tách nhạc thất bại.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = oldTxt;
        }
      });
    }

    if ($('setupSpeakerSepBtn')) {
      $('setupSpeakerSepBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) return;
        var btn = $('setupSpeakerSepBtn');
        btn.disabled = true;
        try {
          await audioAiEngine.setupSpeakerSeparation({
            onProgress: function (m) { if ($('speakerSepStatusText')) $('speakerSepStatusText').textContent = m; }
          });
          updateAudioAiStatusUI();
          appBridge.showToast('🟢 Đã cài xong Module Tách Từng Giọng!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Cài Module Tách Từng Giọng thất bại.', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($('runSpeakerSepBtn')) {
      $('runSpeakerSepBtn').addEventListener('click', async function () {
        if (!appBridge.isCEP || !audioAiEngine) {
          appBridge.showToast('[Giả lập] Đã tách thành Voice 1 & Voice 2!', 'success');
          return;
        }
        var btn = $('runSpeakerSepBtn');
        btn.disabled = true;
        var oldTxt = btn.textContent;
        btn.textContent = '⏳ Đang tách từng giọng...';
        try {
          var os = appBridge.nodeRequire('os');
          var outDir = nodePath.join(os.homedir(), process.platform === 'win32' ? 'Videos' : 'Movies', 'SwiftEdit', 'AudioAI', 'Speakers_' + Date.now());
          var src = await prepareAudioAiSource(outDir);
          var outs = await audioAiEngine.runSpeakerSeparation({
            inputWav: src.wavPath,
            outDir: outDir,
            ffmpegPath: src.ffmpegPath,
            onProgress: function (m) { if ($('speakerSepStatusText')) $('speakerSepStatusText').textContent = m; }
          });
          showAudioAiResults(outs, outDir, src.startSec);
          await maybeInsertAudioAiToTimeline(outs, src.startSec);
          appBridge.showToast('🗣️ Đã tách xong ' + outs.length + ' giọng nói riêng!', 'success');
        } catch (err) {
          appBridge.showToast(err.message || 'Tách giọng thất bại.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = oldTxt;
        }
      });
    }

    updateAudioAiStatusUI();
  }

  function initToolkitMasonryColumns() {
    var grids = Array.prototype.slice.call(document.querySelectorAll('#tab-toolkit .toolkit-grid'));
    if (!grids.length) return;

    var getColCount = function (grid) {
      var layout = document.body.getAttribute('data-layout') || 'auto';
      var w = window.innerWidth || 900;
      if (w < 720 || layout === '1x1') return 1;
      if (grid.classList.contains('subtitles-grid') && layout === 'auto') return 1;
      if (layout === '1x3' && w >= 980) return 3;
      return 2;
    };

    var relayoutAll = function () {
      grids.forEach(function (grid) {
        if (!grid._dsOrigCards) {
          grid._dsOrigCards = Array.prototype.slice.call(grid.children).filter(function (el) {
            return el.classList && el.classList.contains('tool-card');
          });
        }
        var cards = grid._dsOrigCards;
        if (cards.length <= 1) return;
        var numCols = Math.min(cards.length, getColCount(grid));
        if (grid._dsCurCols === numCols) return;
        grid._dsCurCols = numCols;

        // Clear old column wrappers without destroying cards
        while (grid.firstChild) grid.removeChild(grid.firstChild);
        if (numCols <= 1) {
          cards.forEach(function (c) { grid.appendChild(c); });
          return;
        }
        var cols = [];
        for (var i = 0; i < numCols; i++) {
          var colEl = document.createElement('div');
          colEl.className = 'toolkit-col';
          grid.appendChild(colEl);
          cols.push(colEl);
        }
        cards.forEach(function (c, idx) {
          cols[idx % numCols].appendChild(c);
        });
      });
    };

    relayoutAll();
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(relayoutAll, 80);
    });
    if (typeof MutationObserver !== 'undefined') {
      var obs = new MutationObserver(function () { relayoutAll(); });
      obs.observe(document.body, { attributes: true, attributeFilter: ['data-layout'] });
    }
  }

  function initCollapsibleToolCards() {
    var STORAGE_KEY = 'swiftedit.collapsedCards.v1';
    var savedMap = {};
    try { savedMap = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch (_) { savedMap = {}; }

    var saveMap = function () {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(savedMap)); } catch (_) {}
    };

    var cards = document.querySelectorAll('#tab-toolkit .tool-card');
    cards.forEach(function (card, idx) {
      if (!card || card.tagName === 'DETAILS') return;
      var header = card.firstElementChild;
      if (!header) return;
      if (!header.classList.contains('tool-card-title') && !header.classList.contains('jobs-queue-header')) return;

      var titleText = (header.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48);
      var pane = card.closest('.toolkit-pane');
      var cardId = (pane ? pane.id : 'pane') + '::' + idx + '::' + titleText;
      card.setAttribute('data-card-key', cardId);

      header.classList.add('tool-card-header-wrap');
      var chev = document.createElement('span');
      chev.className = 'tool-card-chevron';
      chev.textContent = '▾';
      header.appendChild(chev);

      if (savedMap[cardId]) {
        card.classList.add('collapsed');
      }

      header.addEventListener('click', function (e) {
        if (e.target.closest('button, input, select, a, label')) return;
        var isNowCollapsed = card.classList.toggle('collapsed');
        savedMap[cardId] = isNowCollapsed;
        saveMap();
      });
    });

    var toggleAllBtn = $('toggleAllCardsBtn');
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener('click', function () {
        var activePane = document.querySelector('#tab-toolkit .toolkit-pane.active');
        if (!activePane) return;
        var paneCards = activePane.querySelectorAll('.tool-card[data-card-key]');
        if (!paneCards.length) return;
        var anyOpen = false;
        paneCards.forEach(function (c) {
          if (!c.classList.contains('collapsed')) anyOpen = true;
        });
        paneCards.forEach(function (c) {
          var k = c.getAttribute('data-card-key');
          if (anyOpen) {
            c.classList.add('collapsed');
            savedMap[k] = true;
          } else {
            c.classList.remove('collapsed');
            savedMap[k] = false;
          }
        });
        saveMap();
        toggleAllBtn.textContent = anyOpen ? '▸ Mở hết' : '▾ Thu gọn hết';
      });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    appBridge = window.DowStreamApp;
    if (!appBridge) return;
    try { initNodeModules(); } catch (e) { console.error(e); }
    try {
      tkState.maskTemplatePath = localStorage.getItem(MASK_TPL_KEY) || '';
      if ($('maskTemplateInput')) $('maskTemplateInput').value = tkState.maskTemplatePath;
      if ($('mogrtPathInput')) $('mogrtPathInput').value = localStorage.getItem(MOGRT_TPL_KEY) || '';
    } catch (_) {}
    try { loadLookGalleryAndLuts(); } catch (e) { console.error(e); }
    try { refreshHotkeysList(); } catch (e) { console.error(e); }
    try { bindToolkitEvents(); } catch (e) { console.error(e); }
    try { initEaseFlowUI(); } catch (e) { console.error(e); }
    try { initAudioAiTab(); } catch (e) { console.error(e); }
    try { initHotkeyActionPicker(); } catch (e) { console.error(e); }
    try { initHotkeyBindingUI(); } catch (e) { console.error(e); }
    try { initCollapsibleToolCards(); } catch (e) { console.error(e); }
    try { initToolkitMasonryColumns(); } catch (e) { console.error(e); }
    try { startNativeHotkeyDaemon(); } catch (e) { console.error(e); }
  });
})();
