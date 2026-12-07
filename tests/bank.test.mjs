import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../domain.mjs';
import {AIRLINES,BANK} from '../question-bank.mjs';
import {Jobs,createProvider,validateEvaluation} from '../provider.mjs';
import {evaluationTurns} from '../evaluation.mjs';
const start=(s,a,extra={})=>s.start(a,{requestId:crypto.randomUUID(),mode:'basic',saveAudio:false,airline:'KE',questionStyle:'mixed',...extra});
const answer=(s,a,i,text='실제 행동을 설명합니다.',skipped=false)=>{const t=i.turns.find(t=>!t.answer);return s.answer(a,i.id,{turnId:t.id,text,skipped,version:t.draftVersion});};
function setup(){const s=new Store(':memory:');return {s,a:s.addUser('s','s@test','학생')};}
test('6항공사×3방식 5문항, 같은 원질문 변형 중복 없음, 출처와 후보 DB 등록',()=>{
 const {s,a}=setup();try{
  assert.equal(s.questions().filter(q=>q.metadata).length,BANK.length);
  assert.equal(s.db.prepare('SELECT * FROM followup_candidates').all().reduce((n,r)=>n+JSON.parse(r.data).length,0),18);
  for(const airline of Object.keys(AIRLINES))for(const questionStyle of ['past','variant','mixed'])for(let n=0;n<8;n++){
   const i=start(s,a,{airline,questionStyle});assert.equal(i.turns.length,5);assert.equal(new Set(i.turns.map(t=>t.metadata.family)).size,5);
   assert.ok(i.turns.every(t=>t.metadata.airline===airline));
   const past=i.turns.filter(t=>t.metadata.kind==='reported').length;assert.equal(past,questionStyle==='past'?5:questionStyle==='variant'?0:3);
   assert.equal(i.settings.followupsPerQuestion,3);
  }
  for(const data of [{airline:'invalid'},{questionStyle:'invalid'},{questionIds:['other']}])assert.throws(()=>start(s,a,data),{status:400});
  const id='repeat';assert.equal(start(s,a,{requestId:id}).id,start(s,a,{requestId:id}).id);
 }finally{s.db.close();}
});
test('새 꼬리질문 최대3개·순서·실패재시도·중복요청·건너뛰기·조기종료',async()=>{
 const {s,a}=setup();try{
  let calls=0,fail=true;const jobs=new Jobs(s,{async followup(){calls++;await new Promise(r=>setTimeout(r,2));if(fail){fail=false;throw Error('private');}return {done:false,question:`새 구체화 질문 ${calls}`};}});
  let i=answer(s,a,start(s,a,{mode:'followup'}));const root=i.turns[0].id;
  await assert.rejects(jobs.run(a,i.id,'followup'));assert.equal(s.get(i.id).turns.length,5);
  for(let n=1;n<=3;n++){
   const both=await Promise.all([jobs.run(a,i.id,'followup'),jobs.run(a,i.id,'followup')]);i=both[0];assert.deepEqual(both[0],both[1]);
   assert.equal(i.turns.filter(t=>t.parent===root).length,n);assert.equal(i.turns[n].parent,root);
   i=answer(s,a,i);assert.equal(i.status,n===3?'active':'followup_failed');
  }
  assert.equal(calls,4);await assert.rejects(jobs.run(a,i.id,'followup'),{status:409});
  let skipped=answer(s,a,start(s,a,{mode:'followup'}),'',true);assert.equal(skipped.status,'active');
  let early=answer(s,a,start(s,a,{mode:'followup'}));early=await new Jobs(s,{followup:async()=>({done:true,question:''})}).run(a,early.id,'followup');assert.equal(early.turns.length,5);assert.equal(early.status,'active');
  let duplicate=answer(s,a,start(s,a,{mode:'followup'}));await assert.rejects(new Jobs(s,{followup:async()=>({done:false,question:duplicate.turns[0].question})}).run(a,duplicate.id,'followup'),{status:502});assert.equal(s.get(duplicate.id).turns.length,5);
 }finally{s.db.close();}
});
test('원질문 묶음 평균·미답변0점·꼬리답변 근거·가짜 근거 및 잘못된 배점 차단',async()=>{
 const {s,a}=setup();try{
  let i=start(s,a);i.turns[0].answer={text:'원답변',skipped:false};const root=i.turns[0];
  i.turns.splice(1,0,{id:'tail',parent:root.id,question:'보완?',answer:{text:'보완 근거',skipped:false}});
  for(const t of i.turns)if(!t.answer)t.answer={text:'',skipped:true};
  const r=await createProvider({},true).evaluate(i);r.items[0].evidence='보완 근거';
  assert.equal(evaluationTurns(i).length,5);assert.equal(validateEvaluation(structuredClone(r),i).score,15);
  assert.equal(r.items.filter(x=>x.status==='unanswered').length,4);
  for(const mutate of [r=>r.items.push({...r.items[0],turnId:'tail'}),r=>r.items[0].evidence='원답변\n보완 근거',r=>r.items[0].scores[0]=19,r=>r.items[1].scores[0]=25,r=>r.items[0].status='unanswered']){
   const bad=structuredClone(r);mutate(bad);assert.throws(()=>validateEvaluation(bad,i),{status:502});
  }
  for(const t of i.turns)t.answer={text:'',skipped:true};assert.equal(validateEvaluation(await createProvider({},true).evaluate(i),i).score,0);
 }finally{s.db.close();}
});
test('DB 재시작 멱등 등록·기존 설정과 결과 그대로 보존',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'bank-migration-'));let s;try{
  const file=path.join(dir,'db');s=new Store(file);const a=s.addUser('s','s@test','학생');
  let old=s.start(a,{requestId:'old',mode:'basic',saveAudio:false,questionIds:[s.questions()[0].id]});old=answer(s,a,old);old=await new Jobs(s,createProvider({},true)).run(a,old.id,'evaluate');
  const before=JSON.stringify(old),count=s.questions().length;s.db.close();s=new Store(file);
  assert.equal(s.questions().length,count);assert.equal(JSON.stringify(s.get(old.id)),before);assert.equal(s.get(old.id).settings.followupsPerQuestion,1);
 }finally{s?.db.close();await rm(dir,{recursive:true,force:true});}
});
