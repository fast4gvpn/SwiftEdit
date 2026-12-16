/**
 * Background Node.js worker for HarmoChrono 48kHz inference.
 * Runs outside CEPHtmlEngine so Premiere Pro UI never freezes or crashes.
 */
'use strict';

const audioAi = require('./audioAiEngine');

function num(v, d) {
  if (v === '' || v == null) return d;
  var n = Number(v);
  return isFinite(n) ? n : d;
}

async function main() {
  const [
    inputWav,
    outCleanWav,
    outResidualWav,
    modelTier,
    wetStr,
    warmthStr,
    ffmpegPath,
    highpassStr,
    presenceStr,
    loudnessMode
  ] = process.argv.slice(2);

  if (!inputWav || !outCleanWav) {
    throw new Error('Thiếu tham số inputWav / outCleanWav');
  }

  const st = audioAi.getAudioAiStatus();
  const ort = require(st.paths.ortJs);

  const wetRatio = Math.max(0, Math.min(1, num(wetStr, 0.85)));

  await audioAi.runHarmoChronoOnFile({
    inputWav,
    outCleanWav,
    outResidualWav: outResidualWav || null,
    modelTier: modelTier || 'base',
    wetRatio: wetRatio,
    warmth: warmthStr === '1',
    highpassHz: num(highpassStr, 0),
    presenceDb: num(presenceStr, 0),
    loudnessMode: loudnessMode || 'none',
    ffmpegPath: ffmpegPath || 'ffmpeg',
    ortGlobal: ort,
    onProgress: (pct) => {
      process.stdout.write('PROGRESS:' + pct + '\n');
    }
  });
  process.stdout.write('DONE\n');
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write((err && err.stack) || String(err));
    process.exit(1);
  });
}

module.exports = { num };
