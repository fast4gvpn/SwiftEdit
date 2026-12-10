(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.DowStreamEase = api;
  }
}(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  var PRESETS = {
    Default: [
      { id: 'linear', name: 'Linear', type: 'bezier', p: [0.0, 0.0, 1.0, 1.0] },
      { id: 'ease', name: 'Ease', type: 'bezier', p: [0.25, 0.1, 0.25, 1.0] },
      { id: 'ease_in', name: 'Ease In', type: 'bezier', p: [0.42, 0.0, 1.0, 1.0] },
      { id: 'ease_out', name: 'Ease Out', type: 'bezier', p: [0.0, 0.0, 0.58, 1.0] },
      { id: 'ease_in_out', name: 'Ease In Out', type: 'bezier', p: [0.42, 0.0, 0.58, 1.0] }
    ],
    Essentials: [
      { id: 'sine_io', name: 'Sine InOut', type: 'bezier', p: [0.37, 0.0, 0.63, 1.0] },
      { id: 'quad_out', name: 'Quad Out', type: 'bezier', p: [0.5, 1.0, 0.89, 1.0] },
      { id: 'cubic_io', name: 'Cubic InOut', type: 'bezier', p: [0.65, 0.0, 0.35, 1.0] },
      { id: 'quart_out', name: 'Quart Out', type: 'bezier', p: [0.25, 1.0, 0.5, 1.0] },
      { id: 'expo_out', name: 'Expo Out', type: 'bezier', p: [0.16, 1.0, 0.3, 1.0] }
    ],
    Apple: [
      { id: 'smooth', name: 'Smooth', type: 'bezier', p: [0.25, 0.1, 0.25, 1.0] },
      { id: 'smooth_quick', name: 'Smooth Quick', type: 'bezier', p: [0.22, 0.61, 0.36, 1.0] },
      { id: 'snappy', name: 'Snappy', type: 'bezier', p: [0.19, 1.0, 0.22, 1.0] },
      { id: 'snappy_quick', name: 'Snappy Quick', type: 'bezier', p: [0.12, 0.9, 0.18, 1.0] },
      { id: 'spring', name: 'Spring', type: 'spring', damping: 9.19, bounce: 16.03 },
      { id: 'bouncy', name: 'Bouncy', type: 'spring', damping: 6.5, bounce: 18.0 },
      { id: 'boing', name: 'Boing', type: 'spring', damping: 4.8, bounce: 22.0 },
      { id: 'overshoot', name: 'Overshoot', type: 'bezier', p: [0.34, 1.56, 0.64, 1.0] }
    ]
  };

  function sampleCubicBezierCoord(t, p1, p2) {
    var u = 1 - t;
    return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
  }

  function evaluateCubicBezier(x, x1, y1, x2, y2) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // Binary search for t given x(t) = x
    var lo = 0;
    var hi = 1;
    var t = x;
    for (var i = 0; i < 16; i++) {
      t = (lo + hi) * 0.5;
      var estX = sampleCubicBezierCoord(t, x1, x2);
      if (Math.abs(estX - x) < 1e-5) break;
      if (estX < x) lo = t;
      else hi = t;
    }
    return sampleCubicBezierCoord(t, y1, y2);
  }

  function evaluateSpring(t, damping, stiffness) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    var d = Math.max(1.5, Number(damping) || 9.19);
    var k = Math.max(4, Number(stiffness) || 16.03);
    // Damped harmonic oscillator normalized over [0, 1]
    var omega = Math.sqrt(k * 12);
    var zeta = d / (2 * Math.sqrt(k * 12));
    var decay = Math.exp(-zeta * omega * t * 1.45);
    var val = 1 - decay * (Math.cos(omega * t * 1.45) + zeta * Math.sin(omega * t * 1.45));
    // Smoothly blend tail to exact 1.0 at t=1
    return val * (1 - Math.pow(t, 8)) + Math.pow(t, 8);
  }

  function evaluateCurve(spec, t) {
    if (spec.type === 'spring') {
      return evaluateSpring(t, spec.damping, spec.bounce);
    }
    var p = spec.p || [0.25, 0.1, 0.25, 1.0];
    return evaluateCubicBezier(t, p[0], p[1], p[2], p[3]);
  }

  function buildSvgPath(spec, width, height, padX, padY) {
    var w = (width || 240) - (padX || 0) * 2;
    var h = (height || 120) - (padY || 0) * 2;
    var ox = padX || 0;
    var oy = padY || 0;
    var pts = [];
    var steps = 40;
    for (var i = 0; i <= steps; i++) {
      var t = i / steps;
      var y = evaluateCurve(spec, t);
      var sx = ox + t * w;
      var sy = oy + (1 - y) * h;
      pts.push((i === 0 ? 'M ' : 'L ') + sx.toFixed(2) + ' ' + sy.toFixed(2));
    }
    return pts.join(' ');
  }

  function formatSpecLabel(spec) {
    if (spec.type === 'spring') {
      return 'spring(' + Number(spec.damping).toFixed(3) + ', ' + Number(spec.bounce).toFixed(3) + ')';
    }
    var p = spec.p || [0.25, 0.1, 0.25, 1.0];
    return 'cubic-bezier(' + p.map(function (v) { return Number(v).toFixed(2); }).join(', ') + ')';
  }

  function interpolateValue(v0, v1, factor) {
    if (Array.isArray(v0) && Array.isArray(v1)) {
      var out = [];
      for (var i = 0; i < v0.length; i++) {
        out.push(Number(v0[i]) + (Number(v1[i]) - Number(v0[i])) * factor);
      }
      return out;
    }
    return Number(v0) + (Number(v1) - Number(v0)) * factor;
  }

  return {
    PRESETS: PRESETS,
    evaluateCubicBezier: evaluateCubicBezier,
    evaluateSpring: evaluateSpring,
    evaluateCurve: evaluateCurve,
    buildSvgPath: buildSvgPath,
    formatSpecLabel: formatSpecLabel,
    interpolateValue: interpolateValue
  };
}));
