// Launch only from av-check, no credentials or production data. Sample
// the server separately from Playwright (which retains network traces).
import { startQaApp } from './qa-app.mjs';
import { createProvider } from '../provider.mjs';

if (!process.send) throw Error('Run scripts/av-check.mjs');
const provider = createProvider({},true);
provider.status.voice = 'mock';
provider.transcribe = async () => '음영상 동기 시험용 소리입니다.';
const app = await startQaApp({ seed:false,provider });
let rss,peak,buffers,timer,cpu;
const sample = () => {
  const m = process.memoryUsage();
  peak = Math.max(peak,m.rss);
  buffers = Math.max(buffers,m.arrayBuffers);
};
process.once('disconnect',async () => {
  clearInterval(timer);
  await app.close();
});
process.on('message',message => {
  if (message === 'start') {
    global.gc?.();
    cpu = process.cpuUsage();
    peak = rss = process.memoryUsage.rss();
    buffers = 0;
    sample();
    timer = setInterval(sample,25);
    process.send('started');
  } else {
    clearInterval(timer);
    sample();
    const { user,system } = process.cpuUsage(cpu);
    const turn = app.store.get(message.id).turns[message.n];
    process.send({ turn,rss,peak,buffers,cpuMs:Math.round((user+system)/1000) });
  }
});
process.send(app.origin);
