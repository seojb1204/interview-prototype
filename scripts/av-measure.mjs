// Compare DECODED test pulses and a preview from the synthetic av-signal
// fixture. Not a lip-sync estimator for human speech or arbitrary videos.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { pulsePairs } from '../fixtures/av-metrics.mjs';

const ffmpeg = process.env.FFMPEG_PATH;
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

// A remux can add duration and seek cues without changing the audio/video
// packet payloads. Compare each stream independently of the container.
export function streamHashes(file) {
  const {bytes} = decode(file,['-v','error','-map','0:v:0','-map','0:a:0',
    '-c','copy','-f','streamhash','-hash','sha256']);
  const result = bytes.toString().trim().split(/\r?\n/);
  assert.equal(result.length,2);
  assert.match(result[0],/^0,v,SHA256=[0-9a-f]{64}$/);
  assert.match(result[1],/^1,a,SHA256=[0-9a-f]{64}$/);
  return result;
}

function rising(samples) {
  return samples.filter((sample,n) => sample.on && n > 0 && !samples[n-1].on).map(sample => sample.at);
}

export function measure(file,preview,visualTiming) {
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
  const before = preview?.frames.sort((a,b) => mean(a)-mean(b));
  const diff = (ref,actual) => mean(ref.map((v,n) => Math.abs(v-actual[n])));
  const error = before ? [diff(before[0],extremes[0].rgb),diff(before.at(-1),extremes[1].rgb)] : [];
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
    const { delta,missing } = pulsePairs(beeps,lights,duration);
    const count = Math.min(5,Math.ceil(delta.length/3));
    info.sync = {
      visiblePulses:lights.length, compared:delta.length, missing,
      medianVideoMinusToneMs:round(percentile(delta,.5)), p95AbsoluteMs:round(percentile(delta.map(Math.abs),.95)),
      maxAbsoluteMs:round(Math.max(...delta.map(Math.abs))),
      endMinusStartMs:round(mean(delta.slice(-count))-mean(delta.slice(0,count)))
    };
  }
  return info;
}
