// Fresh Node processes isolate peak RSS by workload. All data is newly
// synthesized and all calls use an in-process stub. No local .env is loaded.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Store } from '../domain.mjs';
import { prepareTurn, beginVoice } from '../practice.mjs';
import { VoiceSessions } from '../voice.mjs';

const ffmpeg = process.env.FFMPEG_PATH;
if (!ffmpeg) throw Error('Set FFMPEG_PATH');
const mib = n => +(n / 1048576).toFixed(2);
if (process.argv.length === 2) {
  const workloads = [[90, 1], [600, 1], [600, 2]];
  const results = workloads.map(pair => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url), ...pair.map(String)], { windowsHide: true, encoding: 'utf8' })));
  console.log(JSON.stringify({ synthetic: true, node: process.version, mockSTT: true,
    memoryExcludesChildProcesses: true, results }, null, 2));
} else {
  const [duration, concurrency] = process.argv.slice(2).map(Number);
  assert.ok([90, 600].includes(duration) && [1, 2].includes(concurrency));
  const compressed = execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=f=330:r=16000', '-t', String(duration), '-af',
    "volume=enable='lt(mod(t,4),1)':volume=0", '-c:a', 'libopus', '-b:a', '48k',
    '-threads', '1', '-f', 'webm', 'pipe:1'], { windowsHide: true, maxBuffer: 20 * 1048576 });
  const store = new Store(':memory:');
  try {
    let transcriptions = 0, wavSize;
    const handler = new VoiceSessions(store, { async transcribe(bytes) {
      transcriptions++;
      wavSize = bytes.length;
      // Exercise forming the same immutable payload as a multipart request.
      const blob = new Blob([bytes]);
      assert.equal(blob.size, wavSize);
      return '합성 테스트입니다.';
    } }, ffmpeg);
    const jobs = [];
    const delay = monitorEventLoopDelay({resolution: 10});
    delay.enable();
    const initial = process.memoryUsage().rss;
    const start = performance.now();
    const cpu = process.cpuUsage();
    for (let i = 0; i < concurrency; i++) {
      const user = store.addUser('s' + i, i + '@example.test', '가상 계정');
      const record = store.start(user, { mode: 'basic', requestId: 'bench', saveAudio: false,
        practice: { prepareSeconds: 0, answerSeconds: duration } });
      const turnId = record.turns[0].id;
      prepareTurn(store, user, record.id, turnId);
      const attemptId = beginVoice(store, user, record.id, { turnId }).turns[0].voice.id;
      const parts = duration * 4;
      for (let n = 0; n < parts; n++) {
        const at = k => Math.floor(k / parts * compressed.length);
        const chunk = Buffer.from(compressed.subarray(at(n), at(n+1)));
        handler.receive(user, record.id, turnId, attemptId, n, 'audio/webm', chunk);
      }
      jobs.push([user, record.id, { turnId, attemptId, parts }]);
    }
    const finishAt = performance.now();
    const results = await Promise.all(jobs.map(args => handler.finish(...args)));
    const end = performance.now(), cpuCost = process.cpuUsage(cpu);
    assert.equal(handler.buffers.size, 0);
    assert.equal(transcriptions, concurrency);
    assert.ok(results.every(i => i.turns[0].speechAnalysis.status === 'estimate'));
    await new Promise(resolve => setTimeout(resolve, 25));
    delay.disable();
    console.log(JSON.stringify({ duration, concurrency, inputMiB: mib(compressed.length), outputMiB: mib(wavSize),
      initialMiB: mib(initial), peakMiB: mib(process.resourceUsage().maxRSS * 1024),
      uploadHandlingMs: +(finishAt-start).toFixed(1), finishMs: +(end-finishAt).toFixed(1),
      nodeCpuMs: +((cpuCost.user+cpuCost.system)/1000).toFixed(1), maxEventLoopDelayMs: +(delay.max/1e6).toFixed(1) }));
  } finally { store.db.close(); }
}
