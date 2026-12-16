/**
 * DowStream ExtendScript host for Adobe Premiere Pro (ES3 compatible).
 * Handles bin management, safe file import, and playhead timeline insertion.
 */

function _dsEscapeJson(str) {
  if (str === null || str === undefined) {
    return '""';
  }
  var raw = String(str);
  var out = '"';
  for (var i = 0; i < raw.length; i++) {
    var ch = raw.charAt(i);
    var code = raw.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code === 8) out += '\\b';
    else if (code === 9) out += '\\t';
    else if (code === 10) out += '\\n';
    else if (code === 12) out += '\\f';
    else if (code === 13) out += '\\r';
    else if (code < 32 || code === 0x2028 || code === 0x2029) {
      var hex = code.toString(16);
      while (hex.length < 4) hex = '0' + hex;
      out += '\\u' + hex;
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function _dsJsonResult(obj) {
  var parts = [];
  for (var k in obj) {
    if (obj.hasOwnProperty(k)) {
      var val = obj[k];
      var encoded;
      if (typeof val === 'boolean' || typeof val === 'number') {
        encoded = String(val);
      } else {
        encoded = _dsEscapeJson(val);
      }
      parts.push(_dsEscapeJson(k) + ':' + encoded);
    }
  }
  return '{' + parts.join(',') + '}';
}

function _dsNormalizePath(p) {
  if (!p) {
    return '';
  }
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '');
}

function _dsFindOrCreateBin(binName) {
  var root = app.project.rootItem;
  var name = binName || 'DowStream Downloads';
  var i;
  for (i = 0; i < root.children.numItems; i++) {
    var child = root.children[i];
    if (child && child.type === ProjectItemType.BIN && child.name === name) {
      return child;
    }
  }
  return root.createBin(name);
}

function _dsFindItemByPath(parentItem, targetPath) {
  var normTarget = _dsNormalizePath(targetPath);
  var i;
  for (i = 0; i < parentItem.children.numItems; i++) {
    var child = parentItem.children[i];
    if (!child) {
      continue;
    }
    if (child.type === ProjectItemType.BIN) {
      var nested = _dsFindItemByPath(child, targetPath);
      if (nested) {
        return nested;
      }
    } else if (child.getMediaPath) {
      var mediaPath = _dsNormalizePath(child.getMediaPath());
      if (mediaPath === normTarget) {
        return child;
      }
    }
  }
  return null;
}

function _dsIsAudioOnly(filePath) {
  var lower = String(filePath).toLowerCase();
  return /\.(wav|mp3|m4a|aac|flac|ogg|aiff|aif|wma)$/.test(lower);
}

function _dsFindAvailableTrack(tracks, ticks) {
  var i, j;
  var pos = Number(ticks);
  for (i = 0; i < tracks.numTracks; i++) {
    var track = tracks[i];
    if (track.isLocked && track.isLocked()) {
      continue;
    }
    var occupied = false;
    if (track.clips) {
      for (j = 0; j < track.clips.numItems; j++) {
        var clip = track.clips[j];
        var startTicks = Number(clip.start.ticks);
        var endTicks = Number(clip.end.ticks);
        if (pos >= startTicks && pos < endTicks) {
          occupied = true;
          break;
        }
      }
    }
    if (!occupied) {
      return track;
    }
  }
  return tracks.numTracks > 0 ? tracks[0] : null;
}

function dowstreamGetProjectInfo() {
  try {
    if (!app || !app.project) {
      return _dsJsonResult({ ok: false, error: 'No active Premiere Pro project' });
    }
    var projectPath = app.project.path || '';
    var projectDir = '';
    if (projectPath) {
      var f = new File(projectPath);
      if (f && f.parent) {
        projectDir = f.parent.fsName;
      }
    }
    var seq = app.project.activeSequence;
    return _dsJsonResult({
      ok: true,
      projectName: app.project.name || '',
      projectPath: projectPath,
      projectDir: projectDir,
      hasActiveSequence: Boolean(seq),
      sequenceName: seq ? seq.name : ''
    });
  } catch (e) {
    return _dsJsonResult({ ok: false, error: String(e) });
  }
}

function dowstreamImportFile(filePath, binName) {
  try {
    if (!app || !app.project) {
      return _dsJsonResult({ ok: false, error: 'Ch\u01b0a m\u1edf Project trong Premiere Pro' });
    }
    var fileObj = new File(filePath);
    if (!fileObj.exists) {
      return _dsJsonResult({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y file: ' + filePath });
    }
    var existing = _dsFindItemByPath(app.project.rootItem, filePath);
    if (existing) {
      return _dsJsonResult({
        ok: true,
        alreadyExisted: true,
        name: existing.name,
        mediaPath: filePath
      });
    }

    var targetBin = _dsFindOrCreateBin(binName || 'DowStream Downloads');
    var success = app.project.importFiles([filePath], true, targetBin, false);
    if (!success) {
      return _dsJsonResult({ ok: false, error: 'Premiere t\u1eeb ch\u1ed1i import file n\u00e0y' });
    }

    var imported = _dsFindItemByPath(targetBin, filePath) || _dsFindItemByPath(app.project.rootItem, filePath);
    return _dsJsonResult({
      ok: true,
      alreadyExisted: false,
      name: imported ? imported.name : fileObj.name,
      mediaPath: filePath
    });
  } catch (e) {
    return _dsJsonResult({ ok: false, error: String(e) });
  }
}

function dowstreamInsertAtPlayhead(filePath, binName) {
  try {
    if (!app || !app.project) {
      return _dsJsonResult({ ok: false, error: 'Ch\u01b0a m\u1edf Project trong Premiere Pro' });
    }
    var importResStr = dowstreamImportFile(filePath, binName);
    var item = _dsFindItemByPath(app.project.rootItem, filePath);
    if (!item) {
      return importResStr;
    }

    var seq = app.project.activeSequence;
    if (!seq) {
      return _dsJsonResult({
        ok: true,
        importedOnly: true,
        warning: '\u0110\u00e3 import v\u00e0o Bin nh\u01b0ng ch\u01b0a c\u00f3 Sequence n\u00e0o \u0111ang m\u1edf',
        name: item.name
      });
    }

    var playhead = seq.getPlayerPosition();
    var audioOnly = _dsIsAudioOnly(filePath);
    var targetTrack = audioOnly
      ? _dsFindAvailableTrack(seq.audioTracks, playhead.ticks)
      : _dsFindAvailableTrack(seq.videoTracks, playhead.ticks);

    if (!targetTrack) {
      return _dsJsonResult({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y track ph\u00f9 h\u1ee3p trong Sequence' });
    }

    targetTrack.overwriteClip(item, playhead);
    return _dsJsonResult({
      ok: true,
      inserted: true,
      audioOnly: audioOnly,
      trackName: targetTrack.name || '',
      sequenceName: seq.name,
      name: item.name
    });
  } catch (e) {
    return _dsJsonResult({ ok: false, error: String(e) });
  }
}

/**
 * DowStream Edit Toolkit for Adobe Premiere Pro (ES3 ExtendScript).
 * Loaded automatically by host.jsx.
 */

var _ET_TICKS_PER_SEC = 254016000000;

function _etParseJson(raw) {
  if (!raw) return {};
  if (typeof JSON !== 'undefined' && JSON.parse) {
    try { return JSON.parse(raw); } catch (_err) {}
  }
  try {
    return eval('(' + raw + ')');
  } catch (_err) {
    return {};
  }
}

function _etStringify(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') {
    return isFinite(val) ? String(val) : '0';
  }
  if (typeof val === 'string') {
    return _dsEscapeJson(val);
  }
  if (val instanceof Array) {
    var arr = [];
    for (var i = 0; i < val.length; i++) {
      arr.push(_etStringify(val[i]));
    }
    return '[' + arr.join(',') + ']';
  }
  if (typeof val === 'object') {
    var parts = [];
    for (var k in val) {
      if (val.hasOwnProperty(k)) {
        parts.push(_dsEscapeJson(k) + ':' + _etStringify(val[k]));
      }
    }
    return '{' + parts.join(',') + '}';
  }
  return '""';
}

function _etMakeTime(seconds) {
  var t = new Time();
  t.seconds = Math.max(0, Number(seconds) || 0);
  return t;
}

function _etEnsureQE() {
  try {
    app.enableQE();
    return qe && qe.project ? qe.project.getActiveSequence() : null;
  } catch (_err) {
    return null;
  }
}

function _etGetQeTrackItem(qeSeq, isAudio, trackIndex, clipStartTicks) {
  if (!qeSeq) return null;
  try {
    var qeTrack = isAudio ? qeSeq.getAudioTrackAt(trackIndex) : qeSeq.getVideoTrackAt(trackIndex);
    if (!qeTrack) return null;
    for (var i = 0; i < qeTrack.numItems; i++) {
      var item = qeTrack.getItemAt(i);
      if (item && item.start && String(item.start.ticks) === String(clipStartTicks)) {
        return item;
      }
    }
    // Fallback by closest start seconds
    var targetSec = Number(clipStartTicks) / _ET_TICKS_PER_SEC;
    for (var j = 0; j < qeTrack.numItems; j++) {
      var cand = qeTrack.getItemAt(j);
      if (cand && cand.start && Math.abs(Number(cand.start.secs) - targetSec) < 0.05) {
        return cand;
      }
    }
  } catch (_err) {}
  return null;
}

function _etGetSelectedClips(seq, kind) {
  var list = [];
  var tracks = kind === 'audio' ? seq.audioTracks : seq.videoTracks;
  var selArray = seq.getSelection ? seq.getSelection() : [];
  var t, c, s;
  for (t = 0; t < tracks.numTracks; t++) {
    var tr = tracks[t];
    for (c = 0; c < tr.clips.numItems; c++) {
      var clip = tr.clips[c];
      if (!clip) continue;
      var selected = false;
      try {
        if (clip.isSelected && clip.isSelected()) selected = true;
      } catch (_err) {}
      if (!selected && selArray && selArray.length) {
        for (s = 0; s < selArray.length; s++) {
          if (selArray[s] === clip) {
            selected = true;
            break;
          }
        }
      }
      if (selected) {
        list.push({ clip: clip, trackIndex: t, track: tr });
      }
    }
  }
  return list;
}

function _etFindComponent(clip, names) {
  if (!clip || !clip.components) return null;
  for (var i = 0; i < clip.components.numItems; i++) {
    var comp = clip.components[i];
    if (!comp) continue;
    for (var k = 0; k < names.length; k++) {
      if (comp.matchName === names[k] || comp.displayName === names[k]) {
        return comp;
      }
    }
  }
  return null;
}

function _etFindProp(comp, names) {
  if (!comp || !comp.properties) return null;
  for (var i = 0; i < comp.properties.numItems; i++) {
    var prop = comp.properties[i];
    if (!prop) continue;
    for (var k = 0; k < names.length; k++) {
      if (prop.displayName === names[k] || prop.matchName === names[k]) {
        return prop;
      }
    }
  }
  return null;
}

function _etAddEffectIfMissing(qeSeq, entry, matchOrDisplayNames, effectDisplayName, isAudio) {
  var existing = _etFindComponent(entry.clip, matchOrDisplayNames);
  if (existing) return existing;
  if (!qeSeq) return null;

  var qeItem = _etGetQeTrackItem(qeSeq, Boolean(isAudio), entry.trackIndex, entry.clip.start.ticks);
  if (!qeItem) return null;

  var eff = isAudio
    ? qe.project.getAudioEffectByName(effectDisplayName)
    : qe.project.getVideoEffectByName(effectDisplayName);
  if (!eff) return null;

  if (isAudio) qeItem.addAudioEffect(eff);
  else qeItem.addVideoEffect(eff);

  return _etFindComponent(entry.clip, matchOrDisplayNames);
}

function _etSetPositionSmart(posProp, centerX, centerY, seqW, seqH) {
  if (!posProp) return;
  var cur = posProp.getValue();
  var isNormalized = (cur && cur.length >= 2 && Math.abs(cur[0]) <= 3.0 && Math.abs(cur[1]) <= 3.0);
  if (isNormalized) {
    posProp.setValue([centerX / seqW, centerY / seqH], true);
  } else {
    posProp.setValue([centerX, centerY], true);
  }
}

function _etGetClipResolution(clip, seqW, seqH) {
  try {
    if (clip && clip.projectItem) {
      var isSeq = false;
      try { isSeq = Boolean(clip.projectItem.isSequence && clip.projectItem.isSequence()); } catch (_) {}
      if (isSeq) {
        var nestSeq = _etFindSequenceByIdOrItem('', clip.projectItem);
        if (nestSeq && Number(nestSeq.frameSizeHorizontal) > 0 && Number(nestSeq.frameSizeVertical) > 0) {
          return { w: Number(nestSeq.frameSizeHorizontal), h: Number(nestSeq.frameSizeVertical) };
        }
      }
      if (clip.projectItem.getProjectMetadata) {
        var meta = String(clip.projectItem.getProjectMetadata() || '');
        var mInfo = meta.match(/VideoInfo[^>]*>\s*(\d{3,5})\s*x\s*(\d{3,5})/i) ||
          meta.match(/(\d{3,5})\s*x\s*(\d{3,5})/);
        if (mInfo) {
          var w = Number(mInfo[1]);
          var h = Number(mInfo[2]);
          if (w > 0 && h > 0) return { w: w, h: h };
        }
      }
    }
  } catch (_err) {}
  return { w: seqW, h: seqH };
}

function _etClearAllKeys(prop) {
  if (!prop || !prop.isTimeVarying || !prop.isTimeVarying()) return;
  prop.setTimeVarying(false);
}

/* =========================================================================
 * 1. ZOOM IN / ZOOM OUT / ROTATION KEYFRAMES
 * ========================================================================= */
function dowstreamApplyZoom(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence n\u00e0o tr\u00ean Timeline.' });

    var opts = _etParseJson(optionsJson);
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip video tr\u00ean Timeline.' });
    }

    var mode = opts.mode || 'full'; // full | start | end | static
    var direction = opts.direction || 'in'; // in | out
    var amountPct = Number(opts.amountPct);
    if (!isFinite(amountPct)) amountPct = 10;
    var durSec = Math.max(0.2, Number(opts.durationSec) || 2.0);
    var rotateDeg = Number(opts.rotateDeg) || 0;
    var doReset = Boolean(opts.reset);

    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var count = 0;

    for (var i = 0; i < selected.length; i++) {
      var clip = selected[i].clip;
      var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
      if (!motion) continue;

      var scaleProp = _etFindProp(motion, ['Scale']);
      var rotProp = _etFindProp(motion, ['Rotation']);
      var posProp = _etFindProp(motion, ['Position']);
      if (!scaleProp) continue;

      if (doReset) {
        if (scaleProp.isTimeVarying && scaleProp.isTimeVarying() && scaleProp.getKeys) {
          var sKeys = scaleProp.getKeys();
          var baseResetScale = (sKeys && sKeys.length > 0) ? scaleProp.getValueAtKey(sKeys[0]) : (Number(scaleProp.getValue()) || 100);
          _etClearAllKeys(scaleProp);
          scaleProp.setValue(baseResetScale, true);
        }
        if (rotProp && rotProp.isTimeVarying && rotProp.isTimeVarying() && rotProp.getKeys) {
          var rKeys = rotProp.getKeys();
          var baseResetRot = (rKeys && rKeys.length > 0) ? rotProp.getValueAtKey(rKeys[0]) : 0;
          _etClearAllKeys(rotProp);
          rotProp.setValue(baseResetRot, true);
        }
        count++;
        continue;
      }

      _etClearAllKeys(scaleProp);
      var baseScale = Number(scaleProp.getValue()) || 100;
      var targetScale = baseScale + amountPct;

      if (mode === 'static') {
        scaleProp.setValue(direction === 'out' ? Math.max(5, baseScale - amountPct) : targetScale, true);
        if (rotProp && rotateDeg !== 0) {
          _etClearAllKeys(rotProp);
          rotProp.setValue(rotateDeg, true);
        }
        count++;
        continue;
      }

      var inSec = Number(clip.inPoint.seconds);
      var outSec = Number(clip.outPoint.seconds);
      var tlDur = Math.max(0.04, (Number(clip.end.seconds) || 0) - (Number(clip.start.seconds) || 0));
      if (isNaN(inSec) || isNaN(outSec) || outSec <= inSec) {
        inSec = 0;
        outSec = tlDur;
      }

      var speed = 1;
      try {
        if (clip.getSpeed) {
          var sp = Math.abs(Number(clip.getSpeed()));
          if (sp > 0.001 && !isNaN(sp)) speed = sp;
        }
      } catch (_spErr) {}

      // On speed-changed (slow-mo / fast) clips, Premiere's ComponentParam keyframe timeline runs in speed-scaled time:
      // start = inPoint / speed, end = start + timelineDuration (== outPoint / speed).
      var tStart = inSec / speed;
      var tEnd = tStart + tlDur;

      if (mode === 'start') {
        tEnd = Math.min(tEnd, tStart + durSec);
      } else if (mode === 'end') {
        tStart = Math.max(tStart, tEnd - durSec);
      }

      var sFrom = direction === 'in' ? baseScale : targetScale;
      var sTo = direction === 'in' ? targetScale : baseScale;
      var rFrom = direction === 'in' ? 0 : rotateDeg;
      var rTo = direction === 'in' ? rotateDeg : 0;

      scaleProp.setTimeVarying(true);
      if (rotProp && rotateDeg !== 0) {
        _etClearAllKeys(rotProp);
        rotProp.setTimeVarying(true);
      }

      var keyStyle = opts.keyStyle || 'two'; // 'two' (start + end) | 'smooth'
      var steps = keyStyle === 'smooth' ? 12 : 1;
      for (var s = 0; s <= steps; s++) {
        var frac = s / steps;
        var ease = keyStyle === 'smooth' ? ((1 - Math.cos(Math.PI * frac)) / 2) : frac;
        var keyTime = _etMakeTime(tStart + (tEnd - tStart) * frac);
        var valScale = sFrom + (sTo - sFrom) * ease;
        scaleProp.addKey(keyTime);
        scaleProp.setValueAtKey(keyTime, valScale, true);
        if (keyStyle === 'two' && scaleProp.setInterpolationTypeAtKey) {
          try { scaleProp.setInterpolationTypeAtKey(keyTime, 5, 1); } catch (_err) {}
        }

        if (rotProp && rotateDeg !== 0) {
          var valRot = rFrom + (rTo - rFrom) * ease;
          rotProp.addKey(keyTime);
          rotProp.setValueAtKey(keyTime, valRot, true);
          if (keyStyle === 'two' && rotProp.setInterpolationTypeAtKey) {
            try { rotProp.setInterpolationTypeAtKey(keyTime, 5, 1); } catch (_err) {}
          }
        }
      }
      count++;
    }

    return _etStringify({ ok: true, updated: count });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 2. AUTO GRID / SPLIT-SCREEN LAYOUT (1x2, 2x2, 2x3, 3x3, NxM + GAP)
 * ========================================================================= */
function dowstreamApplyGridLayout(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence n\u00e0o.' });

    var opts = _etParseJson(optionsJson);
    var rows = Math.max(1, Math.min(6, Number(opts.rows) || 2));
    var cols = Math.max(1, Math.min(6, Number(opts.cols) || 2));
    var gap = Math.max(0, Math.min(60, Number(opts.gapPx) || 0));

    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y qu\u00e9t ch\u1ecdn c\u00e1c clip ch\u1ed3ng nhau tr\u00ean Timeline \u0111\u1ec3 chia khung.' });
    }

    var qeSeq = _etEnsureQE();
    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;

    var totalGapX = gap * (cols + 1);
    var totalGapY = gap * (rows + 1);
    var cellW = (seqW - totalGapX) / cols;
    var cellH = (seqH - totalGapY) / rows;
    var totalCells = rows * cols;

    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var clip = entry.clip;
      var slot = i % totalCells;
      var r = Math.floor(slot / cols);
      var c = slot % cols;

      var centerX = gap + c * (cellW + gap) + cellW / 2;
      var centerY = gap + r * (cellH + gap) + cellH / 2;

      var dim = _etGetClipResolution(clip, seqW, seqH);
      var scaleFactor = Math.max(cellW / dim.w, cellH / dim.h);
      var scalePct = scaleFactor * 100;

      var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
      if (motion) {
        var scaleProp = _etFindProp(motion, ['Scale']);
        var posProp = _etFindProp(motion, ['Position']);
        if (scaleProp) {
          _etClearAllKeys(scaleProp);
          scaleProp.setValue(scalePct, true);
        }
        if (posProp) {
          _etClearAllKeys(posProp);
          _etSetPositionSmart(posProp, centerX, centerY, seqW, seqH);
        }
      }

      var dispW = dim.w * scaleFactor;
      var dispH = dim.h * scaleFactor;
      var cropHorizPct = dispW > cellW + 0.5 ? (((dispW - cellW) / 2) / dispW) * 100 : 0;
      var cropVertPct = dispH > cellH + 0.5 ? (((dispH - cellH) / 2) / dispH) * 100 : 0;

      // Ensure Transform (AE.ADBE Geometry2) is placed ABOVE Crop so user can pan/zoom/stretch inside the fixed cell without breaking the grid
      var existingTransform = _etFindComponent(clip, ['AE.ADBE Geometry2', 'ADBE Geometry2', 'Transform']);
      var existingCrop = _etFindComponent(clip, ['AE.ADBE Crop', 'ADBE Crop', 'Crop']);
      if (!existingTransform && existingCrop && qeSeq) {
        try {
          var qItem = _etGetQeTrackItem(qeSeq, false, entry.trackIndex, clip.start.ticks);
          if (qItem && typeof qItem.numComponents === 'number') {
            for (var qcIdx = qItem.numComponents - 1; qcIdx >= 0; qcIdx--) {
              var qComp = qItem.getComponentAt(qcIdx);
              if (qComp && (qComp.name === 'Crop' || qComp.matchName === 'AE.ADBE Crop') && qComp.remove) {
                qComp.remove();
              }
            }
          }
        } catch (_) {}
      }

      _etAddEffectIfMissing(qeSeq, entry, ['AE.ADBE Geometry2', 'ADBE Geometry2', 'Transform'], 'Transform', false);
      var cropComp = _etAddEffectIfMissing(qeSeq, entry, ['AE.ADBE Crop', 'ADBE Crop', 'Crop'], 'Crop', false);
      if (cropComp) {
        var pLeft = _etFindProp(cropComp, ['Left']);
        var pRight = _etFindProp(cropComp, ['Right']);
        var pTop = _etFindProp(cropComp, ['Top']);
        var pBottom = _etFindProp(cropComp, ['Bottom']);
        if (pLeft) pLeft.setValue(cropHorizPct, true);
        if (pRight) pRight.setValue(cropHorizPct, true);
        if (pTop) pTop.setValue(cropVertPct, true);
        if (pBottom) pBottom.setValue(cropVertPct, true);
      }
    }

    return _etStringify({ ok: true, arranged: selected.length, grid: rows + 'x' + cols });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 3. COLOR SYNC BY SOURCE, 4 COLOR MEMORY SLOTS & AUTO-LABEL
 * ========================================================================= */
function _etReadComponentValues(comp) {
  var data = [];
  if (!comp || !comp.properties) return data;
  for (var i = 0; i < comp.properties.numItems; i++) {
    var p = comp.properties[i];
    if (!p) continue;
    try {
      var v = p.getValue();
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' || v instanceof Array) {
        data.push({
          idx: i,
          name: p.displayName || '',
          matchName: p.matchName || '',
          val: v
        });
      }
    } catch (_err) {}
    if (p.getColorValue) {
      try {
        var cv = p.getColorValue();
        if (cv && cv.length) {
          data.push({
            idx: i,
            name: p.displayName || '',
            matchName: p.matchName || '',
            colorVal: cv
          });
        }
      } catch (_cErr) {}
    }
  }
  return data;
}

function _etWriteComponentValues(comp, data) {
  if (!comp || !comp.properties || !data) return;
  for (var i = 0; i < data.length; i++) {
    var item = data[i];
    var prop = item.idx < comp.properties.numItems ? comp.properties[item.idx] : null;
    if (prop && item.matchName && prop.matchName && prop.matchName !== item.matchName) {
      prop = null;
    }
    if (!prop && item.name && (!prop || prop.displayName !== item.name)) {
      prop = _etFindProp(comp, item.matchName ? [item.matchName, item.name] : [item.name]);
    }
    if (prop) {
      var isLast = (i === data.length - 1);
      if (item.colorVal && prop.setColorValue) {
        try {
          prop.setColorValue(item.colorVal[0], item.colorVal[1], item.colorVal[2], item.colorVal[3], isLast);
        } catch (_ce) {}
      } else if (item.val !== undefined) {
        try { prop.setValue(item.val, isLast); } catch (_err) {}
      }
    }
  }
}

function dowstreamSyncColorBySource(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence n\u00e0o.' });

    var opts = _etParseJson(optionsJson);
    var fromPlayheadOnly = Boolean(opts.fromPlayheadOnly);
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip \u0111\u00e3 ch\u1ec9nh Lumetri Color l\u00e0m m\u1eabu.' });
    }

    var refClip = selected[0].clip;
    if (!refClip.projectItem) {
      return _etStringify({ ok: false, error: 'Clip m\u1eabu kh\u00f4ng c\u00f3 ProjectItem g\u1ed1c.' });
    }

    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var refLumetri = _etFindComponent(refClip, lumetriNames);
    if (!refLumetri) {
      return _etStringify({ ok: false, error: 'Clip m\u1eabu ch\u01b0a c\u00f3 hi\u1ec7u \u1ee9ng Lumetri Color.' });
    }

    var values = _etReadComponentValues(refLumetri);
    var refNodeId = refClip.projectItem.nodeId || '';
    var refPath = refClip.projectItem.getMediaPath ? refClip.projectItem.getMediaPath() : '';
    var playheadSec = Number(seq.getPlayerPosition().seconds) || 0;

    var qeSeq = _etEnsureQE();
    var synced = 0;

    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var tr = seq.videoTracks[t];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var cand = tr.clips[c];
        if (!cand || cand === refClip || !cand.projectItem) continue;
        if (fromPlayheadOnly && Number(cand.start.seconds) < playheadSec - 0.05) continue;

        var sameSource = (refNodeId && cand.projectItem.nodeId === refNodeId) ||
          (refPath && cand.projectItem.getMediaPath && cand.projectItem.getMediaPath() === refPath);
        if (!sameSource) continue;

        var targetLumetri = _etAddEffectIfMissing(
          qeSeq,
          { clip: cand, trackIndex: t },
          lumetriNames,
          'Lumetri Color',
          false
        );
        if (targetLumetri) {
          _etWriteComponentValues(targetLumetri, values);
          synced++;
        }
      }
    }

    return _etStringify({
      ok: true,
      synced: synced,
      sourceName: refClip.projectItem.name || refClip.name
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etFindAllComponents(clip, names) {
  var found = [];
  if (!clip || !clip.components) return found;
  for (var i = 0; i < clip.components.numItems; i++) {
    var comp = clip.components[i];
    if (!comp) continue;
    for (var k = 0; k < names.length; k++) {
      if (comp.matchName === names[k] || comp.displayName === names[k]) {
        found.push(comp);
        break;
      }
    }
  }
  return found;
}

function dowstreamCaptureColorSlot() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip c\u00f3 Lumetri Color \u0111\u1ec3 l\u01b0u \u00f4 m\u00e0u.' });

    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var lumetris = _etFindAllComponents(selected[0].clip, lumetriNames);
    if (!lumetris.length) return _etStringify({ ok: false, error: 'Clip \u0111ang ch\u1ecdn ch\u01b0a c\u00f3 Lumetri Color.' });

    var instances = [];
    for (var i = 0; i < lumetris.length; i++) {
      instances.push(_etReadComponentValues(lumetris[i]));
    }

    return _etStringify({
      ok: true,
      clipName: selected[0].clip.name || 'Clip',
      values: instances[0] || [],
      instances: instances
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyColorSlot(valuesJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip c\u1ea7n \u00e1p \u00f4 m\u00e0u.' });

    var parsed = _etParseJson(valuesJson);
    var instances = (parsed.instances && parsed.instances.length) ? parsed.instances : (parsed.values && parsed.values.length ? [parsed.values] : []);
    if (!instances.length) return _etStringify({ ok: false, error: '\u00d4 m\u00e0u n\u00e0y \u0111ang tr\u1ed1ng.' });

    var qeSeq = _etEnsureQE();
    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var applied = 0;

    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var existingList = _etFindAllComponents(entry.clip, lumetriNames);
      while (existingList.length < instances.length && qeSeq) {
        var qeItem = _etGetQeTrackItem(qeSeq, false, entry.trackIndex, entry.clip.start.ticks);
        var eff = qe.project.getVideoEffectByName('Lumetri Color');
        if (!qeItem || !eff) break;
        qeItem.addVideoEffect(eff);
        existingList = _etFindAllComponents(entry.clip, lumetriNames);
        if (!existingList.length) break;
      }
      if (existingList.length) {
        for (var m = 0; m < instances.length && m < existingList.length; m++) {
          _etWriteComponentValues(existingList[m], instances[m]);
        }
        applied++;
      }
    }
    return _etStringify({ ok: true, applied: applied });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamResetSelectedLumetri() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn clip c\u1ea7n x\u00f3a / reset Lumetri Color.' });

    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var qeSeq = _etEnsureQE();
    var resetCount = 0;

    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var removedViaQe = false;
      if (qeSeq) {
        try {
          var qeItem = _etGetQeTrackItem(qeSeq, false, entry.trackIndex, entry.clip.start.ticks);
          if (qeItem && typeof qeItem.numComponents === 'number') {
            for (var c = qeItem.numComponents - 1; c >= 0; c--) {
              var qComp = qeItem.getComponentAt(c);
              if (qComp && (qComp.name === 'Lumetri Color' || qComp.matchName === 'AE.ADBE Lumetri') && qComp.remove) {
                qComp.remove();
                removedViaQe = true;
              }
            }
          }
        } catch (_qeRmErr) {}
      }

      if (!removedViaQe) {
        var comps = _etFindAllComponents(entry.clip, lumetriNames);
        for (var m = 0; m < comps.length; m++) {
          var comp = comps[m];
          if (!comp || !comp.properties) continue;
          for (var p = 0; p < comp.properties.numItems; p++) {
            var prop = comp.properties[p];
            if (!prop) continue;
            var dn = String(prop.displayName || '');
            try {
              if (/^(Exposure|Contrast|Highlights|Shadows|Whites|Blacks|Temperature|Tint|Vibrance)$/i.test(dn)) {
                prop.setValue(0, true);
              } else if (/^(Saturation|Sharpen)$/i.test(dn)) {
                prop.setValue(100, true);
              }
            } catch (_rstErr) {}
          }
          removedViaQe = true;
        }
      }
      if (removedViaQe) resetCount++;
    }
    return _etStringify({ ok: true, resetCount: resetCount });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamAutoLabelBySource() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var seen = {};
    var nextColor = 1;
    var groups = 0;

    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var tr = seq.videoTracks[t];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var clip = tr.clips[c];
        if (!clip || !clip.projectItem || !clip.projectItem.setColorLabel) continue;
        if (_etIsAdjustmentLayerClip(clip)) continue;
        var srcKeys = _etResolveClipSourceKeys(clip);
        var key = (srcKeys.paths && srcKeys.paths[0]) || (srcKeys.nodeIds && srcKeys.nodeIds[0]) || clip.projectItem.nodeId || clip.projectItem.name;
        if (!seen[key]) {
          seen[key] = nextColor;
          nextColor = (nextColor % 14) + 1;
          groups++;
        }
        try { clip.projectItem.setColorLabel(seen[key]); } catch (_) {}
      }
    }
    return _etStringify({ ok: true, sourcesLabeled: groups });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 4. BLUR 2 BN (VERTICAL FILL) & QUICK REGION LAYER (2026 MASK HELPER)
 * ========================================================================= */
function dowstreamApplyVerticalBlurFill(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var blurVal = Number(opts.blurAmount) || 65;
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn clip d\u1ecdc / 4:3 c\u1ea7n l\u00e0m n\u1ec1n Blur 2 b\u00ean.' });

    var qeSeq = _etEnsureQE();
    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var processed = 0;

    // Protect audio tracks so overwriteClip never overwrites audio or spawns extra A7/A8 tracks
    var prevALocked = [];
    var scratchAIdx = -1;
    for (var at = 0; at < seq.audioTracks.numTracks; at++) {
      var aTr = seq.audioTracks[at];
      prevALocked.push(aTr.isLocked ? (aTr.isLocked() ? 1 : 0) : 0);
      if (scratchAIdx < 0 && aTr.clips.numItems === 0) {
        scratchAIdx = at;
        if (aTr.setLocked) { try { aTr.setLocked(0); } catch (_) {} }
      } else if (aTr.setLocked) {
        try { aTr.setLocked(1); } catch (_) {}
      }
    }

    try {
      for (var i = 0; i < selected.length; i++) {
        var entry = selected[i];
        var clip = entry.clip;
        if (!clip || !clip.projectItem) continue;

        var upperIdx = entry.trackIndex + 1;
        if (upperIdx >= seq.videoTracks.numTracks) {
          return _etStringify({
            ok: false,
            error: 'H\u00e3y th\u00eam \u00edt nh\u1ea5t 1 Video Track tr\u1ed1ng ph\u00eda tr\u00ean clip \u0111\u1ec3 \u0111\u1eb7t l\u1edbp ch\u00ednh.'
          });
        }

        var dim = _etGetClipResolution(clip, seqW, seqH);
        var fitScale = Math.min(seqW / dim.w, seqH / dim.h) * 100;
        var fillScale = Math.max(seqW / dim.w, seqH / dim.h) * 100;
        if (Math.abs(fillScale - fitScale) < 1.0) {
          // Clip already matches sequence aspect ratio: zoom blurred bg slightly & shrink fg slightly to show blurred sides
          fillScale = fillScale * 1.15;
          fitScale = fitScale * 0.85;
        }

        var pItem = clip.projectItem;
        var origInTicks = String(clip.inPoint.ticks);
        var origOutTicks = String(clip.outPoint.ticks);
        var startTicks = String(clip.start.ticks);
        var origEndSec = Number(clip.end.seconds);

        if (pItem.setInPoint && pItem.setOutPoint) {
          try {
            pItem.setInPoint(origInTicks, 4);
            pItem.setOutPoint(origOutTicks, 4);
          } catch (_io1) {
            try {
              pItem.setInPoint(clip.inPoint, 4);
              pItem.setOutPoint(clip.outPoint, 4);
            } catch (_io2) {}
          }
        }

        var upperTrack = seq.videoTracks[upperIdx];
        upperTrack.overwriteClip(pItem, startTicks);

        // Clean up any unwanted audio spawned onto scratch/new audio track
        for (var sa = 0; sa < seq.audioTracks.numTracks; sa++) {
          if (sa !== scratchAIdx && sa < prevALocked.length) continue;
          var saTr = seq.audioTracks[sa];
          for (var sac = saTr.clips.numItems - 1; sac >= 0; sac--) {
            var saCl = saTr.clips[sac];
            if (saCl && saCl.projectItem && saCl.projectItem.nodeId === pItem.nodeId &&
                Math.abs((Number(saCl.start.seconds) || 0) - (Number(clip.start.seconds) || 0)) < 0.05) {
              try { saCl.remove(false, false); } catch (_) {}
            }
          }
        }

        // Trim exact duration and set clean foreground fitScale on upper clip
        for (var uc = 0; uc < upperTrack.clips.numItems; uc++) {
          var fgClip = upperTrack.clips[uc];
          if (fgClip && String(fgClip.start.ticks) === startTicks) {
            try { fgClip.end = _etMakeTime(origEndSec); } catch (_) {}
            var fgMot = _etFindComponent(fgClip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
            if (fgMot) {
              var fgScaleProp = _etFindProp(fgMot, ['Scale']);
              if (fgScaleProp) fgScaleProp.setValue(Number(fitScale.toFixed(2)), true);
            }
            break;
          }
        }

        // Scale to fill & blur the original bottom clip as background
        var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
        if (motion) {
          var scaleProp = _etFindProp(motion, ['Scale']);
          if (scaleProp) {
            scaleProp.setValue(Number((fillScale * 1.04).toFixed(2)), true);
          }
        }

        var blurNames = ['AE.ADBE Gaussian Blur 2', 'ADBE Gaussian Blur 2', 'Gaussian Blur'];
        var blurComp = _etAddEffectIfMissing(qeSeq, entry, blurNames, 'Gaussian Blur', false);
        if (blurComp) {
          var pBlur = _etFindProp(blurComp, ['Blurriness']);
          var pEdge = _etFindProp(blurComp, ['Repeat Edge Pixels']);
          if (pBlur) pBlur.setValue(blurVal, true);
          if (pEdge) pEdge.setValue(true, true);
        }
        processed++;
      }
    } finally {
      for (var at2 = 0; at2 < prevALocked.length; at2++) {
        if (seq.audioTracks[at2].setLocked) {
          try { seq.audioTracks[at2].setLocked(prevALocked[at2]); } catch (_) {}
        }
      }
    }

    return _etStringify({ ok: true, processed: processed });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamDropRegionLayer(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var kind = opts.kind || 'blur'; // blur | lumetri
    var templatePath = opts.templatePrprojPath || '';

    // Mode A: Import pre-masked Adjustment Layer from user's custom MaskTemplate.prproj if configured
    if (templatePath) {
      var tplFile = new File(templatePath);
      if (tplFile.exists) {
        var maskBin = _dsFindOrCreateBin('DowStream Masks');
        if (maskBin.children.numItems === 0) {
          app.project.importFiles([templatePath], true, maskBin, false);
        }
        var picked = null;
        for (var b = 0; b < maskBin.children.numItems; b++) {
          var ch = maskBin.children[b];
          if (ch && ch.type !== ProjectItemType.BIN) {
            picked = ch;
            break;
          }
        }
        if (picked) {
          var pos = seq.getPlayerPosition();
          var targetTr = _dsFindAvailableTrack(seq.videoTracks, pos.ticks);
          if (targetTr) {
            targetTr.overwriteClip(picked, pos);
            return _etStringify({ ok: true, usedTemplate: true, name: picked.name });
          }
        }
      }
    }

    // Mode B (0-setup instant fallback): Duplicate selected clip to upper track + Blur/Lumetri + Feathered Crop
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({
        ok: false,
        error: 'H\u00e3y ch\u1ecdn clip c\u1ea7n khoanh v\u00f9ng (ho\u1eb7c g\u1eafn file MaskMau.prproj trong m\u1ee5c Mask).'
      });
    }

    var entry = selected[0];
    var clip = entry.clip;
    var upperIdx = entry.trackIndex + 1;
    if (upperIdx >= seq.videoTracks.numTracks) {
      return _etStringify({ ok: false, error: 'C\u1ea7n c\u00f3 1 Video Track tr\u1ed1ng ph\u00eda tr\u00ean \u0111\u1ec3 th\u1ea3 l\u1edbp ph\u1ee7 v\u00f9ng.' });
    }

    clip.projectItem.setInPoint(clip.inPoint, 4);
    clip.projectItem.setOutPoint(clip.outPoint, 4);
    seq.videoTracks[upperIdx].overwriteClip(clip.projectItem, clip.start);

    // Locate newly dropped upper clip
    var upperTrack = seq.videoTracks[upperIdx];
    var newClip = null;
    for (var k = 0; k < upperTrack.clips.numItems; k++) {
      if (String(upperTrack.clips[k].start.ticks) === String(clip.start.ticks)) {
        newClip = upperTrack.clips[k];
        break;
      }
    }
    if (!newClip) return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y l\u1edbp ph\u1ee7 v\u1eeba t\u1ea1o.' });

    var qeSeq = _etEnsureQE();
    var newEntry = { clip: newClip, trackIndex: upperIdx };

    if (kind === 'blur') {
      var blurComp = _etAddEffectIfMissing(qeSeq, newEntry, ['AE.ADBE Gaussian Blur 2', 'Gaussian Blur'], 'Gaussian Blur', false);
      if (blurComp) {
        var pb = _etFindProp(blurComp, ['Blurriness']);
        if (pb) pb.setValue(45, true);
      }
    } else {
      _etAddEffectIfMissing(qeSeq, newEntry, ['AE.ADBE Lumetri', 'Lumetri Color'], 'Lumetri Color', false);
    }

    var cropComp = _etAddEffectIfMissing(qeSeq, newEntry, ['AE.ADBE Crop', 'Crop'], 'Crop', false);
    if (cropComp) {
      var pl = _etFindProp(cropComp, ['Left']);
      var pr = _etFindProp(cropComp, ['Right']);
      var pt = _etFindProp(cropComp, ['Top']);
      var pbt = _etFindProp(cropComp, ['Bottom']);
      var pf = _etFindProp(cropComp, ['Edge Feather']);
      if (pl) pl.setValue(25, true);
      if (pr) pr.setValue(25, true);
      if (pt) pt.setValue(20, true);
      if (pbt) pbt.setValue(20, true);
      if (pf) pf.setValue(45, true);
    }

    return _etStringify({ ok: true, usedTemplate: false, kind: kind });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 5. SMART STABILIZE (AUTO-NEST SLOW-MO), AUDIT, CLOSE GAPS & EFFECTS
 * ========================================================================= */
function _etExtractTimeRemapFromFcpXml(xmlStr, clipName, clipStartSec) {
  if (!xmlStr) return false;
  var safeName = String(clipName || '').replace(/^\s+|\s+$/g, '');
  // Estimate sequence timebase from XML (<timebase>25</timebase> etc.)
  var tbMatch = xmlStr.match(/<timebase>\s*(\d+)\s*<\/timebase>/i);
  var fps = tbMatch ? Math.max(1, Number(tbMatch[1])) : 25;
  var targetStartFrame = Math.round((Number(clipStartSec) || 0) * fps);

  var reClip = /<clipitem\b[^>]*>[\s\S]*?<\/clipitem>/gi;
  var m;
  while ((m = reClip.exec(xmlStr)) !== null) {
    var block = m[0];
    var nameM = block.match(/<name>([^<]*)<\/name>/i);
    var startM = block.match(/<start>(-?\d+)<\/start>/i);
    var bName = nameM ? String(nameM[1]) : '';
    var bStart = startM ? Number(startM[1]) : -999999;

    var startClose = bStart >= 0 && Math.abs(bStart - targetStartFrame) <= Math.max(3, Math.round(fps * 0.25));
    var nameClose = safeName && bName && (bName === safeName || bName.indexOf(safeName) === 0 || safeName.indexOf(bName) === 0);
    if (bStart >= 0) {
      if (!startClose) continue;
    } else if (!nameClose) {
      continue;
    }
    if (startClose || nameClose) {
      // Check if this clipitem has an active Time Remap filter
      var trFilter = block.match(/<filter>[\s\S]*?<effectid>\s*timeremap\s*<\/effectid>[\s\S]*?<\/filter>/i);
      if (trFilter) {
        var fStr = trFilter[0];
        if (/<parameterid>\s*variablespeed\s*<\/parameterid>[\s\S]*?<value>\s*TRUE\s*<\/value>/i.test(fStr)) {
          return true;
        }
        if (/<keyframe>/i.test(fStr)) {
          return true;
        }
        var spdM = fStr.match(/<parameterid>\s*speed\s*<\/parameterid>[\s\S]*?<value>\s*([0-9.+-]+)\s*<\/value>/i);
        if (spdM) {
          var spdVal = Number(spdM[1]);
          if (isFinite(spdVal) && Math.abs(spdVal - 100) > 0.5) return true;
        }
      }
      // Also catch standard speed filter in FCP XML
      var revM = block.match(/<parameterid>\s*reverse\s*<\/parameterid>[\s\S]*?<value>\s*TRUE\s*<\/value>/i);
      if (revM) return true;
    }
  }
  return false;
}

function _etDetectTimeRemapViaXml(seq, clip) {
  try {
    if (!seq || !clip || !seq.exportAsFinalCutProXML || typeof Folder === 'undefined' || typeof File === 'undefined') {
      return false;
    }
    var tmpPath = Folder.temp.fsName + '/swiftedit_tr_' + (new Date().getTime()) + '.xml';
    // 2nd param (1) = suppressUI: prevents Premiere Pro from popping up "Translation Report" dialog!
    seq.exportAsFinalCutProXML(tmpPath, 1);
    var f = new File(tmpPath);
    if (!f.exists) return false;
    var xmlStr = '';
    try {
      f.encoding = 'UTF-8';
      if (f.open('r')) {
        xmlStr = f.read();
        f.close();
      }
    } finally {
      try { f.remove(); } catch (_) {}
      try {
        var rep1 = new File(tmpPath.replace(/\.xml$/i, ' Translation Results.txt'));
        if (rep1.exists) rep1.remove();
        var rep2 = new File(tmpPath.replace(/\.xml$/i, '_Translation Results.txt'));
        if (rep2.exists) rep2.remove();
      } catch (_) {}
    }
    return _etExtractTimeRemapFromFcpXml(xmlStr, clip.name, clip.start && clip.start.seconds);
  } catch (_) {
    return false;
  }
}

function _etHasTimeRemapping(clip, seq) {
  try {
    if (!clip) return false;
    // 1. Timeline duration vs media In/Out duration mismatch (ignore <=0.12s / <=2% frame-rate rounding)
    var tlDur = (Number(clip.end && clip.end.seconds) || 0) - (Number(clip.start && clip.start.seconds) || 0);
    var inSec = Number(clip.inPoint && clip.inPoint.seconds);
    var outSec = Number(clip.outPoint && clip.outPoint.seconds);
    if (!isNaN(inSec) && !isNaN(outSec) && outSec > inSec && tlDur > 0.05) {
      var mediaDur = outSec - inSec;
      var sp = clip.getSpeed ? Number(clip.getSpeed()) : 1;
      var expectedTlDur = (sp > 0 && !isNaN(sp)) ? (mediaDur / sp) : mediaDur;
      var diff = Math.abs(tlDur - expectedTlDur);
      if (diff > 0.12 && (diff / Math.max(1, expectedTlDur)) > 0.02) return true;
    }

    // 2. Inspect Time Remapping component properties (strictly avoid false positives on normal 100% clips:
    //    Premiere enables isTimeVarying() by default on Time Remapping -> Speed and getValue() may return 0/false/null)
    var trComp = _etFindComponent(clip, ['AE.ADBE TimeRemapping', 'AE.ADBE Time Remapping', 'ADBE TimeRemapping', 'ADBE Time Remapping', 'Time Remapping']);
    if (trComp && trComp.properties) {
      for (var p = 0; p < trComp.properties.numItems; p++) {
        var prop = trComp.properties[p];
        if (!prop) continue;
        if (prop.getKeys) {
          var keys = prop.getKeys();
          if (keys && keys.length >= 2) return true;
        }
        var dn = String(prop.displayName || '');
        if (/speed/i.test(dn)) {
          try {
            var raw0 = prop.getValue();
            if (typeof raw0 === 'number' && isFinite(raw0) && raw0 > 0.01) {
              if (Math.abs(raw0 - 100) > 0.5 && Math.abs(raw0 - 1) > 0.01) return true;
            }
          } catch (_) {}
          if (prop.getValueAtTime && !isNaN(inSec) && !isNaN(outSec) && outSec > inSec) {
            var firstVal = null;
            for (var s = 0; s <= 4; s++) {
              var sampleT = _etMakeTime(inSec + (outSec - inSec) * (s / 4));
              try {
                var rawS = prop.getValueAtTime(sampleT);
                if (typeof rawS === 'number' && isFinite(rawS) && rawS > 0.01) {
                  if (firstVal === null) firstVal = rawS;
                  if (Math.abs(rawS - firstVal) > 0.5) return true;
                  if (Math.abs(rawS - 100) > 0.5 && Math.abs(rawS - 1) > 0.01) return true;
                }
              } catch (_) {}
            }
          }
        }
      }
    }

    // Note: Do NOT run seq.exportAsFinalCutProXML() here - on large timelines it freezes Premiere for 5-15s per click!
  } catch (_trErr) {}
  return false;
}

function dowstreamSmartStabilize(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var smoothness = Math.max(1, Math.min(100, Number(opts.smoothness) || 50));
    var forceNest = Boolean(opts.forceNest);
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip c\u1ea7n ch\u1ed1ng rung tr\u00ean Timeline.' });
    }

    var prevInTicks = '0';
    var prevOutTicks = '0';
    var hasPrevIn = false;
    var hasPrevOut = false;
    try {
      if (seq.getInPointAsTime) {
        var piT = seq.getInPointAsTime();
        if (piT && typeof piT.ticks !== 'undefined') {
          prevInTicks = String(piT.ticks);
          hasPrevIn = true;
        }
      }
    } catch (_piErr) {}
    try {
      if (seq.getOutPointAsTime) {
        var poT = seq.getOutPointAsTime();
        if (poT && typeof poT.ticks !== 'undefined') {
          prevOutTicks = String(poT.ticks);
          hasPrevOut = true;
        }
      }
    } catch (_poErr) {}

    var qeSeq = _etEnsureQE();
    var warpNames = ['AE.ADBE SubspaceStabilizer', 'ADBE SubspaceStabilizer', 'Warp Stabilizer'];
    var directCount = 0;
    var nestedCount = 0;
    var failed = [];
    var didTouchInOut = false;

    try {
      for (var i = 0; i < selected.length; i++) {
        var entry = selected[i];
        var clip = entry.clip;
        var speed = clip.getSpeed ? Number(clip.getSpeed()) : 1;
        var reversed = clip.isSpeedReversed ? Boolean(clip.isSpeedReversed()) : false;
        var isAlreadyNest = Boolean(clip.projectItem && clip.projectItem.isSequence && clip.projectItem.isSequence());
        var hasTimeRemap = (!isAlreadyNest && !forceNest && Math.abs(speed - 1) <= 0.01 && !reversed) ? _etHasTimeRemapping(clip, seq) : false;
        var targetEntry = entry;
        var didNest = false;

        // Auto-Nest ONLY the selected video clip if speed != 100%, reversed, Time Remapping active, or Force Nest checked
        if (!isAlreadyNest && (forceNest || Math.abs(speed - 1) > 0.01 || reversed || hasTimeRemap)) {
          var cStart = clip.start;
          var cEnd = clip.end;

          // Save original track targeting only for tracks that need toggling (reduces Premiere History clutter)
          var prevVTargets = [];
          for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
            var vTr = seq.videoTracks[vt];
            var wasVTarget = vTr.isTargeted ? Boolean(vTr.isTargeted()) : false;
            var wantVTarget = (vt === entry.trackIndex);
            prevVTargets.push(wasVTarget);
            if (vTr.setTargeted && wasVTarget !== wantVTarget) {
              vTr.setTargeted(wantVTarget, true);
            }
          }
          var prevATargets = [];
          for (var at = 0; at < seq.audioTracks.numTracks; at++) {
            var aTr = seq.audioTracks[at];
            var wasATarget = aTr.isTargeted ? Boolean(aTr.isTargeted()) : false;
            prevATargets.push(wasATarget);
            if (aTr.setTargeted && wasATarget) {
              aTr.setTargeted(false, true);
            }
          }

          var subSeq = null;
          try {
            didTouchInOut = true;
            if (seq.setInPoint) seq.setInPoint(String(cStart.ticks));
            if (seq.setOutPoint) seq.setOutPoint(String(cEnd.ticks));
            subSeq = seq.createSubsequence(false);
          } finally {
            for (var vt2 = 0; vt2 < seq.videoTracks.numTracks; vt2++) {
              var wantRestoreV = prevVTargets[vt2];
              var curVTarget = seq.videoTracks[vt2].isTargeted ? Boolean(seq.videoTracks[vt2].isTargeted()) : false;
              if (seq.videoTracks[vt2].setTargeted && curVTarget !== wantRestoreV) {
                try { seq.videoTracks[vt2].setTargeted(wantRestoreV, true); } catch (_vtErr) {}
              }
            }
            for (var at2 = 0; at2 < seq.audioTracks.numTracks; at2++) {
              if (prevATargets[at2] && seq.audioTracks[at2].setTargeted) {
                try { seq.audioTracks[at2].setTargeted(true, true); } catch (_atErr) {}
              }
            }
          }

          if (subSeq && subSeq.projectItem) {
            // Strip all timeline markers copied into the subsequence
            try {
              if (subSeq.markers) {
                var sm = subSeq.markers.getFirstMarker();
                var sToDel = [];
                while (sm) {
                  var sNext = subSeq.markers.getNextMarker(sm);
                  sToDel.push(sm);
                  sm = sNext;
                }
                for (var si = 0; si < sToDel.length; si++) {
                  subSeq.markers.deleteMarker(sToDel[si]);
                }
              }
            } catch (_mkErr) {}

            // Extra guard: strip any accidental audio clips inside the nest subsequence
            try {
              for (var sat = 0; sat < subSeq.audioTracks.numTracks; sat++) {
                var sAud = subSeq.audioTracks[sat];
                for (var sac = sAud.clips.numItems - 1; sac >= 0; sac--) {
                  if (sAud.clips[sac] && sAud.clips[sac].remove) {
                    sAud.clips[sac].remove(false, false);
                  }
                }
              }
            } catch (_stripErr) {}

            subSeq.name = 'Nest_Stabilize_' + clip.name;
            try {
              var nestBin = _dsFindOrCreateBin('SwiftEdit Stabilize Nests');
              if (nestBin && subSeq.projectItem && subSeq.projectItem.moveBin) {
                subSeq.projectItem.moveBin(nestBin);
              }
            } catch (_nbErr) {}

            // Strip audio channel mapping from subsequence item so overwriteClip inserts VIDEO ONLY (zero Lock Track steps!)
            var mappedZeroAudio = false;
            try {
              if (subSeq.projectItem.getAudioChannelMapping && subSeq.projectItem.setAudioChannelMapping) {
                var chMap = subSeq.projectItem.getAudioChannelMapping();
                if (chMap) {
                  chMap.audioClipsNumber = 0;
                  subSeq.projectItem.setAudioChannelMapping(chMap);
                  mappedZeroAudio = true;
                }
              }
            } catch (_mapErr) {
              mappedZeroAudio = false;
            }

            // Fallback lock ONLY if setAudioChannelMapping is unsupported on this Premiere version
            var lockedAudioIndices = [];
            if (!mappedZeroAudio) {
              var cStartSec = Number(cStart.seconds);
              var cEndSec = Number(cEnd.seconds);
              for (var al = 0; al < seq.audioTracks.numTracks; al++) {
                var aLk = seq.audioTracks[al];
                var alreadyALocked = aLk.isLocked ? Boolean(aLk.isLocked()) : false;
                if (!alreadyALocked && aLk.setLocked) {
                  var hasOverlapA = false;
                  for (var aci = 0; aci < aLk.clips.numItems; aci++) {
                    var aOv = aLk.clips[aci];
                    if (aOv && Number(aOv.end.seconds) > cStartSec + 0.01 && Number(aOv.start.seconds) < cEndSec - 0.01) {
                      hasOverlapA = true;
                      break;
                    }
                  }
                  if (hasOverlapA) {
                    try { aLk.setLocked(1); lockedAudioIndices.push(al); } catch (_ae1) {}
                  }
                }
              }
            }

            try {
              entry.track.overwriteClip(subSeq.projectItem, String(cStart.ticks));
            } finally {
              for (var al2 = 0; al2 < lockedAudioIndices.length; al2++) {
                try { seq.audioTracks[lockedAudioIndices[al2]].setLocked(0); } catch (_ae2) {}
              }
            }

            // Remove any empty nested audio clip Premiere may have placed on an unlocked/new audio track
            try {
              var subNodeId = subSeq.projectItem.nodeId || '';
              for (var sat2 = 0; sat2 < seq.audioTracks.numTracks; sat2++) {
                var sTr2 = seq.audioTracks[sat2];
                for (var sac2 = sTr2.clips.numItems - 1; sac2 >= 0; sac2--) {
                  var aCand = sTr2.clips[sac2];
                  if (!aCand || !aCand.projectItem) continue;
                  var isSameNest = (subNodeId && aCand.projectItem.nodeId === subNodeId) ||
                    (String(aCand.start.ticks) === String(cStart.ticks) && String(aCand.name || '').indexOf('Nest_Stabilize_') === 0);
                  if (isSameNest && aCand.remove) {
                    aCand.remove(false, false);
                  }
                }
              }
            } catch (_rmAudErr) {}

            for (var m = 0; m < entry.track.clips.numItems; m++) {
              if (String(entry.track.clips[m].start.ticks) === String(cStart.ticks)) {
                targetEntry = { clip: entry.track.clips[m], trackIndex: entry.trackIndex };
                didNest = true;
                break;
              }
            }
          }
        }

        var warpComp = _etAddEffectIfMissing(qeSeq, targetEntry, warpNames, 'Warp Stabilizer', false);
        if (warpComp) {
          var pSmooth = _etFindProp(warpComp, ['Smoothness']);
          if (pSmooth) pSmooth.setValue(smoothness, true);
          if (didNest) nestedCount++;
          else directCount++;
        } else {
          failed.push(String(clip.name || ('Clip #' + (i + 1))));
        }
      }
    } finally {
      if (didTouchInOut) {
        try { if (seq.setInPoint) seq.setInPoint('0'); } catch (_rIn0) {}
        try { if (hasPrevOut && seq.setOutPoint) seq.setOutPoint(prevOutTicks); } catch (_rOut) {}
        try { if (hasPrevIn && seq.setInPoint) seq.setInPoint(prevInTicks); } catch (_rIn) {}
      }
    }

    if ((directCount + nestedCount) === 0) {
      return _etStringify({
        ok: false,
        error: 'Kh\u00f4ng th\u1ec3 g\u1eafn Warp Stabilizer cho clip \u0111\u00e3 ch\u1ecdn: ' + failed.join(', '),
        failed: failed
      });
    }
    return _etStringify({ ok: true, directCount: directCount, nestedCount: nestedCount, failed: failed });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamAuditTimeline() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var warpNames = ['AE.ADBE SubspaceStabilizer', 'ADBE SubspaceStabilizer', 'Warp Stabilizer'];
    var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
    var items = [];

    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var tr = seq.videoTracks[t];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var clip = tr.clips[c];
        if (!clip) continue;
        if (_etIsAdjustmentLayerClip(clip) || _etIsOverlayClip(clip, normalBlendVal)) continue;
        var spd = clip.getSpeed ? Math.round(Number(clip.getSpeed()) * 100) : 100;
        var hasWarp = Boolean(_etFindComponent(clip, warpNames));
        var hasTr = _etHasTimeRemapping(clip);
        items.push({
          name: clip.name + (hasTr ? ' [TimeRemap]' : ''),
          track: 'V' + (t + 1),
          startSec: Number(Number(clip.start.seconds).toFixed(2)),
          speedPct: hasTr && spd === 100 ? 50 : spd,
          hasWarp: hasWarp,
          hasTimeRemap: hasTr
        });
        if (items.length >= 120) break;
      }
    }
    return _etStringify({ ok: true, items: items });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamJumpToTime(seconds) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var ticks = String(Math.round(Math.max(0, Number(seconds) || 0) * _ET_TICKS_PER_SEC));
    seq.setPlayerPosition(ticks);
    return _etStringify({ ok: true });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamCloseAllGaps() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    // Determine primary video track to close gaps on (selected clip's track or V1)
    var selV = _etGetSelectedClips(seq, 'video');
    var targetVIdx = selV.length > 0 ? selV[0].trackIndex : 0;
    if (targetVIdx >= seq.videoTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 Video Track ph\u00f9 h\u1ee3p.' });
    }

    var vTrack = seq.videoTracks[targetVIdx];
    if (vTrack.isLocked && vTrack.isLocked()) {
      return _etStringify({ ok: false, error: 'Track V' + (targetVIdx + 1) + ' \u0111ang kh\u00f3a (Locked).' });
    }
    if (vTrack.clips.numItems <= 1) {
      return _etStringify({ ok: true, movedClips: 0 });
    }

    var aTrack = seq.audioTracks.numTracks > targetVIdx ? seq.audioTracks[targetVIdx] : null;
    var aLocked = aTrack && aTrack.isLocked && aTrack.isLocked();

    var moved = 0;
    var cursorSec = Number(vTrack.clips[0].end.seconds);

    for (var c = 1; c < vTrack.clips.numItems; c++) {
      var clip = vTrack.clips[c];
      if (!clip) continue;
      var oldStartSec = Number(clip.start.seconds);
      var durSec = Number(clip.duration.seconds);
      var gap = oldStartSec - cursorSec;

      if (gap > 0.04) {
        var deltaTime = _etMakeTime(-gap);
        var newStartTime = _etMakeTime(cursorSec);
        // Move matching linked audio clip on corresponding audio track first to preserve A/V sync
        if (aTrack && !aLocked) {
          for (var a = 0; a < aTrack.clips.numItems; a++) {
            var aClip = aTrack.clips[a];
            if (aClip && Math.abs(Number(aClip.start.seconds) - oldStartSec) < 0.06) {
              try {
                if (aClip.move) { aClip.move(deltaTime); } else { aClip.start = newStartTime; }
              } catch (_err) {}
              break;
            }
          }
        }
        if (clip.move) {
          clip.move(deltaTime);
        } else {
          clip.start = newStartTime;
          try { clip.end = _etMakeTime(cursorSec + durSec); } catch (_ce) {}
        }
        moved++;
        cursorSec = cursorSec + durSec;
      } else {
        cursorSec = Math.max(cursorSec, Number(clip.end.seconds));
      }
    }
    return _etStringify({ ok: true, movedClips: moved });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etFindAdjustmentItem(folder) {
  for (var i = 0; i < folder.children.numItems; i++) {
    var ch = folder.children[i];
    if (!ch) continue;
    if (ch.type === ProjectItemType.BIN) {
      var nested = _etFindAdjustmentItem(ch);
      if (nested) return nested;
    } else if (/adjustment layer/i.test(ch.name || '')) {
      return ch;
    }
  }
  return null;
}

