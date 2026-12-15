import { readFileSync, existsSync } from 'node:fs';
import { pcmFromWav } from '../audio-processing.mjs';
import { analyzePCM } from '../public/speech-analysis.js';
import { signals, syntheticSignal, rate } from '../fixtures/speech-signals.mjs';

function inspect(samples, text, spans) {
  const start = performance.now();
  const a = analyzePCM(samples, rate, text);
  const elapsed = performance.now() - start;
  const result = { status: a.status, ms: +elapsed.toFixed(2) };
  if (a.status !== 'estimate') return { ...result, reason: a.reason };
  let hits = 0, maxError = 0;
  for (const [from, to] of spans || []) {
    const deviation = Math.min(...a.pauses.map(p => Math.max(Math.abs(p.start - from), Math.abs(p.end - to))));
    if (deviation < .081) hits++;
    maxError = Math.max(maxError, deviation);
  }
  return {
    ...result, active: +a.activeSeconds.toFixed(3), pauses: a.pauses.length, hits,
    maxBoundaryDelta: Number.isFinite(maxError) ? +maxError.toFixed(4) : null,
    spm: a.syllablesPerMinute, fillers: a.fillers, repeats: a.repeatCount ?? a.repeats.length
  };
}

const conditions = signals.map(row => {
  const actual = inspect(syntheticSignal(row), row.text || '', row.pauses);
  const active = +row.spans.reduce((sum, [start, end]) => sum + end - start, 0).toFixed(3);
  const expected = row.unavailable ? { status: 'unavailable' }
    : { status: 'estimate', active, pauses: row.pauses.length, spm: row.spm };
  const passed = actual.status === expected.status && (row.unavailable ||
    (Math.abs(actual.active - active) <= .041 && actual.hits === expected.pauses &&
      actual.pauses === expected.pauses && actual.spm === expected.spm));
  return { id: row.id, expected, actual, passed };
});

// Discard the synthesizer's leading/trailing padding only. Do not assert the
// absence of other pauses inside natural phrases.
function speech(file) {
  const { samples, rate: hz } = pcmFromWav(readFileSync(file));
  if (hz !== rate) throw Error('Expected 16 kHz SAPI output');
  const hot = sample => Math.abs(sample) > .01;
  return samples.slice(samples.findIndex(hot), samples.findLastIndex(hot) + 1);
}
const knownText = JSON.parse(readFileSync(new URL('../fixtures/speech-ko.json', import.meta.url)));
const tts = [];
if (existsSync('test-results/speech/ko-0-0.wav')) {
  for (const speed of [-3, 0, 3]) {
    const pieces = knownText.map((_, n) => speech('test-results/speech/ko-' + speed + '-' + n + '.wav'));
    const length = pieces.reduce((n, s) => n + s.length, 0) + rate * 2.3;
    const dry = new Float32Array(length), spans = [];
    let pos = 0;
    for (const [index, piece] of pieces.entries()) {
      dry.set(piece, pos);
      pos += piece.length;
      if (index === pieces.length - 1) break;
      const gap = index === 0 ? .9 : 1.4;
      spans.push([pos / rate, pos / rate + gap]);
      pos += gap * rate;
    }
    const rms = Math.sqrt(dry.reduce((s, x) => s + x * x, 0) / dry.length);
    for (const [condition, gain, snr] of [['clean',1],['quiet',.18],['snr20',1,20],['snr12',1,12]]) {
      const samples = syntheticSignal({ seconds: length / rate, spans: [], noise: snr ? Math.sqrt(3) * rms * 10 ** (-snr / 20) : 0 });
      for (let n = 0; n < samples.length; n++) samples[n] = Math.max(-1, Math.min(1, samples[n] + gain * dry[n]));
      const actual = inspect(samples, knownText.join(' '), spans);
      const expectedSpm = Math.round((22 + 27 + 25) * 60 * rate / length);
      const passed = actual.status === 'estimate' && actual.spm === expectedSpm && actual.hits === 2 && actual.fillers === 2;
      tts.push({ speed, condition, seconds: +(length / rate).toFixed(3), expectedSpm, actual, passed });
    }
  }
}
console.log(JSON.stringify({ synthetic: true, rate, transcript: 'known script, no STT', conditions, tts }, null, 2));
if (conditions.some(r => !r.passed) || tts.some(r => !r.passed && ['clean', 'quiet'].includes(r.condition))) {
  process.exitCode = 1;
}
