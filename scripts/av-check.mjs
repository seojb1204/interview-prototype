import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createProvider } from '../provider.mjs';
import { startQaApp } from './qa-app.mjs';
import { localChrome, localPage } from './qa-browser.mjs';
import { installSignal, samplePreview, samplePlayback } from '../fixtures/av-signal.js';

const ffmpeg = process.env.FFMPEG_PATH;
if (!ffmpeg) throw Error('Set FFMPEG_PATH for this check');
const mobile = process.argv.includes('--mobile');
const lengthOption = process.argv.find(arg => arg.startsWith('--seconds='));
const seconds = Number(lengthOption?.slice(10) || 12);
const single = Boolean(lengthOption);
if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600) throw Error('Expected 5..600 seconds');
const run = 'av-' + (mobile ? 'mobile-' : 'desktop-') + (single ? seconds : 'all');
const folder = 'test-results/' + run;
const round = value => Math.round(value*1000)/1000;
const mean = values => values.reduce((a,b) => a+b,0)/values.length;
const percentile = (values,p) => values.slice().sort((a,b) => a-b)[Math.min(values.length-1,Math.floor(values.length*p))];
const MiB = 1024*1024;

function decode(file,args) {
  const output = spawnSync(ffmpeg,['-nostdin','-hide_banner','-nostats','-threads','1','-filter_threads','1',
    '-i',file,...args,'pipe:1'],{ maxBuffer:96*MiB,windowsHide:true, timeout:120000 });
  if (output.error || output.status) throw output.error || Error(output.stderr.toString().slice(-320));
  return { bytes:output.stdout,log:output.stderr.toString() };
}

function rising(samples) {
  return samples.filter((sample,n) => sample.on && n > 0 && !samples[n-1].on).map(sample => sample.at);
}

function measure(file,preview,visualTiming) {
  const { bytes,log } = decode(file,['-map','0:v:0','-vf','scale=32:18:flags=area,format=rgb24,showinfo',
    '-fps_mode','passthrough','-c:v','rawvideo','-f','rawvideo']);
  const times = Array.from(log.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([^\s]+)/g),m => Number(m[1]));
  const stride = 32*18*3;
  assert.equal(bytes.length,times.length*stride,'one timestamp per RGB frame');
  assert.ok(times.length > 10);
  const picture = times.map((at,n) => {
    const rgb = bytes.subarray(n*stride,(n+1)*stride);
    return { at,rgb,brightness:mean(rgb) };
  });
  const frames = picture.map(x => ({ at:x.at,on:x.brightness >= 128 }));
  const lights = rising(frames);
  // Compare representative bright and dark frames after matching by signal
  // level. Exclude two transition frames and test RGB, not just average luma.
  const candidates = picture.slice(2).sort((a,b) => a.brightness-b.brightness);
  const extremes = [candidates[0],candidates.at(-1)];
  const before = preview.frames.sort((a,b) => mean(a)-mean(b));
  const diff = (ref,actual) => mean(ref.map((v,n) => Math.abs(v-actual[n])));
  const error = [diff(before[0],extremes[0].rgb),diff(before.at(-1),extremes[1].rgb)];
  const audio = decode(file,['-v','error','-map','0:a:0','-af','aresample=8000:async=1:first_pts=0',
    '-ac','1','-c:a','pcm_s16le','-f','s16le']).bytes;
  const sound = [];
  for (let offset = 0; offset+160 <= audio.length; offset+=160) {
    let energy = 0;
    for (let j=offset; j<offset+160; j+=2) energy += (audio.readInt16LE(j)/32768)**2;
    sound.push({ at:offset/16000,on:Math.sqrt(energy/80) > .04 });
  }
  const beeps = rising(sound);
  const duration = audio.length/16000;
  const gaps = times.slice(1).map((t,n) => t-times[n]);
  const info = {
    frames:times.length, savedFps:round(times.length/duration), audioSeconds:round(duration),
    lastFrameSeconds:round(times.at(-1)), worstGapMs:round(Math.max(...gaps)*1000),
    previewSavedMeanAbsoluteRgbError:error.map(round), toneCount:beeps.length
  };
  if (visualTiming) {
    const pulses = beeps.filter(t => t > .1 && t < duration-.2);
    const delta = pulses.map(t => {
      const nearest = lights.reduce((best,value) => Math.abs(value-t) < Math.abs(best-t) ? value : best,Infinity);
      return (nearest-t)*1000;
    });
    const count = Math.min(5,Math.ceil(delta.length/3));
    info.sync = {
      visiblePulses:lights.length, compared:delta.length,
      medianVideoMinusToneMs:round(percentile(delta,.5)), p95AbsoluteMs:round(percentile(delta.map(Math.abs),.95)),
      maxAbsoluteMs:round(Math.max(...delta.map(Math.abs))),
      endMinusStartMs:round(mean(delta.slice(-count))-mean(delta.slice(0,count)))
    };
  }
  return info;
}

