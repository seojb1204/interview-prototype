import { VideoCapture, prepareVideoPreview } from './video-capture.js';
import { ChunkQueue } from './chunk-queue.js';
import { $, btn } from './ui.js';
import { deviceError, levelMeter, stopTracks, requestDevice } from './input-meter.js';

const action = name => $('[data-action="' + name + '"]');
const base = id => '/api/interviews/' + id;
const next = interview => interview?.turns.find(t => !t.answer);
const pendingStatus = turn => ['recording','uploaded','failed'].includes(turn.voice?.status);
const stopWait = async function(promise) {
  let timer;
  try {
    await Promise.race([promise,new Promise((_,reject) => {
      timer = setTimeout(() => reject(Error('녹음이 완전히 종료되지 않았습니다. 다시 녹음하세요.')),8000);
    })]);
  } finally { clearTimeout(timer); }
};

export class PracticeUI {
  constructor(host) {
    this.h = host;
    this.generation = 0;
    this.video = new VideoCapture({
      ...host, outOfTime:() => this.remaining() <= 0,
      onFailure:reason => this.interrupted(reason),
      onNetworkIssue:text => this.message(text)
    });
    document.addEventListener('visibilitychange',() => {
      if (!this.mounted) return;
      if (document.hidden) {
        globalThis.speechSynthesis?.cancel();
        if (this.recording || this.starting) this.interrupted('화면이 전환되어 녹음을 멈췄습니다.');
        else if (this.checking || this.video.active) this.closePreview('화면을 벗어나 미리보기를 종료했습니다.');
      } else {
        if (this.deferredPrepare) void this.synchronize();
        this.tick();
      }
    });
    window.addEventListener('online',() => {
      if (this.mounted && this.timerError && !this.locked) void this.retryTimer();
    });
  }

  get locked() {
    return this.starting || this.recording || this.processing || this.expiring ||
      Boolean(this.pending && !this.pending.remote);
  }

  editor(editor) {
    const i = this.h.get(), turn = next(i);
    const review = turn.voice?.status === 'review';
    const available = this.h.voiceAvailable() && navigator.mediaDevices?.getUserMedia && window.MediaRecorder;
    const camera = available && i.settings.practice.video && !turn.omitVideo;
    return `<div class="timed">
      <div class="timer-row">
        <span id="practice-clock" role="timer">시간 확인 중</span>
        <span class="small" id="phase" role="status"></span>
        ${btn('영상 없이 시작','timer-audio','soft','hidden')}
        ${btn('시간 다시 확인','timer-retry','soft','hidden')}
      </div>
      <div id="practice-status" role="status" aria-live="polite"></div>
      ${available ? `<div class="voice-panel">
        <div class="voice-actions">
          <div class="actions">
            ${btn('녹음 시작','voice-start','primary','disabled')}
            ${btn('녹음 준비 취소','voice-cancel-start','','hidden')}
            ${btn('녹음 종료','voice-stop','stop','hidden')}
            ${btn('다시 녹음','voice-redo','','hidden')}
            <span id="recording-time" hidden></span>
          </div>
          <div id="input-level" hidden><label for="voice-level">마이크 입력</label>
            <meter id="voice-level" min="0" max="1" value="0"></meter>
            <small id="mic-warning"></small>
          </div>
          <small id="voice-help">${i.settings.practice.reviewTranscript ?
            '녹음이 끝나면 남은 시간 동안 인식문을 수정할 수 있어요.' :
            '녹음을 끝내면 인식문을 자동으로 제출합니다.'}</small>
        </div>
        ${camera ? `<div class="camera-settings">
          <label class="check"><input type="checkbox" id="skip-camera">이번 답변은 영상 없이 녹음</label>
          ${VideoCapture.controls()}</div>` : ''}
      </div>` : '<p class="small">음성 인식을 사용할 수 없어 글로 답변합니다.</p>'}
      <div class="actions retry-actions">
        ${btn('다시 시도','voice-retry','primary','hidden')}
        ${btn('영상 제외하고 제출','voice-only','','hidden')}
        ${btn('다시 녹음','voice-replace','','hidden')}
        ${btn('녹음 버리고 텍스트로 답변','voice-discard','','hidden')}
        ${btn('처리 상태 확인','timer-refresh','','hidden')}
      </div>
      <details id="text-answer" ${review || !available || turn.draft ? 'open' : ''}>
        <summary>${review ? '인식문 확인 후 제출' : '글로 답변하기'}</summary>
        <p class="small">마감 전에 서버에 저장된 글만 제출됩니다.</p>
        ${editor}
      </details>
      <div class="row skip"><small>확정한 답변은 변경할 수 없습니다.</small>${btn('건너뛰기','skip','quiet','disabled')}</div>
    </div>`;
  }

