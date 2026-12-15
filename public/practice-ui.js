import {VideoCapture} from './video-capture.js';
export class PracticeUI {
  constructor(host){this.h=host;this.timer=null;this.offset=0;this.pending=null;this.recording=false;this.processing=false;this.generation=0;this.video=new VideoCapture({...host,onFailure:()=>{if(this.pending)this.pending.captureError=true;this.stop();}});}
  get locked(){return this.starting||this.recording||this.processing||Boolean(this.pending);}
  controls(){return `${this.h.get()?.settings.practice?.video?VideoCapture.controls():''}<div id="practice-status" role="status" aria-live="polite"></div><div id="practice-clock" class="badge"></div><div class="actions space"><button data-action="voice-start">녹음 시작</button><button data-action="voice-stop" hidden>녹음 종료</button><button data-action="voice-redo" hidden>다시 녹음</button><button data-action="voice-retry" hidden>다시 시도</button><button data-action="voice-discard" hidden>녹음 버리고 텍스트로 답변</button></div><p class="small">녹음 종료 후 자동으로 인식하고 제출합니다. 인식문 확인을 선택한 경우 제출 전 수정할 수 있습니다.</p>`;}
  layout(){
    const field=document.querySelector('#answer-text'),label=document.querySelector('label[for="answer-text"]'),save=document.querySelector('#save-state');if(!field||!label)return;
    const panel=document.createElement('div');panel.className='voice-panel';label.before(panel);
    for(const selector of ['#camera-panel','#practice-status','#practice-clock']){const e=document.querySelector(selector);if(e)panel.append(e);}
    const buttons=document.querySelector('[data-action="voice-start"]').parentElement,hint=buttons.nextElementSibling;panel.append(buttons);if(hint?.tagName==='P')panel.append(hint);
    const detail=document.createElement('details');detail.id='text-answer';detail.className='space';const summary=document.createElement('summary');summary.textContent='텍스트로 답변 / 인식문 확인';detail.append(summary,label,field,save);
    const actions=document.createElement('div');actions.className='actions space';for(const name of ['save','answer']){const b=document.querySelector(`[data-action="${name}"]`);if(b)actions.append(b);}detail.append(actions);panel.after(detail);
    const turn=this.h.get().turns.find(t=>!t.answer);detail.open=turn?.voice?.status==='review';const explanation=detail.parentElement.querySelector('p.small.space');if(explanation)explanation.textContent='확정된 답변은 변경할 수 없습니다.';
  }
  message(text){const e=document.querySelector('#practice-status');if(e)e.textContent=text;}
  async meter(stream){const Context=globalThis.AudioContext||globalThis.webkitAudioContext;if(!Context)return;try{this.audioContext=new Context();await this.audioContext.resume();const source=this.audioContext.createMediaStreamSource(stream),analyser=this.audioContext.createAnalyser();analyser.fftSize=1024;source.connect(analyser);const data=new Float32Array(analyser.fftSize);let shown=-1;this.meterTimer=setInterval(()=>{if(!this.recording)return;const second=Math.floor((performance.now()-this.started)/1000);if(second===shown)return;shown=second;analyser.getFloatTimeDomainData(data);const rms=Math.sqrt(data.reduce((s,x)=>s+x*x,0)/data.length);this.message(`녹음 ${Math.floor((performance.now()-this.started)/1000)}초 · 마이크 입력 ${Math.round(Math.min(1,rms*8)*100)}%${rms<.003?' · 입력이 작습니다. 마이크를 확인하세요.':''}`);},200);}catch{this.message('녹음 중입니다. 입력 크기는 표시할 수 없습니다.');}}
  endMeter(){clearInterval(this.meterTimer);this.audioContext?.close().catch(()=>{});this.audioContext=null;}
  buttons(){for(const [name,show] of Object.entries({'voice-start':!this.locked,'voice-stop':this.recording,'voice-redo':this.recording||Boolean(this.pending)&&!this.processing,'voice-retry':Boolean(this.pending)&&!this.recording&&!this.processing,'voice-discard':Boolean(this.pending)&&!this.recording&&!this.processing})){const e=document.querySelector(`[data-action="${name}"]`);if(e)e.hidden=!show;}}
  async mount(){clearInterval(this.timer);const i=this.h.get(),t=i?.turns.find(x=>!x.answer);if(!i?.settings.practice||!t||i.status!=='active')return;
    if(!t.clock||this.syncedTurn!==t.id){try{const r=await this.h.api(`/api/interviews/${i.id}/prepare`,{turnId:t.id});this.offset=r.serverNow-Date.now();this.syncedTurn=t.id;this.h.set(r.interview);this.h.render();}catch(e){this.message(e.message);}return;}
    const background=document.querySelector('#background-mode');if(background)background.value=this.video.mode;this.buttons();if(!this.pending&&['recording','uploaded','failed'].includes(t.voice?.status)){this.message('이전 미제출 녹음이 중단되었습니다. 이 화면에 없는 녹음은 복구할 수 없습니다. 녹음을 버리고 저장된 글로 진행하거나, 시간이 남으면 다시 녹음하세요.');document.querySelector('[data-action=voice-discard]').hidden=false;}let frozen=false,expiring=false;
    this.timer=setInterval(async()=>{if(this.h.get()?.id!==i.id){clearInterval(this.timer);return;}const now=Date.now()+this.offset,pre=now<t.clock.answerAt,left=Math.max(0,Math.ceil(((pre?t.clock.answerAt:t.clock.deadline)-now)/1000));const e=document.querySelector('#practice-clock');if(e)e.textContent=`${pre?'준비':'답변'} ${left}초`;
      const field=document.querySelector('#answer-text');if(field)field.disabled=pre||now>=t.clock.deadline||this.recording||this.processing;
      for(const name of ['voice-start','voice-redo','answer','skip','save']){const b=document.querySelector(`[data-action="${name}"]`);if(b)b.disabled=pre||now>=t.clock.deadline||this.recording&&name!=='voice-redo'||this.processing;}
      if(now>=t.clock.deadline&&!frozen){frozen=true;if(this.recording){this.stop();}else if(!this.locked){try{await this.h.save();}catch(e){this.message(e.message);}}}
      if(now>=t.clock.deadline&&!expiring&&!this.locked){expiring=true;try{const latest=await this.h.api(`/api/interviews/${i.id}/expire`,{turnId:t.id});this.h.set(latest);await this.h.advance();}catch(e){this.message(e.message);}}
    },100);
  }
  async start(){if(this.locked)throw Error('현재 녹음 처리를 먼저 완료하세요.');this.starting=true;this.buttons();try{return await this.startCapture();}finally{this.starting=false;this.buttons();}}
  async startCapture(){if(this.processing)throw Error('음성 처리 중입니다.');const i=this.h.get(),t=i.turns.find(x=>!x.answer);if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw Error('이 브라우저는 녹음을 지원하지 않습니다. 텍스트로 답변하세요.');
    await this.h.save();globalThis.speechSynthesis?.cancel();let stream;
    try{stream=i.settings.practice.video?((await this.video.preview()),new MediaStream(this.video.input.getAudioTracks())):await navigator.mediaDevices.getUserMedia({audio:true});}catch(e){throw Error(e.name==='NotAllowedError'?'마이크 권한을 허용하거나 텍스트로 답변하세요.':'마이크를 사용할 수 없습니다. 장치 연결을 확인하세요.');}
    try{
      const updated=await this.h.api(`/api/interviews/${i.id}/voice-begin`,{turnId:t.id});this.h.set(updated);const turn=updated.turns.find(x=>x.id===t.id),mime=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(x=>MediaRecorder.isTypeSupported(x));
      if(i.settings.practice.video)await this.video.start(updated,t.id,turn.voice.id);
      const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:{}),generation=++this.generation;
      this.stream=stream;this.recorder=recorder;this.pending={interview:i.id,turn:t.id,attempt:turn.voice.id,chunks:[],sent:0,mime:recorder.mimeType,queue:Promise.resolve(),generation};const p=this.pending;
      recorder.ondataavailable=e=>{if(e.data.size&&this.pending===p){p.chunks.push(e.data);p.queue=p.queue.then(()=>this.upload(p)).catch(err=>{p.error=err;});}};
      recorder.onstop = async () => {
        this.endMeter();
        this.video.end();
        stream.getTracks().forEach(track => track.stop());
        this.recording = false;
        sessionStorage.removeItem('practice-recording');
        if (this.pending !== p) return;
        // The asynchronous video flush is part of the same submission. Never
        // show retry/redo while it can still race with the original request.
        this.processing = true;
        this.buttons();
        this.message(p.discard ? '녹음을 정리하고 있습니다.' : '녹음과 영상을 저장하고 있습니다.');
        try {
          if (i.settings.practice.video) await this.video.stop(p.discard);
          await this.video.close();
          this.processing = false;
          if (p.discard) {
            await this.discard();
            if (p.redo) await this.start();
          } else if (p.captureError) {
            this.message('장치 또는 배경 처리가 중단되었습니다. 수집된 구간을 제출하려면 다시 시도를 누르세요.');
          } else {
            await this.finish();
          }
        } catch (e) {
          this.message(e.message + (this.pending === p ? ' 이 화면에서 다시 시도하세요.' : ''));
          await this.video.close();
        } finally {
          if (this.pending === p) this.processing = false;
          this.buttons();
        }
      };
      recorder.onerror=()=>{p.discard=true;this.message('녹음 장치 오류입니다. 다시 녹음하거나 텍스트로 답변하세요.');if(recorder.state!=='inactive')recorder.stop();};
      for(const track of stream.getAudioTracks())track.onended=()=>{if(recorder.state==='recording'){p.captureError=true;this.message('마이크 연결이 끊겼습니다. 수집된 녹음을 확인합니다.');this.stop();}};
      recorder.start(250);this.recording=true;this.started=performance.now();this.meter(stream);sessionStorage.setItem('practice-recording',i.id);this.buttons();this.message('녹음 중 · 종료하면 자동 제출됩니다.');
    }catch(e){stream.getTracks().forEach(t=>t.stop());await this.video.close();throw e;}
  }
  async upload(p){while(p.sent<p.chunks.length){const seq=p.sent;await this.h.upload(`/api/interviews/${p.interview}/voice-chunk?turn=${p.turn}&attempt=${p.attempt}&seq=${seq}`,p.chunks[seq],p.mime);p.sent++;}}
  stop(){this.endMeter();this.video.end();if(this.recorder?.state==='recording')this.recorder.stop();}
  async finish(){const p=this.pending;if(!p||this.recording||this.processing)return;this.processing=true;this.buttons();this.message('녹음 전송·음성 인식 중입니다.');try{
      if(this.video.upload)await this.video.finish();await p.queue;await this.upload(p);this.message('음성 인식·답변 저장 중입니다.');const i=await this.h.api(`/api/interviews/${p.interview}/voice-finish`,{turnId:p.turn,attemptId:p.attempt,parts:p.chunks.length});this.pending=null;this.h.set(i);await this.h.advance();
    }catch(e){this.message(`${e.message} 녹음은 이 화면에 유지됩니다.`);throw e;}finally{this.processing=false;this.buttons();}}
  async discard(){let p=this.pending;if(this.processing)throw Error('처리가 끝난 뒤 다시 시도하세요.');if(!p){const i=this.h.get(),t=i.turns.find(t=>!t.answer);if(!t?.voice)throw Error('폐기할 녹음이 없습니다.');p={interview:i.id,turn:t.id,attempt:t.voice.id,queue:Promise.resolve()};}await p.queue;const i=await this.h.api(`/api/interviews/${p.interview}/voice-discard`,{turnId:p.turn,attemptId:p.attempt});this.pending=null;this.h.set(i);this.h.render();}
  async action(name){if(name==='camera-preview'){if(this.locked)throw Error('녹음 처리를 먼저 완료하세요.');return this.video.preview();}if(name==='voice-start')return this.start();if(name==='voice-stop')return this.stop();if(name==='voice-retry')return this.finish();if(name==='voice-discard')return this.discard();if(name==='voice-redo'){if(this.recording){this.pending.discard=true;this.pending.redo=true;return this.stop();}await this.discard();return this.start();}}
}
