import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../domain.mjs';
import {prepareTurn,beginVoice,expireTurn,discardVoice} from '../practice.mjs';
import {VoiceSessions} from '../voice.mjs';

test('두 건이 인식 중이면 세 번째 완전한 녹음만 기다린 뒤 한 번 인식한다', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const gate = Promise.withResolvers();
  let calls = 0;
  const voice = new VoiceSessions(store, {async transcribe() {
    calls++;
    await gate.promise;
    return '연습 답변입니다.';
  }});
  const attempts = [0,1,2].map(n => {
    const user = store.addUser('s'+n,n+'@example.test','연습생');
    const row = store.start(user,{mode:'basic',saveAudio:false,requestId:'trial',
      practice:{prepareSeconds:0,answerSeconds:30}});
    const turnId = row.turns[0].id;
    prepareTurn(store,user,row.id,turnId);
    const attemptId = beginVoice(store,user,row.id,{turnId}).turns[0].voice.id;
    voice.receive(user,row.id,turnId,attemptId,0,'audio/webm',Buffer.from('fixture'));
    return [user,row.id,{turnId,attemptId,parts:1}];
  });
  const [user,id,input] = attempts[2];
  const busy = attempts.slice(0,2).map(args => voice.finish(...args));
  try {
    await assert.rejects(voice.finish(user,id,{...input,parts:2}),e => e.status === 409);
    assert.equal(voice.progress(user,id,input).retryable,false);
    busy.push(voice.finish(user,id,input));
    busy.push(voice.finish(user,id,input));
    const state = voice.progress(user,id,input);
    assert.equal(state.retryable,false);
    assert.equal(state.processing,true);
    assert.equal(state.accepted,1);
    assert.equal(calls,2);
    assert.throws(() => voice.receive(user,id,input.turnId,input.attemptId,1,
      'audio/webm',Buffer.from('late')),e => e.status === 409);
  } finally {
    gate.resolve();
    await Promise.all(busy);
  }
  const saved = await voice.finish(user,id,input);
  assert.equal(saved.turns[0].answer.text,'연습 답변입니다.');
  await voice.finish(user,id,input);
  assert.equal(calls,3);
  assert.equal(voice.buffers.size,0);
  assert.equal(voice.jobs.size,0);
});

function setup(review=false){const store=new Store(':memory:'),a=store.addUser('a','a@x','A'),b=store.addUser('b','b@x','B');const i=store.start(a,{requestId:crypto.randomUUID(),mode:'basic',saveAudio:true,practice:{prepareSeconds:0,answerSeconds:10,reviewTranscript:review}});prepareTurn(store,a,i.id,i.turns[0].id);return {store,a,b,i,t:i.turns[0].id};}
test('타이머: 새로고침·재녹음은 마감을 연장하지 않음, 준비 중/마감 후 수정 거부',()=>{const {store,a,i,t}=setup();try{const start=Date.now();const x=store.get(i.id);x.turns[0].clock={preparedAt:start,answerAt:start+2000,deadline:start+10000};store.save(x);assert.throws(()=>store.draft(a,i.id,{turnId:t,text:'x',version:0}),/준비/);assert.equal(prepareTurn(store,a,i.id,t,start+5000).turns[0].clock.deadline,start+10000);x.turns[0].clock.answerAt=start-1000;x.turns[0].clock.deadline=start-1;x.turns[0].draft='마감 전 저장';store.save(x);assert.throws(()=>store.draft(a,i.id,{turnId:t,text:'늦은 답변',version:0}),/끝났/);assert.throws(()=>store.answer(a,i.id,{turnId:t,text:'늦은 답변',version:0,skipped:false}),/끝났/);assert.equal(expireTurn(store,a,i.id,t).turns[0].answer.text,'마감 전 저장');}finally{store.db.close();}});
test('음성: 마감 전 접수·늦은 인식 완료, 중복 전송/종료 한 번만 제출, 타인 차단',async()=>{const {store,a,b,i,t}=setup();let calls=0;const voice=new VoiceSessions(store,{transcribe:async()=>{calls++;return '승객의 요청을 확인하겠습니다.';}});try{const current=beginVoice(store,a,i.id,{turnId:t}),attempt=current.turns[0].voice.id,bytes=Buffer.from('audio');const args=[a,i.id,t,attempt,0,'audio/webm',bytes];assert.throws(()=>voice.receive(b,i.id,t,attempt,0,'audio/webm',bytes),/본인/);voice.receive(...args);voice.receive(...args);assert.throws(()=>voice.receive(a,i.id,t,attempt,0,'audio/webm',Buffer.from('other')),/변경/);const x=store.get(i.id);x.turns[0].clock.deadline=Date.now()-1;store.save(x);assert.throws(()=>voice.receive(a,i.id,t,attempt,1,'audio/webm',bytes),/마감/);const payload={turnId:t,attemptId:attempt,parts:1};const result=await Promise.all([voice.finish(a,i.id,payload),voice.finish(a,i.id,payload)]);assert.equal(calls,1);assert.equal(result[0].revision,1);assert.equal((await voice.finish(a,i.id,payload)).revision,1);assert.equal(store.db.prepare('SELECT count(*) AS n FROM audio').get().n,1);}finally{store.db.close();}});
test('음성: 실패 보존·재시도, 폐기한 이전 시도 거부, 확인 모드 미제출',async()=>{const {store,a,i,t}=setup(true);let fail=true;const voice=new VoiceSessions(store,{transcribe:async()=>{if(fail)throw Error('일시 오류');return '확인할 답변';}});try{const x=beginVoice(store,a,i.id,{turnId:t}),attempt=x.turns[0].voice.id;voice.receive(a,i.id,t,attempt,0,'audio/webm',Buffer.from('a'));const payload={turnId:t,attemptId:attempt,parts:1};await assert.rejects(voice.finish(a,i.id,payload));assert.equal(store.get(i.id).turns[0].answer,null);assert.ok(voice.buffers.has(attempt));fail=false;const reviewed=await voice.finish(a,i.id,payload);assert.equal(reviewed.turns[0].draft,'확인할 답변');assert.equal(reviewed.turns[0].answer,null);discardVoice(store,a,i.id,payload);beginVoice(store,a,i.id,{turnId:t});await assert.rejects(voice.finish(a,i.id,payload),/변경/);}finally{store.db.close();}});
