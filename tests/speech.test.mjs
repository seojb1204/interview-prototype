import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { analyzePCM, transcriptMeasures } from '../public/speech-analysis.js';
import { signals, syntheticSignal, rate } from '../fixtures/speech-signals.mjs';
import { normalizeAudio, pcmFromWav } from '../audio-processing.mjs';

for (const row of signals) test('합성 신호 ' + row.id, () => {
  const a = analyzePCM(syntheticSignal(row), rate, row.text);
  assert.equal(a.pronunciation, 'unvalidated');
  assert.equal(a.status, row.unavailable ? 'unavailable' : 'estimate');
  assert.ok(!Object.keys(a).some(k => /score|personality|emotion|confidence/i.test(k)));
  if (row.unavailable) return;
  assert.equal(a.syllablesPerMinute, row.spm);
  const duration = row.spans.reduce((sum, [from,to]) => sum + to - from, 0);
  assert.ok(Math.abs(a.activeSeconds - duration) < .041);
  assert.ok(Math.abs(a.activeSeconds + a.quietSeconds - row.seconds) < .0001);
  assert.equal(a.pauses.length, row.pauses.length);
  a.pauses.forEach(({ start, end, kind }, n) => {
    const [from, to] = row.pauses[n];
    assert.ok(Math.abs(start - from) <= .021 && Math.abs(end - to) <= .021);
    assert.equal(kind, from === 0 ? 'leading' : to === row.seconds ? 'trailing' : 'internal');
  });
});

test('인식문에서 반복된 어절·짧은 구와 독립적인 음·어만 세며 통계와 표시 상한을 구분한다', () => {
  const a = transcriptMeasures('음, 음… 승객 요청 승객 요청. 어, 어제 음료를 드렸습니다.', 10);
  assert.deepEqual(a.repeats, ['음', '승객 요청']);
  assert.equal(a.fillers, 3);
  assert.equal(a.repeatCount, 2);
  const b = transcriptMeasures('함께 확인하겠습니다. '.repeat(100), 90);
  assert.equal(b.repeatCount, 99);
  assert.equal(b.repeats.length, 30);
  assert.equal(transcriptMeasures('요청 2 요청 1', 1).repeatCount, 0);
  assert.equal(transcriptMeasures('I will ask.', 3).syllablesPerMinute, null);
  assert.equal(transcriptMeasures('도움을 요청합니다.', 2.99).syllablesPerMinute,null);
  assert.equal(transcriptMeasures('도움을 요청합니다.', 3).syllablesPerMinute,160);
  assert.match(transcriptMeasures('음 음',1.8).speedNote,/3초/);
});

test('부분 프레임과 44.1 kHz 음원에서도 녹음 범위를 넘지 않고 단일 충격음을 무음과 구분해 과대 해석하지 않는다', () => {
  const samples = new Float32Array(44100 * 2 + 3);
  samples[1] = 1;
  assert.equal(analyzePCM(samples, 44100).status, 'unavailable');
  samples.fill(.03, 0, 44100);
  const a = analyzePCM(samples, 44100);
  assert.equal(a.pauses[0].end, samples.length / 44100);
  assert.equal(a.activeSeconds, 1);
  assert.equal(analyzePCM(new Float32Array(5000),rate).code, 'quiet');
});

const ffmpeg = process.env.FFMPEG_PATH;
test('실제 FFmpeg에서 분할 WAV·WebM·Ogg·일반 및 스트리밍 MP4 디코딩과 메모리 공유', {skip: !ffmpeg}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myinterview-format-'));
  t.after(async () => {
    assert.equal(path.dirname(root), tmpdir());
    assert.ok(path.basename(root).startsWith('myinterview-format-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const [extension, codec, flags] of [
    ['wav', 'pcm_s16le'], ['webm', 'libopus'], ['ogg', 'libopus'], ['mp4', 'aac'],
    ['mp4', 'aac', ['-movflags', 'frag_keyframe+empty_moov']]
  ]) {
    const file = path.join(root, 'source.' + extension);
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=460:r=44100',
      '-t', '4', '-ac', '2', '-c:a', codec, ...(flags || []), '-y', file], { windowsHide: true });
    const bytes = await readFile(file);
    const a = await normalizeAudio([bytes.subarray(0, 3), bytes.subarray(3, 199), bytes.subarray(199)], 1.125, ffmpeg);
    assert.equal(a.bytes.buffer, a.samples.buffer);
    assert.equal(a.samples.length, 18000);
    const b = pcmFromWav(a.bytes);
    assert.equal(b.samples.length, a.samples.length);
    assert.equal(b.rate, 16000);
    assert.ok(b.samples.some(value => Math.abs(value) > .05));
  }
  await assert.rejects(normalizeAudio(Buffer.from('RIFFbroken'), 2, ffmpeg), { status: 422 });
  await assert.rejects(normalizeAudio(Buffer.from(''), 2, ffmpeg), { status: 422 });
  await assert.rejects(normalizeAudio(Buffer.from('RIFFbroken'), 2, path.join(root, 'missing')), { status: 503 });
});
