import { $ } from './ui.js';

export function stopTracks(stream) {
  for (const track of stream?.getTracks() || []) track.stop();
}

export function deviceError(error, camera = false) {
  const device = camera ? '카메라와 마이크' : '마이크';
  if (['NotAllowedError','SecurityError'].includes(error?.name)) {
    return device + ' 권한이 거부되었습니다. 브라우저의 사이트 권한을 허용하거나 글로 답변하세요.';
  }
  if (['NotFoundError','OverconstrainedError'].includes(error?.name)) {
    return device + ' 장치를 찾지 못했습니다. 연결을 확인하거나 글로 답변하세요.';
  }
  if (['AbortError','NotReadableError'].includes(error?.name)) {
    return device + ' 장치를 사용할 수 없습니다. 다른 앱에서 사용 중인지 확인하세요.';
  }
  return error?.name === 'Error' ? error.message : device + ' 점검에 실패했습니다. 글로 답변할 수 있습니다.';
}

// Local metering only. Never connect the microphone back to the speakers.
export function levelMeter(stream, onLevel) {
  const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
  let context, timer;
  function stop() {
    clearInterval(timer);
    if (context && context.state !== 'closed') context.close().catch(() => {});
  }
  try {
    context = new Context();
    context.resume().catch(stop);
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const n of data) sum += n*n;
      onLevel(Math.min(1, Math.sqrt(sum/data.length) * 8));
    }, 120);
    return stop;
  } catch {
    stop();
    return null;
  }
}

export class DeviceCheck {
  generation = 0;
  async start() {
    this.stop();
    const session = this.generation;
    const camera = Boolean($('input[name="recordVideo"]')?.checked);
    const message = $('#test-message');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      message.textContent = '이 브라우저는 녹음을 지원하지 않습니다. 글로 답변하세요.';
      return;
    }
    $('[data-action="test-stop"]').hidden = false;
    $('[data-action="test-device"]').hidden = true;
    message.textContent = '장치 권한을 확인해 주세요.';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio:true, video:camera ? { width:{ ideal:640 }, height:{ ideal:360 }, facingMode:'user' } : false
      });
      if (this.generation !== session || !message.isConnected || document.hidden) {
        stopTracks(stream);
        return;
      }
      this.stream = stream;
      for (const track of stream.getTracks()) track.onended = () => this.stop('장치 연결이 끊겼습니다. 다시 점검하세요.');
      $('.device-check').hidden = false;
      $('#test-preview').hidden = !camera;
      const level = $('#test-level');
      this.stopMeter = levelMeter(stream, value => { level.value = value; });
      message.textContent = this.stopMeter ? '말할 때 입력 막대가 움직이는지 확인하세요. 30초 후 자동으로 종료됩니다.' :
        '장치는 연결되었지만 입력 크기를 표시할 수 없습니다.';
      this.timeout = setTimeout(() => this.stop('장치 점검을 종료했습니다.'), 30000);
      if (camera) {
        $('#test-preview').srcObject = stream;
        await $('#test-preview').play();
      }
    } catch (error) {
      if (this.generation === session) this.stop(deviceError(error, camera));
    }
  }
  stop(text = '') {
    this.generation++;
    this.stopMeter?.();
    this.stopMeter = null;
    clearTimeout(this.timeout);
    stopTracks(this.stream);
    this.stream = null;
    if ($('#test-preview')) {
      $('.device-check').hidden = true;
      $('#test-preview').srcObject = null;
      $('#test-message').textContent = text;
      $('#test-level').value = 0;
      $('[data-action="test-stop"]').hidden = true;
      $('[data-action="test-device"]').hidden = false;
    }
  }
}
