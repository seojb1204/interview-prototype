import { $, btn } from './ui.js';
import { deviceError, stopTracks, requestDevice } from './input-meter.js';
import { ChunkQueue } from './chunk-queue.js';

const MiB = 1024*1024;
const backgrounds = { office:'#dfe8e9', warm:'#e9dfd4', blue:'#d6e5f2' };
const makeCanvas = (width,height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

export function cameraProfile({ mobile, effect, quality }) {
  const light = quality === 'light' || (quality === 'auto' && mobile);
  if (light) return effect ? { width:640, height:360, fps:15, bps:650000 } :
    { width:960, height:540, fps:20, bps:1000000 };
  if (effect && quality !== 'high') return { width:1280, height:720, fps:20, bps:1450000 };
  return { width:1920, height:1080, fps:24, bps:2250000 };
}

// A cold Chromium capture pipeline could lose frames after the first ten
// while the muxer started. Prime only the local preview, before the clock.
// This uses no device, MediaRecorder, upload or saved frames.
let previewReady;
export function prepareVideoPreview() {
  if (!previewReady) previewReady = new Promise(resolve => {
    let source, preview, interval;
    const finish = () => {
      clearInterval(interval);
      for (const track of source?.getTracks() || []) track.stop();
      if (preview) preview.srcObject = null;
      resolve();
    };
    try {
      if (!globalThis.MediaRecorder || !globalThis.HTMLCanvasElement?.prototype.captureStream) return finish();
      const canvas = makeCanvas(64,64);
      const ctx = canvas.getContext('2d');
      source = canvas.captureStream(10);
      preview = document.createElement('video');
      preview.muted = preview.playsInline = true;
      preview.srcObject = source;
      const paint = () => ctx.fillRect(0,0,64,64);
      interval = setInterval(paint,120);
      preview.play().catch(() => {});
      paint();
      setTimeout(finish,1300);
    } catch { finish(); }
  });
  return previewReady;
}

export class VideoCapture {
  constructor(host) {
    this.h = host;
    this.mode = 'original';
    this.quality = 'auto';
    this.generation = 0;
  }
  static controls() {
    return `<section id="camera-panel">
      <div class="camera-options">
        <div><label for="background-mode">카메라 배경</label>
          <select id="background-mode">
            <option value="original">원본</option><option value="blur">흐림</option>
            <option value="office">밝은 면접실</option><option value="warm">따뜻한 벽</option>
            <option value="blue">파란 배경</option>
          </select></div>
        <div><label for="camera-quality">녹화 화질</label>
          <select id="camera-quality"><option value="auto">자동</option>
            <option value="light">저용량</option><option value="high">고화질</option>
          </select></div>
        ${btn('카메라·마이크 점검','camera-preview')}
        ${btn('미리보기 종료','camera-close','','hidden')}
      </div>
      <video id="camera-preview" aria-label="저장될 배경 미리보기" muted playsinline autoplay hidden></video>
      <p id="camera-status" class="small" role="status"></p>
    </section>`;
  }

  async preview(action = 'camera-preview') {
    const mode = $('#background-mode')?.value || this.mode;
    const quality = $('#camera-quality')?.value || this.quality;
    if (this.active && this.mode === mode && this.quality === quality && this.input.getTracks().every(t => t.readyState === 'live')) {
      return this.output;
    }
    this.close();
    const generation = this.generation;
    this.mode = mode;
    this.quality = quality;
    const mobile = matchMedia('(pointer: coarse)').matches || innerWidth <= 600;
    const profile = this.profile = cameraProfile({ mobile, effect:mode !== 'original', quality });
    const valid = () => this.generation === generation && !document.hidden;
    try {
      const input = await requestDevice({
        audio:true, video:{
          facingMode:'user', width:{ ideal:profile.width, max:profile.width },
          height:{ ideal:profile.height, max:profile.height },
          frameRate:{ ideal:profile.fps, max:profile.fps }
        }
      },action);
      if (!valid()) { stopTracks(input); throw Error('카메라 점검이 중단되었습니다.'); }
      this.input = input;
      if (!input.getAudioTracks().length || !input.getVideoTracks().length) throw Error('카메라와 마이크 연결을 확인하세요.');
      for (const track of input.getTracks()) {
        track.onended = () => {
          if (this.generation === generation) this.fail('카메라 또는 마이크 연결이 끊겼습니다.');
        };
      }
      this.active = true;
      if (mode === 'original') {
        // The camera's native stream is also the preview. No canvas copy or
        // segmentation loop is needed for the default recording mode.
        this.output = input;
      } else {
        await this.startEffect(valid);
      }
      const preview = $('#camera-preview');
      if (!valid() || !this.active || !preview) throw Error('카메라 점검이 중단되었습니다.');
      preview.hidden = false;
      preview.srcObject = this.output;
      await preview.play();
      if (!valid() || !this.active) throw Error('카메라 점검이 중단되었습니다.');
      $('#camera-status').textContent = `카메라 ${preview.videoWidth}×${preview.videoHeight} · 미리보기와 같은 배경으로 녹화합니다.${mode === 'original' ? '' : ' 경계에 실제 배경이 일부 보일 수 있어요.'}`;
      return this.output;
    } catch (error) {
      if (this.generation === generation) this.close();
      if (error.permissionFailure) throw error;
      if (mode !== 'original' && !['NotAllowedError','NotFoundError','NotReadableError'].includes(error.name)) {
        throw Error('배경 처리를 시작하지 못했습니다. 저용량으로 다시 점검하거나 영상 없이 답변하세요.');
      }
      throw Error(deviceError(error,true));
    }
  }

  async startEffect(valid) {
    const source = this.source = document.createElement('video');
    source.muted = true;
    source.playsInline = true;
    source.srcObject = this.input;
    await source.play();
    if (!valid()) return;
    const { FilesetResolver,ImageSegmenter } = await import('/vendor/vision_bundle.mjs');
    const vision = await FilesetResolver.forVisionTasks('/vendor/wasm');
    if (!valid()) return;
    const segmenter = await ImageSegmenter.createFromOptions(vision,{
      baseOptions:{ modelAssetPath:'/models/selfie_segmenter.tflite', delegate:'CPU' },
      runningMode:'VIDEO', outputCategoryMask:false, outputConfidenceMasks:true
    });
    if (!valid()) { segmenter.close(); return; }
    this.segmenter = segmenter;
    const w = source.videoWidth, h = source.videoHeight;
    this.canvas = makeCanvas(w,h);
    this.ctx = this.canvas.getContext('2d',{ alpha:false });
    if (this.mode === 'blur' && !('filter' in this.ctx)) throw Error('배경 흐림을 지원하지 않습니다.');
    this.fore = makeCanvas(w,h);
    this.foreCtx = this.fore.getContext('2d');
    if (this.mode === 'blur') {
      this.small = makeCanvas(Math.ceil(w/4),Math.ceil(h/4));
      this.smallCtx = this.small.getContext('2d');
    }
    this.nextAt = 0;
    this.frame(performance.now());
    if (!this.active) throw Error('배경 처리 오류');
    // The source already has a frame-rate cap. Adding a second sampler at
    // the same frequency drops frames whenever the two clocks drift.
    this.output = this.canvas.captureStream();
    this.output.addTrack(this.input.getAudioTracks()[0]);
  }

  frame(now) {
    if (!this.active) return;
    try {
      // Process a source frame only once. A 120/240 Hz display must not
      // schedule hundreds of duplicate CPU segmentations per second.
      const period = 1000/this.profile.fps;
      if (this.source.requestVideoFrameCallback || now >= this.nextAt - 3) {
        this.nextAt = this.nextAt ? Math.max(now + period * .5, this.nextAt + period) : now + period;
        this.segmenter.segmentForVideo(this.source,performance.now(),r => this.composite(r.confidenceMasks?.[0]));
      }
      if (this.source.requestVideoFrameCallback) {
        this.videoFrame = this.source.requestVideoFrameCallback(time => this.frame(time));
      } else {
        this.animation = requestAnimationFrame(time => this.frame(time));
      }
    } catch {
      this.fail('배경 처리가 중단되었습니다. 원본 배경으로 자동 전환하지 않았습니다.');
    }
  }

  composite(mask) {
    if (!mask) throw Error('배경 마스크가 없습니다.');
    if (!this.mask || mask.width !== this.mask.width || mask.height !== this.mask.height) {
      this.mask = makeCanvas(mask.width,mask.height);
      this.maskCtx = this.mask.getContext('2d');
      this.pixels = this.maskCtx.createImageData(mask.width,mask.height);
    }
    const data = this.pixels.data, values = mask.getAsFloat32Array();
    // Only alpha participates in destination-in. Reuse the mask and let
    // Uint8ClampedArray clamp the soft transition around the subject.
    for (let n = 0; n < values.length; n++) data[n*4+3] = (values[n]-.25)*510;
    this.maskCtx.putImageData(this.pixels,0,0);
    const { width:w,height:h } = this.canvas, c = this.ctx;
    if (this.mode === 'blur') {
      const dw = this.small.width, dh = this.small.height;
      this.smallCtx.drawImage(this.source,0,0,dw,dh);
      c.save();
      c.filter = 'blur(18px)';
      c.drawImage(this.small,-32,-32,w+64,h+64);
      c.restore();
    } else {
      c.fillStyle = backgrounds[this.mode];
      c.fillRect(0,0,w,h);
      c.fillStyle = 'rgba(255,255,255,.38)';
      c.fillRect(w*.08,0,w*.22,h*.8);
      c.fillRect(w*.72,0,w*.2,h*.8);
      c.fillStyle = 'rgba(40,55,65,.08)';
      c.fillRect(0,h*.8,w,h*.2);
    }
    const fg = this.foreCtx;
    fg.globalCompositeOperation = 'copy';
    fg.drawImage(this.source,0,0,w,h);
    fg.globalCompositeOperation = 'destination-in';
    fg.drawImage(this.mask,0,0,w,h);
    c.drawImage(this.fore,0,0);
  }

  fail(message) {
    if (!this.active) return;
    this.active = false;
    if ($('#camera-status')) $('#camera-status').textContent = message;
    this.h.onFailure?.(message);
    if (!this.recorder || this.recorder.state === 'inactive') this.close();
  }

  async start(i, turnId, attemptId) {
    if (!this.active || !this.output) throw Error('카메라 점검을 다시 해 주세요.');
    const mime = ['video/webm;codecs=vp8,opus','video/mp4','video/webm'].find(x => MediaRecorder.isTypeSupported(x));
    if (!mime) throw Error('이 브라우저는 영상 녹화를 지원하지 않습니다. 영상 없이 답변하세요.');
    const generation = this.generation;
    const recorder = new MediaRecorder(this.output,{
      mimeType:mime, videoBitsPerSecond:this.profile.bps, audioBitsPerSecond:96000
    });
    const base = '/api/interviews/' + i.id;
    const { uploadId } = await this.h.api(base + '/video-begin',{ turnId,attemptId,mime,background:this.mode });
    if (this.generation !== generation || !this.active || document.hidden || this.h.outOfTime?.()) {
      throw Error('녹화를 시작할 수 없습니다. 남은 시간과 장치를 확인해 주세요.');
    }
    const queue = new ChunkQueue({
      maxPart:4*MiB, maxBacklog:24*MiB,
      send:(seq,data) => this.h.upload(base + '/video-chunk?upload=' + uploadId + '&seq=' + seq,data,mime),
      onFailure:() => this.h.onNetworkIssue?.('영상 전송이 지연됩니다. 녹화를 종료한 후 다시 시도할 수 있습니다.'),
      onPressure:() => this.fail('전송 대기 중인 영상이 많아 녹화를 중단했습니다. 연결을 확인하세요.')
    });
    const u = this.upload = { base,uploadId,turnId,attemptId,queue };
    this.recorder = recorder;
    recorder.ondataavailable = event => queue.add(event.data);
    recorder.onerror = () => { u.error = true; this.fail('영상 녹화 장치에 오류가 발생했습니다.'); };
    u.stopped = new Promise(resolve => {
      recorder.onstop = () => {
        resolve();
        if (this.upload === u && !u.stopping) this.fail('영상 녹화가 예기치 않게 중단되었습니다.');
      };
    });
    u.start = performance.now();
    try { recorder.start(1000); }
    catch (error) {
      u.stopping = true;
      u.stopped = Promise.resolve();
      throw error;
    }
  }

  end() {
    const u = this.upload;
    if (!u || u.stopping) return;
    u.stopping = true;
    u.duration = Math.max(.001,(performance.now() - u.start)/1000);
    if (this.recorder?.state !== 'inactive') this.recorder.stop();
  }

  async settled() {
    const u = this.upload;
    if (!u) return;
    this.end();
    let timeout;
    try {
      await Promise.race([u.stopped,new Promise((_,reject) => {
        timeout = setTimeout(() => reject(Error('영상 녹화 종료를 확인하지 못했습니다.')),8000);
      })]);
    } finally { clearTimeout(timeout); }
  }

  async finish(retry = false) {
    const u = this.upload;
    if (!u) return;
    await this.settled();
    const parts = await u.queue.flush(retry);
    const result = await this.h.api(u.base + '/video-finish',{
      uploadId:u.uploadId, parts,duration:u.duration
    });
    if (this.upload === u) {
      this.upload = null;
      this.recorder = null;
    }
    return result;
  }

  async clearUpload() {
    const u = this.upload;
    if (!u) return;
    this.end();
    await u.queue.cancel();
    if (this.upload === u) {
      this.upload = null;
      this.recorder = null;
    }
  }

  close() {
    this.generation++;
    this.active = false;
    if (this.animation !== undefined) cancelAnimationFrame(this.animation);
    if (this.videoFrame !== undefined) this.source?.cancelVideoFrameCallback?.(this.videoFrame);
    this.animation = this.videoFrame = undefined;
    if (this.source) this.source.srcObject = null;
    const preview = $('#camera-preview');
    if (preview) { preview.srcObject = null; preview.hidden = true; }
    stopTracks(this.input);
    if (this.output !== this.input) stopTracks(this.output);
    this.output = this.input = this.source = null;
    try { this.segmenter?.close(); } catch { /* Tracks are already stopped. */ }
    this.segmenter = this.pixels = this.mask = this.maskCtx = null;
    this.small = this.smallCtx = this.fore = this.foreCtx = this.canvas = this.ctx = null;
  }
}
