import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { measure, streamHashes } from './av-measure.mjs';
import { localChrome, localPage } from './qa-browser.mjs';
import { installSignal, samplePreview, samplePlayback } from '../fixtures/av-signal.js';

const ffmpeg = process.env.FFMPEG_PATH;
if (!ffmpeg) throw Error('Set FFMPEG_PATH for this check');
const mobile = process.argv.includes('--mobile');
const lengthOption = process.argv.find(arg => arg.startsWith('--seconds='));
const starts = process.argv.includes('--starts');
if (starts && lengthOption) throw Error('Use --starts separately from --seconds');
const seconds = starts ? 7 : Number(lengthOption?.slice(10) || 12);
const single = Boolean(lengthOption);
if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600) throw Error('Expected 5..600 seconds');
const run = 'av-' + (mobile ? 'mobile-' : 'desktop-') + (starts ? 'starts' : single ? seconds : 'all');
const folder = 'test-results/' + run;
const round = value => Math.round(value*1000)/1000;
const MiB = 1024*1024;

const host = fork(new URL('./av-host.mjs',import.meta.url),[],{ execArgv:['--expose-gc'],windowsHide:true });
const receive = async () => {
  const controller = new AbortController();
  try {
    const ended = once(host,'exit',{ signal:controller.signal }).then(() => { throw Error('Local QA server exited'); });
    return await Promise.race([once(host,'message',{ signal:controller.signal }).then(([data]) => data),ended]);
  } finally { controller.abort(); }
};
const ask = async message => {
  const response = receive();
  host.send(message);
  return response;
};
let browser,timer;
const report = { client:run, videoSource:'generated pulse and colour blocks', audioSource:'760 Hz, 240 ms every second',
  stt:'mock', samples:[] };