  message(text = '') {
    const label = $('#practice-status');
    if (label) label.textContent = text;
  }

  unmount() {
    clearInterval(this.timer);
    clearTimeout(this.capacityRetry);
    this.waitingForCamera = false;
    this.deferredPrepare = false;
    this.generation++;
    this.mounted = false;
    this.clock = null;
    this.timerError = null;
    this.changedElsewhere = false;
    this.syncing = false;
    this.preflushed = false;
    this.expiring = false;
    this.previewSession = null;
    this.checking = false;
    if (this.pending?.remote) this.pending = null;
    this.stopMeter();
    this.video.close();
  }

  shutdown() {
    this.cancelStart();
    this.video.end();
    if (this.recorder?.state === 'recording') this.recorder.stop();
    stopTracks(this.stream);
    this.pending?.audio?.cancel();
    this.pending = null;
    this.video.clearUpload();
    this.unmount();
  }

  reset() {
    this.shutdown();
    this.video.mode = 'original';
    this.video.quality = 'auto';
    this.starting = this.recording = this.processing = false;
  }

  mount() {
    this.unmount();
    const i = this.h.get(), turn = next(i);
    if (!turn || !i.settings.practice || i.status !== 'active' || !$('#practice-clock')) return;
    this.mounted = true;
    this.interview = i.id;
    this.turn = turn.id;
    const background = $('#background-mode'), quality = $('#camera-quality');
    if (background) {
      background.value = this.video.mode;
      quality.value = this.video.quality;
      const change = () => {
        this.closePreview();
        this.video.mode = background.value;
        this.video.quality = quality.value;
        $('#camera-panel').hidden = $('#skip-camera').checked;
      };
      background.onchange = quality.onchange = $('#skip-camera').onchange = change;
    }
    this.timer = setInterval(() => this.tick(),100);
    void this.synchronize();
  }

  isCurrent(generation) {
    return this.mounted && this.generation === generation && this.h.get()?.id === this.interview &&
      next(this.h.get())?.id === this.turn && this.h.get().status === 'active';
  }

  async synchronize(withoutVideo = false) {
    const generation = this.generation;
    if (!this.isCurrent(generation) || this.syncing) return;
    clearTimeout(this.capacityRetry);
    this.timerError = null;
    this.syncing = true;
    this.updateButtons();
    try {
      const interview = this.h.get();
      if (interview.settings.practice.video && !withoutVideo && !next(interview)?.clock) {
        if (!this.waitingForCamera) $('#practice-clock').textContent = '영상 준비 중';
        await prepareVideoPreview();
        if (!this.isCurrent(generation)) return;
        this.deferredPrepare = document.hidden;
        if (this.deferredPrepare) return;
      }
      const start = performance.now();
      const response = await this.h.api(base(this.interview) + '/prepare',{ turnId:this.turn, withoutVideo:withoutVideo===true });
      if (!this.isCurrent(generation)) return;
      const turn = next(response.interview);
      if (!turn || turn.id !== this.turn || !turn.clock) throw Error('질문이 변경되었습니다. 상태를 확인해 주세요.');
      const local = next(this.h.get());
      if (turn.draftVersion !== local.draftVersion || turn.voice?.id !== local.voice?.id) {
        const field = $('#answer-text');
        if (field && field.value.trim() !== local.draft) {
          this.changedElsewhere = true;
          throw Error('다른 창에서 진행 상황이 변경되었습니다. 이 창의 글을 복사한 후 처리 상태를 확인하세요.');
        }
        this.h.set(response.interview);
        return this.h.render();
      }
      this.h.set(response.interview);
      this.waitingForCamera=false;
      if ($('.question-head')) $('.question-head').hidden=false;
      if (turn.omitVideo && $('#skip-camera')) return this.h.render();
      this.clock = turn.clock;
      this.receivedAt = performance.now();
      this.serverNow = response.serverNow;
      this.latency = Math.min(1000,(this.receivedAt - start)/2);
      if (pendingStatus(turn)) {
        this.pending = { remote:true, interview:this.interview, turn:this.turn, attempt:turn.voice.id, version:turn.draftVersion };
        await this.checkInterrupted(generation);
      } else {
        this.message(turn.voice?.status === 'review' ? '인식문을 확인하세요. 마감 전까지 수정할 수 있습니다.' : '');
      }
    } catch (error) {
      if (!this.isCurrent(generation)) return;
      if (error.status===429 && !this.clock) {
        this.waitingForCamera=true;
        $('#practice-clock').textContent='녹화 대기 중';
        this.message(error.message);
        this.capacityRetry=setTimeout(()=>{ if(this.isCurrent(generation)) void this.synchronize(); },2500);
        return;
      }
      this.timerError = 'prepare';
      this.message(error.message);
      if (error.status === 409) this.changedElsewhere = true;
    } finally {
      if (this.isCurrent(generation)) {
        this.syncing = false;
        this.tick();
      }
    }
  }

