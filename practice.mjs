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
export function prepareTurn(store,actor,id,turnId,time=Date.now()){
  const i=store.own(actor,id),t=currentTurn(i,turnId),s=i.settings.practice;
  if(s&&!t.clock){t.clock={preparedAt:time,answerAt:time+s.prepareSeconds*1000,deadline:time+(s.prepareSeconds+s.answerSeconds)*1000};store.save(i);}return i;
}
export function writable(t,time=Date.now()){
  if(!t.clock)return;
  requireThat(time>=t.clock.answerAt,409,'준비 시간입니다.');
  requireThat(time<t.clock.deadline,409,'답변 시간이 끝났습니다. 저장된 답변으로 진행하세요.');
}
export function beginVoice(store,actor,id,b,time=Date.now()){
  const i=store.own(actor,id),t=currentTurn(i,b.turnId);writable(t,time);
  requireThat(!t.voice?.processing,409,'음성 처리 중입니다.');
  t.voice={id:randomUUID(),startedAt:time,status:'recording',baseVersion:t.draftVersion};return store.save(i);
}
export function expireTurn(store,actor,id,turnId,time=Date.now()){
  const i=store.own(actor,id),t=i.turns.find(t=>t.id===turnId);requireThat(t,404,'질문이 없습니다.');if(t.answer)return i;
  currentTurn(i,turnId);requireThat(t.clock&&time>=t.clock.deadline,409,'아직 답변 시간이 남았습니다.');
  requireThat(!t.voice?.processing&&!['recording','uploaded','failed'].includes(t.voice?.status),409,'마감 전 녹음 처리를 먼저 완료하세요.');
  return store.answer(actor,id,{turnId,text:t.draft,version:t.draftVersion,skipped:!t.draft},true);
}
export function discardVoice(store,actor,id,b){
  const i=store.own(actor,id),t=currentTurn(i,b.turnId);requireThat(!t.voice?.processing,409,'음성 처리 중입니다.');
  requireThat(t.voice?.id===b.attemptId,409,'녹음 시도가 변경되었습니다.');t.voice.status='discarded';return store.save(i);
}

// These checks do not change legacy records or enable new professor access.
export function readVideoMetadata(i,key){return i.turns.flatMap(t=>t.video?[{...t.video,turnId:t.id}]:[]).find(v=>v.key===key);}