try {
  const origin = await receive();
  await mkdir(folder,{ recursive:true });
  browser = await localChrome();
  report.browser = browser.version();
  const s = await localPage(browser,origin,mobile ?
    { viewport:{width:390,height:844},hasTouch:true,isMobile:true } : {});
  const page = s.page;
  page.setDefaultTimeout(20000);
  await page.evaluate(installSignal);
  // In short startup trials only, retain a copy of the synthetic pre-upload
  // video to tell browser omissions apart from server processing.
  if (starts) await page.evaluate(() => {
    const NativeRecorder = window.MediaRecorder;
    window.MediaRecorder = class extends NativeRecorder {
      constructor(stream,options) {
        super(stream,options);
        if (!stream.getVideoTracks().length) return;
        const chunks = window.qaVideoParts = [];
        this.addEventListener('dataavailable',event => chunks.push(event.data));
      }
    };
  });
  await s.login('학생 A');
  await s.click('면접 시작하기');
  await page.locator('#prepare-seconds').fill('0');
  await page.locator('#answer-seconds').fill('600');
  await page.locator('input[name=sharingNotice]').check();
  await page.locator('input[name=recordVideo]').check();
  await s.click('면접 시작하기 →');
  await s.wait('#practice-clock');
  const id = page.url().split('/').at(-1);
  const modes = starts ? Array(5).fill('original') : single ? ['original'] : ['original','blur','office','warm','blue'];
  for (const [n,mode] of modes.entries()) {
    const target = mode === 'original' ? seconds : 6;
    await ask('start');
    let progress = 0;
    timer = setInterval(() => {
      progress+=30;
      console.log('Recording synthetic signal · ' + mode + ' · ' + progress + ' s');
    },30000);
    await page.locator('#background-mode').selectOption(mode);
    await s.click('녹음 시작');
    await s.button('녹음 종료').waitFor();
    const at = performance.now();
    const preview = await page.evaluate(samplePreview);
    if (!starts) await s.screenshot(run + '-' + mode);
    if (target < 600) {
      await page.waitForTimeout(Math.max(0,target*1000 - (performance.now()-at)));
      await s.click('녹음 종료');
    }
    const stopped = target === 600 ? at+600000 : performance.now();
    await page.locator('summary').filter({ hasText:'저장된 답변 ' + (n+1) + '개' }).waitFor({
      timeout:target === 600 ? 660000 : 40000
    });
    clearInterval(timer);
    const processingMs = Math.round(performance.now()-stopped);
    const { turn,rss,peak,buffers,cpuMs } = await ask({id,n});
    const source = await page.evaluate(() => window.qaSource);
    assert.equal(turn.video.background,mode);
    assert.equal(turn.audioId,undefined);
    assert.equal(turn.speechAnalysis.status,'estimate');
    await page.locator('summary').filter({ hasText:'저장된 답변' }).click();
    const player = page.locator('.recorded-video').nth(n);
    await player.evaluate(v => v.scrollIntoView({ block:'center' }));
    const playback = await player.evaluate(samplePlayback);
    const file = folder + '/' + (starts ? n + '-' : '') + mode + (turn.video.mime === 'video/mp4' ? '.mp4' : '.webm');
    const response = await page.request.get(origin + '/api/interviews/' + id + '/video/' + turn.id);
    assert.equal(response.status(),200);
    const saved = await response.body();
    assert.equal(saved.length,turn.video.bytes);
    await writeFile(file,saved);
    await response.dispose();
    const media = measure(file,preview,mode === 'original' || mode === 'blur');
    const sample = {
      mode,target, atDeadline:target===600, preview:[preview.width,preview.height],
      mime:turn.video.mime, bytes:saved.length, kbps:round(saved.length*8/media.audioSeconds/1000),
      speechAnalysisDuration:round(turn.speechAnalysis.duration), playback,processingMs,
      source,nodeProcessStartMiB:round(rss/MiB),nodeProcessPeakMiB:round(peak/MiB),
      peakArrayBuffersMiB:round(buffers/MiB),nodeCpuMs:cpuMs,...media
    };
    if (starts) {
      const encoded = await page.evaluate(() => new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(window.qaVideoParts));
      }));
      const raw = Buffer.from(encoded,'base64');
      sample.identicalToRecorder = raw.equals(saved);
      if (!sample.identicalToRecorder) {
        const rawFile = file.replace('-original','-recorder');
        await writeFile(rawFile,raw);
        sample.beforeUpload = measure(rawFile,null,true);
        assert.deepEqual(streamHashes(file),streamHashes(rawFile),'Pre-upload packets changed');
        assert.equal(sample.beforeUpload.frames,media.frames);
      }
      sample.sameStreamPayloads = true;
    }
    report.samples.push(sample);
    console.log(JSON.stringify(sample));
    await writeFile('test-results/' + run + '.json',JSON.stringify(report,null,2) + '\n');
    assert.equal(playback.width,preview.width);
    assert.equal(playback.height,preview.height);
    assert.ok(playback.playbackTime > 1 && playback.decoded > 0);
    assert.ok(playback.duration > target - 1.5 && playback.duration < target + 1.5);
    assert.ok(Math.abs(media.lastFrameSeconds-media.audioSeconds) < .25);
    assert.ok(Math.abs(turn.speechAnalysis.duration-media.audioSeconds) < .25);
    assert.ok(Math.max(...media.previewSavedMeanAbsoluteRgbError) < 20);
    if (media.sync) {
      assert.deepEqual(media.sync.missing,[],'Dropped visual timing pulse');
      assert.ok(media.sync.compared >= target-2 && media.sync.p95AbsoluteMs < 150);
      assert.ok(media.sync.maxAbsoluteMs < 250 && Math.abs(media.sync.endMinusStartMs) < 120);
    }
    s.check();
  }
  console.log(JSON.stringify({ passed:true,run,modes }));
} finally {
  clearInterval(timer);
  await browser?.close();
  if (host.connected) {
    const exit = once(host,'exit');
    host.disconnect();
    await exit;
  }
}