  async checkInterrupted(generation) {
    const p = this.pending;
    const info = await this.progress(p);
    if (!this.isCurrent(generation) || this.pending !== p) return;
    if (!['recording','uploaded','failed'].includes(info.status)) return this.refresh();
    p.busy = info.processing;
    if (info.retryable) p.remoteParts = info.accepted;
    this.message(p.busy ? '이전 녹음을 처리하고 있습니다. 잠시 후 상태를 확인하세요.' : p.remoteParts ?
      '전송이 끝난 녹음이 남아 있어요. 다시 녹음하지 않고 인식을 재시도할 수 있습니다.' :
      '이전 녹음이 중단되었습니다. 전송이 끝나지 않은 구간은 복구할 수 없습니다. 다른 창에서 녹음 중인지 확인한 뒤 버려 주세요.');
  }

  progress(p) {
    return this.h.api(base(p.interview) + '/voice-progress',{ turnId:p.turn,attemptId:p.attempt });
  }

  async refresh() {
    const generation = this.generation;
    const latest = await this.h.api(base(this.interview));
    if (!this.isCurrent(generation)) return;
    this.pending = null;
    this.h.set(latest);
    this.h.render();
  }

  // On some devices performance.now() does not advance during sleep.
  // Reuse the session check on resume without reloading an unposted draft.
  correctClock(now,started) {
    if (!this.mounted || !this.clock || !Number.isFinite(now) || started < this.receivedAt) return;
    this.receivedAt = performance.now();
    this.latency = Math.min(1000,(this.receivedAt-started)/2);
    this.serverNow = now;
    this.tick();
  }

  elapsed() { return performance.now() - this.receivedAt; }
  remaining() {
    return this.clock ? this.clock.deadline - this.serverNow - this.elapsed() - this.latency : Infinity;
  }

  tick() {
    if (!this.isCurrent(this.generation)) return;
    if (this.clock) {
      const prep = this.clock.answerAt - this.serverNow - this.elapsed();
      const left = this.remaining();
      const seconds = Math.max(0,Math.ceil((prep > 0 ? prep : left)/1000));
      const display = $('#practice-clock'), phase = $('#phase');
      const text = (prep > 0 ? '준비 ' : '답변 ') + seconds + '초';
      if (display.textContent !== text) {
        display.textContent = text;
        display.classList.toggle('urgent',prep <= 0 && seconds <= 10);
      }
      const message = prep > 0 ? '질문을 읽고 준비하세요.' : left <= 0 ? '답변 시간 종료' :
        left <= 10000 ? '마감이 가까워요.' : '답변 시간입니다.';
      if (phase.textContent !== message) phase.textContent = message;
      if (this.recording) {
        const timer = $('#recording-time');
        const duration = '녹음 ' + Math.floor((performance.now() - this.started)/1000) + '초';
        if (timer.textContent !== duration) timer.textContent = duration;
      }
      if (!this.preflushed && left > 0 && left <= 1200 && !this.pending && !this.syncing && this.h.canAct()) {
        this.preflushed = true;
        this.h.save().catch(error => this.message(error.message));
      }
      if (left <= 0 && this.recording) void this.stop();
      if (left <= 0 && this.waitingDevice) this.cancelStart();
      // Stop the input slightly early when the network is slow. Expire only
      // after the conservative clock has reached the server deadline.
      if (left <= -this.latency && !this.syncing && !this.timerError && !this.pending &&
          !this.locked && this.h.canAct()) void this.expire();
    }
    this.updateButtons();
  }