const provider = createProvider({},true);
provider.status.voice = 'mock';
provider.transcribe = async () => '음영상 동기 시험용 소리입니다.';
const app = await startQaApp({ seed:false,provider });
let browser, timer;
const report = { client:run, videoSource:'generated pulse and colour blocks', audioSource:'760 Hz, 240 ms every second',
  stt:'mock', samples:[] };
try {
  await mkdir(folder,{ recursive:true });
  browser = await localChrome();
  report.browser = browser.version();
  const s = await localPage(browser,app.origin,mobile ?
    { viewport:{width:390,height:844},hasTouch:true,isMobile:true } : {});
  const page = s.page;
  page.setDefaultTimeout(20000);
  await page.evaluate(installSignal);
  await s.login('학생 A');
  await s.click('면접 시작하기');
  await page.locator('#prepare-seconds').fill('0');
  await page.locator('#answer-seconds').fill('600');
  await page.locator('input[name=sharingNotice]').check();
  await page.locator('input[name=recordVideo]').check();
  await s.click('면접 시작하기 →');
  await s.wait('#practice-clock');
  const id = page.url().split('/').at(-1);
  const modes = single ? ['original'] : ['original','blur','office','warm','blue'];
  for (const [n,mode] of modes.entries()) {
    const target = mode === 'original' ? seconds : 6;
    const memory = [process.memoryUsage().rss];
    timer = setInterval(() => {
      memory.push(process.memoryUsage().rss);
      if (memory.length%30 === 0) console.log('Recording synthetic signal · ' + mode + ' · ' + memory.length + ' s');
    },1000);
    await page.locator('#background-mode').selectOption(mode);
    await s.click('녹음 시작');
    await s.button('녹음 종료').waitFor();
    const at = performance.now();
    const preview = await page.evaluate(samplePreview);
    await s.screenshot(run + '-' + mode);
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
    const turn = app.store.get(id).turns[n];
    assert.equal(turn.video.background,mode);
    assert.equal(turn.audioId,undefined);
    assert.equal(turn.speechAnalysis.status,'estimate');
    await page.locator('summary').filter({ hasText:'저장된 답변' }).click();
    const player = page.locator('.recorded-video').nth(n);
    await player.evaluate(v => v.scrollIntoView({ block:'center' }));
    const playback = await player.evaluate(samplePlayback);
    const file = folder + '/' + mode + (turn.video.mime === 'video/mp4' ? '.mp4' : '.webm');
    const response = await page.request.get(app.origin + '/api/interviews/' + id + '/video/' + turn.id);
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
      nodeProcessStartMiB:round(memory[0]/MiB), nodeProcessPeakMiB:round(Math.max(...memory)/MiB), ...media
    };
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
      assert.ok(media.sync.compared >= target-2 && media.sync.p95AbsoluteMs < 150);
      assert.ok(media.sync.maxAbsoluteMs < 250 && Math.abs(media.sync.endMinusStartMs) < 120);
    }
    s.check();
  }
  console.log(JSON.stringify({ passed:true,run,modes }));
} finally {
  clearInterval(timer);
  await browser?.close();
  await app.close();
}
