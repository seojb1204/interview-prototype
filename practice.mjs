import {randomUUID} from 'node:crypto';
import {requireThat, str} from './domain.mjs';

export function configurePractice(i,b){
  if(!b.practice)return;
  const {prepareSeconds=20,answerSeconds=90,reviewTranscript=false,video=false}=b.practice;
  requireThat(Number.isInteger(prepareSeconds)&&prepareSeconds>=0&&prepareSeconds<=120&&Number.isInteger(answerSeconds)&&answerSeconds>=10&&answerSeconds<=600,400,'준비 시간 0~120초, 답변 시간 10~600초를 선택하세요.');
  requireThat(typeof reviewTranscript==='boolean'&&typeof video==='boolean',400,'연습 설정을 확인하세요.');
  i.settings.practice={version:1,prepareSeconds,answerSeconds,reviewTranscript,video};
}
export function currentTurn(i,id){const t=i.turns.find(t=>t.id===id);requireThat(i.status==='active'&&t&&!t.answer&&i.turns.find(t=>!t.answer)?.id===id,409,'현재 질문만 처리할 수 있습니다.');return t;}
export function prepareTurn(store,actor,id,turnId,time=Date.now(),videos=null,withoutVideo=false){
  const i=store.own(actor,id),t=currentTurn(i,turnId),s=i.settings.practice;
  if(s&&!t.clock){
    if (s.video && withoutVideo) t.omitVideo=true;
    videos?.reserve(i,t,time);
    t.clock={preparedAt:time,answerAt:time+s.prepareSeconds*1000,deadline:time+(s.prepareSeconds+s.answerSeconds)*1000};
    store.save(i);
  }
  return i;
}
export function writable(t,time=Date.now()){
  if(!t.clock)return;
  requireThat(time>=t.clock.answerAt,409,'준비 시간입니다.');
  requireThat(time<t.clock.deadline,409,'답변 시간이 끝났습니다. 저장된 답변으로 진행하세요.');
}
export function pendingVoice(t) {
  return Boolean(t.voice?.processing || ['recording', 'uploaded', 'failed'].includes(t.voice?.status));
}
export function beginVoice(store,actor,id,b,time=Date.now()){
  const i=store.own(actor,id),t=currentTurn(i,b.turnId);
  requireThat(i.settings.practice && t.clock,409,'질문 준비를 먼저 시작하세요.');
  const requestId = b.requestId === undefined ? null : str(b.requestId, 100);
  if (requestId && t.voice?.requestId === requestId) {
    requireThat(t.voice.status === 'recording' && !t.voice.processing, 409, '이미 처리한 녹음입니다.');
    return i;
  }
  writable(t,time);
  requireThat(!pendingVoice(t),409,'이전 녹음을 먼저 제출하거나 버려 주세요.');
  requireThat(b.version === undefined || b.version === t.draftVersion,409,'다른 창에서 답변이 변경되었습니다. 저장된 답변을 확인하세요.');
  t.voice={id:randomUUID(),requestId,startedAt:time,status:'recording',baseVersion:t.draftVersion};return store.save(i);
}
export function expireTurn(store,actor,id,turnId,time=Date.now()){
  const i=store.own(actor,id),t=i.turns.find(t=>t.id===turnId);requireThat(t,404,'질문이 없습니다.');if(t.answer)return i;
  currentTurn(i,turnId);requireThat(t.clock&&time>=t.clock.deadline,409,'아직 답변 시간이 남았습니다.');
  requireThat(!pendingVoice(t),409,'마감 전 녹음 처리를 먼저 완료하세요.');
  return store.answer(actor,id,{turnId,text:t.draft,version:t.draftVersion,skipped:!t.draft},true);
}
export function canDiscardVoice(store,actor,id,b){
  const i=store.own(actor,id),t=currentTurn(i,b.turnId);requireThat(!t.voice?.processing,409,'음성 처리 중입니다.');
  requireThat(t.voice && t.voice.id===b.attemptId,409,'녹음 시도가 변경되었습니다.');
  if (t.voice.status === 'discarded') return {i,t};
  // A stale request from before recognition must not discard a newer draft.
  // Older clients may explicitly discard a reviewed attempt without a version.
  requireThat(b.version === undefined || b.version === t.draftVersion,409,'저장된 답변이 변경되었습니다. 상태를 확인하세요.');
  return {i,t};
}
export function discardVoice(store,actor,id,b){
  const { i,t } = canDiscardVoice(store,actor,id,b);
  if (t.voice.status === 'discarded') return i;
  t.voice.status='discarded';
  return store.save(i);
}

// These checks do not change legacy records or enable new professor access.
export function readVideoMetadata(i,key){return i.turns.flatMap(t=>t.video?[{...t.video,turnId:t.id}]:[]).find(v=>v.key===key);}