  canAnswer() {
    return this.clock && this.serverNow + this.elapsed() >= this.clock.answerAt &&
      this.remaining() > 0 && !this.syncing && !this.timerError && this.h.canAct();
  }

  updateButtons() {
    if (!this.mounted || !$('#practice-clock')) return;
    const p = this.pending;
    const display = (name,visible,enabled = true) => {
      const el = action(name);
      if (!el) return;
      if (el.hidden === Boolean(visible)) el.hidden = !visible;
      if (el.disabled === Boolean(enabled)) el.disabled = !enabled;
    };
    const can = Boolean(this.canAnswer());
    const idle = !this.locked && !p;
    const ready = p && !this.recording && !this.processing && !this.starting && !this.syncing;
    const available = can && idle;
    const field = $('#answer-text');
    if (field.disabled === available) field.disabled = !available;
    for (const name of ['answer','skip','save']) display(name,true,available);
    display('speak',true,idle && !!this.clock && this.remaining() > 0);
    display('timer-audio',this.waitingForCamera,!this.syncing);
    display('timer-retry',this.timerError,!this.syncing && !this.expiring);
    display('timer-refresh',p?.remote || this.changedElsewhere);
    display('voice-start',idle && !this.starting,available && !this.checking);
    display('voice-cancel-start',!!this.waitingDevice);
    display('voice-stop',this.recording);
    display('voice-redo',can && this.recording);
    display('voice-replace',can && ready && !p.remote && !p.discarding);
    display('voice-retry',ready && (!p.remote || p.remoteParts) && !p.discarding);
    display('voice-only',ready && p.video && !p.videoSaved && !p.discarding && p.canOmit);
    display('voice-discard',ready && !p.busy);
    const retry = action('voice-retry');
    const label = p?.interruption && !p.retrying ? '녹음한 구간 제출' : '다시 시도';
    if (retry.textContent !== label) retry.textContent = label;
    const camera = $('#camera-panel');
    if (camera) {
      $('#skip-camera').closest('label').hidden = this.waitingForCamera;
      const editable = idle && !this.checking && this.remaining() > 0;
      for (const selector of ['#background-mode','#camera-quality','#skip-camera']) {
        const input = $(selector);
        if (input.disabled === editable) input.disabled = !editable;
      }
      display('camera-preview',idle && !this.checking && !this.video.active,editable);
      display('camera-close',idle && (this.checking || this.video.active));
    }
    if ($('#recording-time')) $('#recording-time').hidden = !this.recording;
    $('.timed').classList.toggle('capturing',Boolean(this.recording || this.processing));
    $('.timed').classList.toggle('recovering',Boolean(ready));
  }

  async retryTimer() {
    if (this.timerError === 'expire') await this.expire();
    else await this.synchronize();
  }

  async expire() {
    if (this.expiring || this.pending || !this.clock) return;
    const generation = this.generation, before = $('#answer-text').value.trim();
    this.expiring = true;
    this.timerError = null;
    this.closePreview();
    this.message('마감 전에 저장된 답변을 확인하고 있습니다.');
    this.updateButtons();
    try {
      await this.h.waitForSaves();
      const result = await this.h.api(base(this.interview) + '/expire',{ turnId:this.turn });
      if (!this.isCurrent(generation)) return;
      const saved = result.turns.find(t => t.id === this.turn);
      if (saved.answer?.text !== before) {
        this.h.retain(this.interview,this.turn,before);
        this.h.toast('마감 전에 서버에 저장된 내용만 제출했습니다.');
      }
      this.h.set(result);
      this.expiring = false;
      await this.h.advance();
    } catch (error) {
      if (!this.isCurrent(generation)) { this.h.toast(error.message); return; }
      this.timerError = 'expire';
      this.message(error.message + ' 저장된 글은 유지됩니다.');
    } finally {
      if (this.generation === generation) {
        this.expiring = false;
        this.updateButtons();
      }
    }
  }

