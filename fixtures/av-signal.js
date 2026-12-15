// Synthetic input only. The test replaces getUserMedia on a loopback page.
// Both the light pulse and tone use the Web Audio clock. There is no connection
// to an actual device, speaker, image, stored user data or speech provider.
export function installSignal() {
  navigator.mediaDevices.getUserMedia = async options => {
    const clock = new AudioContext({ sampleRate:48000 });
    await clock.resume();
    const audio = clock.createMediaStreamDestination();
    const oscillator = clock.createOscillator(), gain = clock.createGain();
    oscillator.frequency.value = 760;
    gain.gain.value = 0;
    oscillator.connect(gain);
    gain.connect(audio);
    const start = clock.currentTime + .65;
    for (let n = 0; n < 610; n++) {
      gain.gain.setValueAtTime(.2,start+n);
      gain.gain.setValueAtTime(0,start+n+.24);
    }
    oscillator.start();
    const stream = new MediaStream(audio.stream.getAudioTracks());
    let canvas, ctx, nextFrame = 0, frameCount = 0;
    const settings = options.video;
    const stats = window.qaSource = { frames:0,pulses:0,worstGapMs:0 };
    let previous,lit = false;
    if (settings) {
      canvas = document.createElement('canvas');
      canvas.width = settings.width?.ideal || 640;
      canvas.height = settings.height?.ideal || 360;
      ctx = canvas.getContext('2d',{ alpha:false });
      stream.addTrack(canvas.captureStream().getVideoTracks()[0]);
    }
    const frame = () => {
      if (!stream.active) {
        oscillator.stop();
        void clock.close();
        return;
      }
      const now = clock.currentTime;
      if (canvas && now >= nextFrame) {
        const phase = now - start;
        const on = phase >= 0 && phase % 1 < .24;
        const w = canvas.width,h = canvas.height;
        stats.frames++;
        if (!lit && on) stats.pulses++;
        if (previous !== undefined) stats.worstGapMs = Math.max(stats.worstGapMs,Math.round((now-previous)*1000));
        lit = on;
        previous = now;
        ctx.fillStyle = on ? '#edf6f9' : '#122738';
        ctx.fillRect(0,0,w,h);
        // Distinct lateral colour blocks reveal rotation, mirroring and
        // aspect-ratio mismatches. The centre encodes the timing pulse.
        ctx.fillStyle = '#bb704c';
        ctx.fillRect(0,0,w*.125,h);
        ctx.fillStyle = '#2ea187';
        ctx.fillRect(w*.875,0,w*.125,h);
        ctx.fillStyle = on ? '#13253a' : '#edf6f9';
        ctx.fillRect(w*.46,h*.43,w*.08,h*.14);
        nextFrame = (++frameCount)/(settings.frameRate?.ideal || 20) + start - .65;
      }
      requestAnimationFrame(frame);
    };
    frame();
    return stream;
  };
}

export async function samplePreview() {
  const v = document.querySelector('#camera-preview');
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext('2d',{ willReadFrequently:true });
  const frames = [];
  const start = performance.now();
  while (performance.now() - start < 1300) {
    ctx.drawImage(v,0,0,32,18);
    const pixels = Array.from(ctx.getImageData(0,0,32,18).data).filter((_,n) => n%4 !== 3);
    frames.push(pixels);
    await new Promise(resolve => setTimeout(resolve,90));
  }
  return { width:v.videoWidth,height:v.videoHeight,frames };
}

export async function samplePlayback(video) {
  let stalls = 0, started = false;
  const start = performance.now();
  video.muted = true;
  video.addEventListener('waiting',() => { if (started) stalls++; });
  const firstFrame = new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('No decoded frame in 8 seconds')),8000);
    video.requestVideoFrameCallback(() => {
      started = true;
      clearTimeout(timer);
      resolve(performance.now() - start);
    });
  });
  await video.play();
  const firstFrameMs = await firstFrame;
  await new Promise(r => setTimeout(r,1800));
  video.pause();
  const info = video.getVideoPlaybackQuality();
  const playbackTime = video.currentTime;
  const seekStart = performance.now();
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('Video is not seekable')),8000);
    video.onseeked = () => { clearTimeout(timer); resolve(); };
    video.currentTime = video.duration * .72;
  });
  return {
    firstFrameMs:Math.round(firstFrameMs), seekMs:Math.round(performance.now() - seekStart),
    playbackTime, stalls, decoded:info.totalVideoFrames,dropped:info.droppedVideoFrames,
    duration:video.duration, width:video.videoWidth,height:video.videoHeight
  };
}
