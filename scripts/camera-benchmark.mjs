// Preview-only comparison with the untouched capture module in the supplied
// history. Both runs use Chrome's generated camera, current server and same CSP.
import { writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { startQaApp } from './qa-app.mjs';
import { localChrome, localPage } from './qa-browser.mjs';

const before = process.argv.includes('--before');
const source = before ? execFileSync('git',['show','20fef66:public/video-capture.js'],{ encoding:'utf8',windowsHide:true }) : null;
const app = await startQaApp({ seed:false });
let browser;
const report = { before, seconds:6, camera:'Chromium synthetic', runs:[] };
try {
  browser = await localChrome();
  report.browser = browser.version();
  await mkdir('test-results',{ recursive:true });
  const file = 'test-results/camera-' + (before ? 'before' : 'after') + '.json';
  for (const width of [1280,390]) {
    const { page,check,context } = await localPage(browser,app.origin,{
      viewport:{ width,height:width === 1280 ? 900 : 844 }, hasTouch:width === 390, isMobile:width === 390
    });
    if (source) {
      await page.route('**/video-capture.js',route => route.fulfill({ contentType:'text/javascript', body:source }));
      await page.reload();
    }
    await page.getByRole('button',{ name:'학생 A' }).waitFor();
    for (const mode of ['original','blur','office']) {
      const metrics = await page.evaluate(async ({ mode,seconds }) => {
        const { VideoCapture } = await import('/video-capture.js');
        document.querySelector('#app').innerHTML = VideoCapture.controls();
        document.querySelector('#background-mode').value = mode;
        const preview = document.querySelector('#camera-preview');
        let failed = false;
        const camera = new VideoCapture({ onFailure:() => { failed = true; } });
        const start = performance.now();
        const original = CanvasRenderingContext2D.prototype.createImageData;
        let allocations = 0;
        CanvasRenderingContext2D.prototype.createImageData = function(...args) {
          allocations++;
          return original.apply(this,args);
        };
        try {
          await camera.preview();
          const startup = performance.now() - start;
          const settings = camera.input.getVideoTracks()[0].getSettings();
          const input = camera.input, output = camera.output;
          const videoSize = preview.videoWidth + '×' + preview.videoHeight;
          const long = [];
          let frames = 0, rafCount = 0, rafId, frameId, last, gaps = [];
          const observe = new PerformanceObserver(list => long.push(...list.getEntries().map(e => e.duration)));
          observe.observe({ type:'longtask' });
          const frame = () => { frames++; frameId = preview.requestVideoFrameCallback(frame); };
          const raf = time => {
            if (last) gaps.push(time - last);
            last = time;
            rafCount++;
            rafId = requestAnimationFrame(raf);
          };
          await new Promise(r => setTimeout(r,500));
          allocations = 0;
          long.length = 0;
          const at = performance.now();
          frameId = preview.requestVideoFrameCallback(frame);
          rafId = requestAnimationFrame(raf);
          await new Promise(r => setTimeout(r,seconds * 1000));
          const elapsed = (performance.now() - at) / 1000;
          observe.disconnect();
          cancelAnimationFrame(rafId);
          preview.cancelVideoFrameCallback(frameId);
          const maskAllocations = allocations;
          await camera.close();
          const released = [input,output].every(s => s.getTracks().every(t => t.readyState === 'ended'));
          const round = x => Math.round(x*100)/100;
          gaps.sort((a,b) => a-b);
          return {
            input:settings.width + '×' + settings.height, inputFps:settings.frameRate, videoSize,
            startupMs:round(startup), elapsed:round(elapsed), previewFps:round(frames/elapsed),
            animationFps:round(rafCount/elapsed), p95FrameGapMs:round(gaps[Math.floor(gaps.length*.95)]),
            tasksOver50ms:long.length, mainThreadLongTaskMs:round(long.reduce((a,b) => a+b,0)),
            maskAllocations, failed, released
          };
        } finally {
          CanvasRenderingContext2D.prototype.createImageData = original;
          await camera.close();
        }
      }, { mode,seconds:report.seconds });
      report.runs.push({ width,mode,...metrics });
      console.log(JSON.stringify(report.runs.at(-1)));
      await writeFile(file,JSON.stringify(report,null,2) + '\n');
      assert.ok(metrics.released && !metrics.failed && metrics.previewFps > 0);
      if (!before) assert.equal(metrics.maskAllocations,0);
      check();
    }
    await context.close();
  }
} finally {
  await browser?.close();
  await app.close();
}