function dowstreamDropAdjustmentLayer() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var foundAdj = _etFindAdjustmentItem(app.project.rootItem);

    if (!foundAdj) {
      return _etStringify({
        ok: false,
        error: 'H\u00e3y t\u1ea1o 1 Adjustment Layer trong Project Bin l\u1ea7n \u0111\u1ea7u (File > New > Adjustment Layer), t\u1eeb l\u1ea7n sau b\u1ea5m 1 ch\u1ea1m l\u00e0 th\u1ea3 th\u1eb3ng xu\u1ed1ng Playhead!'
      });
    }

    var pos = seq.getPlayerPosition();
    var targetTrack = _dsFindAvailableTrack(seq.videoTracks, pos.ticks);
    if (!targetTrack) return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 Video Track tr\u1ed1ng t\u1ea1i Playhead.' });

    targetTrack.overwriteClip(foundAdj, pos);
    return _etStringify({ ok: true, name: foundAdj.name });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 6. BEAT MARKERS, CUT TO BEAT & AUTO-DUCKING MUSIC UNDER VOICE
 * ========================================================================= */
function dowstreamGetSelectedAudioInfo(fallbackMusicTrackNum) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var selAudio = _etGetSelectedClips(seq, 'audio');
    var selVideo = _etGetSelectedClips(seq, 'video');
    var pickedEntry = null;

    // Prefer selected audio on music track (>= A2) if V1+A1 linked video clip was accidentally selected
    if (selAudio.length > 0) {
      if (selVideo.length === 0) {
        pickedEntry = selAudio[0];
      } else {
        for (var i = 0; i < selAudio.length; i++) {
          if (selAudio[i].trackIndex > 0) {
            pickedEntry = selAudio[i];
            break;
          }
        }
      }
    }

    // Fallback: look on Music Track (default A2) at Playhead position!
    if (!pickedEntry) {
      var mTrackIdx = Math.max(0, (Number(fallbackMusicTrackNum) || 2) - 1);
      if (mTrackIdx < seq.audioTracks.numTracks) {
        var phSec = Number(seq.getPlayerPosition().seconds) || 0;
        var mTr = seq.audioTracks[mTrackIdx];
        for (var c = 0; c < mTr.clips.numItems; c++) {
          var cand = mTr.clips[c];
          if (cand && phSec >= Number(cand.start.seconds) - 0.1 && phSec <= Number(cand.end.seconds) + 0.1) {
            pickedEntry = { clip: cand, trackIndex: mTrackIdx };
            break;
          }
        }
        if (!pickedEntry && mTr.clips.numItems === 1) {
          pickedEntry = { clip: mTr.clips[0], trackIndex: mTrackIdx };
        }
      }
    }

    if (!pickedEntry && selAudio.length > 0) {
      pickedEntry = selAudio[0];
    }

    if (!pickedEntry) {
      return _etStringify({ ok: false, error: 'H\u00e3y click ch\u1ecdn clip nh\u1ea1c tr\u00ean Timeline (ho\u1eb7c \u0111\u1eb7t Playhead l\u00ean clip nh\u1ea1c \u1edf Track Nh\u1ea1c).' });
    }

    var clip = pickedEntry.clip;
    var path = clip.projectItem && clip.projectItem.getMediaPath ? clip.projectItem.getMediaPath() : '';
    if (!path) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng l\u1ea5y \u0111\u01b0\u1ee3c \u0111\u01b0\u1eddng d\u1eabn file \u00e2m thanh c\u1ee7a clip "' + clip.name + '".' });
    }

    return _etStringify({
      ok: true,
      name: clip.name,
      filePath: path,
      trackIndex: pickedEntry.trackIndex,
      clipStartSec: Number(clip.start.seconds),
      clipEndSec: Number(clip.end.seconds),
      inPointSec: Number(clip.inPoint.seconds),
      outPointSec: Number(clip.outPoint.seconds)
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamClearBeatMarkers(rangeStartSec, rangeEndSec) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq || !seq.markers) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var hasRange = (typeof rangeStartSec === 'number' && typeof rangeEndSec === 'number');
    var markers = seq.markers;
    var toDelete = [];
    var m = markers.getFirstMarker();
    while (m) {
      var next = markers.getNextMarker(m);
      if (m.comments === '[DowStream Beat]') {
        if (!hasRange) {
          toDelete.push(m);
        } else {
          var mkSec = m.start ? Number(m.start.seconds) : -1;
          if (mkSec >= rangeStartSec - 0.05 && mkSec <= rangeEndSec + 0.05) {
            toDelete.push(m);
          }
        }
      }
      m = next;
    }
    for (var i = 0; i < toDelete.length; i++) {
      markers.deleteMarker(toDelete[i]);
    }
    return _etStringify({ ok: true, removed: toDelete.length });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamAddBeatMarkers(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq || !seq.markers) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var beats = opts.beats || [];
    var baseSec = Number(opts.clipStartSec) || 0;
    var maxEndSec = Number(opts.clipEndSec) || 999999;
    var colorIndex = Number(opts.colorIndex);
    if (!isFinite(colorIndex)) colorIndex = 0; // Green default

    if (opts.replaceExisting) {
      dowstreamClearBeatMarkers(baseSec, maxEndSec);
    }

    var added = 0;
    for (var i = 0; i < beats.length; i++) {
      var tSec = baseSec + Number(beats[i]);
      if (tSec > maxEndSec) break;
      var mk = seq.markers.createMarker(tSec);
      mk.name = 'Beat ' + (i + 1);
      mk.comments = '[DowStream Beat]';
      if (mk.setColorByIndex) mk.setColorByIndex(colorIndex);
      added++;
    }
    return _etStringify({ ok: true, added: added });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamRazorAtBeatMarkers(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var qeSeq = _etEnsureQE();
    if (!qeSeq) return _etStringify({ ok: false, error: 'Kh\u00f4ng kh\u1edfi t\u1ea1o \u0111\u01b0\u1ee3c QE \u0111\u1ec3 c\u1eaft Razor.' });

    var opts = _etParseJson(optionsJson);
    var reqTrack = Number(opts.videoTrack) || 0;
    var vTrackIdx = 0;
    if (reqTrack > 0) {
      vTrackIdx = reqTrack - 1;
    } else {
      var selV = _etGetSelectedClips(seq, 'video');
      vTrackIdx = selV.length > 0 ? selV[0].trackIndex : 0;
    }
    var qeTrack = qeSeq.getVideoTrackAt(vTrackIdx);
    if (!qeTrack) return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Video Track V' + (vTrackIdx + 1) });

    var cuts = 0;
    var m = seq.markers.getFirstMarker();
    while (m) {
      if (m.comments === '[DowStream Beat]') {
        var ticks = String(Math.round(Number(m.start.seconds) * _ET_TICKS_PER_SEC));
        seq.setPlayerPosition(ticks);
        var tc = qeSeq.CTI.timecode;
        qeTrack.razor(tc);
        cuts++;
      }
      m = seq.markers.getNextMarker(m);
    }
    return _etStringify({ ok: true, cuts: cuts, track: 'V' + (vTrackIdx + 1) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamGetVoiceTrackMedia(voiceTrackNumber) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var idx = Math.max(0, (Number(voiceTrackNumber) || 1) - 1);
    if (idx >= seq.audioTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u1ed3n t\u1ea1i Audio Track A' + (idx + 1) });
    }
    var tr = seq.audioTracks[idx];
    var clips = [];
    for (var i = 0; i < tr.clips.numItems; i++) {
      var c = tr.clips[i];
      if (!c) continue;
      clips.push({
        filePath: c.projectItem && c.projectItem.getMediaPath ? c.projectItem.getMediaPath() : '',
        clipStartSec: Number(c.start.seconds),
        clipEndSec: Number(c.end.seconds),
        inPointSec: Number(c.inPoint.seconds),
        outPointSec: Number(c.outPoint.seconds)
      });
    }
    return _etStringify({ ok: true, clips: clips });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etBuildDuckWindows(merged, fadeSec, voiceAlign) {
  var windows = [];
  for (var s = 0; s < merged.length; s++) {
    var seg = merged[s];
    var tlPre = seg.start - fadeSec;
    var tlDown = seg.start;
    var tlUpStart = seg.end;
    var tlPost = seg.end + fadeSec;

    if (voiceAlign === 'center') {
      var halfFade = fadeSec * 0.5;
      tlPre = seg.start - halfFade;
      tlDown = seg.start + halfFade;
      tlUpStart = seg.end - halfFade;
      tlPost = seg.end + halfFade;
      if (tlDown > tlUpStart) {
        var midSeg = (seg.start + seg.end) * 0.5;
        tlDown = midSeg;
        tlUpStart = midSeg;
      }
    } else if (voiceAlign === 'inside') {
      tlPre = seg.start;
      tlDown = seg.start + fadeSec;
      tlUpStart = seg.end - fadeSec;
      tlPost = seg.end;
      if (tlDown > tlUpStart) {
        var midIn = (seg.start + seg.end) * 0.5;
        tlDown = midIn;
        tlUpStart = midIn;
      }
    }
    windows.push({
      tlPre: tlPre,
      tlDown: tlDown,
      tlUpStart: tlUpStart,
      tlPost: tlPost
    });
  }
  return windows;
}

function _etEvalDuckDbAt(tlTime, windows, baseDb, duckDb) {
  var bestDb = baseDb;
  for (var i = 0; i < windows.length; i++) {
    var w = windows[i];
    if (tlTime <= w.tlPre || tlTime >= w.tlPost) continue;
    var db = baseDb;
    if (tlTime >= w.tlDown && tlTime <= w.tlUpStart) {
      db = duckDb;
    } else if (tlTime < w.tlDown) {
      var spanD = w.tlDown - w.tlPre;
      var fracD = spanD > 0.0001 ? ((tlTime - w.tlPre) / spanD) : 1;
      var easeD = (1 - Math.cos(Math.PI * fracD)) * 0.5;
      db = baseDb + (duckDb - baseDb) * easeD;
    } else {
      var spanU = w.tlPost - w.tlUpStart;
      var fracU = spanU > 0.0001 ? ((tlTime - w.tlUpStart) / spanU) : 1;
      var easeU = (1 - Math.cos(Math.PI * fracU)) * 0.5;
      db = duckDb + (baseDb - duckDb) * easeU;
    }
    if (duckDb <= baseDb) {
      if (db < bestDb) bestDb = db;
    } else {
      if (db > bestDb) bestDb = db;
    }
  }
  return bestDb;
}

function dowstreamApplyAutoDucking(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var voiceIdx = Math.max(0, (Number(opts.voiceTrack) || 1) - 1);
    var musicIdx = Math.max(0, (Number(opts.musicTrack) || 2) - 1);
    var selectedOnly = Boolean(opts.selectedOnly);
    var baseDb = Number(opts.baseDb);
    if (!isFinite(baseDb)) baseDb = 0;
    var duckDb = Number(opts.duckDb);
    if (!isFinite(duckDb)) duckDb = -12;
    var fadeSec = Math.max(0.08, Number(opts.fadeSec) || 1.0);
    var fadeKeys = Math.max(2, Math.min(6, Math.round(Number(opts.fadeKeys) || 3)));
    var voiceAlign = opts.voiceAlign || 'center';

    var targetMusicEntries = [];
    if (selectedOnly) {
      var selAudio = _etGetSelectedClips(seq, 'audio');
      for (var sa = 0; sa < selAudio.length; sa++) {
        if (selAudio[sa].trackIndex === musicIdx) {
          targetMusicEntries.push(selAudio[sa]);
        }
      }
      if (!targetMusicEntries.length && selAudio.length > 0) {
        targetMusicEntries = selAudio;
      }
      if (!targetMusicEntries.length) {
        return _etStringify({ ok: false, error: 'H\u00e3y click ch\u1ecdn b\u00e0i nh\u1ea1c c\u1ea7n gi\u1ea3m tr\u00ean Timeline (ho\u1eb7c b\u1ecf t\u00edch "Ch\u1ec9 gi\u1ea3m clip \u0111ang ch\u1ecdn").' });
      }
    } else {
      if (musicIdx >= seq.audioTracks.numTracks) {
        return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track Nh\u1ea1c A' + (musicIdx + 1) });
      }
      var mTrackAll = seq.audioTracks[musicIdx];
      for (var ma = 0; ma < mTrackAll.clips.numItems; ma++) {
        if (mTrackAll.clips[ma]) {
          targetMusicEntries.push({ clip: mTrackAll.clips[ma], trackIndex: musicIdx });
        }
      }
    }

    var intervals = opts.customIntervals || [];
    if (!intervals.length) {
      if (voiceIdx >= seq.audioTracks.numTracks) {
        return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track Voice A' + (voiceIdx + 1) });
      }
      var vTrack = seq.audioTracks[voiceIdx];
      for (var v = 0; v < vTrack.clips.numItems; v++) {
        var vc = vTrack.clips[v];
        if (vc) {
          intervals.push({ start: Number(vc.start.seconds), end: Number(vc.end.seconds) });
        }
      }
    }

    if (!intervals.length) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng ph\u00e1t hi\u1ec7n \u0111o\u1ea1n tho\u1ea1i n\u00e0o tr\u00ean Track Voice.' });
    }

    // Merge close speech intervals (< 2 * fadeSec apart) so fade-up and fade-down never overlap or zigzag
    var mergeGapSec = Math.max(0.7, fadeSec * 2.0 + 0.05);
    intervals.sort(function (a, b) { return a.start - b.start; });
    var merged = [intervals[0]];
    for (var m = 1; m < intervals.length; m++) {
      var prev = merged[merged.length - 1];
      if (intervals[m].start - prev.end <= mergeGapSec) {
        prev.end = Math.max(prev.end, intervals[m].end);
      } else {
        merged.push(intervals[m]);
      }
    }

    // 0 dB in Premiere Volume Level corresponds to 10^(-15/20) = 0.17782794
    var REF_ZERO_DB = 0.17782794;
    var windows = _etBuildDuckWindows(merged, fadeSec, voiceAlign);
    var duckedClips = 0;
    var snapshot = [];

    for (var c = 0; c < targetMusicEntries.length; c++) {
      var mEntry = targetMusicEntries[c];
      var mClip = mEntry.clip;
      if (!mClip) continue;
      var volComp = _etFindComponent(mClip, ['ADBE Volume', 'Volume']);
      var lvlProp = volComp ? _etFindProp(volComp, ['Level']) : null;
      if (!lvlProp) continue;

      // Capture pre-ducking volume/keyframes for 1-click Undo
      var snapItem = {
        trackIndex: mEntry.trackIndex,
        clipStartTicks: String(mClip.start.ticks),
        wasTimeVarying: Boolean(lvlProp.isTimeVarying && lvlProp.isTimeVarying()),
        baseVal: Number(lvlProp.getValue()),
        keys: []
      };
      if (snapItem.wasTimeVarying && lvlProp.getKeys) {
        var oldKeys = lvlProp.getKeys();
        if (oldKeys && oldKeys.length) {
          for (var ok = 0; ok < oldKeys.length; ok++) {
            snapItem.keys.push({
              sec: Number(oldKeys[ok].seconds),
              val: Number(lvlProp.getValueAtKey(oldKeys[ok]))
            });
          }
        }
      }
      snapshot.push(snapItem);

      var clipTimelineStart = Number(mClip.start.seconds);
      var clipTimelineEnd = Number(mClip.end.seconds);
      var clipIn = Number(mClip.inPoint.seconds);
      if (clipTimelineEnd <= clipTimelineStart) continue;

      // Sample continuous ducking envelope across [clipTimelineStart, clipTimelineEnd]
      // so split/cut music pieces hold duckDb (-12dB) seamlessly through every cut under voice!
      var sampleTimes = [clipTimelineStart, clipTimelineEnd];
      for (var s = 0; s < windows.length; s++) {
        var w = windows[s];
        if (w.tlPost <= clipTimelineStart || w.tlPre >= clipTimelineEnd) continue;

        for (var dIdx = 0; dIdx < fadeKeys; dIdx++) {
          var dFrac = fadeKeys > 1 ? (dIdx / (fadeKeys - 1)) : 1;
          var dTime = w.tlPre + (w.tlDown - w.tlPre) * dFrac;
          if (dTime > clipTimelineStart + 0.005 && dTime < clipTimelineEnd - 0.005) {
            sampleTimes.push(dTime);
          }
        }

        for (var uIdx = 0; uIdx < fadeKeys; uIdx++) {
          var uFrac = fadeKeys > 1 ? (uIdx / (fadeKeys - 1)) : 1;
          var uTime = w.tlUpStart + (w.tlPost - w.tlUpStart) * uFrac;
          if (uTime > clipTimelineStart + 0.005 && uTime < clipTimelineEnd - 0.005) {
            sampleTimes.push(uTime);
          }
        }
      }

      sampleTimes.sort(function (a, b) { return a - b; });
      var pts = [];
      var minDb = 999;
      var maxDb = -999;
      for (var st = 0; st < sampleTimes.length; st++) {
        var tCur = sampleTimes[st];
        if (pts.length && Math.abs(tCur - pts[pts.length - 1].tlTime) < 0.005) continue;
        var dbCur = _etEvalDuckDbAt(tCur, windows, baseDb, duckDb);
        if (dbCur < minDb) minDb = dbCur;
        if (dbCur > maxDb) maxDb = dbCur;
        pts.push({ tlTime: tCur, db: dbCur });
      }

      _etClearAllKeys(lvlProp);
      if (maxDb - minDb < 0.02) {
        // Entire clip sits at one constant level (e.g. split middle piece completely under voice -> flat duckDb)
        var flatLinear = REF_ZERO_DB * Math.pow(10, pts[0].db / 20);
        try { lvlProp.setTimeVarying(false); } catch (_) {}
        lvlProp.setValue(flatLinear, true);
      } else {
        var startLinear = REF_ZERO_DB * Math.pow(10, pts[0].db / 20);
        lvlProp.setValue(startLinear, true);
        lvlProp.setTimeVarying(true);

        for (var pi = 0; pi < pts.length; pi++) {
          var keep = true;
          if (pi === 0 && pts.length > 1 && Math.abs(pts[0].db - pts[1].db) < 0.02) {
            keep = false;
          } else if (pi === pts.length - 1 && pts.length > 1 && Math.abs(pts[pi].db - pts[pi - 1].db) < 0.02) {
            keep = false;
          }
          if (!keep) continue;
          var mediaTime = clipIn + (pts[pi].tlTime - clipTimelineStart);
          var keyVal = REF_ZERO_DB * Math.pow(10, pts[pi].db / 20);
          var kt = _etMakeTime(mediaTime);
          lvlProp.addKey(kt);
          lvlProp.setValueAtKey(kt, keyVal, true);
        }
      }
      duckedClips++;
    }

    return _etStringify({ ok: true, duckedClips: duckedClips, segmentsCount: merged.length, snapshot: snapshot });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamRestoreDuckSnapshot(snapshotJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var items = _etParseJson(snapshotJson);
    if (!items || !items.length) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 l\u1ecbch s\u1eed gi\u1ea3m nh\u1ea1c \u0111\u1ec3 ho\u00e0n t\u00e1c.' });
    }
    var restored = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.trackIndex >= seq.audioTracks.numTracks) continue;
      var tr = seq.audioTracks[it.trackIndex];
      var clip = null;
      for (var c = 0; c < tr.clips.numItems; c++) {
        if (String(tr.clips[c].start.ticks) === String(it.clipStartTicks)) {
          clip = tr.clips[c];
          break;
        }
      }
      if (!clip) continue;
      var volComp = _etFindComponent(clip, ['ADBE Volume', 'Volume']);
      var lvlProp = volComp ? _etFindProp(volComp, ['Level']) : null;
      if (!lvlProp) continue;

      _etClearAllKeys(lvlProp);
      if (it.wasTimeVarying && it.keys && it.keys.length > 0) {
        lvlProp.setTimeVarying(true);
        for (var k = 0; k < it.keys.length; k++) {
          var kt = _etMakeTime(it.keys[k].sec);
          lvlProp.addKey(kt);
          lvlProp.setValueAtKey(kt, it.keys[k].val, k === it.keys.length - 1);
        }
      } else {
        lvlProp.setValue(isFinite(it.baseVal) ? it.baseVal : 0.17782794, true);
      }
      restored++;
    }
    return _etStringify({ ok: true, restored: restored });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 7. EFFECT / TRANSITION DISCOVERY & GENERIC HOTKEY ACTION EXECUTOR
 * ========================================================================= */
function dowstreamListAvailableEffects() {
  try {
    _etEnsureQE();
    var vList = qe && qe.project && qe.project.getVideoEffectList ? qe.project.getVideoEffectList() : [];
    var aList = qe && qe.project && qe.project.getAudioEffectList ? qe.project.getAudioEffectList() : [];
    var vtList = qe && qe.project && qe.project.getVideoTransitionList ? qe.project.getVideoTransitionList() : [];
    return _etStringify({
      ok: true,
      videoEffects: vList,
      audioEffects: aList,
      videoTransitions: vtList
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyNamedEffectOrTransition(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var qeSeq = _etEnsureQE();
    if (!qeSeq) return _etStringify({ ok: false, error: 'Kh\u00f4ng b\u1eadt \u0111\u01b0\u1ee3c QE DOM.' });

    var opts = _etParseJson(optionsJson);
    var category = opts.category || 'videoEffect'; // videoEffect | audioEffect | videoTransition | audioTransition
    var name = opts.name || '';
    if (!name) return _etStringify({ ok: false, error: 'Thi\u1ebfu t\u00ean hi\u1ec7u \u1ee9ng.' });

    var isAudio = (category === 'audioEffect' || category === 'audioTransition');
    var selected = _etGetSelectedClips(seq, isAudio ? 'audio' : 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn clip tr\u00ean Timeline tr\u01b0\u1edbc khi \u00e1p "' + name + '".' });
    }

    var count = 0;
    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var qeItem = _etGetQeTrackItem(qeSeq, isAudio, entry.trackIndex, entry.clip.start.ticks);
      if (!qeItem) continue;

      if (category === 'videoEffect') {
        var ve = qe.project.getVideoEffectByName(name);
        if (ve) { qeItem.addVideoEffect(ve); count++; }
      } else if (category === 'audioEffect') {
        var ae = qe.project.getAudioEffectByName(name);
        if (ae) { qeItem.addAudioEffect(ae); count++; }
      } else if (category === 'videoTransition') {
        var vt = qe.project.getVideoTransitionByName(name);
        if (vt) { qeItem.addTransition(vt, false, '00;00;00;15'); count++; }
      } else if (category === 'audioTransition') {
        var at = qe.project.getAudioTransitionByName(name);
        if (at) { qeItem.addTransition(at, false, '00;00;00;15'); count++; }
      }
    }

    if (!count) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y hi\u1ec7u \u1ee9ng "' + name + '" tr\u00ean phi\u00ean b\u1ea3n Premiere n\u00e0y.' });
    }
    return _etStringify({ ok: true, applied: count, name: name });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 8. EASEFLOW KEYFRAME READER / WRITER & BIN-TO-TIMELINE CLIP FINDER
 * ========================================================================= */
function _etResolveClipProperty(clip, propKey) {
  if (propKey === 'Position' || propKey === 'Scale' || propKey === 'Rotation') {
    var m = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    return m ? _etFindProp(m, [propKey]) : null;
  }
  if (propKey === 'Opacity') {
    var o = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
    return o ? _etFindProp(o, ['Opacity']) : null;
  }
  return null;
}

function dowstreamReadSelectedKeyframes(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var propKeys = opts.properties || ['Position', 'Scale', 'Rotation', 'Opacity'];
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip c\u00f3 s\u1eb5n Keyframe tr\u00ean Timeline.' });
    }

    var clipsOut = [];
    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var clip = entry.clip;
      var propsOut = [];
      for (var p = 0; p < propKeys.length; p++) {
        var pk = propKeys[p];
        var prop = _etResolveClipProperty(clip, pk);
        if (!prop || !prop.isTimeVarying || !prop.isTimeVarying() || !prop.getKeys) continue;
        var keys = prop.getKeys();
        if (!keys || keys.length < 2) continue;

        var keyObjs = [];
        for (var k = 0; k < keys.length; k++) {
          var tObj = keys[k];
          var val = prop.getValueAtKey(tObj);
          keyObjs.push({ sec: Number(tObj.seconds), val: val });
        }
        propsOut.push({ propKey: pk, keys: keyObjs });
      }
      if (propsOut.length > 0) {
        clipsOut.push({
          trackIndex: entry.trackIndex,
          clipStartTicks: String(clip.start.ticks),
          name: clip.name,
          props: propsOut
        });
      }
    }

    if (!clipsOut.length) {
      return _etStringify({
        ok: false,
        error: 'Clip \u0111ang ch\u1ecdn ch\u01b0a c\u00f3 \u00edt nh\u1ea5t 2 keyframe \u1edf Position / Scale / Rotation / Opacity.'
      });
    }
    return _etStringify({ ok: true, clips: clipsOut });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamWriteKeyframesBatch(payloadJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var payload = _etParseJson(payloadJson);
    var clipsData = payload.clips || [];
    var writtenProps = 0;

    for (var i = 0; i < clipsData.length; i++) {
      var cData = clipsData[i];
      if (cData.trackIndex >= seq.videoTracks.numTracks) continue;
      var tr = seq.videoTracks[cData.trackIndex];
      var targetClip = null;
      for (var c = 0; c < tr.clips.numItems; c++) {
        if (String(tr.clips[c].start.ticks) === String(cData.clipStartTicks)) {
          targetClip = tr.clips[c];
          break;
        }
      }
      if (!targetClip) continue;

      var props = cData.props || [];
      for (var p = 0; p < props.length; p++) {
        var pData = props[p];
        var prop = _etResolveClipProperty(targetClip, pData.propKey);
        if (!prop) continue;

        _etClearAllKeys(prop);
        prop.setTimeVarying(true);
        var keys = pData.keys || [];
        for (var k = 0; k < keys.length; k++) {
          var kt = _etMakeTime(keys[k].sec);
          prop.addKey(kt);
          prop.setValueAtKey(kt, keys[k].val, k === keys.length - 1);
        }
        writtenProps++;
      }
    }

    return _etStringify({ ok: true, writtenProps: writtenProps });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamFindBinSelectionOnTimeline() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var selItems = app.getCurrentProjectViewSelection ? app.getCurrentProjectViewSelection() : null;
    if (!selItems || !selItems.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y click ch\u1ecdn 1 clip trong Project / Bin tr\u01b0\u1edbc.' });
    }

    var targetItem = selItems[0];
    var targetNodeId = String(targetItem.nodeId || '');
    var targetPath = targetItem.getMediaPath ? String(targetItem.getMediaPath() || '') : '';
    var targetNorm = _etNormalizeSourceBaseName(targetPath || targetItem.name);
    var targetSrc = {
      nodeIds: targetNodeId ? [targetNodeId] : [],
      paths: targetPath ? [targetPath.toLowerCase()] : [],
      normNames: targetNorm ? [targetNorm] : [],
      isNest: Boolean(targetItem.isSequence && targetItem.isSequence())
    };
    var matches = [];

    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      var vTr = seq.videoTracks[vt];
      for (var vc = 0; vc < vTr.clips.numItems; vc++) {
        var vClip = vTr.clips[vc];
        if (!vClip || !vClip.projectItem) continue;
        if (_etIsAdjustmentLayerClip(vClip)) continue;
        var vSrc = _etResolveClipSourceKeys(vClip);
        if (_etSourcesMatch(targetSrc, vSrc)) {
          matches.push({
            kind: 'video',
            trackIndex: vt,
            clipRef: vClip,
            name: vClip.name + (vSrc.isNest ? ' (Nest)' : ''),
            track: 'V' + (vt + 1),
            startSec: Number(Number(vClip.start.seconds).toFixed(2)),
            endSec: Number(Number(vClip.end.seconds).toFixed(2)),
            startTicks: String(vClip.start.ticks)
          });
        }
      }
    }

    for (var at = 0; at < seq.audioTracks.numTracks; at++) {
      var aTr = seq.audioTracks[at];
      for (var ac = 0; ac < aTr.clips.numItems; ac++) {
        var aClip = aTr.clips[ac];
        if (!aClip || !aClip.projectItem) continue;
        var aNode = String(aClip.projectItem.nodeId || '');
        var aPath = aClip.projectItem.getMediaPath ? String(aClip.projectItem.getMediaPath() || '').toLowerCase() : '';
        var aMatch = (targetNodeId && aNode === targetNodeId) ||
          (targetPath && aPath && aPath === targetPath.toLowerCase());
        if (aMatch) {
          var aStart = Number(Number(aClip.start.seconds).toFixed(2));
          var dupVideo = false;
          for (var m = 0; m < matches.length; m++) {
            if (Math.abs(matches[m].startSec - aStart) < 0.05) {
              dupVideo = true;
              break;
            }
          }
          if (!dupVideo) {
            matches.push({
              kind: 'audio',
              trackIndex: at,
              clipRef: aClip,
              name: aClip.name,
              track: 'A' + (at + 1),
              startSec: aStart,
              endSec: Number(Number(aClip.end.seconds).toFixed(2)),
              startTicks: String(aClip.start.ticks)
            });
          }
        }
      }
    }

    matches.sort(function (a, b) {
      if (Math.abs(a.startSec - b.startSec) > 0.01) return a.startSec - b.startSec;
      return a.trackIndex - b.trackIndex;
    });

    var jumpedIndex = 0;
    if (matches.length > 0) {
      var cacheKey = String(seq.sequenceID || '') + '::' + (targetNodeId || targetPath || targetItem.name);
      var prev = $.global._dsBinFindState;
      if (prev && prev.key === cacheKey) {
        jumpedIndex = (prev.index + 1) % matches.length;
      } else {
        jumpedIndex = 0;
      }
      $.global._dsBinFindState = { key: cacheKey, index: jumpedIndex };

      var chosen = matches[jumpedIndex];
      seq.setPlayerPosition(chosen.startTicks);
      _etDeselectAllClips(seq);
      try { chosen.clipRef.setSelected(true, true); } catch (_) {}
    }

    var outMatches = [];
    for (var om = 0; om < matches.length; om++) {
      outMatches.push({
        name: matches[om].name,
        track: matches[om].track,
        startSec: matches[om].startSec,
        endSec: matches[om].endSec
      });
    }

    return _etStringify({
      ok: true,
      itemName: targetItem.name,
      matches: outMatches,
      jumpedIndex: jumpedIndex,
      totalMatches: outMatches.length
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 9. SILENCE JUMP-CUT, VOICE CLEANUP, LOWER THIRD / MOGRT, SCALE CHECK,
 *    AUTO LOUDNESS, RESTORE AUDIO FROM CUT VIDEO CLIPS
 * ========================================================================= */
function _etGetSequenceInOutRange(seq) {
  var inSec = -1;
  var outSec = -1;
  try {
    if (seq.getInPointAsTime) {
      var it = seq.getInPointAsTime();
      if (it && typeof it.seconds === 'number' && it.seconds >= 0) inSec = Number(it.seconds);
    }
    if (seq.getOutPointAsTime) {
      var ot = seq.getOutPointAsTime();
      if (ot && typeof ot.seconds === 'number' && ot.seconds > 0) outSec = Number(ot.seconds);
    }
  } catch (_) {}
  if (outSec <= inSec || outSec <= 0) return null;
  return { inSec: inSec, outSec: outSec };
}

function dowstreamGetSelectedClipForSilence(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var scope = String(opts.scope || 'selected'); // selected | inout
    var entries = [];

    var ioRange = null;
    if (scope === 'inout') {
      ioRange = _etGetSequenceInOutRange(seq);
      if (!ioRange) {
        return _etStringify({ ok: false, error: 'Ch\u01b0a \u0111\u1eb7t v\u00f9ng In/Out tr\u00ean Timeline (b\u1ea5m I v\u00e0 O \u0111\u1ec3 ch\u1ecdn v\u00f9ng).' });
      }
      var selA0 = _etGetSelectedClips(seq, 'audio');
      var targetTrackIdx = selA0.length ? selA0[0].trackIndex : 0;
      if (targetTrackIdx < seq.audioTracks.numTracks) {
        var tr = seq.audioTracks[targetTrackIdx];
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (!cl || !cl.projectItem) continue;
          if (Number(cl.end.seconds) > ioRange.inSec + 0.02 && Number(cl.start.seconds) < ioRange.outSec - 0.02) {
            entries.push({ clip: cl, trackIndex: targetTrackIdx, isAudio: true });
          }
        }
      }
      if (!entries.length && !selA0.length) {
        for (var atFallback = 0; atFallback < seq.audioTracks.numTracks; atFallback++) {
          if (atFallback === targetTrackIdx) continue;
          var trFb = seq.audioTracks[atFallback];
          for (var cFb = 0; cFb < trFb.clips.numItems; cFb++) {
            var clFb = trFb.clips[cFb];
            if (!clFb || !clFb.projectItem) continue;
            if (Number(clFb.end.seconds) > ioRange.inSec + 0.02 && Number(clFb.start.seconds) < ioRange.outSec - 0.02) {
              entries.push({ clip: clFb, trackIndex: atFallback, isAudio: true });
            }
          }
          if (entries.length) {
            targetTrackIdx = atFallback;
            break;
          }
        }
      }
      if (!entries.length) {
        return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 clip Audio n\u00e0o n\u1eb1m trong v\u00f9ng In/Out tr\u00ean A' + (targetTrackIdx + 1) + '.' });
      }
    } else {
      var selA = _etGetSelectedClips(seq, 'audio');
      var selV = _etGetSelectedClips(seq, 'video');
      if (selA.length) {
        for (var i = 0; i < selA.length; i++) entries.push({ clip: selA[i].clip, trackIndex: selA[i].trackIndex, isAudio: true });
      } else if (selV.length) {
        for (var j = 0; j < selV.length; j++) entries.push({ clip: selV[j].clip, trackIndex: selV[j].trackIndex, isAudio: false });
      }
      if (!entries.length) {
        return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip tho\u1ea1i (Audio ho\u1eb7c Video) tr\u00ean Timeline.' });
      }
    }

    var clips = [];
    for (var k = 0; k < entries.length; k++) {
      var clip = entries[k].clip;
      var mediaPath = (clip.projectItem && clip.projectItem.getMediaPath) ? clip.projectItem.getMediaPath() : '';
      if (!mediaPath) continue;
      var rawStart = Number(clip.start.seconds);
      var rawEnd = Number(clip.end.seconds);
      var rawIn = Number(clip.inPoint.seconds);
      var rawOut = Number(clip.outPoint.seconds);
      var clipSpeed = 1;
      try {
        if (clip.getSpeed) {
          var sp0 = Math.abs(Number(clip.getSpeed()));
          if (isFinite(sp0) && sp0 > 0.01) clipSpeed = sp0;
        }
      } catch (_spErr) {}
      var effStart = ioRange ? Math.max(rawStart, ioRange.inSec) : rawStart;
      var effEnd = ioRange ? Math.min(rawEnd, ioRange.outSec) : rawEnd;
      if (effEnd <= effStart + 0.05) continue;
      var effIn = rawIn + (effStart - rawStart) * clipSpeed;
      var effOut = Math.max(effIn + 0.05, rawOut - (rawEnd - effEnd) * clipSpeed);
      clips.push({
        name: clip.name,
        filePath: mediaPath,
        isAudio: entries[k].isAudio,
        trackIndex: entries[k].trackIndex,
        clipStartSec: effStart,
        clipEndSec: effEnd,
        inPointSec: effIn,
        outPointSec: effOut
      });
    }
    if (!clips.length) {
      return _etStringify({ ok: false, error: 'Clip \u0111ang ch\u1ecdn kh\u00f4ng c\u00f3 file media g\u1ed1c tr\u00ean \u1ed5 \u0111\u0129a.' });
    }
    // Sort right-to-left so ripple delete on later clips never shifts earlier clips
    clips.sort(function (a, b) { return b.clipStartSec - a.clipStartSec; });
    var first = clips[0];
    return _etStringify({
      ok: true,
      clips: clips,
      name: first.name,
      filePath: first.filePath,
      isAudio: first.isAudio,
      trackIndex: first.trackIndex,
      clipStartSec: first.clipStartSec,
      clipEndSec: first.clipEndSec,
      inPointSec: first.inPointSec,
      outPointSec: first.outPointSec
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyJumpCutSegments(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var keepSegs = opts.keepSegments || [];
    var clipStartSec = Number(opts.clipStartSec) || 0;
    var clipEndSec = Number(opts.clipEndSec) || 0;
    var isAudio = Boolean(opts.isAudio);
    var trackIndex = Number(opts.trackIndex) || 0;
    var doRipple = opts.rippleDelete !== false;
    var applyCleanup = Boolean(opts.applyCleanup);

    if (!keepSegs.length || clipEndSec <= clipStartSec) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 \u0111o\u1ea1n tho\u1ea1i h\u1ee3p l\u1ec7 \u0111\u1ec3 c\u1eaft.' });
    }

    var qeSeq = _etEnsureQE();
    if (!qeSeq) return _etStringify({ ok: false, error: 'Kh\u00f4ng kh\u1edfi t\u1ea1o \u0111\u01b0\u1ee3c QE Sequence.' });

    var clipDur = clipEndSec - clipStartSec;
    var silences = [];
    var cursor = 0;
    for (var i = 0; i < keepSegs.length; i++) {
      var sStart = Math.max(0, Number(keepSegs[i].start) || 0);
      var sEnd = Math.min(clipDur, Number(keepSegs[i].end) || 0);
      if (sStart - cursor > 0.08) {
        silences.push({ start: clipStartSec + cursor, end: clipStartSec + sStart });
      }
      cursor = Math.max(cursor, sEnd);
    }
    if (clipDur - cursor > 0.08) {
      silences.push({ start: clipStartSec + cursor, end: clipEndSec });
    }

    if (!silences.length) {
      return _etStringify({ ok: true, removedSilences: 0, keptSegments: keepSegs.length });
    }

    // Collect target clip + any linked clips on other tracks
    var trackList = isAudio ? seq.audioTracks : seq.videoTracks;
    var targetClip = null;
    if (trackIndex < trackList.numTracks) {
      var tr0 = trackList[trackIndex];
      for (var c0 = 0; c0 < tr0.clips.numItems; c0++) {
        var cl0 = tr0.clips[c0];
        if (cl0 && Number(cl0.start.seconds) <= clipStartSec + 0.03 && Number(cl0.end.seconds) >= clipEndSec - 0.03) {
          targetClip = cl0;
          break;
        }
      }
    }

    var tracksToCut = [{ isAudio: isAudio, trackIndex: trackIndex }];
    if (targetClip && targetClip.getLinkedItems) {
      try {
        var linked = targetClip.getLinkedItems();
        if (linked && linked.numItems) {
          for (var lk = 0; lk < linked.numItems; lk++) {
            var lClip = linked[lk];
            if (!lClip) continue;
            var foundIdx = -1;
            for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
              var vTr = seq.videoTracks[vt];
              for (var vc = 0; vc < vTr.clips.numItems; vc++) {
                if (vTr.clips[vc] === lClip) { foundIdx = vt; break; }
              }
              if (foundIdx >= 0) {
                tracksToCut.push({ isAudio: false, trackIndex: foundIdx });
                break;
              }
            }
            if (foundIdx < 0) {
              for (var at = 0; at < seq.audioTracks.numTracks; at++) {
                var aTr = seq.audioTracks[at];
                for (var ac = 0; ac < aTr.clips.numItems; ac++) {
                  if (aTr.clips[ac] === lClip) { foundIdx = at; break; }
                }
                if (foundIdx >= 0) {
                  tracksToCut.push({ isAudio: true, trackIndex: foundIdx });
                  break;
                }
              }
            }
          }
        }
      } catch (_lkErr) {}
    }

    // Cut all boundaries (in reverse time order to keep track indices stable)
    // Compare against the actual clip boundaries so In/Out sub-ranges razor cleanly at In and Out!
    var rawClipStart = targetClip ? Number(targetClip.start.seconds) : clipStartSec;
    var rawClipEnd = targetClip ? Number(targetClip.end.seconds) : clipEndSec;
    var cutPoints = [];
    for (var s = 0; s < silences.length; s++) {
      if (silences[s].start > rawClipStart + 0.03) cutPoints.push(silences[s].start);
      if (silences[s].end < rawClipEnd - 0.03) cutPoints.push(silences[s].end);
    }
    cutPoints.sort(function (a, b) { return b - a; });

    for (var cp = 0; cp < cutPoints.length; cp++) {
      var cutSec = cutPoints[cp];
      if (cp > 0 && Math.abs(cutPoints[cp - 1] - cutSec) < 0.02) continue;
      var cutTicks = String(Math.round(cutSec * _ET_TICKS_PER_SEC));
      for (var tk = 0; tk < tracksToCut.length; tk++) {
        var tInfo = tracksToCut[tk];
        var qeTr = tInfo.isAudio ? qeSeq.getAudioTrackAt(tInfo.trackIndex) : qeSeq.getVideoTrackAt(tInfo.trackIndex);
        if (qeTr && qeTr.razor) {
          qeTr.razor(cutTicks);
        }
      }
    }

    // Remove silence pieces from end to start
    var removedCount = 0;
    for (var sr = silences.length - 1; sr >= 0; sr--) {
      var sMid = (silences[sr].start + silences[sr].end) * 0.5;
      var didRippleThis = false;
      for (var tk2 = 0; tk2 < tracksToCut.length; tk2++) {
        var info2 = tracksToCut[tk2];
        var domTr = info2.isAudio ? seq.audioTracks[info2.trackIndex] : seq.videoTracks[info2.trackIndex];
        if (!domTr) continue;
        for (var ci = domTr.clips.numItems - 1; ci >= 0; ci--) {
          var piece = domTr.clips[ci];
          if (!piece) continue;
          var pStart = Number(piece.start.seconds);
          var pEnd = Number(piece.end.seconds);
          if (sMid > pStart + 0.01 && sMid < pEnd - 0.01) {
            if (piece.remove) {
              piece.remove(doRipple && !didRippleThis, true);
              if (doRipple) didRippleThis = true;
              removedCount++;
            }
            break;
          }
        }
      }
    }

    if (applyCleanup) {
      for (var tk3 = 0; tk3 < tracksToCut.length; tk3++) {
        if (!tracksToCut[tk3].isAudio) continue;
        var aTrClean = seq.audioTracks[tracksToCut[tk3].trackIndex];
        for (var aci = 0; aci < aTrClean.clips.numItems; aci++) {
          var aPiece = aTrClean.clips[aci];
          if (!aPiece) continue;
          var ps = Number(aPiece.start.seconds);
          if (ps >= clipStartSec - 0.05 && ps <= clipEndSec + 0.05) {
            var aEntry = { clip: aPiece, trackIndex: tracksToCut[tk3].trackIndex };
            _etAddEffectIfMissing(qeSeq, aEntry, ['AE.ADBE Highpass', 'Highpass'], 'Highpass', true);
            _etAddEffectIfMissing(qeSeq, aEntry, ['AE.ADBE DeNoise', 'DeNoise'], 'DeNoise', true);
          }
        }
      }
    }

    return _etStringify({ ok: true, removedSilences: silences.length, removedPieces: removedCount, keptSegments: keepSegs.length });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyVoiceCleanup() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var selected = _etGetSelectedClips(seq, 'audio');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip Audio tho\u1ea1i tr\u00ean Timeline.' });
    }
    var qeSeq = _etEnsureQE();
    var count = 0;
    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var hp = _etAddEffectIfMissing(qeSeq, entry, ['AE.ADBE Highpass', 'Highpass'], 'Highpass', true);
      if (hp) {
        var freq = _etFindProp(hp, ['Cutoff', 'Frequency']);
        if (freq) freq.setValue(90, true);
      }
      _etAddEffectIfMissing(qeSeq, entry, ['AE.ADBE DeNoise', 'DeNoise'], 'DeNoise', true);
      count++;
    }
    return _etStringify({ ok: true, cleaned: count });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamInsertLowerThirdOrMogrt(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var mogrtPath = opts.mogrtPath || '';
    var pngPath = opts.pngPath || '';
    var titleText = opts.titleText || '';
    var subText = opts.subText || '';
    var durationSec = Math.max(1, Number(opts.durationSec) || 4);
    var ph = seq.getPlayerPosition();
    var targetTrackIdx = Math.max(0, seq.videoTracks.numTracks - 1);

    if (mogrtPath && seq.importMGT) {
      var mgtClip = seq.importMGT(mogrtPath, ph.ticks, targetTrackIdx, 0);
      if (mgtClip) {
        try {
          var mgtComp = _etFindComponent(mgtClip, ['Motion Graphics Template', 'Essential Graphics']);
          if (mgtComp && mgtComp.properties) {
            var textIdx = 0;
            for (var p = 0; p < mgtComp.properties.numItems; p++) {
              var prop = mgtComp.properties[p];
              if (!prop) continue;
              var curVal = prop.getValue ? prop.getValue() : null;
              if (typeof curVal === 'string') {
                if (textIdx === 0 && titleText) prop.setValue(titleText, true);
                else if (textIdx === 1 && subText) prop.setValue(subText, true);
                textIdx++;
              }
            }
          }
        } catch (_mErr) {}
        return _etStringify({ ok: true, usedMogrt: true, track: 'V' + (targetTrackIdx + 1) });
      }
    }

    if (!pngPath) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y file \u1ea3nh Lower Third \u0111\u1ec3 ch\u00e8n.' });
    }

    var bin = _dsFindOrCreateBin('DowStream Graphics');
    app.project.importFiles([pngPath], true, bin, false);
    var importedItem = null;
    for (var b = 0; b < bin.children.numItems; b++) {
      var ch = bin.children[b];
      if (ch && ch.getMediaPath && ch.getMediaPath() === pngPath) {
        importedItem = ch;
        break;
      }
    }
    if (!importedItem && bin.children.numItems > 0) {
      importedItem = bin.children[bin.children.numItems - 1];
    }
    if (!importedItem) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng import \u0111\u01b0\u1ee3c \u1ea3nh Lower Third v\u00e0o Project.' });
    }

    var vTrack = seq.videoTracks[targetTrackIdx];
    vTrack.overwriteClip(importedItem, ph);
    for (var c = 0; c < vTrack.clips.numItems; c++) {
      var cl = vTrack.clips[c];
      if (cl && String(cl.start.ticks) === String(ph.ticks)) {
        cl.end = _etMakeTime(Number(cl.start.seconds) + durationSec);
        break;
      }
    }
    return _etStringify({ ok: true, usedMogrt: false, track: 'V' + (targetTrackIdx + 1) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamScanFrameIssues() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
    var issues = [];

    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var tr = seq.videoTracks[t];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var clip = tr.clips[c];
        if (!clip || !clip.projectItem) continue;
        if (_etIsAdjustmentLayerClip(clip) || _etIsOverlayClip(clip, normalBlendVal)) continue;
        // Skip split-screen Grid cells (which have both Transform and Crop intentionally)
        if (_etFindComponent(clip, ['AE.ADBE Crop', 'ADBE Crop', 'Crop']) && _etFindComponent(clip, ['AE.ADBE Geometry2', 'ADBE Geometry2', 'Transform'])) continue;
        var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
        if (!motion) continue;
        var scaleProp = _etFindProp(motion, ['Scale']);
        if (!scaleProp) continue;
        var curScale = Number(scaleProp.getValue()) || 100;
        var res = _etGetClipResolution(clip, seqW, seqH);
        var fillScale = Math.max(seqW / res.w, seqH / res.h) * 100;

        if (curScale + 1.0 < fillScale) {
          issues.push({
            track: 'V' + (t + 1),
            trackIndex: t,
            startTicks: String(clip.start.ticks),
            name: clip.name,
            startSec: Number(Number(clip.start.seconds).toFixed(2)),
            issue: 'undersized',
            curScale: Number(curScale.toFixed(1)),
            recommendedScale: Number(fillScale.toFixed(1))
          });
        } else if (res.w > seqW + 200 && curScale > fillScale + 1.5) {
          issues.push({
            track: 'V' + (t + 1),
            trackIndex: t,
            startTicks: String(clip.start.ticks),
            name: clip.name,
            startSec: Number(Number(clip.start.seconds).toFixed(2)),
            issue: 'oversized_4k',
            curScale: Number(curScale.toFixed(1)),
            recommendedScale: Number(fillScale.toFixed(1))
          });
        }
      }
    }
    return _etStringify({ ok: true, seqW: seqW, seqH: seqH, issues: issues });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamFixFrameIssues() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
    var fixed = 0;

    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
      var tr = seq.videoTracks[t];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var clip = tr.clips[c];
        if (!clip || !clip.projectItem) continue;
        if (_etIsAdjustmentLayerClip(clip) || _etIsOverlayClip(clip, normalBlendVal)) continue;
        if (_etFindComponent(clip, ['AE.ADBE Crop', 'ADBE Crop', 'Crop']) && _etFindComponent(clip, ['AE.ADBE Geometry2', 'ADBE Geometry2', 'Transform'])) continue;
        var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
        if (!motion) continue;
        var scaleProp = _etFindProp(motion, ['Scale']);
        if (!scaleProp) continue;
        var curScale = Number(scaleProp.getValue()) || 100;
        var res = _etGetClipResolution(clip, seqW, seqH);
        var fillScale = Math.max(seqW / res.w, seqH / res.h) * 100;

        if (curScale + 1.0 < fillScale || (res.w > seqW + 200 && curScale > fillScale + 1.5)) {
          if (!scaleProp.isTimeVarying || !scaleProp.isTimeVarying()) {
            scaleProp.setValue(Number(fillScale.toFixed(2)), true);
            fixed++;
          }
        }
      }
    }
    return _etStringify({ ok: true, fixed: fixed });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamFillFrameNow(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var autoOnly = Boolean(opts.autoOnly);
    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var seqId = String(seq.sequenceID || 'seq');
    if (!$.global._dsAutoFilledMap) $.global._dsAutoFilledMap = {};
    var seenMap = $.global._dsAutoFilledMap;

    var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
    var targets = [];
    if (!autoOnly) {
      var sel = _etGetSelectedClips(seq, 'video');
      for (var s = 0; s < sel.length; s++) {
        if (!_etIsAdjustmentLayerClip(sel[s].clip)) targets.push(sel[s]);
      }
    }
    if (!targets.length) {
      for (var t = 0; t < seq.videoTracks.numTracks; t++) {
        var tr = seq.videoTracks[t];
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (!cl || !cl.projectItem) continue;
          if (_etIsAdjustmentLayerClip(cl) || _etIsOverlayClip(cl, normalBlendVal)) continue;
          targets.push({ clip: cl, trackIndex: t });
        }
      }
    }

    var filled = 0;
    for (var i = 0; i < targets.length; i++) {
      var entry = targets[i];
      var clip = entry.clip;
      var clipKey = seqId + '::' + entry.trackIndex + '::' + String(clip.start.ticks) + '::' + String((clip.projectItem && clip.projectItem.nodeId) || clip.name);
      if (autoOnly) {
        if (seenMap[clipKey]) continue;
        seenMap[clipKey] = true;
      }

      var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
      if (!motion) continue;
      var scaleProp = _etFindProp(motion, ['Scale']);
      if (!scaleProp) continue;
      if (scaleProp.isTimeVarying && scaleProp.isTimeVarying()) continue;

      var curScale = Number(scaleProp.getValue()) || 100;
      if (autoOnly && Math.abs(curScale - 100) > 0.5) continue;

      var res = _etGetClipResolution(clip, seqW, seqH);
      var fillScale = Math.max(seqW / res.w, seqH / res.h) * 100;
      if (Math.abs(fillScale - curScale) > 0.5) {
        scaleProp.setValue(Number(fillScale.toFixed(2)), true);
        filled++;
      }
    }
    return _etStringify({ ok: true, filled: filled });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamGetTrackClipsMedia(optionsJsonOrTrackNum) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = (typeof optionsJsonOrTrackNum === 'string' && optionsJsonOrTrackNum.indexOf('{') === 0)
      ? _etParseJson(optionsJsonOrTrackNum)
      : { trackNumber: Number(optionsJsonOrTrackNum) || 1, scope: 'track' };
    var scope = String(opts.scope || 'track'); // selected | inout | track
    var idx = Math.max(0, (Number(opts.trackNumber) || 1) - 1);
    var io = scope === 'inout' ? _etGetSequenceInOutRange(seq) : null;
    if (scope === 'inout' && !io) {
      return _etStringify({ ok: false, error: 'Ch\u01b0a \u0111\u1eb7t v\u00f9ng In/Out tr\u00ean Timeline (b\u1ea5m I v\u00e0 O \u0111\u1ec3 ch\u1ecdn v\u00f9ng).' });
    }

    var items = [];
    if (scope === 'selected') {
      for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var trSel = seq.audioTracks[t];
        for (var cs = 0; cs < trSel.clips.numItems; cs++) {
          var clSel = trSel.clips[cs];
          if (!clSel || !(clSel.isSelected && clSel.isSelected())) continue;
          items.push({
            trackIndex: t,
            clipIndex: cs,
            key: t + ':' + cs,
            name: clSel.name,
            filePath: (clSel.projectItem && clSel.projectItem.getMediaPath) ? clSel.projectItem.getMediaPath() : '',
            inPointSec: Number(clSel.inPoint.seconds),
            outPointSec: Number(clSel.outPoint.seconds)
          });
        }
      }
      return _etStringify({ ok: true, trackIndex: idx, scope: scope, clips: items });
    }

    if (idx >= seq.audioTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track A' + (idx + 1) });
    }
    var tr = seq.audioTracks[idx];
    for (var c = 0; c < tr.clips.numItems; c++) {
      var cl = tr.clips[c];
      if (!cl) continue;
      if (io && (Number(cl.end.seconds) <= io.inSec + 0.02 || Number(cl.start.seconds) >= io.outSec - 0.02)) continue;
      items.push({
        trackIndex: idx,
        clipIndex: c,
        key: idx + ':' + c,
        name: cl.name,
        filePath: (cl.projectItem && cl.projectItem.getMediaPath) ? cl.projectItem.getMediaPath() : '',
        inPointSec: Number(cl.inPoint.seconds),
        outPointSec: Number(cl.outPoint.seconds)
      });
    }
    return _etStringify({ ok: true, trackIndex: idx, scope: scope, clips: items });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyTrackLevels(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var scope = String(opts.scope || 'track'); // selected | inout | track
    var trackIdx = Math.max(0, (Number(opts.trackNumber) || 1) - 1);
    var io = scope === 'inout' ? _etGetSequenceInOutRange(seq) : null;
    if (scope === 'inout' && !io) {
      return _etStringify({ ok: false, error: 'Ch\u01b0a \u0111\u1eb7t v\u00f9ng In/Out tr\u00ean Timeline (b\u1ea5m I v\u00e0 O \u0111\u1ec3 ch\u1ecdn v\u00f9ng).' });
    }

    var REF_ZERO_DB = 0.17782794;
    var defaultDb = Number(opts.targetDb);
    if (!isFinite(defaultDb)) defaultDb = -6;
    var perClipDb = opts.perClipDb || {};
    var updated = 0;

    if (scope === 'selected') {
      for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var trSel = seq.audioTracks[t];
        for (var cs = 0; cs < trSel.clips.numItems; cs++) {
          var clSel = trSel.clips[cs];
          if (!clSel || !(clSel.isSelected && clSel.isSelected())) continue;
          var vcSel = _etFindComponent(clSel, ['ADBE Volume', 'Volume']);
          var lpSel = vcSel ? _etFindProp(vcSel, ['Level']) : null;
          if (!lpSel) continue;
          var kSel = t + ':' + cs;
          var dbSel = perClipDb.hasOwnProperty(kSel) ? Number(perClipDb[kSel]) : (perClipDb.hasOwnProperty(String(cs)) ? Number(perClipDb[String(cs)]) : defaultDb);
          if (!isFinite(dbSel)) dbSel = defaultDb;
          dbSel = Math.max(-36, Math.min(12, dbSel));
          _etClearAllKeys(lpSel);
          lpSel.setValue(REF_ZERO_DB * Math.pow(10, dbSel / 20), true);
          updated++;
        }
      }
      return _etStringify({ ok: true, updated: updated, scope: scope, track: 'Selected' });
    }

    if (trackIdx >= seq.audioTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track A' + (trackIdx + 1) });
    }
    var tr = seq.audioTracks[trackIdx];
    for (var c = 0; c < tr.clips.numItems; c++) {
      var cl = tr.clips[c];
      if (!cl) continue;
      if (io && (Number(cl.end.seconds) <= io.inSec + 0.02 || Number(cl.start.seconds) >= io.outSec - 0.02)) continue;
      var volComp = _etFindComponent(cl, ['ADBE Volume', 'Volume']);
      var lvlProp = volComp ? _etFindProp(volComp, ['Level']) : null;
      if (!lvlProp) continue;

      var kTr = trackIdx + ':' + c;
      var targetDb = perClipDb.hasOwnProperty(kTr) ? Number(perClipDb[kTr]) : (perClipDb.hasOwnProperty(String(c)) ? Number(perClipDb[String(c)]) : defaultDb);
      if (!isFinite(targetDb)) targetDb = defaultDb;
      targetDb = Math.max(-36, Math.min(12, targetDb));

      _etClearAllKeys(lvlProp);
      lvlProp.setValue(REF_ZERO_DB * Math.pow(10, targetDb / 20), true);
      updated++;
    }
    return _etStringify({ ok: true, updated: updated, scope: scope, track: 'A' + (trackIdx + 1) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamRestoreClipAudio(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var targetAudioIdx = Math.max(0, (Number(opts.audioTrack) || 1) - 1);
    if (targetAudioIdx >= seq.audioTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track Audio A' + (targetAudioIdx + 1) });
    }

    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip Video \u0111\u00e3 c\u1eaft tr\u00ean Timeline c\u1ea7n l\u1ea5y l\u1ea1i Audio.' });
    }

    // Lock video tracks that have clips; keep 1 empty video track unlocked as scratch if available so Premiere doesn't spawn V+1, V+2...
    var prevVLocked = [];
    var scratchVIdx = -1;
    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      var vTr = seq.videoTracks[vt];
      prevVLocked.push(vTr.isLocked ? (vTr.isLocked() ? 1 : 0) : 0);
      if (scratchVIdx < 0 && vTr.clips.numItems === 0) {
        scratchVIdx = vt;
        if (vTr.setLocked) { try { vTr.setLocked(0); } catch (_lk0) {} }
      } else if (vTr.setLocked) {
        try { vTr.setLocked(1); } catch (_lk1) {}
      }
    }

    var aTrack = seq.audioTracks[targetAudioIdx];
    var restored = 0;

    try {
      for (var i = 0; i < selected.length; i++) {
        var vClip = selected[i].clip;
        if (!vClip || !vClip.projectItem) continue;
        var pItem = vClip.projectItem;
        if (pItem.setInPoint && pItem.setOutPoint) {
          try {
            pItem.setInPoint(String(vClip.inPoint.ticks), 4);
            pItem.setOutPoint(String(vClip.outPoint.ticks), 4);
          } catch (_ioErr) {
            try {
              pItem.setInPoint(vClip.inPoint, 2);
              pItem.setOutPoint(vClip.outPoint, 2);
            } catch (_ioErr2) {}
          }
        }
        aTrack.overwriteClip(pItem, String(vClip.start.ticks));
        // Clean up any unwanted video clip spawned onto scratch or new video tracks
        for (var sv = 0; sv < seq.videoTracks.numTracks; sv++) {
          if (sv !== scratchVIdx && sv < prevVLocked.length) continue;
          var svTr = seq.videoTracks[sv];
          for (var svc = svTr.clips.numItems - 1; svc >= 0; svc--) {
            var svCl = svTr.clips[svc];
            if (svCl && svCl.projectItem && svCl.projectItem.nodeId === pItem.nodeId &&
                Math.abs((Number(svCl.start.seconds) || 0) - (Number(vClip.start.seconds) || 0)) < 0.05) {
              try { svCl.remove(false, false); } catch (_rmV) {}
            }
          }
        }
        // Ensure exact end match on timeline
        for (var c = 0; c < aTrack.clips.numItems; c++) {
          var aCl = aTrack.clips[c];
          if (aCl && String(aCl.start.ticks) === String(vClip.start.ticks)) {
            try { aCl.end = _etMakeTime(Number(vClip.end.seconds)); } catch (_endErr) {}
            break;
          }
        }
        restored++;
      }
    } finally {
      for (var vt2 = 0; vt2 < prevVLocked.length; vt2++) {
        if (seq.videoTracks[vt2].setLocked) {
          try { seq.videoTracks[vt2].setLocked(prevVLocked[vt2]); } catch (_lk2) {}
        }
      }
    }

    return _etStringify({ ok: true, restored: restored, track: 'A' + (targetAudioIdx + 1) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamRestoreClipVideo(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var targetVideoIdx = Math.max(0, (Number(opts.videoTrack) || 1) - 1);
    if (targetVideoIdx >= seq.videoTracks.numTracks) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track Video V' + (targetVideoIdx + 1) });
    }

    var selected = _etGetSelectedClips(seq, 'audio');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip Audio \u0111\u00e3 c\u1eaft tr\u00ean Timeline c\u1ea7n l\u1ea5y l\u1ea1i h\u00ecnh Video.' });
    }

    // Lock audio tracks with clips; keep 1 empty audio track unlocked as scratch so Premiere does not spawn A7, A8, A9...
    var prevALocked = [];
    var scratchAIdx = -1;
    for (var at = 0; at < seq.audioTracks.numTracks; at++) {
      var aTr = seq.audioTracks[at];
      prevALocked.push(aTr.isLocked ? (aTr.isLocked() ? 1 : 0) : 0);
      if (scratchAIdx < 0 && aTr.clips.numItems === 0) {
        scratchAIdx = at;
        if (aTr.setLocked) { try { aTr.setLocked(0); } catch (_lk0) {} }
      } else if (aTr.setLocked) {
        try { aTr.setLocked(1); } catch (_lk1) {}
      }
    }

    var vTrack = seq.videoTracks[targetVideoIdx];
    var restored = 0;

    try {
      for (var i = 0; i < selected.length; i++) {
        var aClip = selected[i].clip;
        if (!aClip || !aClip.projectItem) continue;
        var pItem = aClip.projectItem;
        if (pItem.setInPoint && pItem.setOutPoint) {
          try {
            pItem.setInPoint(String(aClip.inPoint.ticks), 4);
            pItem.setOutPoint(String(aClip.outPoint.ticks), 4);
          } catch (_ioErr) {
            try {
              pItem.setInPoint(aClip.inPoint, 1);
              pItem.setOutPoint(aClip.outPoint, 1);
            } catch (_ioErr2) {}
          }
        }
        vTrack.overwriteClip(pItem, String(aClip.start.ticks));
        // Clean up any unwanted audio clip spawned onto scratch or newly created audio tracks
        for (var sa = 0; sa < seq.audioTracks.numTracks; sa++) {
          if (sa !== scratchAIdx && sa < prevALocked.length) continue;
          var saTr = seq.audioTracks[sa];
          for (var sac = saTr.clips.numItems - 1; sac >= 0; sac--) {
            var saCl = saTr.clips[sac];
            if (saCl && saCl.projectItem && saCl.projectItem.nodeId === pItem.nodeId &&
                Math.abs((Number(saCl.start.seconds) || 0) - (Number(aClip.start.seconds) || 0)) < 0.05) {
              try { saCl.remove(false, false); } catch (_rmA) {}
            }
          }
        }
        for (var c = 0; c < vTrack.clips.numItems; c++) {
          var vCl = vTrack.clips[c];
          if (vCl && String(vCl.start.ticks) === String(aClip.start.ticks)) {
            try { vCl.end = _etMakeTime(Number(aClip.end.seconds)); } catch (_endErr) {}
            break;
          }
        }
        restored++;
      }
    } finally {
      for (var at2 = 0; at2 < prevALocked.length; at2++) {
        if (seq.audioTracks[at2].setLocked) {
          try { seq.audioTracks[at2].setLocked(prevALocked[at2]); } catch (_lk2) {}
        }
      }
    }

    return _etStringify({ ok: true, restored: restored, track: 'V' + (targetVideoIdx + 1) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamStepTimelineClip(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var dir = opts.direction === 'prev' ? 'prev' : 'next';
    var onlyTrack = Number(opts.trackNumber) || 0; // 0 = all video tracks

    // Fast scan: avoid traversing components of every clip on the timeline (eliminates 1s+ lag)
    if (!$.global._dsNormBlendCache) $.global._dsNormBlendCache = {};
    var seqKey = String(seq.sequenceID || 'seq');
    var normalBlendVal = (typeof $.global._dsNormBlendCache[seqKey] === 'number') ? $.global._dsNormBlendCache[seqKey] : null;
    if (normalBlendVal === null) {
      normalBlendVal = _etGetSequenceNormalBlendValue(seq);
      if (typeof normalBlendVal === 'number') $.global._dsNormBlendCache[seqKey] = normalBlendVal;
    }

    var allClips = [];
    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      if (onlyTrack > 0 && (vt + 1) !== onlyTrack) continue;
      var tr = seq.videoTracks[vt];
      for (var vc = 0; vc < tr.clips.numItems; vc++) {
        var cl = tr.clips[vc];
        if (!cl) continue;
        var pName = String((cl.projectItem && cl.projectItem.name) || cl.name || '');
        if (/adjustment\s*layer/i.test(pName)) continue;
        if (typeof cl.isAdjustmentLayer === 'function') {
          try { if (cl.isAdjustmentLayer()) continue; } catch (_) {}
        }
        var mp = _etGetClipMediaPath(cl);
        if (mp && /\.(png|jpe?g|webp|gif|psd|ai|svg|tif|tiff)$/i.test(mp)) continue;
        if (/(film[\s_-]*burn|light[\s_-]*leak|lens[\s_-]*flare|bokeh|overlay|dust[\s_-]*scratch)/i.test(pName + ' ' + mp)) continue;
        allClips.push({
          clip: cl,
          trackIndex: vt,
          startSec: Number(cl.start.seconds),
          endSec: Number(cl.end.seconds),
          selected: cl.isSelected ? Boolean(cl.isSelected()) : false
        });
      }
    }

    if (!allClips.length) {
      return _etStringify({ ok: false, error: 'Timeline ch\u01b0a c\u00f3 clip video n\u00e0o.' });
    }

    allClips.sort(function (a, b) {
      if (Math.abs(a.startSec - b.startSec) > 0.005) return a.startSec - b.startSec;
      return a.trackIndex - b.trackIndex;
    });

    var phSec = Number(seq.getPlayerPosition().seconds) || 0;
    var curIdx = -1;
    for (var i = 0; i < allClips.length; i++) {
      if (allClips[i].selected) {
        curIdx = i;
        break;
      }
    }
    if (curIdx < 0) {
      for (var j = 0; j < allClips.length; j++) {
        if (phSec >= allClips[j].startSec - 0.02 && phSec < allClips[j].endSec - 0.02) {
          curIdx = j;
          break;
        }
      }
    }

    var targetIdx = 0;
    if (curIdx >= 0) {
      if (dir === 'next') {
        targetIdx = Math.min(allClips.length - 1, curIdx + 1);
        while (targetIdx < allClips.length - 1 && (_etIsAdjustmentLayerClip(allClips[targetIdx].clip) || _etIsOverlayClip(allClips[targetIdx].clip, normalBlendVal))) {
          targetIdx++;
        }
      } else {
        targetIdx = Math.max(0, curIdx - 1);
        while (targetIdx > 0 && (_etIsAdjustmentLayerClip(allClips[targetIdx].clip) || _etIsOverlayClip(allClips[targetIdx].clip, normalBlendVal))) {
          targetIdx--;
        }
      }
    } else if (dir === 'next') {
      targetIdx = 0;
      for (var n = 0; n < allClips.length; n++) {
        if (allClips[n].startSec > phSec + 0.02 && !_etIsAdjustmentLayerClip(allClips[n].clip) && !_etIsOverlayClip(allClips[n].clip, normalBlendVal)) {
          targetIdx = n;
          break;
        }
      }
    } else {
      targetIdx = allClips.length - 1;
      for (var p = allClips.length - 1; p >= 0; p--) {
        if (allClips[p].startSec < phSec - 0.02 && !_etIsAdjustmentLayerClip(allClips[p].clip) && !_etIsOverlayClip(allClips[p].clip, normalBlendVal)) {
          targetIdx = p;
          break;
        }
      }
    }

    // Deselect ONLY currently selected clips (instead of iterating all 300+ clips)
    var prevSelV = _etGetSelectedClips(seq, 'video');
    for (var sv = 0; sv < prevSelV.length; sv++) {
      if (prevSelV[sv].clip.setSelected) prevSelV[sv].clip.setSelected(false, false);
    }
    var prevSelA = _etGetSelectedClips(seq, 'audio');
    for (var sa = 0; sa < prevSelA.length; sa++) {
      if (prevSelA[sa].clip.setSelected) prevSelA[sa].clip.setSelected(false, false);
    }

    var picked = allClips[targetIdx];
    if (picked.clip.setSelected) picked.clip.setSelected(true, true);
    seq.setPlayerPosition(String(picked.clip.start.ticks));

    return _etStringify({
      ok: true,
      name: picked.clip.name,
      track: 'V' + (picked.trackIndex + 1),
      index: targetIdx + 1,
      total: allClips.length,
      startSec: Number(picked.startSec.toFixed(2))
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 10. AUDIO-TO-TEXT SUBTITLES & CAPCUT GRAPHIC BATCH GENERATOR
 * ========================================================================= */
function dowstreamGetAudioForSubtitles(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var scope = opts.scope || 'selected'; // 'selected' | 'track'
    var trackIdx = Math.max(0, (Number(opts.trackNumber) || 1) - 1);
    var inOutOnly = Boolean(opts.inOutOnly);

    var rangeIn = -1;
    var rangeOut = -1;
    if (inOutOnly && seq.getInPointAsTime && seq.getOutPointAsTime) {
      try {
        var inT = seq.getInPointAsTime();
        var outT = seq.getOutPointAsTime();
        if (inT && outT && Number(outT.seconds) > Number(inT.seconds)) {
          rangeIn = Number(inT.seconds);
          rangeOut = Number(outT.seconds);
        }
      } catch (_ioErr) {}
    }

    var rawEntries = [];
    if (scope === 'selected') {
      rawEntries = _etGetSelectedClips(seq, 'audio');
      if (!rawEntries.length) {
        return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip Audio tho\u1ea1i tr\u00ean Timeline (ho\u1eb7c chuy\u1ec3n sang ch\u1ebf \u0111\u1ed9 Theo Track).' });
      }
    } else {
      if (trackIdx >= seq.audioTracks.numTracks) {
        return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Track A' + (trackIdx + 1) });
      }
      var tr = seq.audioTracks[trackIdx];
      for (var c = 0; c < tr.clips.numItems; c++) {
        if (tr.clips[c]) rawEntries.push({ clip: tr.clips[c], trackIndex: trackIdx });
      }
    }

    var clips = [];
    var minStart = 99999999;
    for (var i = 0; i < rawEntries.length; i++) {
      var cl = rawEntries[i].clip;
      if (!cl || !cl.projectItem) continue;
      var fp = cl.projectItem.getMediaPath ? cl.projectItem.getMediaPath() : '';
      if (!fp) continue;
      var cStart = Number(cl.start.seconds);
      var cEnd = Number(cl.end.seconds);
      var cIn = Number(cl.inPoint.seconds);
      var cOut = Number(cl.outPoint.seconds);
      var speed = 1;
      try {
        if (cl.getSpeed) {
          var spVal = Math.abs(Number(cl.getSpeed()));
          if (isFinite(spVal) && spVal > 0.01) speed = spVal;
        }
      } catch (_spSubErr) {}
      var reversed = false;
      try {
        reversed = cl.isSpeedReversed ? Boolean(cl.isSpeedReversed()) : false;
      } catch (_revSubErr) {}
      var timeRemap = _etHasTimeRemapping(cl, seq);

      if (rangeIn >= 0 && rangeOut > rangeIn) {
        if (cEnd <= rangeIn || cStart >= rangeOut) continue;
        if (cStart < rangeIn) {
          var headDelta = (rangeIn - cStart) * speed;
          if (reversed) cOut -= headDelta;
          else cIn += headDelta;
          cStart = rangeIn;
        }
        if (cEnd > rangeOut) {
          var tailDelta = (cEnd - rangeOut) * speed;
          if (reversed) cIn += tailDelta;
          else cOut -= tailDelta;
          cEnd = rangeOut;
        }
        if (cOut < cIn + 0.05) cOut = cIn + 0.05;
      }

      if (cEnd <= cStart) continue;
      if (cStart < minStart) minStart = cStart;
      clips.push({
        name: cl.name,
        filePath: fp,
        clipStartSec: cStart,
        clipEndSec: cEnd,
        inPointSec: cIn,
        outPointSec: cOut,
        speed: speed,
        reversed: reversed,
        timeRemap: timeRemap
      });
    }

    if (!clips.length) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y \u0111o\u1ea1n Audio h\u1ee3p l\u1ec7 \u0111\u1ec3 nh\u1eadn di\u1ec7n ch\u1eef.' });
    }

    clips.sort(function (a, b) { return a.clipStartSec - b.clipStartSec; });
    return _etStringify({ ok: true, originSec: minStart, clips: clips });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamClearGeneratedSubtitles(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson || '{}');
    var trackFilter = Number(opts.trackNumber) || 0;
    var clearBin = opts.clearBin !== false;
    var selectedOnly = Boolean(opts.selectedOnly);
    var hasRange = (typeof opts.rangeStartSec === 'number') && (typeof opts.rangeEndSec === 'number');
    var rStart = hasRange ? (Number(opts.rangeStartSec) - 0.15) : -1;
    var rEnd = hasRange ? (Number(opts.rangeEndSec) + 0.15) : -1;
    var removed = 0;
    var deletedPaths = [];
    var removedPathSet = {};
    var stillUsedPathSet = {};

    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      if (trackFilter > 0 && (vt + 1) !== trackFilter) continue;
      var tr = seq.videoTracks[vt];
      for (var c = tr.clips.numItems - 1; c >= 0; c--) {
        var cl = tr.clips[c];
        if (!cl) continue;
        var cName = String(cl.name || '');
        var cPath = (cl.projectItem && cl.projectItem.getMediaPath) ? String(cl.projectItem.getMediaPath() || '') : '';
        var isSwiftSub = cName.indexOf('SwiftSub_') === 0 ||
          cPath.indexOf('SwiftSub_') >= 0 ||
          cPath.indexOf('SwiftEdit/Subtitles') >= 0 ||
          cPath.indexOf('SwiftEdit\\Subtitles') >= 0;
        if (!isSwiftSub) continue;

        var shouldRemove = true;
        if (selectedOnly) {
          shouldRemove = Boolean(cl.isSelected && cl.isSelected());
        } else if (hasRange) {
          var cs = Number(cl.start.seconds);
          var ce = Number(cl.end.seconds);
          shouldRemove = (ce > rStart && cs < rEnd);
        }

        if (shouldRemove && cl.remove) {
          if (cPath) removedPathSet[cPath] = true;
          cl.remove(false, false);
          removed++;
        } else if (cPath) {
          stillUsedPathSet[cPath] = true;
        }
      }
    }

    if (clearBin && app.project && app.project.rootItem) {
      var root = app.project.rootItem;
      for (var bi = root.children.numItems - 1; bi >= 0; bi--) {
        var item = root.children[bi];
        if (item && item.name === 'SwiftEdit Subtitles') {
          try {
            if (hasRange || selectedOnly) {
              if (item.children) {
                for (var k = item.children.numItems - 1; k >= 0; k--) {
                  var ch = item.children[k];
                  var mp = (ch && ch.getMediaPath) ? String(ch.getMediaPath() || '') : '';
                  if (mp && removedPathSet[mp] && !stillUsedPathSet[mp]) {
                    deletedPaths.push(mp);
                    try { if (ch.deleteAsset) ch.deleteAsset(); } catch (_daErr) {}
                  }
                }
              }
            } else {
              if (item.children) {
                for (var k2 = 0; k2 < item.children.numItems; k2++) {
                  var ch2 = item.children[k2];
                  if (ch2 && ch2.getMediaPath) {
                    var mp2 = String(ch2.getMediaPath() || '');
                    if (mp2 && !stillUsedPathSet[mp2]) deletedPaths.push(mp2);
                  }
                }
              }
              if (item.deleteBin) item.deleteBin();
            }
          } catch (_delBinErr) {}
          break;
        }
      }
    }

    return _etStringify({ ok: true, removed: removed, deletedPaths: deletedPaths });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamCaptureSubtitleDemo() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip ch\u1eef Demo tr\u00ean Timeline \u0111\u1ec3 copy thu\u1ed9c t\u00ednh.' });
    }

    var clip = selected[0].clip;
    var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    var opComp = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
    var posProp = motion ? _etFindProp(motion, ['Position']) : null;
    var scaleProp = motion ? _etFindProp(motion, ['Scale']) : null;
    var rotProp = motion ? _etFindProp(motion, ['Rotation']) : null;
    var opProp = opComp ? _etFindProp(opComp, ['Opacity']) : null;

    var demo = {
      clipName: clip.name,
      position: posProp ? posProp.getValue() : null,
      scale: scaleProp ? Number(scaleProp.getValue()) : 100,
      rotation: rotProp ? Number(rotProp.getValue()) : 0,
      opacity: opProp ? Number(opProp.getValue()) : 100
    };
    return _etStringify({ ok: true, demo: demo });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etApplyDemoTransformToClip(clip, demo) {
  if (!clip || !demo) return;
  try {
    var motion = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    if (motion) {
      if (demo.position && demo.position.length >= 2) {
        var posProp = _etFindProp(motion, ['Position']);
        if (posProp) posProp.setValue(demo.position, true);
      }
      if (isFinite(Number(demo.scale))) {
        var scaleProp = _etFindProp(motion, ['Scale']);
        if (scaleProp) scaleProp.setValue(Number(demo.scale), true);
      }
      if (isFinite(Number(demo.rotation))) {
        var rotProp = _etFindProp(motion, ['Rotation']);
        if (rotProp) rotProp.setValue(Number(demo.rotation), true);
      }
    }
    if (isFinite(Number(demo.opacity))) {
      var opComp = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
      var opProp = opComp ? _etFindProp(opComp, ['Opacity']) : null;
      if (opProp) opProp.setValue(Number(demo.opacity), true);
    }
  } catch (_dtErr) {}
}

function dowstreamInsertSubtitleGraphicsBatch(payloadJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var payload = _etParseJson(payloadJson);
    var items = payload.items || [];
    var trackIdx = Math.max(0, Math.min(seq.videoTracks.numTracks - 1, (Number(payload.trackNumber) || seq.videoTracks.numTracks) - 1));
    var mogrtPath = payload.mogrtPath || '';
    var demoTransform = payload.demoTransform || null;
    var fadeIn = Boolean(payload.fadeIn);
    var fadeOut = Boolean(payload.fadeOut || payload.addCrossDissolve);
    var fadeFr = Math.max(2, Math.min(30, Math.round(Number(payload.fadeFrames) || 6)));
    var fadeTc = '00;00;00;' + (fadeFr < 10 ? ('0' + fadeFr) : String(fadeFr));
    var deletedPaths = [];

    if (payload.replacePrevious && items.length) {
      var minS = Number(items[0].startSec);
      var maxE = Number(items[0].endSec);
      for (var ri = 1; ri < items.length; ri++) {
        if (Number(items[ri].startSec) < minS) minS = Number(items[ri].startSec);
        if (Number(items[ri].endSec) > maxE) maxE = Number(items[ri].endSec);
      }
      var clrRaw = dowstreamClearGeneratedSubtitles(_etStringify({
        trackNumber: trackIdx + 1,
        clearBin: true,
        rangeStartSec: minS,
        rangeEndSec: maxE
      }));
      var clrObj = _etParseJson(clrRaw);
      if (clrObj && clrObj.deletedPaths) deletedPaths = clrObj.deletedPaths;
    }

    if (!items.length) {
      return _etStringify({ ok: false, error: 'Danh s\u00e1ch ph\u1ee5 \u0111\u1ec1 \u0111ang tr\u1ed1ng.' });
    }

    var vTrack = seq.videoTracks[trackIdx];
    var inserted = 0;

    if (mogrtPath && seq.importMGT) {
      for (var m = 0; m < items.length; m++) {
        var itM = items[m];
        var stTicks = String(Math.round(Number(itM.startSec) * _ET_TICKS_PER_SEC));
        var mgtClip = seq.importMGT(mogrtPath, stTicks, trackIdx, 0);
        if (mgtClip) {
          try { mgtClip.end = _etMakeTime(Number(itM.endSec)); } catch (_eM) {}
          try {
            var mComp = _etFindComponent(mgtClip, ['Motion Graphics Template', 'Essential Graphics']);
            if (mComp && mComp.properties) {
              for (var p = 0; p < mComp.properties.numItems; p++) {
                var prop = mComp.properties[p];
                if (prop && prop.getValue && typeof prop.getValue() === 'string') {
                  prop.setValue(String(itM.text || ''), true);
                  break;
                }
              }
            }
          } catch (_tM) {}
          if (fadeIn || fadeOut) {
            try {
              var qeSeqM = _etEnsureQE();
              var qeItemM = _etGetQeTrackItem(qeSeqM, false, trackIdx, mgtClip.start.ticks);
              var cdM = qe.project.getVideoTransitionByName('Cross Dissolve');
              if (qeItemM && cdM) {
                if (fadeIn) qeItemM.addTransition(cdM, true, fadeTc);
                if (fadeOut) qeItemM.addTransition(cdM, false, fadeTc);
              }
            } catch (_cdMErr) {}
          }
          inserted++;
        }
      }
      return _etStringify({ ok: true, inserted: inserted, track: 'V' + (trackIdx + 1) });
    }

    // Batch import all PNG caption files in a single call
    var paths = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].pngPath) paths.push(items[i].pngPath);
    }
    if (!paths.length) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 file \u1ea3nh ph\u1ee5 \u0111\u1ec1 n\u00e0o \u0111\u1ec3 ch\u00e8n.' });
    }

    var bin = _dsFindOrCreateBin('SwiftEdit Subtitles');
    app.project.importFiles(paths, true, bin, false);

    var pathMap = {};
    for (var b = 0; b < bin.children.numItems; b++) {
      var ch = bin.children[b];
      if (ch && ch.getMediaPath) {
        pathMap[ch.getMediaPath()] = ch;
      }
    }

    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      var pItem = pathMap[it.pngPath];
      if (!pItem) continue;
      var sTime = _etMakeTime(Number(it.startSec));
      vTrack.overwriteClip(pItem, String(sTime.ticks));
      for (var c = vTrack.clips.numItems - 1; c >= 0; c--) {
        var cl = vTrack.clips[c];
        if (cl && Math.abs(Number(cl.start.seconds) - Number(it.startSec)) < 0.04) {
          try { cl.end = _etMakeTime(Number(it.endSec)); } catch (_eEnd) {}
          if (demoTransform) _etApplyDemoTransformToClip(cl, demoTransform);
          if (fadeIn || fadeOut) {
            try {
              var qeSeqSub = _etEnsureQE();
              var qeSubItem = _etGetQeTrackItem(qeSeqSub, false, trackIdx, cl.start.ticks);
              var cd = qe.project.getVideoTransitionByName('Cross Dissolve');
              if (qeSubItem && cd) {
                if (fadeIn) qeSubItem.addTransition(cd, true, fadeTc);
                if (fadeOut) qeSubItem.addTransition(cd, false, fadeTc);
              }
            } catch (_cdErr) {}
          }
          break;
        }
      }
      inserted++;
    }

    return _etStringify({ ok: true, inserted: inserted, track: 'V' + (trackIdx + 1), deletedPaths: deletedPaths });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etScanSubtitleTrack(seq, tIdx, found) {
  if (tIdx < 0 || tIdx >= seq.videoTracks.numTracks) return;
  var tr = seq.videoTracks[tIdx];
  for (var c = 0; c < tr.clips.numItems; c++) {
    var cl = tr.clips[c];
    if (!cl) continue;
    var nm = String(cl.name || '');
    var mp = '';
    try { if (cl.projectItem && cl.projectItem.getMediaPath) mp = String(cl.projectItem.getMediaPath() || ''); } catch (_mErr) {}
    if (nm.indexOf('SwiftSub_') === 0 || mp.indexOf('SwiftSub_') >= 0) {
      var baseNm = nm;
      if (baseNm.indexOf('SwiftSub_') !== 0 && mp) {
        var parts = mp.split(/[\\\/]/);
        baseNm = parts[parts.length - 1] || nm;
      }
      found.push({
        name: baseNm,
        mediaPath: mp,
        startSec: Number(Number(cl.start.seconds).toFixed(3)),
        endSec: Number(Number(cl.end.seconds).toFixed(3)),
        trackNumber: tIdx + 1
      });
    }
  }
}

function dowstreamSyncSubtitlesFromTimeline(payloadJson) {
  try {
    var seq = app.project ? app.project.activeSequence : null;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var payload = _etParseJson(payloadJson);
    var reqTrack = Number(payload.trackNumber) || 0;
    var found = [];

    if (reqTrack > 0) {
      _etScanSubtitleTrack(seq, reqTrack - 1, found);
    }
    if (!found.length) {
      for (var t = 0; t < seq.videoTracks.numTracks; t++) {
        if (reqTrack > 0 && t === reqTrack - 1) continue;
        _etScanSubtitleTrack(seq, t, found);
      }
    }

    found.sort(function (a, b) {
      if (a.startSec !== b.startSec) return a.startSec - b.startSec;
      return a.endSec - b.endSec;
    });

    return _etStringify({ ok: true, clips: found });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etNormPath(p) {
  return String(p || '').replace(/\\/g, '/').toLowerCase();
}

function _etAudioTrackIsFree(track, sSec, eSec) {
  if (!track || !track.clips) return false;
  for (var c = 0; c < track.clips.numItems; c++) {
    var cl = track.clips[c];
    if (!cl) continue;
    var cs = cl.start ? Number(cl.start.seconds) : 0;
    var ce = cl.end ? Number(cl.end.seconds) : cs;
    if (ce > sSec + 0.01 && cs < eSec - 0.01) return false;
  }
  return true;
}

function _etFindAudioClipByKey(seq, trackIndex, startTicks) {
  if (!seq || !seq.audioTracks || trackIndex < 0 || trackIndex >= seq.audioTracks.numTracks) return null;
  var tr = seq.audioTracks[trackIndex];
  if (!tr || !tr.clips) return null;
  for (var c = 0; c < tr.clips.numItems; c++) {
    var cl = tr.clips[c];
    if (cl && cl.start && String(cl.start.ticks) === String(startTicks)) return cl;
  }
  return null;
}

function _etFindInsertedAudioClip(track, startSec, pItem, normFp) {
  if (!track || !track.clips) return null;
  var pNodeId = (pItem && pItem.nodeId) ? String(pItem.nodeId) : '';
  for (var c = track.clips.numItems - 1; c >= 0; c--) {
    var cl = track.clips[c];
    if (!cl || !cl.start) continue;
    if (Math.abs(Number(cl.start.seconds) - startSec) >= 0.05) continue;
    var clItem = cl.projectItem;
    if (!clItem) continue;
    if (clItem === pItem) return cl;
    if (pNodeId && clItem.nodeId && String(clItem.nodeId) === pNodeId) return cl;
    if (normFp && clItem.getMediaPath && _etNormPath(clItem.getMediaPath()) === normFp) return cl;
  }
  return null;
}

function _etAssignAudioAiTracks(seq, files, durations, baseTrackIdx, startSec) {
  var usedTracks = {};
  var assigned = [];
  var missing = 0;
  for (var i = 0; i < files.length; i++) {
    var dur = durations[i];
    var chosen = -1;
    for (var t = baseTrackIdx + i; t < seq.audioTracks.numTracks; t++) {
      if (usedTracks[t]) continue;
      var aTr = seq.audioTracks[t];
      if (!aTr || !aTr.overwriteClip) continue;
      if (aTr.isLocked && aTr.isLocked()) continue;
      if (!_etAudioTrackIsFree(aTr, startSec, startSec + dur)) continue;
      chosen = t;
      usedTracks[t] = true;
      break;
    }
    if (chosen < 0) missing++;
    assigned.push(chosen);
  }
  return { assigned: assigned, missing: missing };
}

function dowstreamInsertAudioAiTracks(payloadJson) {
  try {
    var seq = app.project ? app.project.activeSequence : null;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var payload = _etParseJson(payloadJson);
    var files = payload.files || [];
    if (!files.length) return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 file \u00e2m thanh n\u00e0o \u0111\u1ec3 ch\u00e8n.' });

    var startSec = Number(payload.startSec) || 0;
    var baseTrackIdx = Math.max(0, (Number(payload.baseTrackNumber) || 2) - 1);
    var muteOriginal = Boolean(payload.muteOriginalClips);
    var durationsSec = payload.durationsSec || [];

    // Snapshot selected audio clips before any modification; never mute before insertion succeeds
    var origSnaps = [];
    if (muteOriginal) {
      var selAudio = _etGetSelectedClips(seq, 'audio');
      for (var s = 0; s < selAudio.length; s++) {
        origSnaps.push({
          trackIndex: selAudio[s].trackIndex,
          startTicks: String(selAudio[s].clip.start.ticks)
        });
      }
    }

    var bin = _dsFindOrCreateBin('SwiftEdit Audio AI');
    app.project.importFiles(files, true, bin, false);

    var pathMap = {};
    if (bin && bin.children) {
      for (var b = 0; b < bin.children.numItems; b++) {
        var ch = bin.children[b];
        if (ch && ch.getMediaPath) {
          pathMap[_etNormPath(ch.getMediaPath())] = ch;
        }
      }
    }

    var pItems = [];
    var normPaths = [];
    var durations = [];
    for (var fi = 0; fi < files.length; fi++) {
      var nfp = _etNormPath(files[fi]);
      var pItem = pathMap[nfp];
      if (!pItem) {
        return _etStringify({
          ok: false,
          error: 'Kh\u00f4ng import \u0111\u01b0\u1ee3c file v\u00e0o Project: ' + String(files[fi])
        });
      }
      var dur = Number(durationsSec[fi]);
      if (!isFinite(dur) || dur <= 0) {
        dur = 0;
        try {
          if (pItem.getOutPoint && pItem.getInPoint) {
            var oPt = pItem.getOutPoint();
            var iPt = pItem.getInPoint();
            if (oPt && iPt) dur = Number(oPt.seconds) - Number(iPt.seconds);
          }
        } catch (_durErr) {}
        if (!isFinite(dur) || dur <= 0) dur = 0.1;
      }
      pItems.push(pItem);
      normPaths.push(nfp);
      durations.push(dur);
    }

    var plan = _etAssignAudioAiTracks(seq, files, durations, baseTrackIdx, startSec);
    if (plan.missing > 0) {
      var needed = Math.max(plan.missing, (baseTrackIdx + files.length) - seq.audioTracks.numTracks);
      try {
        var q = _etEnsureQE();
        if (q && q.addTracks) {
          q.addTracks(0, seq.videoTracks.numTracks, needed, 1, seq.audioTracks.numTracks, 0, 0, 0);
        }
      } catch (_addTrErr) {}
      plan = _etAssignAudioAiTracks(seq, files, durations, baseTrackIdx, startSec);
    }

    if (plan.missing > 0) {
      return _etStringify({
        ok: false,
        error: 'Kh\u00f4ng \u0111\u1ee7 track Audio tr\u1ed1ng t\u1eeb A' + (baseTrackIdx + 1) + ' \u0111\u1ec3 ch\u00e8n ' + files.length + ' file m\u00e0 kh\u00f4ng ghi \u0111\u00e8 (thi\u1ebfu ' + plan.missing + ' track).'
      });
    }

    var sTime = _etMakeTime(startSec);
    var insertedTracks = [];
    var insertedRecords = [];
    for (var i = 0; i < files.length; i++) {
      var tIdx = plan.assigned[i];
      var aTrack = seq.audioTracks[tIdx];
      aTrack.overwriteClip(pItems[i], String(sTime.ticks));
      var verifiedClip = _etFindInsertedAudioClip(aTrack, startSec, pItems[i], normPaths[i]);
      if (!verifiedClip) {
        for (var rb = insertedRecords.length - 1; rb >= 0; rb--) {
          try {
            if (insertedRecords[rb].clip && insertedRecords[rb].clip.remove) {
              insertedRecords[rb].clip.remove(false, false);
            }
          } catch (_rbErr) {}
        }
        return _etStringify({
          ok: false,
          error: 'Ch\u00e8n file l\u00ean track A' + (tIdx + 1) + ' th\u1ea5t b\u1ea1i, \u0111\u00e3 kh\u00f4i ph\u1ee5c timeline.'
        });
      }
      insertedRecords.push({
        trackIndex: tIdx,
        startTicks: String(verifiedClip.start.ticks),
        clip: verifiedClip
      });
      insertedTracks.push('A' + (tIdx + 1));
    }

    var mutedOriginal = 0;
    if (muteOriginal && origSnaps.length) {
      for (var osIdx = 0; osIdx < origSnaps.length; osIdx++) {
        var snap = origSnaps[osIdx];
        var skipSame = false;
        for (var ir = 0; ir < insertedRecords.length; ir++) {
          if (insertedRecords[ir].trackIndex === snap.trackIndex &&
              insertedRecords[ir].startTicks === snap.startTicks) {
            skipSame = true;
            break;
          }
        }
        if (skipSame) continue;
        var origClip = _etFindAudioClipByKey(seq, snap.trackIndex, snap.startTicks);
        if (origClip) {
          try {
            origClip.disabled = true;
            mutedOriginal++;
          } catch (_mErr) {}
        }
      }
    }

    return _etStringify({
      ok: true,
      inserted: insertedTracks.length,
      tracks: insertedTracks,
      mutedOriginal: mutedOriginal
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 10. NEST-AWARE & ADJUSTMENT-LAYER-AWARE COLOR VAULT + NATIVE PASTE
 * ========================================================================= */
function _etGetClipMediaPath(clip) {
  try {
    if (clip && clip.projectItem && clip.projectItem.getMediaPath) {
      return String(clip.projectItem.getMediaPath() || '');
    }
  } catch (_) {}
  return '';
}

function _etNormalizeSourceBaseName(rawName) {
  var s = String(rawName || '').toLowerCase();
  if (!s) return '';
  s = s.replace(/^.*[\\\/]/, '');
  s = s.replace(/^nest_stabilize_/i, '');
  s = s.replace(/\.[a-z0-9]{2,5}$/i, '');
  s = s.replace(/(_stabilize|_proxy|_render|_sub\d*)$/i, '');
  return s.replace(/^\s+|\s+$/g, '');
}

function _etIsGraphicOrTextClip(clip) {
  if (!clip || !clip.components) return false;
  var mp = _etGetClipMediaPath(clip);
  if (mp && /\.(png|jpe?g|webp|gif|psd|ai|svg|tif|tiff)$/i.test(mp)) return true;
  for (var i = 0; i < clip.components.numItems; i++) {
    var comp = clip.components[i];
    if (!comp) continue;
    var mn = String(comp.matchName || '');
    var dn = String(comp.displayName || '');
    if (mn.indexOf('ADBE Text') !== -1 || /graphic|essential graphics/i.test(dn)) return true;
  }
  return false;
}

function _etIsAdjustmentLayerClip(clip) {
  if (!clip) return false;
  try {
    if (typeof clip.isAdjustmentLayer === 'function' && clip.isAdjustmentLayer()) return true;
  } catch (_) {}
  var pName = String((clip.projectItem && clip.projectItem.name) || clip.name || '');
  if (/adjustment\s*layer/i.test(pName)) return true;
  var isSeq = false;
  try {
    isSeq = Boolean(clip.projectItem && clip.projectItem.isSequence && clip.projectItem.isSequence());
  } catch (_) {}
  var mp = _etGetClipMediaPath(clip);
  if (!isSeq && !mp && !_etIsGraphicOrTextClip(clip)) {
    var lum = _etFindAllComponents(clip, ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color']);
    if (lum.length > 0) return true;
  }
  return false;
}

function _etGetSequenceNormalBlendValue(seq) {
  if (!seq || !seq.videoTracks) return null;
  var counts = {};
  var bestVal = null;
  var bestCount = 0;
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    var tr = seq.videoTracks[t];
    if (!tr || !tr.clips) continue;
    for (var c = 0; c < tr.clips.numItems; c++) {
      var cl = tr.clips[c];
      if (!cl || _etIsAdjustmentLayerClip(cl) || _etIsGraphicOrTextClip(cl)) continue;
      var opComp = _etFindComponent(cl, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
      if (!opComp || !opComp.properties) continue;
      var blendProp = _etFindProp(opComp, ['Blend Mode']);
      if (!blendProp) continue;
      try {
        var bv = blendProp.getValue();
        if (typeof bv === 'number') {
          var k = String(bv);
          counts[k] = (counts[k] || 0) + 1;
          if (counts[k] > bestCount) {
            bestCount = counts[k];
            bestVal = bv;
          }
        }
      } catch (_) {}
    }
  }
  return bestVal;
}

function _etIsOverlayClip(clip, normalBlendVal) {
  if (!clip) return false;
  if (_etIsGraphicOrTextClip(clip)) return true;
  var nm = String(clip.name || '') + ' ' + _etGetClipMediaPath(clip);
  if (/(film[\s_-]*burn|light[\s_-]*leak|lens[\s_-]*flare|bokeh|overlay|dust[\s_-]*scratch)/i.test(nm)) {
    return true;
  }
  var opComp = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
  if (opComp && opComp.properties) {
    var blendProp = _etFindProp(opComp, ['Blend Mode']);
    if (blendProp) {
      try {
        var bv = blendProp.getValue();
        if (typeof bv === 'string' && bv && !/^normal$/i.test(bv)) return true;
        if (typeof bv === 'number' && typeof normalBlendVal === 'number' && bv !== normalBlendVal) return true;
      } catch (_) {}
    }
  }
  return false;
}

function _etFindSequenceByIdOrItem(seqId, projItem) {
  if (!app.project || !app.project.sequences) return null;
  var targetNodeId = projItem ? String(projItem.nodeId || '') : '';
  var targetName = projItem ? String(projItem.name || '') : '';
  for (var i = 0; i < app.project.sequences.numItems; i++) {
    var s = app.project.sequences[i];
    if (!s) continue;
    if (seqId && String(s.sequenceID || '') === String(seqId)) return s;
    if (targetNodeId && s.projectItem && String(s.projectItem.nodeId || '') === targetNodeId) return s;
  }
  if (targetName) {
    for (var j = 0; j < app.project.sequences.numItems; j++) {
      var s2 = app.project.sequences[j];
      if (!s2) continue;
      if (String(s2.name || '') === targetName) return s2;
      if (s2.projectItem && String(s2.projectItem.name || '') === targetName) return s2;
    }
  }
  return null;
}

function _etCollectNestedSources(seqObj, depth, visitedIds, outList) {
  if (!seqObj || depth > 4) return;
  var sid = String(seqObj.sequenceID || seqObj.name || '');
  if (visitedIds[sid]) return;
  visitedIds[sid] = true;

  for (var t = 0; t < seqObj.videoTracks.numTracks; t++) {
    var tr = seqObj.videoTracks[t];
    for (var c = 0; c < tr.clips.numItems; c++) {
      var cl = tr.clips[c];
      if (!cl || !cl.projectItem) continue;
      if (_etIsAdjustmentLayerClip(cl)) continue;
      var dur = Math.max(0.01, (Number(cl.end.seconds) || 0) - (Number(cl.start.seconds) || 0));
      var weight = _etIsOverlayClip(cl) ? dur * 0.05 : dur;
      var isSubSeq = false;
      try {
        isSubSeq = Boolean(cl.projectItem.isSequence && cl.projectItem.isSequence());
      } catch (_) {}
      if (isSubSeq) {
        var subSeq = _etFindSequenceByIdOrItem('', cl.projectItem);
        if (subSeq) _etCollectNestedSources(subSeq, depth + 1, visitedIds, outList);
      } else {
        outList.push({
          nodeId: String(cl.projectItem.nodeId || ''),
          path: _etGetClipMediaPath(cl).toLowerCase(),
          norm: _etNormalizeSourceBaseName(_etGetClipMediaPath(cl) || cl.projectItem.name || cl.name),
          label: String(cl.projectItem.name || cl.name || ''),
          weight: weight
        });
      }
    }
  }
}

function _etResolveClipSourceKeys(clip) {
  var res = { nodeIds: [], paths: [], normNames: [], isNest: false, label: '' };
  if (!clip || !clip.projectItem) return res;
  res.label = String(clip.projectItem.name || clip.name || '');

  var isSeq = false;
  try {
    isSeq = Boolean(clip.projectItem.isSequence && clip.projectItem.isSequence());
  } catch (_) {}

  if (isSeq) {
    res.isNest = true;
    var subSeq = _etFindSequenceByIdOrItem('', clip.projectItem);
    var items = [];
    if (subSeq) {
      _etCollectNestedSources(subSeq, 0, {}, items);
    }
    if (items.length) {
      var grouped = {};
      var bestKey = '';
      var bestItem = null;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var gKey = it.path || it.nodeId || it.norm;
        if (!gKey) continue;
        if (!grouped[gKey]) grouped[gKey] = { weight: 0, item: it };
        grouped[gKey].weight += it.weight;
        if (!bestItem || grouped[gKey].weight > grouped[bestKey].weight) {
          bestKey = gKey;
          bestItem = grouped[gKey].item;
        }
      }
      if (bestItem) {
        if (bestItem.nodeId) res.nodeIds.push(bestItem.nodeId);
        if (bestItem.path) res.paths.push(bestItem.path);
        if (bestItem.norm) res.normNames.push(bestItem.norm);
        res.label = bestItem.label || res.label;
      }
    }
    var nestNorm = _etNormalizeSourceBaseName(clip.projectItem.name || clip.name);
    if (nestNorm && nestNorm.indexOf('nested sequence') !== 0) {
      res.normNames.push(nestNorm);
    }
    return res;
  }

  var nid = String(clip.projectItem.nodeId || '');
  var mp = _etGetClipMediaPath(clip).toLowerCase();
  var nm = _etNormalizeSourceBaseName(mp || clip.projectItem.name || clip.name);
  if (nid) res.nodeIds.push(nid);
  if (mp) res.paths.push(mp);
  if (nm) res.normNames.push(nm);
  return res;
}

function _etHasAnyOverlap(arrA, arrB) {
  for (var i = 0; i < arrA.length; i++) {
    if (!arrA[i]) continue;
    for (var j = 0; j < arrB.length; j++) {
      if (arrA[i] === arrB[j]) return true;
    }
  }
  return false;
}

function _etSourcesMatch(srcA, srcB) {
  if (!srcA || !srcB) return false;
  if (_etHasAnyOverlap(srcA.nodeIds, srcB.nodeIds)) return true;
  if (_etHasAnyOverlap(srcA.paths, srcB.paths)) return true;
  if (srcA.isNest || srcB.isNest) {
    if (_etHasAnyOverlap(srcA.normNames, srcB.normNames)) return true;
  }
  return false;
}

function _etFindDominantVideoUnderClip(seq, alClip, alTrackIndex) {
  if (!seq || !alClip) return null;
  var alStart = Number(alClip.start.seconds) || 0;
  var alEnd = Number(alClip.end.seconds) || 0;
  var bestClip = null;
  var bestScore = -1;

  for (var t = alTrackIndex - 1; t >= 0; t--) {
    var tr = seq.videoTracks[t];
    if (!tr) continue;
    for (var c = 0; c < tr.clips.numItems; c++) {
      var cand = tr.clips[c];
      if (!cand || !cand.projectItem) continue;
      if (_etIsAdjustmentLayerClip(cand)) continue;
      var cStart = Number(cand.start.seconds) || 0;
      var cEnd = Number(cand.end.seconds) || 0;
      var overlap = Math.min(cEnd, alEnd) - Math.max(cStart, alStart);
      if (overlap <= 0.02) continue;

      var score = overlap;
      var normBlend = _etGetSequenceNormalBlendValue(seq);
      if (_etIsOverlayClip(cand, normBlend)) {
        score = score * 0.05;
      } else {
        score = score + (seq.videoTracks.numTracks - t) * 0.001;
      }
      if (score > bestScore) {
        bestScore = score;
        bestClip = cand;
      }
    }
  }
  return bestClip;
}

function _etDeselectAllClips(seq) {
  if (!seq) return;
  for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
    var vTr = seq.videoTracks[vt];
    for (var vc = 0; vc < vTr.clips.numItems; vc++) {
      try { vTr.clips[vc].setSelected(false, true); } catch (_) {}
    }
  }
  for (var at = 0; at < seq.audioTracks.numTracks; at++) {
    var aTr = seq.audioTracks[at];
    for (var ac = 0; ac < aTr.clips.numItems; ac++) {
      try { aTr.clips[ac].setSelected(false, true); } catch (_) {}
    }
  }
}

function _etFindClipByKey(seq, trackIndex, startTicks) {
  if (!seq || trackIndex < 0 || trackIndex >= seq.videoTracks.numTracks) return null;
  var tr = seq.videoTracks[trackIndex];
  for (var c = 0; c < tr.clips.numItems; c++) {
    var cl = tr.clips[c];
    if (cl && String(cl.start.ticks) === String(startTicks)) return cl;
  }
  return null;
}

function _etCapturePropState(prop) {
  if (!prop) return null;
  var state = { name: String(prop.displayName || ''), tv: false, val: null, keys: [] };
  try {
    state.tv = Boolean(prop.isTimeVarying && prop.isTimeVarying());
    if (state.tv && prop.getKeys) {
      var kTimes = prop.getKeys() || [];
      for (var k = 0; k < kTimes.length; k++) {
        state.keys.push({
          ticks: String(kTimes[k].ticks),
          val: prop.getValueAtKey(kTimes[k])
        });
      }
    } else {
      state.val = prop.getValue();
    }
  } catch (_) {
    return null;
  }
  return state;
}

function _etRestorePropState(prop, state) {
  if (!prop || !state) return;
  try {
    _etClearAllKeys(prop);
    if (state.tv && state.keys && state.keys.length && prop.setTimeVarying) {
      prop.setTimeVarying(true);
      for (var k = 0; k < state.keys.length; k++) {
        var t = new Time();
        t.ticks = String(state.keys[k].ticks);
        if (prop.addKey) prop.addKey(t);
        if (prop.setValueAtKey) prop.setValueAtKey(t, state.keys[k].val, 1);
      }
    } else if (state.val !== null && state.val !== undefined) {
      if (prop.setTimeVarying) prop.setTimeVarying(false);
      prop.setValue(state.val, 1);
    }
  } catch (_) {}
}

function _etSnapshotTransforms(entries) {
  var snaps = [];
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var clip = entry.clip;
    var snap = {
      trackIndex: entry.trackIndex,
      startTicks: String(clip.start.ticks),
      motionProps: [],
      opacityProps: [],
      hasWarp: _etFindAllComponents(clip, ['AE.ADBE SubspaceStabilizer', 'ADBE SubspaceStabilizer', 'Warp Stabilizer']).length > 0
    };
    var mot = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    if (mot && mot.properties) {
      for (var p = 0; p < mot.properties.numItems; p++) {
        var ps = _etCapturePropState(mot.properties[p]);
        if (ps) snap.motionProps.push({ idx: p, state: ps });
      }
    }
    var op = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
    if (op && op.properties) {
      for (var q = 0; q < op.properties.numItems; q++) {
        var os = _etCapturePropState(op.properties[q]);
        if (os) snap.opacityProps.push({ idx: q, state: os });
      }
    }
    snaps.push(snap);
  }
  return snaps;
}

function _etRestoreTransforms(seq, snaps) {
  if (!seq || !snaps || !snaps.length) return 0;
  var qeSeq = _etEnsureQE();
  var restored = 0;
  for (var i = 0; i < snaps.length; i++) {
    var snap = snaps[i];
    var clip = _etFindClipByKey(seq, snap.trackIndex, snap.startTicks);
    if (!clip) continue;
    var mot = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    if (mot && mot.properties) {
      for (var p = 0; p < snap.motionProps.length; p++) {
        var mp = snap.motionProps[p];
        if (mp.idx < mot.properties.numItems) {
          _etRestorePropState(mot.properties[mp.idx], mp.state);
        }
      }
    }
    var op = _etFindComponent(clip, ['AE.ADBE Opacity', 'ADBE Opacity', 'Opacity']);
    if (op && op.properties) {
      for (var q = 0; q < snap.opacityProps.length; q++) {
        var opItem = snap.opacityProps[q];
        if (opItem.idx < op.properties.numItems) {
          _etRestorePropState(op.properties[opItem.idx], opItem.state);
        }
      }
    }
    if (!snap.hasWarp && qeSeq) {
      try {
        var qeItem = _etGetQeTrackItem(qeSeq, false, snap.trackIndex, snap.startTicks);
        if (qeItem && typeof qeItem.numComponents === 'number') {
          for (var c = qeItem.numComponents - 1; c >= 0; c--) {
            var qc = qeItem.getComponentAt(c);
            if (qc && (qc.name === 'Warp Stabilizer' || qc.matchName === 'AE.ADBE SubspaceStabilizer') && qc.remove) {
              qc.remove();
            }
          }
        }
      } catch (_) {}
    }
    restored++;
  }
  return restored;
}

function dowstreamPrepareSourceSync(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence n\u00e0o.' });
    var opts = _etParseJson(optionsJson);
    var fromPlayheadOnly = Boolean(opts.fromPlayheadOnly);
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip ho\u1eb7c 1 Adjustment Layer \u0111\u00e3 ch\u1ec9nh m\u00e0u l\u00e0m m\u1eabu.' });
    }

    var refEntry = selected[0];
    var refClip = refEntry.clip;
    var isAL = _etIsAdjustmentLayerClip(refClip);
    var refSource = null;
    var mode = isAL ? 'adjustment_layer' : 'clip';

    if (isAL) {
      var baseClip = _etFindDominantVideoUnderClip(seq, refClip, refEntry.trackIndex);
      if (!baseClip) {
        return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y clip video n\u00e0o n\u1eb1m d\u01b0\u1edbi Adjustment Layer n\u00e0y.' });
      }
      refSource = _etResolveClipSourceKeys(baseClip);
    } else {
      refSource = _etResolveClipSourceKeys(refClip);
    }

    if (!refSource || (!refSource.nodeIds.length && !refSource.paths.length && !refSource.normNames.length)) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng x\u00e1c \u0111\u1ecbnh \u0111\u01b0\u1ee3c file video g\u1ed1c c\u1ee7a m\u1eabu n\u00e0y.' });
    }

    var playheadSec = Number(seq.getPlayerPosition().seconds) || 0;
    var targets = [];

    if (isAL) {
      var alTr = seq.videoTracks[refEntry.trackIndex];
      for (var c = 0; c < alTr.clips.numItems; c++) {
        var candAL = alTr.clips[c];
        if (!candAL || candAL === refClip || !_etIsAdjustmentLayerClip(candAL)) continue;
        if (fromPlayheadOnly && Number(candAL.start.seconds) < playheadSec - 0.05) continue;
        var candBase = _etFindDominantVideoUnderClip(seq, candAL, refEntry.trackIndex);
        if (!candBase) continue;
        var candSrc = _etResolveClipSourceKeys(candBase);
        if (_etSourcesMatch(refSource, candSrc)) {
          targets.push({ clip: candAL, trackIndex: refEntry.trackIndex });
        }
      }
    } else {
      for (var t = 0; t < seq.videoTracks.numTracks; t++) {
        var tr = seq.videoTracks[t];
        for (var k = 0; k < tr.clips.numItems; k++) {
          var cand = tr.clips[k];
          if (!cand || cand === refClip || !cand.projectItem) continue;
          if (_etIsAdjustmentLayerClip(cand)) continue;
          if (fromPlayheadOnly && Number(cand.start.seconds) < playheadSec - 0.05) continue;
          var cSrc = _etResolveClipSourceKeys(cand);
          if (_etSourcesMatch(refSource, cSrc)) {
            targets.push({ clip: cand, trackIndex: t });
          }
        }
      }
    }

    if (!targets.length) {
      return _etStringify({
        ok: false,
        error: 'Kh\u00f4ng t\u00ecm th\u1ea5y m\u1ea3nh c\u1eaft n\u00e0o kh\u00e1c c\u00f9ng ngu\u1ed3n "' + (refSource.label || 'Source') + '".'
      });
    }

    $.global._dsColorSyncSnapshot = {
      seqId: String(seq.sequenceID || ''),
      snaps: _etSnapshotTransforms(targets)
    };

    _etDeselectAllClips(seq);
    refClip.setSelected(true, true);

    return _etStringify({
      ok: true,
      mode: mode,
      sourceName: refSource.label || refClip.name || 'Source',
      targetCount: targets.length
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etActivateSequence(seqObj) {
  if (!seqObj || !app.project) return false;
  try {
    if (app.project.openSequence && seqObj.sequenceID) {
      app.project.openSequence(seqObj.sequenceID);
    }
  } catch (_) {}
  try {
    app.project.activeSequence = seqObj;
  } catch (_) {}
  return true;
}

function _etRemoveLumetriFromClips(seq, snaps) {
  if (!seq || !snaps || !snaps.length) return 0;
  var qeSeq = _etEnsureQE();
  if (!qeSeq) return 0;
  var removed = 0;
  for (var i = 0; i < snaps.length; i++) {
    var s = snaps[i];
    try {
      var qItem = _etGetQeTrackItem(qeSeq, false, s.trackIndex, s.startTicks);
      if (qItem && typeof qItem.numComponents === 'number') {
        for (var c = qItem.numComponents - 1; c >= 0; c--) {
          var qComp = qItem.getComponentAt(c);
          if (qComp && (qComp.name === 'Lumetri Color' || qComp.matchName === 'AE.ADBE Lumetri') && qComp.remove) {
            qComp.remove();
            removed++;
          }
        }
      }
    } catch (_) {}
  }
  return removed;
}

function _etFindVaultClipAtSlot(vaultSeq, slotIndex) {
  if (!vaultSeq || !vaultSeq.videoTracks) return null;
  var slotSec = slotIndex * 10;
  for (var vt = 0; vt < vaultSeq.videoTracks.numTracks; vt++) {
    var vTr = vaultSeq.videoTracks[vt];
    if (!vTr || !vTr.clips) continue;
    for (var c = 0; c < vTr.clips.numItems; c++) {
      var cl = vTr.clips[c];
      if (!cl) continue;
      var cs = Number(cl.start.seconds) || 0;
      if (cs >= slotSec - 0.5 && cs < slotSec + 9.5) {
        return { clip: cl, trackIndex: vt };
      }
    }
  }
  return null;
}

function dowstreamSelectSameSourceOnly(optionsJson) {
  try {
    var prepRaw = dowstreamPrepareSourceSync(optionsJson);
    var prep = _etParseJson(prepRaw);
    if (!prep || !prep.ok) return prepRaw;
    var snapObj = $.global._dsColorSyncSnapshot;
    var seq = app.project && app.project.activeSequence;
    if (seq && snapObj && snapObj.snaps) {
      for (var i = 0; i < snapObj.snaps.length; i++) {
        var s = snapObj.snaps[i];
        var cl = _etFindClipByKey(seq, s.trackIndex, s.startTicks);
        if (cl) cl.setSelected(true, true);
      }
    }
    $.global._dsColorSyncSnapshot = null;
    return _etStringify({
      ok: true,
      mode: prep.mode,
      sourceName: prep.sourceName,
      selectedCount: (prep.targetCount || 0) + 1
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamSelectSyncTargets(optionsJson) {
  try {
    var snapObj = $.global._dsColorSyncSnapshot;
    if (!snapObj || !snapObj.snaps || !snapObj.snaps.length) {
      return _etStringify({ ok: false, error: 'Kh\u00f4ng c\u00f3 danh s\u00e1ch clip \u0111\u00edch.' });
    }
    var opts = _etParseJson(optionsJson);
    var seq = _etFindSequenceByIdOrItem(snapObj.seqId, null) || (app.project && app.project.activeSequence);
    if (!seq) return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Sequence g\u1ed1c.' });
    _etActivateSequence(seq);

    if (opts.clearExistingLumetri !== false) {
      _etRemoveLumetriFromClips(seq, snapObj.snaps);
    }

    _etDeselectAllClips(seq);
    var count = 0;
    for (var i = 0; i < snapObj.snaps.length; i++) {
      var s = snapObj.snaps[i];
      var cl = _etFindClipByKey(seq, s.trackIndex, s.startTicks);
      if (cl) {
        cl.setSelected(true, true);
        count++;
      }
    }
    return _etStringify({ ok: true, selectedCount: count });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamFinishColorPaste() {
  try {
    var snapObj = $.global._dsColorSyncSnapshot;
    if (!snapObj) return _etStringify({ ok: true, applied: 0, verifiedCount: 0 });
    var seq = _etFindSequenceByIdOrItem(snapObj.seqId, null) || (app.project && app.project.activeSequence);
    var restored = _etRestoreTransforms(seq, snapObj.snaps);
    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var verifiedCount = 0;
    if (seq && snapObj.snaps) {
      for (var i = 0; i < snapObj.snaps.length; i++) {
        var s = snapObj.snaps[i];
        var cl = _etFindClipByKey(seq, s.trackIndex, s.startTicks);
        if (cl && _etFindAllComponents(cl, lumetriNames).length > 0) {
          verifiedCount++;
        }
      }
    }
    $.global._dsColorSyncSnapshot = null;
    return _etStringify({ ok: true, applied: restored, verifiedCount: verifiedCount });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function _etClearSequenceClips(seqObj) {
  if (!seqObj) return;
  if (seqObj.videoTracks) {
    for (var vt = 0; vt < seqObj.videoTracks.numTracks; vt++) {
      var vTr = seqObj.videoTracks[vt];
      for (var vc = vTr.clips.numItems - 1; vc >= 0; vc--) {
        try { vTr.clips[vc].remove(false, false); } catch (_) {}
      }
    }
  }
  if (seqObj.audioTracks) {
    for (var at = 0; at < seqObj.audioTracks.numTracks; at++) {
      var aTr = seqObj.audioTracks[at];
      for (var ac = aTr.clips.numItems - 1; ac >= 0; ac--) {
        try { aTr.clips[ac].remove(false, false); } catch (_) {}
      }
    }
  }
}

function _etFindAnySeedClipItem(parentItem, depth) {
  if (!parentItem || !parentItem.children || depth > 4) return null;
  for (var i = 0; i < parentItem.children.numItems; i++) {
    var ch = parentItem.children[i];
    if (!ch) continue;
    if (ch.type === 1 && !(ch.isSequence && ch.isSequence())) {
      return ch;
    }
    if (ch.type === 2 && ch.children) {
      var found = _etFindAnySeedClipItem(ch, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function _etFindOrCreateColorVaultSequence(templateSeq, seedProjectItem) {
  var vaultName = '_SwiftEdit_Color_Vault';
  var cachedId = $.global._dsColorVaultSeqId ? String($.global._dsColorVaultSeqId) : '';
  var existing = _etFindSequenceByIdOrItem(cachedId, { name: vaultName });
  if (existing) {
    $.global._dsColorVaultSeqId = String(existing.sequenceID || '');
    return existing;
  }

  var bin = _dsFindOrCreateBin('SwiftEdit Color Vault');
  if (bin && bin.children) {
    for (var b = 0; b < bin.children.numItems; b++) {
      var item = bin.children[b];
      if (item && item.isSequence && item.isSequence()) {
        var foundInBin = _etFindSequenceByIdOrItem('', item);
        if (foundInBin) {
          try { foundInBin.name = vaultName; } catch (_) {}
          try { if (foundInBin.projectItem) foundInBin.projectItem.name = vaultName; } catch (_) {}
          $.global._dsColorVaultSeqId = String(foundInBin.sequenceID || '');
          return foundInBin;
        }
      }
    }
  }

  var vaultSeq = null;
  // Primary path: create a lightweight 1-clip sequence directly inside the Vault bin
  // without ever cloning/duplicating the user's editing sequence!
  if (app.project && app.project.createNewSequenceFromClips) {
    var seed = seedProjectItem;
    if (!seed || (seed.isSequence && seed.isSequence())) {
      seed = _etFindAnySeedClipItem(app.project.rootItem, 0);
    }
    if (seed) {
      try {
        var created = app.project.createNewSequenceFromClips(vaultName, [seed], bin);
        if (created && created !== templateSeq) {
          vaultSeq = created;
        } else {
          vaultSeq = _etFindSequenceByIdOrItem('', { name: vaultName });
        }
      } catch (_) {}
    }
  }

  // Last-resort fallback only if project has zero regular clip items
  if (!vaultSeq && templateSeq && templateSeq.clone) {
    var okClone = templateSeq.clone();
    if (okClone) {
      var cloneBase = String(templateSeq.name || '');
      for (var i = app.project.sequences.numItems - 1; i >= 0; i--) {
        var s = app.project.sequences[i];
        if (s && s !== templateSeq && String(s.name || '').indexOf(cloneBase) === 0) {
          vaultSeq = s;
          break;
        }
      }
      if (!vaultSeq) {
        vaultSeq = app.project.sequences[app.project.sequences.numItems - 1];
      }
      if (vaultSeq === templateSeq) vaultSeq = null;
    }
  }

  if (!vaultSeq) return null;

  try { vaultSeq.name = vaultName; } catch (_) {}
  try {
    if (vaultSeq.projectItem) {
      vaultSeq.projectItem.name = vaultName;
      if (bin && vaultSeq.projectItem.moveBin) {
        vaultSeq.projectItem.moveBin(bin);
      }
    }
  } catch (_) {}

  _etClearSequenceClips(vaultSeq);
  $.global._dsColorVaultSeqId = String(vaultSeq.sequenceID || '');
  return vaultSeq;
}

function dowstreamVaultEnsureAndPrepareSave(slotIndex) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip ho\u1eb7c Adjustment Layer c\u00f3 m\u00e0u \u0111\u1ec3 l\u01b0u.' });

    var refClip = selected[0].clip;
    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var lumetris = _etFindAllComponents(refClip, lumetriNames);
    var instances = [];
    for (var i = 0; i < lumetris.length; i++) {
      instances.push(_etReadComponentValues(lumetris[i]));
    }

    var vaultSeq = _etFindOrCreateColorVaultSequence(seq, refClip.projectItem);
    if (!vaultSeq) {
      return _etStringify({
        ok: true,
        vaultReady: false,
        clipName: refClip.name || 'Clip',
        values: instances[0] || [],
        instances: instances
      });
    }

    $.global._dsVaultSaveCtx = {
      origSeqId: String(seq.sequenceID || ''),
      vaultSeqId: String(vaultSeq.sequenceID || ''),
      slotIndex: Number(slotIndex) || 0,
      isAL: _etIsAdjustmentLayerClip(refClip)
    };

    _etActivateSequence(seq);
    _etDeselectAllClips(seq);
    refClip.setSelected(true, true);

    return _etStringify({
      ok: true,
      vaultReady: true,
      isAL: $.global._dsVaultSaveCtx.isAL,
      clipName: refClip.name || 'Clip',
      values: instances[0] || [],
      instances: instances
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamVaultSwitchForSave() {
  try {
    var ctx = $.global._dsVaultSaveCtx;
    if (!ctx) return _etStringify({ ok: false, error: 'Thi\u1ebfu ng\u1eef c\u1ea3nh l\u01b0u m\u00e0u.' });
    var vaultSeq = _etFindSequenceByIdOrItem(ctx.vaultSeqId, { name: '_SwiftEdit_Color_Vault' });
    if (!vaultSeq) return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y _SwiftEdit_Color_Vault.' });

    _etActivateSequence(vaultSeq);
    var slotSec = ctx.slotIndex * 10;
    for (var vt = 0; vt < vaultSeq.videoTracks.numTracks; vt++) {
      var vTr = vaultSeq.videoTracks[vt];
      for (var c = vTr.clips.numItems - 1; c >= 0; c--) {
        var cl = vTr.clips[c];
        if (!cl) continue;
        var cs = Number(cl.start.seconds) || 0;
        if (cs >= slotSec - 0.5 && cs < slotSec + 9.5) {
          try { cl.remove(false, false); } catch (_) {}
        }
      }
      try { vTr.setTargeted(vt === 0, true); } catch (_) {}
    }
    vaultSeq.setPlayerPosition(_etMakeTime(slotSec).ticks);
    return _etStringify({ ok: true });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamVaultFinishSave() {
  try {
    var ctx = $.global._dsVaultSaveCtx;
    var savedVerified = false;
    if (ctx) {
      var vaultSeq = _etFindSequenceByIdOrItem(ctx.vaultSeqId, { name: '_SwiftEdit_Color_Vault' });
      if (vaultSeq) {
        var found = _etFindVaultClipAtSlot(vaultSeq, ctx.slotIndex);
        if (found && found.clip) {
          savedVerified = true;
          // Trim to 2s so long clips/ALs never spill into the next 10s slot
          var slotSec = ctx.slotIndex * 10;
          try {
            if (Number(found.clip.end.seconds) > slotSec + 2.5) {
              found.clip.end = _etMakeTime(slotSec + 2.0);
            }
          } catch (_) {}
        }
      }
      if (ctx.origSeqId) {
        var origSeq = _etFindSequenceByIdOrItem(ctx.origSeqId, null);
        if (origSeq) _etActivateSequence(origSeq);
      }
    }
    $.global._dsVaultSaveCtx = null;
    return _etStringify({ ok: true, savedVerified: savedVerified });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamVaultPrepareApply(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var opts = _etParseJson(optionsJson);
    var slotIndex = Number(opts.slotIndex) || 0;
    var dropAsAL = Boolean(opts.dropAsAL);

    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip c\u1ea7n \u00e1p m\u00e0u tr\u00ean Timeline.' });
    }

    var cachedVaultId = $.global._dsColorVaultSeqId ? String($.global._dsColorVaultSeqId) : '';
    var vaultSeq = _etFindSequenceByIdOrItem(cachedVaultId, { name: '_SwiftEdit_Color_Vault' });
    if (!vaultSeq) {
      return _etStringify({ ok: true, useScalarFallback: true });
    }

    var found = _etFindVaultClipAtSlot(vaultSeq, slotIndex);
    if (!found || !found.clip) {
      return _etStringify({ ok: true, useScalarFallback: true });
    }
    var vaultClip = found.clip;

    var minStartSec = 99999999;
    var maxEndSec = 0;
    var maxTrackIdx = 0;
    for (var i = 0; i < selected.length; i++) {
      var eClip = selected[i].clip;
      var sSec = Number(eClip.start.seconds) || 0;
      var eSec = Number(eClip.end.seconds) || 0;
      if (sSec < minStartSec) minStartSec = sSec;
      if (eSec > maxEndSec) maxEndSec = eSec;
      if (selected[i].trackIndex > maxTrackIdx) maxTrackIdx = selected[i].trackIndex;
    }

    $.global._dsColorSyncSnapshot = {
      seqId: String(seq.sequenceID || ''),
      snaps: _etSnapshotTransforms(selected),
      minStartSec: minStartSec,
      maxEndSec: maxEndSec,
      maxTrackIdx: maxTrackIdx,
      dropAsAL: dropAsAL
    };

    _etActivateSequence(vaultSeq);
    _etDeselectAllClips(vaultSeq);
    vaultClip.setSelected(true, true);
    vaultSeq.setPlayerPosition(String(vaultClip.start.ticks));

    return _etStringify({
      ok: true,
      useScalarFallback: false,
      targetCount: selected.length,
      vaultIsAL: _etIsAdjustmentLayerClip(vaultClip)
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamVaultSelectTargetsForApply(optionsJson) {
  try {
    var opts = _etParseJson(optionsJson);
    var dropAsAL = Boolean(opts.dropAsAL);
    var snapObj = $.global._dsColorSyncSnapshot;
    if (!snapObj) return _etStringify({ ok: false, error: 'Thi\u1ebfu snapshot \u00e1p m\u00e0u.' });

    var seq = _etFindSequenceByIdOrItem(snapObj.seqId, null);
    if (!seq) return _etStringify({ ok: false, error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Sequence g\u1ed1c.' });
    _etActivateSequence(seq);

    if (dropAsAL) {
      var minTicks = _etMakeTime(snapObj.minStartSec).ticks;
      var targetIdx = Math.min(seq.videoTracks.numTracks - 1, snapObj.maxTrackIdx + 1);
      for (var t = snapObj.maxTrackIdx + 1; t < seq.videoTracks.numTracks; t++) {
        var tr = seq.videoTracks[t];
        var free = true;
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (!cl) continue;
          if (Number(cl.end.seconds) > snapObj.minStartSec + 0.02 && Number(cl.start.seconds) < snapObj.maxEndSec - 0.02) {
            free = false;
            break;
          }
        }
        if (free) {
          targetIdx = t;
          break;
        }
      }
      for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
        try { seq.videoTracks[vt].setTargeted(vt === targetIdx, true); } catch (_) {}
      }
      seq.setPlayerPosition(minTicks);
      snapObj.pastedTrackIdx = targetIdx;
      return _etStringify({ ok: true, targetTrackIdx: targetIdx });
    }

    if (opts.clearExistingLumetri !== false) {
      _etRemoveLumetriFromClips(seq, snapObj.snaps);
    }

    _etDeselectAllClips(seq);
    for (var i = 0; i < snapObj.snaps.length; i++) {
      var s = snapObj.snaps[i];
      var cl2 = _etFindClipByKey(seq, s.trackIndex, s.startTicks);
      if (cl2) cl2.setSelected(true, true);
    }
    return _etStringify({ ok: true, selectedCount: snapObj.snaps.length });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamVaultFinishDropAL() {
  try {
    var snapObj = $.global._dsColorSyncSnapshot;
    if (!snapObj) return _etStringify({ ok: true, dropped: false });
    var seq = _etFindSequenceByIdOrItem(snapObj.seqId, null) || (app.project && app.project.activeSequence);
    var dropped = false;
    if (seq) {
      for (var vt = seq.videoTracks.numTracks - 1; vt >= 0; vt--) {
        var tr = seq.videoTracks[vt];
        if (!tr) continue;
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (!cl) continue;
          if (Math.abs((Number(cl.start.seconds) || 0) - snapObj.minStartSec) < 0.12 && _etIsAdjustmentLayerClip(cl)) {
            try { cl.end = _etMakeTime(snapObj.maxEndSec); } catch (_) {}
            dropped = true;
            break;
          }
        }
        if (dropped) break;
      }
    }
    $.global._dsColorSyncSnapshot = null;
    return _etStringify({ ok: true, dropped: dropped });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 11. PRO EDITING UTILITIES: BATCH TRANSITIONS, IN/OUT, ENABLE/DISABLE,
 *     COPY/PASTE MOTION, CINEMA LETTERBOX & EXPORT FRAME PNG
 * ========================================================================= */
function _etPad2(n) {
  return n < 10 ? ('0' + n) : String(n);
}

function _etFramesToTimecode(frames) {
  var f = Math.max(2, Math.min(120, Math.round(Number(frames) || 12)));
  var sec = Math.floor(f / 25);
  var rem = f % 25;
  return '00;00;' + _etPad2(sec) + ';' + _etPad2(rem);
}

function dowstreamApplyBatchTransitions(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var opts = _etParseJson(optionsJson);
    var videoTrans = String(opts.videoTransition || 'Cross Dissolve');
    var audioTrans = String(opts.audioTransition || 'Constant Power');
    var targetKind = String(opts.kind || 'video'); // video | audio | both
    var edge = String(opts.edge || 'both'); // start | end | both
    var frames = Math.max(2, Math.min(90, Number(opts.frames) || 12));
    var tc = _etFramesToTimecode(frames);

    var qeSeq = _etEnsureQE();
    if (!qeSeq) return _etStringify({ ok: false, error: 'Kh\u00f4ng kh\u1edfi t\u1ea1o \u0111\u01b0\u1ee3c QE DOM.' });

    var appliedV = 0;
    var appliedA = 0;

    if (targetKind === 'video' || targetKind === 'both') {
      var selV = _etGetSelectedClips(seq, 'video');
      var vtObj = qe.project.getVideoTransitionByName ? qe.project.getVideoTransitionByName(videoTrans) : null;
      if (vtObj && selV.length) {
        for (var i = 0; i < selV.length; i++) {
          var qItemV = _etGetQeTrackItem(qeSeq, false, selV[i].trackIndex, selV[i].clip.start.ticks);
          if (!qItemV || !qItemV.addTransition) continue;
          if (edge === 'start' || edge === 'both') {
            try { qItemV.addTransition(vtObj, true, tc); appliedV++; } catch (_) {}
          }
          if (edge === 'end' || edge === 'both') {
            try { qItemV.addTransition(vtObj, false, tc); appliedV++; } catch (_) {}
          }
        }
      }
    }

    if (targetKind === 'audio' || targetKind === 'both') {
      var selA = _etGetSelectedClips(seq, 'audio');
      var atObj = qe.project.getAudioTransitionByName ? qe.project.getAudioTransitionByName(audioTrans) : null;
      if (atObj && selA.length) {
        for (var j = 0; j < selA.length; j++) {
          var qItemA = _etGetQeTrackItem(qeSeq, true, selA[j].trackIndex, selA[j].clip.start.ticks);
          if (!qItemA || !qItemA.addTransition) continue;
          if (edge === 'start' || edge === 'both') {
            try { qItemA.addTransition(atObj, true, tc); appliedA++; } catch (_) {}
          }
          if (edge === 'end' || edge === 'both') {
            try { qItemA.addTransition(atObj, false, tc); appliedA++; } catch (_) {}
          }
        }
      }
    }

    if (appliedV === 0 && appliedA === 0) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn clip Video/Audio tr\u00ean Timeline tr\u01b0\u1edbc khi th\u00eam chuy\u1ec3n c\u1ea3nh.' });
    }
    return _etStringify({ ok: true, appliedVideo: appliedV, appliedAudio: appliedA, transition: targetKind === 'audio' ? audioTrans : videoTrans });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamSetInOutFromSelection() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var selV = _etGetSelectedClips(seq, 'video');
    var selA = _etGetSelectedClips(seq, 'audio');
    var all = selV.concat(selA);
    if (!all.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip \u0111\u1ec3 \u0111\u1eb7t v\u00f9ng In/Out.' });

    var minStartSec = 99999999;
    var maxEndSec = 0;
    var minTicks = null;
    var maxTicks = null;
    for (var i = 0; i < all.length; i++) {
      var cl = all[i].clip;
      var s = Number(cl.start.seconds) || 0;
      var e = Number(cl.end.seconds) || 0;
      if (s < minStartSec) { minStartSec = s; minTicks = String(cl.start.ticks); }
      if (e > maxEndSec) { maxEndSec = e; maxTicks = String(cl.end.ticks); }
    }
    if (minTicks !== null && maxTicks !== null) {
      seq.setInPoint(minTicks);
      seq.setOutPoint(maxTicks);
      seq.setPlayerPosition(minTicks);
    }
    return _etStringify({
      ok: true,
      inSec: Number(minStartSec.toFixed(2)),
      outSec: Number(maxEndSec.toFixed(2)),
      durationSec: Number((maxEndSec - minStartSec).toFixed(2))
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamToggleClipEnabled() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var all = _etGetSelectedClips(seq, 'video').concat(_etGetSelectedClips(seq, 'audio'));
    if (!all.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn clip c\u1ea7n b\u1eadt/t\u1eaft.' });
    var firstDisabled = Boolean(all[0].clip.disabled);
    var nextDisabled = !firstDisabled;
    for (var i = 0; i < all.length; i++) {
      try { all[i].clip.disabled = nextDisabled; } catch (_) {}
    }
    return _etStringify({ ok: true, count: all.length, disabled: nextDisabled });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamCopyMotionParams() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var sel = _etGetSelectedClips(seq, 'video');
    if (!sel.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn 1 clip m\u1eabu \u0111\u1ec3 copy Motion.' });

    var clip = sel[0].clip;
    var mot = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
    if (!mot || !mot.properties) return _etStringify({ ok: false, error: 'Clip kh\u00f4ng c\u00f3 Motion.' });

    var data = { clipName: clip.name || 'Clip', motionProps: [], cropProps: [] };
    for (var p = 0; p < mot.properties.numItems; p++) {
      var st = _etCapturePropState(mot.properties[p]);
      if (st) data.motionProps.push({ idx: p, state: st });
    }
    var crop = _etFindComponent(clip, ['AE.ADBE Crop', 'ADBE Crop', 'Crop']);
    if (crop && crop.properties) {
      for (var q = 0; q < crop.properties.numItems; q++) {
        var cs = _etCapturePropState(crop.properties[q]);
        if (cs) data.cropProps.push({ idx: q, state: cs });
      }
    }
    $.global._dsCopiedMotion = data;
    return _etStringify({ ok: true, clipName: data.clipName, hasCrop: data.cropProps.length > 0 });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamPasteMotionParams() {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var data = $.global._dsCopiedMotion;
    if (!data || !data.motionProps || !data.motionProps.length) {
      return _etStringify({ ok: false, error: 'Ch\u01b0a copy Motion m\u1eabu n\u00e0o \u2014 h\u00e3y b\u1ea5m Copy Motion tr\u01b0\u1edbc.' });
    }
    var sel = _etGetSelectedClips(seq, 'video');
    if (!sel.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip \u0111\u00edch \u0111\u1ec3 d\u00e1n Motion.' });

    var qeSeq = data.cropProps.length ? _etEnsureQE() : null;
    var applied = 0;
    for (var i = 0; i < sel.length; i++) {
      var clip = sel[i].clip;
      var mot = _etFindComponent(clip, ['AE.ADBE Motion', 'ADBE Motion', 'Motion']);
      if (mot && mot.properties) {
        for (var p = 0; p < data.motionProps.length; p++) {
          var mp = data.motionProps[p];
          if (mp.idx < mot.properties.numItems) {
            _etRestorePropState(mot.properties[mp.idx], mp.state);
          }
        }
        applied++;
      }
      if (data.cropProps.length) {
        var crop = _etAddEffectIfMissing(qeSeq, sel[i], ['AE.ADBE Crop', 'ADBE Crop', 'Crop'], 'Crop', false);
        if (crop && crop.properties) {
          for (var q = 0; q < data.cropProps.length; q++) {
            var cp = data.cropProps[q];
            if (cp.idx < crop.properties.numItems) {
              _etRestorePropState(crop.properties[cp.idx], cp.state);
            }
          }
        }
      }
    }
    return _etStringify({ ok: true, applied: applied, fromName: data.clipName });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyCinemaLetterbox(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var opts = _etParseJson(optionsJson);
    var ratio = Number(opts.ratio) || 2.35; // 2.35, 2.39, 2.0, or 0 to remove
    var sel = _etGetSelectedClips(seq, 'video');
    if (!sel.length) return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn c\u00e1c clip ho\u1eb7c Adjustment Layer c\u1ea7n th\u00eam khung \u0111i\u1ec7n \u1ea3nh.' });

    var seqW = Number(seq.frameSizeHorizontal) || 1920;
    var seqH = Number(seq.frameSizeVertical) || 1080;
    var curRatio = seqW / seqH;
    var cropPct = 0;
    if (ratio > curRatio + 0.01) {
      var targetH = seqW / ratio;
      cropPct = Number(((((seqH - targetH) / 2) / seqH) * 100).toFixed(2));
    }

    var qeSeq = _etEnsureQE();
    var count = 0;
    for (var i = 0; i < sel.length; i++) {
      var crop = _etAddEffectIfMissing(qeSeq, sel[i], ['AE.ADBE Crop', 'ADBE Crop', 'Crop'], 'Crop', false);
      if (crop) {
        var pt = _etFindProp(crop, ['Top']);
        var pb = _etFindProp(crop, ['Bottom']);
        if (pt) pt.setValue(cropPct, true);
        if (pb) pb.setValue(cropPct, true);
        count++;
      }
    }
    return _etStringify({ ok: true, count: count, cropPct: cropPct, ratio: ratio });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamExportCurrentFramePNG(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });
    var opts = _etParseJson(optionsJson);
    var outPath = String(opts.outputPath || '');
    var importToBin = Boolean(opts.importToBin);
    if (!outPath) return _etStringify({ ok: false, error: 'Thi\u1ebfu \u0111\u01b0\u1eddng d\u1eabn xu\u1ea5t \u1ea3nh PNG.' });

    var qeSeq = _etEnsureQE();
    if (!qeSeq || !qeSeq.exportFramePNG) {
      return _etStringify({ ok: false, error: 'Phi\u00ean b\u1ea3n Premiere kh\u00f4ng h\u1ed7 tr\u1ee3 exportFramePNG.' });
    }
    var tc = qeSeq.CTI && qeSeq.CTI.timecode ? String(qeSeq.CTI.timecode) : '00:00:00:00';
    qeSeq.exportFramePNG(tc, outPath);

    if (importToBin) {
      try {
        var bin = _dsFindOrCreateBin('SwiftEdit Stills');
        app.project.importFiles([outPath], true, bin, false);
      } catch (_) {}
    }
    return _etStringify({ ok: true, outputPath: outPath, timecode: tc });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

/* =========================================================================
 * 12. SOURCE ADJUSTMENT LAYER LOOK GALLERY (100% CURVES / LIVE SYNC) & LUT
 * ========================================================================= */
function _etFindProjectItemByNodeId(parentItem, nodeId, depth) {
  if (!parentItem || !parentItem.children || !nodeId || depth > 8) return null;
  var target = String(nodeId);
  for (var i = 0; i < parentItem.children.numItems; i++) {
    var ch = parentItem.children[i];
    if (!ch) continue;
    if (ch.nodeId && String(ch.nodeId) === target) return ch;
    if (ch.type === ProjectItemType.BIN && ch.children) {
      var sub = _etFindProjectItemByNodeId(ch, target, depth + 1);
      if (sub) return sub;
    }
  }
  return null;
}

function _etCollectBinClipItems(binItem, outList, depth) {
  if (!binItem || !binItem.children || depth > 4) return;
  for (var i = 0; i < binItem.children.numItems; i++) {
    var ch = binItem.children[i];
    if (!ch) continue;
    if (ch.type === ProjectItemType.BIN && ch.children) {
      _etCollectBinClipItems(ch, outList, depth + 1);
    } else if (ch.type !== ProjectItemType.BIN) {
      var isSeq = false;
      try { isSeq = Boolean(ch.isSequence && ch.isSequence()); } catch (_) {}
      if (!isSeq) outList.push(ch);
    }
  }
}

function _etBuildNodeIdSet(arr) {
  var map = {};
  if (arr && arr.length) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i]) map[String(arr[i])] = true;
    }
  }
  return map;
}

function _etVideoTrackIsFree(track, sSec, eSec) {
  if (!track || !track.clips) return false;
  for (var c = 0; c < track.clips.numItems; c++) {
    var cl = track.clips[c];
    if (!cl) continue;
    var cs = cl.start ? Number(cl.start.seconds) : 0;
    var ce = cl.end ? Number(cl.end.seconds) : cs;
    if (ce > sSec + 0.02 && cs < eSec - 0.02) return false;
  }
  return true;
}

function _etIsKnownLookClip(clip, lookNodeMap) {
  if (!clip || !clip.projectItem) return false;
  var nid = clip.projectItem.nodeId ? String(clip.projectItem.nodeId) : '';
  if (nid && lookNodeMap[nid]) return true;
  var nm = String(clip.projectItem.name || clip.name || '');
  return nm.indexOf('Look_') === 0;
}

function _etRemoveOverlappingLookClip(seq, minTrackIdx, sSec, eSec, lookNodeMap) {
  var freedTrack = -1;
  for (var t = minTrackIdx; t < seq.videoTracks.numTracks; t++) {
    var tr = seq.videoTracks[t];
    if (!tr || !tr.clips) continue;
    if (tr.isLocked && tr.isLocked()) continue;
    for (var c = tr.clips.numItems - 1; c >= 0; c--) {
      var cl = tr.clips[c];
      if (!cl || !_etIsKnownLookClip(cl, lookNodeMap)) continue;
      var cs = Number(cl.start.seconds);
      var ce = Number(cl.end.seconds);
      if (ce > sSec + 0.02 && cs < eSec - 0.02) {
        // Only remove if this Look AL clip sits essentially on this range
        if (cs >= sSec - 0.08 && ce <= eSec + 0.08) {
          try {
            cl.remove(false, false);
            if (freedTrack < 0) freedTrack = t;
          } catch (_) {}
        }
      }
    }
  }
  return freedTrack;
}

function _etFindTrackAboveForLook(seq, minTrackIdx, sSec, eSec, preferredTrack) {
  if (preferredTrack >= minTrackIdx && preferredTrack < seq.videoTracks.numTracks) {
    var pTr = seq.videoTracks[preferredTrack];
    if (pTr && pTr.overwriteClip && !(pTr.isLocked && pTr.isLocked()) && _etVideoTrackIsFree(pTr, sSec, eSec)) {
      return preferredTrack;
    }
  }
  for (var t = minTrackIdx; t < seq.videoTracks.numTracks; t++) {
    var tr = seq.videoTracks[t];
    if (!tr || !tr.overwriteClip) continue;
    if (tr.isLocked && tr.isLocked()) continue;
    if (_etVideoTrackIsFree(tr, sSec, eSec)) return t;
  }
  // If clip is on the topmost video track (no track above at all), safely add 1 video track
  if (minTrackIdx >= seq.videoTracks.numTracks) {
    try {
      var q = _etEnsureQE();
      if (q && q.addTracks) {
        q.addTracks(1, seq.videoTracks.numTracks, 0, 1, seq.audioTracks.numTracks, 0, 0, 0);
        if (minTrackIdx < seq.videoTracks.numTracks) {
          var newTr = seq.videoTracks[minTrackIdx];
          if (newTr && newTr.overwriteClip && _etVideoTrackIsFree(newTr, sSec, eSec)) {
            return minTrackIdx;
          }
        }
      }
    } catch (_) {}
  }
  return -1;
}

function _etPlaceSingleLookRange(seq, alItem, range, lookNodeMap) {
  var sSec = range.startSec;
  var eSec = range.endSec;
  var minTrackIdx = range.baseTrackIdx + 1;
  var freedTr = _etRemoveOverlappingLookClip(seq, minTrackIdx, sSec, eSec, lookNodeMap);
  var targetIdx = _etFindTrackAboveForLook(seq, minTrackIdx, sSec, eSec, freedTr);
  if (targetIdx < 0) return { ok: false, trackIndex: -1, clip: null };

  var vTr = seq.videoTracks[targetIdx];
  var startTime = _etMakeTime(sSec);
  vTr.overwriteClip(alItem, String(startTime.ticks));

  var placed = null;
  for (var c = vTr.clips.numItems - 1; c >= 0; c--) {
    var cl = vTr.clips[c];
    if (!cl || !cl.start) continue;
    if (Math.abs(Number(cl.start.seconds) - sSec) < 0.05) {
      placed = cl;
      break;
    }
  }
  if (placed) {
    try {
      var dur = Math.max(0.04, eSec - sSec);
      if (placed.inPoint && placed.outPoint) {
        var curOut = Number(placed.outPoint.seconds);
        var curIn = Number(placed.inPoint.seconds);
        if (curOut - curIn < dur - 0.02) {
          placed.outPoint = _etMakeTime(curIn + dur);
        }
      }
      placed.end = _etMakeTime(eSec);
    } catch (_trimErr) {}
  }
  return { ok: Boolean(placed), trackIndex: targetIdx, clip: placed };
}

function _etGatherLookTargetRanges(seq, includeSameSource, mergeAdjacent) {
  var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
  var selV = _etGetSelectedClips(seq, 'video');
  var baseClips = [];
  var sourceKeys = {};

  for (var i = 0; i < selV.length; i++) {
    var e = selV[i];
    if (!e || !e.clip) continue;
    if (_etIsAdjustmentLayerClip(e.clip)) {
      // If user selected an existing AL clip on timeline, target its span directly (for swapping Look)
      var alStart = Number(e.clip.start.seconds);
      var alEnd = Number(e.clip.end.seconds);
      var baseIdx = Math.max(0, e.trackIndex - 1);
      baseClips.push({ startSec: alStart, endSec: alEnd, baseTrackIdx: baseIdx });
      continue;
    }
    baseClips.push({
      startSec: Number(e.clip.start.seconds),
      endSec: Number(e.clip.end.seconds),
      baseTrackIdx: e.trackIndex
    });
    if (includeSameSource) {
      var keys = _etGetClipSourceKeys(e.clip);
      for (var k = 0; k < keys.length; k++) sourceKeys[keys[k]] = true;
    }
  }

  if (includeSameSource) {
    var hasAnyKey = false;
    for (var sk in sourceKeys) {
      if (sourceKeys.hasOwnProperty(sk)) { hasAnyKey = true; break; }
    }
    if (hasAnyKey) {
      for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
        var tr = seq.videoTracks[vt];
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (!cl || !cl.projectItem) continue;
          if (_etIsAdjustmentLayerClip(cl) || _etIsOverlayClip(cl, normalBlendVal)) continue;
          var cKeys = _etGetClipSourceKeys(cl);
          var matched = false;
          for (var ck = 0; ck < cKeys.length; ck++) {
            if (sourceKeys[cKeys[ck]]) { matched = true; break; }
          }
          if (!matched) continue;
          var cs = Number(cl.start.seconds);
          var ce = Number(cl.end.seconds);
          var dup = false;
          for (var b = 0; b < baseClips.length; b++) {
            if (Math.abs(baseClips[b].startSec - cs) < 0.03 && Math.abs(baseClips[b].endSec - ce) < 0.03) {
              dup = true;
              break;
            }
          }
          if (!dup) {
            baseClips.push({ startSec: cs, endSec: ce, baseTrackIdx: vt });
          }
        }
      }
    }
  }

  baseClips.sort(function (a, b) { return a.startSec - b.startSec; });
  if (!mergeAdjacent || baseClips.length <= 1) return baseClips;

  var merged = [baseClips[0]];
  for (var m = 1; m < baseClips.length; m++) {
    var prev = merged[merged.length - 1];
    var cur = baseClips[m];
    if (cur.startSec - prev.endSec <= 0.05) {
      prev.endSec = Math.max(prev.endSec, cur.endSec);
      prev.baseTrackIdx = Math.max(prev.baseTrackIdx, cur.baseTrackIdx);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

function dowstreamCreateLookFromSelection(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var rawName = String(opts.name || '').replace(/^\s+|\s+$/g, '');
    var labelColorIndex = (typeof opts.labelColorIndex === 'number' && isFinite(opts.labelColorIndex)) ? opts.labelColorIndex : 4;
    var templatePath = String(opts.templatePrprojPath || '');
    var usedMap = _etBuildNodeIdSet(opts.usedNodeIds);
    var includeSameSource = Boolean(opts.includeSameSource);
    var mergeAdjacent = opts.mergeAdjacent !== false;

    var looksBin = _dsFindOrCreateBin('SwiftEdit Looks');
    var alItem = null;

    // Tier A: Auto-import a brand-new independent Adjustment Layer from user's template .prproj
    if (templatePath) {
      try {
        var tplFile = new File(templatePath);
        if (tplFile.exists) {
          var beforeItems = [];
          _etCollectBinClipItems(looksBin, beforeItems, 0);
          var beforeMap = {};
          for (var bi = 0; bi < beforeItems.length; bi++) {
            if (beforeItems[bi].nodeId) beforeMap[String(beforeItems[bi].nodeId)] = true;
          }
          app.project.importFiles([templatePath], true, looksBin, false);
          var afterItems = [];
          _etCollectBinClipItems(looksBin, afterItems, 0);
          for (var ai = 0; ai < afterItems.length; ai++) {
            var cand = afterItems[ai];
            var cid = cand.nodeId ? String(cand.nodeId) : '';
            if (!cid || !beforeMap[cid]) {
              alItem = cand;
              try { if (alItem.moveBin) alItem.moveBin(looksBin); } catch (_) {}
              break;
            }
          }
        }
      } catch (_tplErr) {}
    }

    // Tier B: Claim an unused Adjustment Layer already sitting in Bin "SwiftEdit Looks"
    if (!alItem) {
      var binItems = [];
      _etCollectBinClipItems(looksBin, binItems, 0);
      for (var k = 0; k < binItems.length; k++) {
        var bItem = binItems[k];
        var bId = bItem.nodeId ? String(bItem.nodeId) : '';
        if (bId && !usedMap[bId]) {
          alItem = bItem;
          break;
        }
      }
    }

    // Tier C: Claim currently selected Adjustment Layer (on Timeline or in Project Bin) if not already owned
    var alreadyOnTimelineClip = null;
    if (!alItem) {
      var selV0 = _etGetSelectedClips(seq, 'video');
      for (var sv = 0; sv < selV0.length; sv++) {
        var sCl = selV0[sv].clip;
        if (sCl && sCl.projectItem && _etIsAdjustmentLayerClip(sCl)) {
          var sId = sCl.projectItem.nodeId ? String(sCl.projectItem.nodeId) : '';
          if (sId && !usedMap[sId]) {
            alItem = sCl.projectItem;
            alreadyOnTimelineClip = sCl;
            try { if (alItem.moveBin) alItem.moveBin(looksBin); } catch (_) {}
            break;
          }
        }
      }
    }

    if (!alItem && app.getCurrentProjectViewSelection) {
      try {
        var projSel = app.getCurrentProjectViewSelection();
        if (projSel && projSel.length) {
          for (var ps = 0; ps < projSel.length; ps++) {
            var pCand = projSel[ps];
            if (!pCand || pCand.type === ProjectItemType.BIN) continue;
            var pIsSeq = false;
            try { pIsSeq = Boolean(pCand.isSequence && pCand.isSequence()); } catch (_) {}
            if (pIsSeq) continue;
            var pId = pCand.nodeId ? String(pCand.nodeId) : '';
            if (pId && !usedMap[pId] && (/adjustment layer|^look_|^al_/i.test(String(pCand.name || '')))) {
              alItem = pCand;
              try { if (alItem.moveBin) alItem.moveBin(looksBin); } catch (_) {}
              break;
            }
          }
        }
      } catch (_) {}
    }

    if (!alItem) {
      return _etStringify({
        ok: false,
        needsNewAl: true,
        error: 'H\u1ebft Adjustment Layer tr\u1ed1ng! M\u1eb9o nhanh: v\u00e0o Bin "SwiftEdit Looks" (ho\u1eb7c Project) ch\u1ecdn 1 Adjustment Layer r\u1ed3i b\u1ea5m Cmd+D (Win: Ctrl+D) v\u00e0i l\u1ea7n \u0111\u1ec3 nh\u00e2n \u0111\u00f4i s\u1eb5n - ho\u1eb7c ch\u1ecdn 1 file .prproj m\u1eabu \u0111\u1ec3 t\u1ef1 sinh v\u00f4 h\u1ea1n.'
      });
    }

    var safeName = rawName ? ('Look_' + rawName) : ('Look_' + (Number(opts.slotNumber) || 1));
    try { alItem.name = safeName; } catch (_) {}
    try { if (alItem.setColorLabel) alItem.setColorLabel(labelColorIndex); } catch (_) {}

    var nodeId = alItem.nodeId ? String(alItem.nodeId) : '';
    var placedCount = 0;
    var trackNames = [];
    var firstPlaced = alreadyOnTimelineClip;
    var skippedBlocked = 0;

    if (!alreadyOnTimelineClip) {
      var ranges = _etGatherLookTargetRanges(seq, includeSameSource, mergeAdjacent);
      if (ranges.length) {
        var lookNodeMap = _etBuildNodeIdSet(opts.usedNodeIds);
        if (nodeId) lookNodeMap[nodeId] = true;
        for (var r = 0; r < ranges.length; r++) {
          var resPlace = _etPlaceSingleLookRange(seq, alItem, ranges[r], lookNodeMap);
          if (resPlace.ok) {
            placedCount++;
            trackNames.push('V' + (resPlace.trackIndex + 1));
            if (!firstPlaced) firstPlaced = resPlace.clip;
          } else {
            skippedBlocked++;
          }
        }
      }
    } else {
      placedCount = 1;
    }

    if (firstPlaced) {
      _etDeselectAllClips(seq);
      try { firstPlaced.setSelected(true, true); } catch (_) {}
    }

    return _etStringify({
      ok: true,
      nodeId: nodeId,
      name: String(alItem.name || safeName),
      labelColorIndex: labelColorIndex,
      placedCount: placedCount,
      skippedBlocked: skippedBlocked,
      tracks: trackNames
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyLookToSelection(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var nodeId = String(opts.nodeId || '');
    var lookName = String(opts.lookName || '');
    var includeSameSource = Boolean(opts.includeSameSource);
    var mergeAdjacent = opts.mergeAdjacent !== false;
    var lookNodeMap = _etBuildNodeIdSet(opts.knownLookNodeIds);
    if (nodeId) lookNodeMap[nodeId] = true;

    var alItem = nodeId ? _etFindProjectItemByNodeId(app.project.rootItem, nodeId, 0) : null;
    if (!alItem && lookName) {
      var looksBin = _dsFindOrCreateBin('SwiftEdit Looks');
      var binItems = [];
      _etCollectBinClipItems(looksBin, binItems, 0);
      for (var i = 0; i < binItems.length; i++) {
        if (String(binItems[i].name || '') === lookName) {
          alItem = binItems[i];
          break;
        }
      }
    }
    if (!alItem) {
      return _etStringify({
        ok: false,
        error: 'Kh\u00f4ng t\u00ecm th\u1ea5y Adjustment Layer c\u1ee7a b\u1ed1i c\u1ea3nh n\u00e0y trong Project hi\u1ec7n t\u1ea1i.'
      });
    }

    var ranges = _etGatherLookTargetRanges(seq, includeSameSource, mergeAdjacent);
    if (!ranges.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip Video tr\u00ean Timeline \u0111\u1ec3 \u00e1p b\u1ed1i c\u1ea3nh m\u00e0u.' });
    }

    var applied = 0;
    var blocked = 0;
    var tracks = [];
    for (var r = 0; r < ranges.length; r++) {
      var resP = _etPlaceSingleLookRange(seq, alItem, ranges[r], lookNodeMap);
      if (resP.ok) {
        applied++;
        tracks.push('V' + (resP.trackIndex + 1));
      } else {
        blocked++;
      }
    }

    if (applied === 0 && blocked > 0) {
      return _etStringify({
        ok: false,
        error: 'Kh\u00f4ng c\u00f3 Video Track tr\u1ed1ng ph\u00eda tr\u00ean clip (b\u1ecb ch\u1eb7n b\u1edfi Overlay/Meme). H\u00e3y th\u00eam 1 track tr\u1ed1ng gi\u1eefa clip v\u00e0 Overlay r\u1ed3i th\u1eed l\u1ea1i.'
      });
    }

    return _etStringify({
      ok: true,
      appliedCount: applied,
      blockedCount: blocked,
      tracks: tracks,
      nodeId: String(alItem.nodeId || nodeId)
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamScanLooksBin() {
  try {
    var seq = app.project && app.project.activeSequence;
    var looksBin = _dsFindOrCreateBin('SwiftEdit Looks');
    var binItems = [];
    _etCollectBinClipItems(looksBin, binItems, 0);

    var usageMap = {};
    if (seq && seq.videoTracks) {
      for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
        var tr = seq.videoTracks[vt];
        for (var c = 0; c < tr.clips.numItems; c++) {
          var cl = tr.clips[c];
          if (cl && cl.projectItem && cl.projectItem.nodeId) {
            var nid = String(cl.projectItem.nodeId);
            usageMap[nid] = (usageMap[nid] || 0) + 1;
          }
        }
      }
    }

    var items = [];
    for (var i = 0; i < binItems.length; i++) {
      var it = binItems[i];
      var id = it.nodeId ? String(it.nodeId) : '';
      var lbl = 4;
      try { if (it.getColorLabel) lbl = Number(it.getColorLabel()); } catch (_) {}
      items.push({
        nodeId: id,
        name: String(it.name || 'Adjustment Layer'),
        colorLabel: isFinite(lbl) ? lbl : 4,
        usageCount: usageMap[id] || 0
      });
    }

    return _etStringify({
      ok: true,
      items: items,
      projectPath: String((app.project && app.project.path) || '')
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamFocusLookOnTimeline(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var nodeId = String(opts.nodeId || '');
    var selectAll = Boolean(opts.selectAll);
    if (!nodeId) return _etStringify({ ok: false, error: 'Thi\u1ebfu nodeId c\u1ee7a b\u1ed1i c\u1ea3nh.' });

    var matches = [];
    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      var tr = seq.videoTracks[vt];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var cl = tr.clips[c];
        if (cl && cl.projectItem && String(cl.projectItem.nodeId || '') === nodeId) {
          matches.push({ clip: cl, startSec: Number(cl.start.seconds), endSec: Number(cl.end.seconds) });
        }
      }
    }

    if (!matches.length) {
      return _etStringify({ ok: false, error: 'Ch\u01b0a c\u00f3 clip n\u00e0o tr\u00ean Sequence \u0111ang d\u00f9ng b\u1ed1i c\u1ea3nh n\u00e0y.' });
    }

    matches.sort(function (a, b) { return a.startSec - b.startSec; });
    _etDeselectAllClips(seq);

    var phSec = seq.getPlayerPosition ? Number(seq.getPlayerPosition().seconds) : 0;
    var best = matches[0];
    var bestDist = Math.abs((best.startSec + best.endSec) * 0.5 - phSec);
    for (var i = 0; i < matches.length; i++) {
      if (selectAll) {
        try { matches[i].clip.setSelected(true, true); } catch (_) {}
      }
      var dist = Math.abs((matches[i].startSec + matches[i].endSec) * 0.5 - phSec);
      if (dist < bestDist) {
        bestDist = dist;
        best = matches[i];
      }
    }

    if (!selectAll) {
      try { best.clip.setSelected(true, true); } catch (_) {}
    }

    var jumpSec = best.startSec + Math.min(0.2, (best.endSec - best.startSec) * 0.5);
    try { seq.setPlayerPosition(_etMakeTime(jumpSec).ticks); } catch (_) {}

    return _etStringify({ ok: true, count: matches.length, jumpedSec: Number(jumpSec.toFixed(2)) });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamJumpToNextUncoloredClip(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var normalBlendVal = _etGetSequenceNormalBlendValue(seq);
    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];

    // Collect all Adjustment Layer spans for fast coverage test
    var alSpans = [];
    for (var at = 0; at < seq.videoTracks.numTracks; at++) {
      var aTr = seq.videoTracks[at];
      for (var ac = 0; ac < aTr.clips.numItems; ac++) {
        var acl = aTr.clips[ac];
        if (acl && _etIsAdjustmentLayerClip(acl)) {
          alSpans.push({
            trackIndex: at,
            startSec: Number(acl.start.seconds),
            endSec: Number(acl.end.seconds)
          });
        }
      }
    }

    var uncolored = [];
    for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
      var tr = seq.videoTracks[vt];
      for (var c = 0; c < tr.clips.numItems; c++) {
        var cl = tr.clips[c];
        if (!cl || !cl.projectItem) continue;
        if (_etIsAdjustmentLayerClip(cl) || _etIsOverlayClip(cl, normalBlendVal)) continue;

        var cs = Number(cl.start.seconds);
        var ce = Number(cl.end.seconds);
        var mid = (cs + ce) * 0.5;
        var hasColor = Boolean(_etFindComponent(cl, lumetriNames));
        if (!hasColor) {
          for (var s = 0; s < alSpans.length; s++) {
            if (alSpans[s].trackIndex > vt && alSpans[s].startSec <= mid + 0.02 && alSpans[s].endSec >= mid - 0.02) {
              hasColor = true;
              break;
            }
          }
        }
        if (!hasColor) {
          uncolored.push({ clip: cl, trackIndex: vt, startSec: cs, endSec: ce, name: String(cl.name || '') });
        }
      }
    }

    if (!uncolored.length) {
      return _etStringify({ ok: true, found: false, remaining: 0 });
    }

    uncolored.sort(function (a, b) {
      if (Math.abs(a.startSec - b.startSec) > 0.01) return a.startSec - b.startSec;
      return a.trackIndex - b.trackIndex;
    });

    var phSec = seq.getPlayerPosition ? Number(seq.getPlayerPosition().seconds) : 0;
    var chosen = uncolored[0];
    for (var u = 0; u < uncolored.length; u++) {
      if (uncolored[u].startSec > phSec + 0.05) {
        chosen = uncolored[u];
        break;
      }
    }

    _etDeselectAllClips(seq);
    try { chosen.clip.setSelected(true, true); } catch (_) {}
    var jumpSec = chosen.startSec + Math.min(0.2, (chosen.endSec - chosen.startSec) * 0.5);
    try { seq.setPlayerPosition(_etMakeTime(jumpSec).ticks); } catch (_) {}

    return _etStringify({
      ok: true,
      found: true,
      remaining: uncolored.length,
      clipName: chosen.name,
      track: 'V' + (chosen.trackIndex + 1),
      startSec: Number(chosen.startSec.toFixed(2))
    });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}

function dowstreamApplyLutToSelection(optionsJson) {
  try {
    var seq = app.project && app.project.activeSequence;
    if (!seq) return _etStringify({ ok: false, error: 'Ch\u01b0a m\u1edf Sequence.' });

    var opts = _etParseJson(optionsJson);
    var lutPath = String(opts.lutPath || '');
    var slot = String(opts.slot || 'creative'); // creative | input
    var intensity = Number(opts.intensity);
    if (!isFinite(intensity)) intensity = 100;
    intensity = Math.max(0, Math.min(200, intensity));

    if (!lutPath) return _etStringify({ ok: false, error: 'Ch\u01b0a ch\u1ecdn file LUT (.cube).' });
    var selected = _etGetSelectedClips(seq, 'video');
    if (!selected.length) {
      return _etStringify({ ok: false, error: 'H\u00e3y ch\u1ecdn \u00edt nh\u1ea5t 1 clip ho\u1eb7c Adjustment Layer \u0111\u1ec3 g\u1eafn LUT.' });
    }

    var qeSeq = _etEnsureQE();
    var lumetriNames = ['AE.ADBE Lumetri', 'ADBE Lumetri', 'Lumetri Color'];
    var applied = 0;

    for (var i = 0; i < selected.length; i++) {
      var entry = selected[i];
      var lumComp = _etAddEffectIfMissing(qeSeq, entry, lumetriNames, 'Lumetri Color', false);
      if (!lumComp || !lumComp.properties) continue;

      var targetParam = null;
      var intensityParam = null;
      for (var p = 0; p < lumComp.properties.numItems; p++) {
        var prop = lumComp.properties[p];
        if (!prop) continue;
        var dn = String(prop.displayName || '');
        if (slot === 'input' && /^input lut$/i.test(dn)) {
          targetParam = prop;
        } else if (slot !== 'input' && /^look$/i.test(dn)) {
          targetParam = prop;
        } else if (/^intensity$/i.test(dn)) {
          intensityParam = prop;
        }
      }
      if (targetParam) {
        try {
          targetParam.setValue(lutPath, true);
          if (slot !== 'input' && intensityParam) {
            intensityParam.setValue(intensity, true);
          }
          applied++;
        } catch (_setErr) {}
      }
    }

    if (applied === 0) {
      return _etStringify({
        ok: false,
        error: 'Premiere kh\u00f4ng cho g\u1eafn tr\u1ef1c ti\u1ebfp file .cube qua thu\u1ed9c t\u00ednh Lumetri tr\u00ean phi\u00ean b\u1ea3n n\u00e0y.'
      });
    }
    return _etStringify({ ok: true, applied: applied, slot: slot, intensity: intensity });
  } catch (e) {
    return _etStringify({ ok: false, error: String(e) });
  }
}



