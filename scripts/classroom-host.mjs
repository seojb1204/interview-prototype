// Separate the HTTP load generator's allocations from the service cgroup.
// This helper only runs the built-in loopback app with temporary storage.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { startQaApp } from './qa-app.mjs';
import { engine } from './visual-fixture.mjs';
import { createProvider } from '../provider.mjs';
import { setTimeout as delay } from 'node:timers/promises';

export const sample='오랜 여행의 설렘을 기억할 수 있도록 첫 비행인 승객에게 짧은 손편지를 전달하겠습니다.';
const direct=fileURLToPath(import.meta.url);

export async function limitedHost(analysis,rounds=1) {
  assert.equal(process.platform,'linux');
  const proc=spawn('systemd-run',['--user','--quiet','--scope','-p','MemoryMax=256M','-p','MemoryHigh=192M',
    '-p','MemorySwapMax=0','-p','TasksMax=64','-p','CPUQuota=175%','--',process.execPath,
    direct,'--synthetic-only',...(analysis?['--vision']:[])],{stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const ended=new Promise(resolve=>proc.on('close',resolve));
  const {value}=await lines.next();
  const {origin}=JSON.parse(value);
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  return {origin,async close(){
    proc.stdin.end('stop\n');
    const {value}=await lines.next();
    assert.equal(await ended,0);
    const stats=JSON.parse(value);
    console.log('Linux service',JSON.stringify(stats));
    assert.equal(stats.oom,0);
    assert.equal(stats.pidsDenied,0);
    assert.equal(stats.asr,15*rounds);
    if (analysis) assert.equal(stats.attempts,15*rounds);
  }};
}

if (process.argv[1]===direct && process.argv[2]==='--synthetic-only') {
  const cg='/sys/fs/cgroup'+readFileSync('/proc/self/cgroup','utf8').trim().split(':').at(-1);
  const read=name=>readFileSync(cg+'/'+name,'utf8').trim();
  assert.equal(+read('memory.max'),268435456);
  assert.equal(+read('memory.high'),201326592);
  assert.equal(+read('pids.max'),64);
  let asr=0;
  const provider={...createProvider({},true),async transcribe(){asr++;await delay(85);return sample;}};
  provider.status.voice='mock';
  const app=await startQaApp({seed:false,provider,temporaryDb:true,visualAnalyzer:process.argv.includes('--vision')?await engine():undefined});
  for (let n=0;n<15;n++) app.store.addUser('dev-case-'+n,'case'+n+'@example.test','합성'+n,'student');
  console.log(JSON.stringify({origin:app.origin}));
  for await (const line of createInterface({input:process.stdin})) if (line==='stop') break;
  const attempts=app.store.db.prepare('SELECT sum(attempts) AS n FROM visual_jobs').get().n;
  await app.close();
  console.log(JSON.stringify({asr,attempts,nodeKiB:process.resourceUsage().maxRSS,
    peakKiB:Math.ceil(Number(read('memory.peak'))/1024),pidsPeak:Number(read('pids.peak')),
    pidsDenied:Number(read('pids.events').split(' ')[1]),oom:Number(read('memory.events').match(/oom (\d+)/)[1])}));
}
