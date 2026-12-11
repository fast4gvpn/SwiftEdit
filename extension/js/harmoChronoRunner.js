/**
 * HarmoChrono 48kHz Streaming Voice Isolator Runner (ONNX Runtime Web WASM)
 * Based on vovanphuc/HarmoChrono (Apache-2.0 code).
 * Supports adjustable Wet/Dry mix (0..1) and aligned Residual output (Original - Clean).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HarmoChronoRunner = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SAMPLE_RATE = 48000;
  var N_FFT = 2048;
  var HOP = 480;
  var N_BINS = N_FFT / 2 + 1; // 1025
  var PAD_LEFT = N_FFT - HOP; // 1568
  var FLUSH_FRAMES = 4;

  var _BIT_REV = new Uint16Array(N_FFT);
  var _COS_TBL = new Float64Array(N_FFT / 2);
  var _SIN_TBL = new Float64Array(N_FFT / 2);

  (function initFFT() {
    var bits = Math.log2(N_FFT);
    for (var i = 0; i < N_FFT; i++) {
      var x = i;
      var r = 0;
      for (var b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      _BIT_REV[i] = r;
    }
    for (var k = 0; k < N_FFT / 2; k++) {
      var a = (-2.0 * Math.PI * k) / N_FFT;
      _COS_TBL[k] = Math.cos(a);
      _SIN_TBL[k] = Math.sin(a);
    }
  })();

  function fft2048(re, im, inverse) {
    for (var i = 0; i < N_FFT; i++) {
      var j = _BIT_REV[i];
      if (j > i) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    var sign = inverse ? -1.0 : 1.0;
    for (var size = 2; size <= N_FFT; size <<= 1) {
      var half = size >> 1;
      var step = N_FFT / size;
      for (var start = 0; start < N_FFT; start += size) {
        for (var k = 0; k < half; k++) {
          var idx = k * step;
          var wr = _COS_TBL[idx];
          var wi = sign * _SIN_TBL[idx];
          var uRe = re[start + k];
          var uIm = im[start + k];
          var vRe = re[start + k + half] * wr - im[start + k + half] * wi;
          var vIm = re[start + k + half] * wi + im[start + k + half] * wr;
          re[start + k] = uRe + vRe;
          im[start + k] = uIm + vIm;
          re[start + k + half] = uRe - vRe;
          im[start + k + half] = uIm - vIm;
        }
      }
    }
    if (inverse) {
      var invN = 1.0 / N_FFT;
      for (var n = 0; n < N_FFT; n++) {
        re[n] *= invN;
        im[n] *= invN;
      }
    }
  }

  function periodicHann2048() {
    var w = new Float32Array(N_FFT);
    for (var n = 0; n < N_FFT; n++) {
      w[n] = 0.5 - 0.5 * Math.cos((2.0 * Math.PI * n) / N_FFT);
    }
    return w;
  }

  function exactOlaInvEnv(win) {
    var env = new Float64Array(HOP);
    for (var k = 0; k < Math.ceil(N_FFT / HOP); k++) {
      var s = k * HOP;
      var e = Math.min(N_FFT, s + HOP);
      for (var i = 0; i < e - s; i++) {
        env[i] += win[s + i] * win[s + i];
      }
    }
    var inv = new Float32Array(HOP);
    for (var j = 0; j < HOP; j++) inv[j] = 1.0 / Math.max(env[j], 1e-12);
    return inv;
  }

  function numel(shape) {
    return shape.reduce(function (a, b) { return a * b; }, 1);
  }

  function HarmoChronoProcessor(session, ort, meta) {
    this.sess = session;
    this.ort = ort;
    this.win = periodicHann2048();
    this.invEnv = exactOlaInvEnv(this.win);

    var metaByName = {};
    var rawMeta = session.inputMetadata;
    if (Array.isArray(rawMeta)) {
      for (var i = 0; i < rawMeta.length; i++) {
        if (rawMeta[i] && rawMeta[i].name) metaByName[rawMeta[i].name] = rawMeta[i];
      }
    } else if (rawMeta && typeof rawMeta === 'object') {
      Object.assign(metaByName, rawMeta);
    }

    var names = session.inputNames;
    this.outNames = session.outputNames;
    this.nLayers = names.filter(function (n) { return n.indexOf('ssm_') === 0; }).length;
    this.nAttn = names.filter(function (n) { return n.indexOf('k_cache_') === 0; }).length;

    function getShape(name, fallback) {
      var m = metaByName[name];
      var dims = m && (Array.isArray(m.shape) ? m.shape : (Array.isArray(m.dims) ? m.dims : null));
      if (dims && dims.length > 0 && dims.every(function (d) { return typeof d === 'number' && d > 0; })) {
        return dims;
      }
      return fallback;
    }

    var arch = (meta && meta.arch_config) || {};
    var K = 46;
    var C = arch.ssm_inner || (this.nLayers === 8 ? 480 : 384);
    var N = arch.ssm_state || (this.nLayers === 8 ? 8 : 4);
    var Hkv = arch.num_kv_heads || 2;
    var hd = (arch.d_model || (this.nLayers === 8 ? 384 : 320)) / (arch.num_heads || 8);
    var ws = (arch.attn_windows || (this.nLayers === 8 ? [0, 0, 64, 0, 160, 0, 256, 0] : [0, 0, 48, 0, 192, 0])).filter(function (w) { return w > 0; });

    this.convShape = getShape('conv_0', [K, C, (arch.ssm_conv || 4) - 1]);
    this.ssmShape = getShape('ssm_0', [K, C, N]);
    this.kShapes = [];
    this.vShapes = [];
    this.valShapes = [];
    this.wPasts = [];
    for (var j = 0; j < this.nAttn; j++) {
      var wPast = (ws[j] || 64) - 1;
      var ks = getShape('k_cache_' + j, [K, Hkv, wPast, hd]);
      this.kShapes.push(ks);
      this.vShapes.push(getShape('v_cache_' + j, ks));
      this.valShapes.push(getShape('kv_valid_' + j, [1, 1, 1, ks[2]]));
      this.wPasts.push(ks[2]);
    }
    this.halfHd = getShape('rope_cos', [1, hd / 2])[1];
    this.lookahead = Number(arch.lookahead_frames != null ? arch.lookahead_frames : 2);
    this.invFreq = new Float64Array(this.halfHd);
    for (var f = 0; f < this.halfHd; f++) {
      this.invFreq[f] = Math.pow(10000.0, -f / this.halfHd);
    }

    this._fftRe = new Float64Array(N_FFT);
    this._fftIm = new Float64Array(N_FFT);
    this._xInBuf = new Float32Array(N_BINS * 2);
    this._xApplyBuf = new Float32Array(N_BINS * 2);
    this._rcBuf = new Float32Array(this.halfHd);
    this._rsBuf = new Float32Array(this.halfHd);

    this.cHist = new Float32Array(PAD_LEFT);
    this.olaDelta = new Float32Array(N_FFT);
    this.rawFifo = new Float32Array(PAD_LEFT + (1 + this.lookahead) * HOP);

    this.convs = [];
    this.ssms = [];
    for (var l = 0; l < this.nLayers; l++) {
      this.convs.push(new Float32Array(numel(this.convShape)));
      this.ssms.push(new Float32Array(numel(this.ssmShape)));
    }
    this.ks = this.kShapes.map(function (s) { return new Float32Array(numel(s)); });
    this.vs = this.vShapes.map(function (s) { return new Float32Array(numel(s)); });
    this.vals = this.valShapes.map(function (s) { return new Float32Array(numel(s)); });
    this.slots = new Int32Array(this.nAttn);

    this._feeds = {
      x_in_ri: new ort.Tensor('float32', this._xInBuf, [1, 1, N_BINS, 2]),
      x_apply_ri: new ort.Tensor('float32', this._xApplyBuf, [1, 1, N_BINS, 2]),
      rope_cos: new ort.Tensor('float32', this._rcBuf, [1, this.halfHd]),
      rope_sin: new ort.Tensor('float32', this._rsBuf, [1, this.halfHd])
    };
    for (var li = 0; li < this.nLayers; li++) {
      this._feeds['conv_' + li] = new ort.Tensor('float32', this.convs[li], this.convShape);
      this._feeds['ssm_' + li] = new ort.Tensor('float32', this.ssms[li], this.ssmShape);
    }
    for (var ai = 0; ai < this.nAttn; ai++) {
      this._feeds['k_cache_' + ai] = new ort.Tensor('float32', this.ks[ai], this.kShapes[ai]);
      this._feeds['v_cache_' + ai] = new ort.Tensor('float32', this.vs[ai], this.vShapes[ai]);
      this._feeds['kv_valid_' + ai] = new ort.Tensor('float32', this.vals[ai], this.valShapes[ai]);
    }
    this.reset();
  }

  HarmoChronoProcessor.prototype.reset = function () {
    this.t = 0;
    this.cHist.fill(0);
    this.olaDelta.fill(0);
    this.rawFifo.fill(0);
    for (var i = 0; i < this.nLayers; i++) {
      this.convs[i].fill(0);
      this.ssms[i].fill(0);
    }
    for (var j = 0; j < this.nAttn; j++) {
      this.ks[j].fill(0);
      this.vs[j].fill(0);
      this.vals[j].fill(0);
      this.slots[j] = 0;
    }
  };

  HarmoChronoProcessor.prototype._analyzeHop = function (hop480, outBins) {
    var re = this._fftRe;
    var im = this._fftIm;
    for (var i = 0; i < PAD_LEFT; i++) {
      re[i] = this.cHist[i] * this.win[i];
      im[i] = 0;
    }
    for (var j = 0; j < HOP; j++) {
      re[PAD_LEFT + j] = hop480[j] * this.win[PAD_LEFT + j];
      im[PAD_LEFT + j] = 0;
    }
    this.cHist.copyWithin(0, HOP);
    this.cHist.set(hop480, PAD_LEFT - HOP);

    fft2048(re, im, false);
    for (var b = 0; b < N_BINS; b++) {
      outBins[b * 2] = re[b];
      outBins[b * 2 + 1] = im[b];
    }
  };

  HarmoChronoProcessor.prototype._synthHop = function (deltaRi) {
    var re = this._fftRe;
    var im = this._fftIm;
    for (var b = 0; b < N_BINS; b++) {
      re[b] = deltaRi[b * 2];
      im[b] = deltaRi[b * 2 + 1];
    }
    for (var b2 = 1; b2 < N_FFT / 2; b2++) {
      re[N_FFT - b2] = re[b2];
      im[N_FFT - b2] = -im[b2];
    }
    fft2048(re, im, true);
    for (var i = 0; i < N_FFT; i++) {
      this.olaDelta[i] += re[i] * this.win[i];
    }
    var out = new Float32Array(HOP);
    for (var j = 0; j < HOP; j++) {
      out[j] = this.olaDelta[j] * this.invEnv[j];
    }
    this.olaDelta.copyWithin(0, HOP);
    this.olaDelta.fill(0, N_FFT - HOP);
    return out;
  };

  HarmoChronoProcessor.prototype.step10ms = async function (hop480) {
    this.rawFifo.copyWithin(0, HOP);
    this.rawFifo.set(hop480, this.rawFifo.length - HOP);
    var rawAligned = this.rawFifo.slice(0, HOP);

    this._analyzeHop(hop480, this._xInBuf);
    this._xApplyBuf.set(this._xInBuf);

    var t = this.t;
    for (var i = 0; i < this.halfHd; i++) {
      var ang = t * this.invFreq[i];
      this._rcBuf[i] = Math.cos(ang);
      this._rsBuf[i] = Math.sin(ang);
    }

    var outputs = await this.sess.run(this._feeds);
    var delta = outputs.delta_ri ? outputs.delta_ri.data : outputs[this.outNames[0]].data;

    for (var li = 0; li < this.nLayers; li++) {
      var oc = outputs['out_conv_' + li];
      var os = outputs['out_ssm_' + li];
      if (oc) this.convs[li].set(oc.data);
      if (os) this.ssms[li].set(os.data);
    }
    for (var ai = 0; ai < this.nAttn; ai++) {
      var ok = outputs['new_k_' + ai];
      var ov = outputs['new_v_' + ai];
      if (ok && ov) {
        var wp = this.wPasts[ai];
        var slot = this.slots[ai];
        var ks = this.kShapes[ai];
        var K = ks[0], Hkv = ks[1], hd = ks[3];
        var kArr = this.ks[ai], vArr = this.vs[ai];
        var nk = ok.data, nv = ov.data;
        for (var k = 0; k < K; k++) {
          for (var h = 0; h < Hkv; h++) {
            var dstBase = ((k * Hkv + h) * wp + slot) * hd;
            var srcBase = (k * Hkv + h) * hd;
            for (var d = 0; d < hd; d++) {
              kArr[dstBase + d] = nk[srcBase + d];
              vArr[dstBase + d] = nv[srcBase + d];
            }
          }
        }
        this.vals[ai][slot] = 1.0;
        this.slots[ai] = (slot + 1) % wp;
      }
    }

    this.t++;
    var cleanDelta = this._synthHop(delta);
    for (var outKey in outputs) {
      if (outputs[outKey] && typeof outputs[outKey].dispose === 'function') {
        try { outputs[outKey].dispose(); } catch (_) {}
      }
    }
    var clean = new Float32Array(HOP);
    var residual = new Float32Array(HOP);
    for (var s = 0; s < HOP; s++) {
      var cVal = rawAligned[s] + cleanDelta[s];
      clean[s] = cVal;
      residual[s] = rawAligned[s] - cVal;
    }
    return { clean: clean, residual: residual, rawAligned: rawAligned };
  };

  /**
   * Process a mono 48kHz Float32Array buffer, returning aligned clean, mixed, and residual buffers.
   */
  HarmoChronoProcessor.prototype.processBuffer = async function (inputSamples, wetRatio, onProgress) {
    this.reset();
    var wet = Math.max(0, Math.min(1, Number(wetRatio != null ? wetRatio : 1)));
    var total = inputSamples.length;
    var numHops = Math.ceil(total / HOP);
    var totalSteps = numHops + FLUSH_FRAMES;
    var cleanFull = new Float32Array(total);
    var residualFull = new Float32Array(total);
    var zeroHop = new Float32Array(HOP);
    var delaySamples = (1 + this.lookahead) * HOP + PAD_LEFT;
    var outCursor = -delaySamples;

    for (var step = 0; step < totalSteps; step++) {
      var hop = zeroHop;
      if (step < numHops) {
        var start = step * HOP;
        var end = Math.min(total, start + HOP);
        if (end - start === HOP) {
          hop = inputSamples.subarray(start, end);
        } else {
          hop = new Float32Array(HOP);
          hop.set(inputSamples.subarray(start, end));
        }
      }
      var res = await this.step10ms(hop);
      for (var i = 0; i < HOP; i++) {
        var pos = outCursor + i;
        if (pos >= 0 && pos < total) {
          var mixed = wet * res.clean[i] + (1.0 - wet) * res.rawAligned[i];
          cleanFull[pos] = Math.max(-1, Math.min(1, mixed));
          residualFull[pos] = Math.max(-1, Math.min(1, res.residual[i]));
        }
      }
      outCursor += HOP;
      if (step % 10 === 0) {
        if (onProgress) onProgress(Math.min(99, Math.round((step / totalSteps) * 100)));
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }
    if (onProgress) onProgress(100);
    return { clean: cleanFull, residual: residualFull };
  };

  return {
    SAMPLE_RATE: SAMPLE_RATE,
    HOP: HOP,
    HarmoChronoProcessor: HarmoChronoProcessor
  };
});
