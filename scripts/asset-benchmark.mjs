// Six concurrent cold clients. Run the app in a separate process so that
// measuring its memory does not include the HTTP load generator.
import { fork } from 'node:child_process';
import { get } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { startQaApp } from './qa-app.mjs';

const asset = '/vendor/wasm/vision_wasm_internal.wasm';
const MiB = 1024*1024;
if (process.argv[2] === '--serve') {
  const app = await startQaApp({ seed:false });
  global.gc?.();
  const start = process.memoryUsage();
  let peak = start.rss, buffers = start.arrayBuffers;
  const sample = () => {
    const m = process.memoryUsage();
    peak = Math.max(peak,m.rss);
    buffers = Math.max(buffers,m.arrayBuffers);
  };
  const timer = setInterval(sample,5);
  process.once('message',async () => {
    sample();
    clearInterval(timer);
    await app.close();
    process.send({ initial:start.rss,peak,buffers:buffers-start.arrayBuffers });
    process.disconnect();
  });
  process.send(app.origin);
} else {
  const trials = [];
  const size = (await stat(new URL('../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm',import.meta.url))).size;
  const fetchAsset = origin => new Promise((resolve,reject) => {
    const request = get(origin + asset,{ agent:false },res => {
      let bytes = 0;
      res.on('data',data => { bytes += data.length; });
      res.on('error',reject);
      res.on('end',() => resolve({ bytes,status:res.statusCode }));
      res.pause();
      setTimeout(() => res.resume(),80);
    });
    request.setTimeout(15000,() => request.destroy(Error('Loopback request timeout')));
    request.on('error',reject);
  });
  const round = n => Math.round(n*100)/100;
  for (let n=0;n<5;n++) {
    const child = fork(fileURLToPath(import.meta.url),['--serve'],{ execArgv:['--expose-gc'], windowsHide:true });
    try {
      const [origin] = await once(child,'message');
      const start = performance.now();
      const results = await Promise.all(Array.from({ length:6 },() => fetchAsset(origin)));
      const elapsedMs = round(performance.now()-start);
      const reply = once(child,'message');
      child.send('close');
      const [memory] = await reply;
      assert.ok(results.every(r => r.bytes === size && r.status === 200));
      trials.push({ elapsedMs,initialMiB:round(memory.initial/MiB),
        peakMiB:round(memory.peak/MiB),extraBuffersMiB:round(memory.buffers/MiB) });
    } finally {
      if (child.connected) child.disconnect();
      if (child.exitCode === null) child.kill();
    }
  }
  const median = Object.fromEntries(Object.keys(trials[0]).map(name =>
    [name,trials.map(t => t[name]).sort((a,b) => a-b)[2]]));
  console.log(JSON.stringify({ bytes:size,clients:6,clientPauseMs:80,median,trials }));
}