  meter(stream) {
    this.stopMeter();
    const input = $('#voice-level'), warning = $('#mic-warning');
    const label = $('#input-level');
    let lastSound = performance.now();
    this.endMeter = levelMeter(stream,value => {
      if (value > .025) lastSound = performance.now();
      input.value = value;
      const hint = performance.now() - lastSound > 2000 ? '소리가 작습니다. 마이크를 확인해 보세요.' : '';
      if (warning.textContent !== hint) warning.textContent = hint;
    });
    label.hidden = !this.endMeter;
  }

  stopMeter() {
    this.endMeter?.();
    this.endMeter = null;
    if ($('#input-level')) $('#input-level').hidden = true;
  }

  closePreview(text = '') {
    this.checking = false;
    this.previewSession = null;
    this.video.close();
    this.stopMeter();
    if ($('#camera-status')) $('#camera-status').textContent = text;
    this.updateButtons();
  }

  async preview() {
    if (this.locked || this.checking) return;
    this.checking = true;
    const session = this.previewSession = {};
    this.message();
    $('#camera-status').textContent = '장치와 배경을 준비하고 있습니다.';
    this.updateButtons();
    try {
      await this.video.preview();
      if (this.previewSession === session) this.meter(this.video.input);
    } catch (error) {
      if (this.previewSession === session) this.closePreview(error.message);
    } finally {
      if (this.previewSession === session) {
        this.checking = false;
        this.updateButtons();
      }
    }
  }

  interrupted(reason) {
    if (this.recording) {
      void this.stop({ reason });
    } else if (this.starting) {
      this.cancelStart();
      this.message(reason);
    } else if (!this.processing) this.closePreview(reason);
  }

  cancelStart() {
    this.invalidStart = true;
    this.waitingDevice?.();
    this.waitingDevice = null;
  }

  async acquireDevice(useVideo) {
    // getUserMedia may stay pending indefinitely if its prompt is ignored.
    // A late grant must close immediately and must not begin a new attempt.
    let abandoned = false;
    const cancelled = new Promise((_,reject) => {
      this.waitingDevice = () => {
        abandoned = true;
        if (useVideo) this.video.close();
        reject(Error('장치 준비를 취소했습니다. 권한을 확인하거나 글로 답변하세요.'));
      };
    });
    const granted = (useVideo ? this.video.preview('voice-start') : requestDevice({ audio:true },'voice-start'))
      .then(stream => {
        if (abandoned) { stopTracks(stream); throw Error('취소한 장치 요청입니다.'); }
        return useVideo ? new MediaStream(stream.getAudioTracks()) : stream;
      });
    this.updateButtons();
    try { return await Promise.race([granted,cancelled]); }
    finally { this.waitingDevice = null; }
  }

  async beginAttempt(i,turn) {
    const request = { turnId:turn.id, version:turn.draftVersion, requestId:crypto.randomUUID() };
    try {
      return await this.h.api(base(i.id) + '/voice-begin',request);
    } catch (error) {
      const latest = await this.h.api(base(i.id)).catch(() => null);
      const attempt = next(latest)?.voice;
      if (attempt?.requestId === request.requestId && attempt.status === 'recording') return latest;
      if (!latest || next(latest)?.id !== turn.id || pendingStatus(next(latest))) {
        this.timerError = 'prepare';
      }
      throw error;
    }
  }

