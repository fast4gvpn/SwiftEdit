/**
 * Background Node.js worker for HarmoChrono 48kHz inference.
 * Runs outside CEPHtmlEngine so Premiere Pro UI never freezes or crashes.
 */
'use strict';

const audioAi = require('./audioAiEngine');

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

  await audioAi.runHarmoChronoOnFile({
    inputWav,
    outCleanWav,
    outResidualWav: outResidualWav || null,
    modelTier: modelTier || 'base',
    wetRatio: Number(wetStr) || 0.85,
    warmth: warmthStr === '1',
    highpassHz: Number(highpassStr) || 0,
    presenceDb: Number(presenceStr) || 0,
    loudnessMode: loudnessMode || 'none',
    ffmpegPath: ffmpegPath || 'ffmpeg',
    ortGlobal: ort,
    onProgress: (pct) => {
      process.stdout.write('PROGRESS:' + pct + '\n');
    }
  });
  process.stdout.write('DONE\n');
}

main().catch((err) => {
  process.stderr.write((err && err.stack) || String(err));
  process.exit(1);
});
