// Fresh Node processes isolate peak RSS by workload. All data is newly
// synthesized. No local .env, public origin or real provider is used.
import { execFileSync,fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { mkdtempSync,rmSync,statSync,appendFileSync } from 'node:fs';
import { channel } from 'node:diagnostics_channel';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../domain.mjs';
import { createProvider } from '../provider.mjs';
import { prepareTurn, beginVoice } from '../practice.mjs';
import { VoiceSessions } from '../voice.mjs';

const ffmpeg = process.env.FFMPEG_PATH;
if (!ffmpeg) throw Error('Set FFMPEG_PATH');
const mib = n => +(n / 1048576).toFixed(2);
const saveAudio = process.argv.includes('--retained');
const loopback = process.argv.includes('--loopback');
const baseline = process.argv.includes('--form-baseline');
const multipart = loopback || baseline || process.argv.includes('--multipart');
const flags = ['--retained','--loopback','--multipart','--form-baseline','--trace-decoders','--series'].filter(flag => process.argv.includes(flag));
const rounds = flags.includes('--series') ? 3 : 1;
if (rounds > 1 && flags.includes('--trace-decoders')) throw Error('Trace a single pair per worker');
const params = process.argv.slice(2).filter(arg => !flags.includes(arg));
if (params.length === 0) {
  const workloads = [[90, 1], [600, 1], [600, 2]];
  const results = workloads.map(pair => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url), ...pair.map(String), ...flags], { windowsHide: true, encoding: 'utf8' })));
  console.log(JSON.stringify({ synthetic: true, node: process.version, mockSTT: true,
    memoryExcludesChildProcesses: true, saveAudio, multipart, loopback, baseline, results }, null, 2));
} else {
  const [duration, concurrency] = params.map(Number);
  assert.ok([90, 600].includes(duration) && [1, 2].includes(concurrency));
  const compressed = execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=f=330:r=16000', '-t', String(duration), '-af',
    "volume=enable='lt(mod(t,4),1)':volume=0", '-c:a', 'libopus', '-b:a', '48k',
    '-threads', '1', '-f', 'webm', 'pipe:1'], { windowsHide: true, maxBuffer: 20 * 1048576 });
  const dir = saveAudio && mkdtempSync(path.join(tmpdir(),'myinterview-retained-'));
  const file = dir ? path.join(dir,'audio.sqlite') : ':memory:';
  const store = new Store(file);
  const receiver = loopback && fork(new URL('./audio-sink.mjs',import.meta.url),[],{windowsHide:true});
  try {
    let transcriptions = 0, wavBytes = 0;
    const send = globalThis.fetch;
    globalThis.fetch = async () => { throw Error('Unexpected network request'); };
    const port = loopback ? (await once(receiver,'message'))[0] : null;
    if (loopback) assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
    const transport = async (_,options) => {
      if (loopback) return send('http://127.0.0.1:' + port + '/synthetic',options);
      let count = 0;
      const form = options.body instanceof FormData;
      const body = form ? new Response(options.body).body : options.body;
      for await (const bytes of body) count += bytes.length;
      if (form) {
        const fileSize = options.body.get('file').size;
        assert.ok(count > fileSize && count < fileSize + 2048);
      } else assert.equal(count,Number(options.headers['Content-Length']));
      return Response.json({ text:'합성 테스트입니다.' });
    };
    const local = createProvider({
      TRANSCRIPTION_PROVIDER:'groq',GROQ_API_KEY:'fixture-only',TRANSCRIPTION_MODEL:'fixture'
    },false,transport);
    const handler = new VoiceSessions(store, { async transcribe(bytes,mime) {
      transcriptions++;
      wavBytes += bytes.length;
      if (baseline) {
        const form = new FormData();
        form.set('model','fixture');
        form.set('language','ko');
        form.set('file',new Blob([bytes],{type:mime}),'answer.wav');
        const r = await transport(null,{method:'POST',headers:{ Authorization:'Bearer fixture-only' },
          body:form,redirect:'error',signal:AbortSignal.timeout(60000)});
        assert.ok(r.ok);
        return (await r.json()).text;
      }
      if (multipart) return local.transcribe(bytes,mime);
      // Exercise forming the same immutable payload as a multipart request.
      const blob = new Blob([bytes]);
      assert.equal(blob.size, bytes.length);
      return '합성 테스트입니다.';
    } }, ffmpeg);
    const delay = monitorEventLoopDelay({resolution: 10});
    delay.enable();
    const initial = process.memoryUsage().rss;
    const cpu = process.cpuUsage();
    function upload(i, round) {
      const user = store.addUser('s' + i, i + '@example.test', '가상 계정');
      const record = store.start(user, { mode: 'basic', requestId: 'bench-' + round, saveAudio,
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
      return [user, record.id, { turnId, attemptId, parts }];
    }
    if (flags.includes('--trace-decoders')) {
      const trace = 'test-results/decoders-' + process.pid + '.txt';
      appendFileSync(trace,'',{flag:'w'});
      channel('child_process').subscribe(({process:child}) => {
        child.once('spawn',() => {
          if (child.spawnfile === ffmpeg) appendFileSync(trace,child.pid + '\n');
        });
      });
    }
    const highWaterMiB = [];
    let uploadMs = 0, finishMs = 0;
    for (let round = 0; round < rounds; round++) {
      const start = performance.now();
      const jobs = Array.from({length:concurrency},(_,i) => upload(i,round));
      const finishAt = performance.now();
      uploadMs += finishAt-start;
      const results = await Promise.all(jobs.map(args => handler.finish(...args)));
      finishMs += performance.now()-finishAt;
      assert.equal(handler.buffers.size,0);
      assert.ok(results.every(i => i.turns[0].speechAnalysis.status === 'estimate'));
      highWaterMiB.push(mib(process.resourceUsage().maxRSS * 1024));
    }
    const cpuCost = process.cpuUsage(cpu);
    assert.equal(transcriptions,concurrency*rounds);
    const retained = store.db.prepare('SELECT sum(length(bytes)) AS total FROM audio').get().total || 0;
    assert.equal(retained, saveAudio ? wavBytes : 0);
    await new Promise(resolve => setTimeout(resolve, 25));
    delay.disable();
    console.log(JSON.stringify({ duration, concurrency, rounds, highWaterMiB, inputMiB:mib(compressed.length), outputMiB:mib(wavBytes/transcriptions),
      retainedMiB:mib(retained),diskMiB:dir ? mib(statSync(file).size + statSync(file+'-wal').size) : 0,
      initialMiB: mib(initial), peakMiB: mib(process.resourceUsage().maxRSS * 1024),
      uploadHandlingMs: +uploadMs.toFixed(1), finishMs: +finishMs.toFixed(1),
      nodeCpuMs: +((cpuCost.user+cpuCost.system)/1000).toFixed(1), maxEventLoopDelayMs: +(delay.max/1e6).toFixed(1) }));
  } finally {
    if (receiver?.connected) receiver.disconnect();
    store.db.close();
    if (dir) {
      assert.equal(path.dirname(dir),tmpdir());
      assert.ok(path.basename(dir).startsWith('myinterview-retained-'));
      rmSync(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}