  async start() {
    if (this.locked || this.checking || this.pending || !this.canAnswer()) return;
    const i = this.h.get(), generation = this.generation;
    const hasVideo = Boolean(next(i).video?.available);
    if (hasVideo || $('#answer-text').value.trim()) {
      const warning = hasVideo ? '새 녹음을 전송하면 이 질문의 이전 영상이 삭제됩니다. ' : '';
      if (!confirm(warning + '인식이 끝나면 현재 초안을 새 인식문으로 바꿉니다. 녹음을 시작할까요?')) return;
    }
    const useVideo = i.settings.practice.video && !next(i).omitVideo && !$('#skip-camera').checked;
    this.invalidStart = false;
    this.starting = true;
    this.updateButtons();
    this.message('장치를 준비하고 있습니다.');
    globalThis.speechSynthesis?.cancel();
    const check = () => {
      if (!this.isCurrent(generation) || this.invalidStart || document.hidden || !this.canAnswer()) {
        throw Error('녹음을 시작하지 못했습니다. 남은 시간과 장치를 확인하세요.');
      }
    };
    let stream;
    try {
      await this.h.save();
      check();
      stream = await this.acquireDevice(useVideo);
      check();
      const mimeType = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(x => MediaRecorder.isTypeSupported(x));
      if (!mimeType) throw Error('이 브라우저가 지원하는 녹음 형식이 없습니다. 글로 답변하세요.');
      const recorder = new MediaRecorder(stream,{ mimeType,audioBitsPerSecond:64000 });
      const updated = await this.beginAttempt(i,next(this.h.get()));
      if (!this.isCurrent(generation)) throw Error('질문이 변경되었습니다.');
      this.h.set(updated);
      const attempt = next(updated).voice.id;
      const p = this.pending = { interview:i.id,turn:this.turn,attempt,video:useVideo,hasVideo,version:next(updated).draftVersion };
      check();
      if (useVideo) await this.video.start(updated,this.turn,attempt);
      check();
      if (stream.getAudioTracks()[0]?.readyState !== 'live') throw Error('마이크 연결을 확인하세요.');
      this.stream = stream;
      this.recorder = recorder;
      p.audio = new ChunkQueue({
        maxPart:2*1024*1024, retain:true,
        send:(seq,data) => this.h.upload(base(i.id) + '/voice-chunk?turn=' + p.turn +
          '&attempt=' + attempt + '&seq=' + seq,data,mimeType),
        onFailure:() => {
          if (this.pending === p) this.message('녹음 전송이 지연됩니다. 이 화면에서 다시 전송할 수 있습니다.');
        }
      });
      recorder.ondataavailable = event => { if (this.pending === p) p.audio.add(event.data); };
      p.stopped = new Promise(resolve => {
        recorder.onstop = () => {
          resolve();
          if (this.pending === p && this.recording) this.interrupted('녹음이 예기치 않게 중단되었습니다.');
        };
      });
      recorder.onerror = () => this.interrupted('녹음 장치에 오류가 발생했습니다.');
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended',() => {
          if (this.pending === p) this.interrupted('마이크 연결이 끊겼습니다.');
        },{ once:true });
      }
      recorder.start(500);
      this.started = performance.now();
      this.recording = true;
      this.meter(stream);
      this.message();
      $('#text-answer').open = false;
    } catch (error) {
      this.video.end();
      stopTracks(stream);
      this.closePreview();
      const message = deviceError(error,useVideo);
      if (this.pending) {
        try { await this.discardAttempt(); }
        catch { this.message('장치 준비 중 연결을 잃었습니다. 녹음 버리기로 다시 정리해 주세요.'); return; }
      }
      this.message(message);
    } finally {
      this.starting = false;
      this.tick();
    }
  }

  async stop({ reason = '',redo = false } = {}) {
    if (!this.recording || this.processing) return;
    const p = this.pending;
    this.recording = false;
    this.processing = true;
    p.interruption = reason;
    this.updateButtons();
    this.message(redo ? '기존 녹음을 정리하고 있습니다.' : '녹음을 마무리하고 있습니다.');
    this.stopMeter();
    this.video.end();
    if (this.recorder?.state !== 'inactive') this.recorder.stop();
    try {
      await stopWait(p.stopped);
      if (p.video) await this.video.settled();
    } catch (error) {
      p.interruption ||= error.message;
      p.canOmit = Boolean(p.video);
    } finally {
      stopTracks(this.stream);
      this.stream = this.recorder = null;
      this.closePreview();
    }
    if (this.pending !== p) return;
    this.processing = false;
    if (redo) return this.discard(true);
    if (p.interruption) {
      p.canOmit = Boolean(p.video);
      this.message(p.interruption + ' 녹음한 구간만 제출하거나 버릴 수 있어요.');
      this.updateButtons();
      return;
    }
    return this.finish();
  }

  async finish(retry = false, omit = false) {
    const p = this.pending;
    if (!p || this.recording || this.processing || p.discarding) return;
    if (omit && !confirm('이번 녹화 영상은 버리고, 녹음한 음성으로만 답변을 제출할까요?')) return;
    this.processing = true;
    p.retrying = retry;
    this.updateButtons();
    const url = base(p.interview), ids = { turnId:p.turn, attemptId:p.attempt };
    try {
      this.message('녹음 전송을 확인하고 있습니다.');
      if (retry) {
        if (p.audio?.active) await p.audio.active;
        const info = await this.progress(p);
        if (['complete','review'].includes(info.status)) {
          const latest = await this.h.api(url);
          return await this.accept(p,latest);
        }
        if (p.remote && !info.retryable) {
          p.remoteParts = null;
          throw Error('서버에 완전한 녹음이 남아 있지 않습니다. 저장된 글로 진행해 주세요.');
        }
        if (!info.processing) p.audio?.resume(info.accepted);
      }
      if (omit || p.omitting) {
        p.omitting = true;
        await this.video.clearUpload();
        await this.h.api(url + '/video-cancel',ids);
        p.video = p.canOmit = p.omitting = false;
      }
      const parts = p.remote ? p.remoteParts : await p.audio.flush(retry);
      if (p.video && !p.videoSaved) {
        this.message('영상을 비공개 저장소에 보관하고 있습니다.');
        try {
          await this.video.finish(retry);
          p.videoSaved = true;
        } catch (error) {
          p.canOmit = true;
          throw error;
        }
      }
      if (p.hasVideo && !p.video) {
        this.message('이전 녹화 영상을 정리하고 있습니다.');
        await this.h.api(url + '/video-delete',{ turnId:p.turn,replaceForAttempt:p.attempt });
        p.hasVideo = false;
      }
      this.message('음성을 인식하고 답변을 저장하고 있습니다.');
      const saved = await this.h.api(url + '/voice-finish',{ ...ids,parts });
      await this.accept(p,saved);
    } catch (error) {
      if (this.pending !== p) { this.h.toast(error.message); return; }
      const action = p.omitting ? ' 영상 제외 처리를 다시 시도하세요.' :
        p.remote ? '' : ' 녹음은 이 화면에 남아 있습니다.';
      this.message(error.message + action);
    } finally {
      this.processing = false;
      this.tick();
    }
  }

  async accept(p, result) {
    if (this.pending !== p) return;
    this.pending = null;
    this.processing = false;
    this.h.set(result);
    await this.h.advance();
  }

  async discardAttempt() {
    const p = this.pending;
    p.discarding = true;
    await Promise.all([p.audio?.cancel(), this.video.clearUpload()]);
    const latest = await this.h.api(base(p.interview) + '/voice-discard',{
      turnId:p.turn, attemptId:p.attempt, version:p.version
    });
    if (this.pending !== p) return;
    this.pending = null;
    this.h.set(latest);
  }

  async discard(redo = false) {
    if (this.processing || !this.pending) return;
    if (!redo && !confirm('이 녹음과 연결된 영상을 버릴까요? 저장된 글은 유지됩니다.')) return;
    this.processing = true;
    this.updateButtons();
    this.message('녹음을 정리하고 있습니다.');
    try {
      await this.discardAttempt();
      if (!redo && $('#text-answer')) $('#text-answer').open = true;
      this.message(this.remaining() > 0 ? '녹음을 버렸습니다. 다시 녹음하거나 글로 답변하세요.' : '');
    } catch (error) {
      this.message(error.message + ' 녹음 버리기를 다시 시도하세요.');
      return;
    } finally {
      this.processing = false;
      this.tick();
    }
    if (redo && this.canAnswer()) return this.start();
  }

  async action(name) {
    if (!this.mounted) return;
    if (name === 'timer-audio' && this.waitingForCamera) return this.synchronize(true);
    if (name === 'timer-retry') return this.retryTimer();
    if (name === 'timer-refresh') {
      if ($('#answer-text')?.value.trim() !== next(this.h.get())?.draft &&
          !confirm('이 창의 글을 버리고 서버에 저장된 진행 상황을 불러올까요?')) return;
      return this.refresh();
    }
    if (name === 'camera-preview') { void this.preview(); return; }
    if (name === 'camera-close') return this.closePreview();
    if (name === 'voice-cancel-start') return this.cancelStart();
    if (name === 'voice-start') {
      void this.start().catch(error => this.message(error.message));
      return;
    }
    if (name === 'voice-stop') return this.stop();
    if (name === 'voice-retry') return this.finish(true);
    if (name === 'voice-only') return this.finish(true,true);
    if (name === 'voice-discard') return this.discard();
    if (name === 'voice-replace' || name === 'voice-redo') {
      if (name === 'voice-replace' && !confirm('이 녹음과 연결된 영상을 버리고 남은 시간에 다시 녹음할까요?')) return;
      void (this.recording ? this.stop({ redo:true }) : this.discard(true))
        .catch(error => this.message(error.message));
    }
  }
}
