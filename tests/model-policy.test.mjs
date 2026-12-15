import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluationModels, modelSchedule, shutdownDates } from '../model-policy.mjs';
import { createProvider, validateEvaluation } from '../provider.mjs';
import { fixture, mockObservations } from '../fixtures/evaluation-fixture.mjs';
import { cases } from '../fixtures/evaluation-ko.mjs';

const env = {AI_PROVIDER:'openai',OPENAI_API_KEY:'not-a-key',AI_MODEL:'current',
  AI_FALLBACK_MODELS:'first, first, current, second',
  TRANSCRIPTION_PROVIDER:'groq',GROQ_API_KEY:'test',TRANSCRIPTION_MODEL:'speech-only'};
const rows = cases.slice(0,5), interview = fixture(rows), turn = interview.turns[0];
const unavailable = (status=404,code='model_not_found') => Response.json({
  error:{code,message:'sensitive rejection',model:'not-approved'}
},{status});
const complete = raw => Response.json({status:'completed',output:[
  {content:[{type:'output_text',text:JSON.stringify(raw)}]}]});

test('두 모델이 차례대로 사라져도 허용된 다음 모델로만 꼬리질문과 평가를 처리한다',async () => {
  const calls = [];
  let firstGone = false;
  const p = createProvider(env,false,async (url,opts) => {
    const {model,text,store} = JSON.parse(opts.body);
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(store,false);
    calls.push(model);
    if (model === 'current') return unavailable();
    if (firstGone && model === 'first') return unavailable(410,'model_retired');
    return complete(text.format.name === 'adaptive_followup'
      ? {done:false,question:'어떻게 처리했나요?'} : mockObservations(interview,rows));
  });
  assert.deepEqual(evaluationModels(env),['current','first','second']);
  assert.equal((await p.followup(interview,turn)).question,'어떻게 처리했나요?');
  assert.equal(p.status.model,'first');
  firstGone = true;
  const result=validateEvaluation(await p.evaluate(interview),interview);
  assert.equal(result.modelId,'second');
  await p.followup(interview,turn);
  assert.deepEqual(calls,['current','first','first','second','second']);
  assert.deepEqual(p.modelState().unavailable,['current','first']);
  assert.equal(p.status.voiceModel,'speech-only');
});

test('모든 후보가 소진되면 새 요청을 보내지 않고 저장된 답변으로 복구를 안내한다',async () => {
  const calls=[];
  const p = createProvider(env,false,async (_,opts) => {
    calls.push(JSON.parse(opts.body).model);
    return unavailable();
  });
  const saved=structuredClone(interview);
  await assert.rejects(p.evaluate(interview),e=>e.status===503 && /저장/.test(e.message));
  await assert.rejects(p.followup(interview,turn),/중지/);
  assert.deepEqual(calls,['current','first','second']);
  assert.deepEqual(interview,saved);
  assert.equal(p.status.evaluation,'disconnected');
  assert.equal(p.modelState().current,null);
  assert.equal(p.status.voice,'configured-unverified');
  assert.throws(()=>evaluationModels({...env,AI_FALLBACK_MODELS:'other,https://example.test'}),/설정/);
  assert.deepEqual(evaluationModels({...env,AI_MODEL:''}),[]);
});

test('모델이 아닌 오류·응답 모호성·전사 오류는 대체 모델 호출을 유발하지 않는다',async () => {
  for (const [status,code] of [[401],[403],[404,'unknown'],[410,'gone'],[429,'insufficient_quota'],[500],[0],[200]]) {
    let count=0;
    const p=createProvider(env,false,async () => {
      count++;
      if (!status) throw Error('timeout');
      if (status===200) return complete({items:[]});
      return unavailable(status,code);
    });
    await assert.rejects(p.evaluate(interview),err=>!err.message.includes('sensitive'));
    assert.equal(count,1);
    assert.equal(p.status.model,'current');
  }
  const p=createProvider(env,false,async()=>unavailable());
  await assert.rejects(p.transcribe(Buffer.from('test'),'audio/wav'));
  assert.deepEqual(p.modelState().unavailable,[]);
});

test('두 요청이 같은 모델의 종료를 함께 확인해도 다음 후보를 건너뛰지 않는다',async () => {
  const names=[];
  const p=createProvider(env,false,async (_,opts)=>{
    const {model}=JSON.parse(opts.body);
    names.push(model);
    return model==='current' ? unavailable() : complete({done:true,question:''});
  });
  await Promise.all([p.followup(interview,turn),p.followup(interview,turn)]);
  assert.deepEqual(names,['current','current','first','first']);
});

const page = [
  '## Upcoming', '| Shutdown date | Affected model | Status | Recommended replacement |',
  '| **Feb 4, 2028** | <a id="marker"></a>`a-mini`, `a-mini-2027` | Deprecated | `next` |',
  '## Misc', '| Shutdown date | Affected feature or endpoint |',
  '| **Mar 1, 2027** | `a` |',
  '## Past','| Shutdown date | Affected model or feature | Recommended replacement |',
  '| **Dec 1, 2025** | `old` | `a-mini` |'
].join('\n');
test('종료 공지는 정확한 모델만 대조하고 추천 이름·유사 이름·다른 기능은 제외한다',()=>{
  const list=shutdownDates(page,['old','a','a-mini','next','a-mini-2027']);
  assert.deepEqual(list.map(x=>x.shutdown),['2025-12-01',null,'2028-02-04',null,'2028-02-04']);
  assert.throws(()=>shutdownDates('예상하지 못한 형식',['a']));
});
test('관리자용 공개 일정 조회는 인증·답변 전송 없이 캐시하며 공지 장애를 숨기지 않는다',async()=>{
  let time=0,calls=0;
  const get=modelSchedule(async (url,opts)=>{
    assert.equal(url,'https://developers.openai.com/api/docs/deprecations.md');
    assert.equal(opts.headers,undefined);
    assert.equal(opts.body,undefined);
    assert.equal(opts.redirect,'error');
    calls++;
    return new Response(calls===1?'unknown':page);
  },()=>time);
  const results=await Promise.all([get(['old']),get(['old'])]);
  assert.ok(results.every(x=>x.state==='unavailable'));
  assert.equal(calls,1);
  time+=16*60000;
  assert.equal((await get(['old'])).state,'checked');
  time+=3600000;
  assert.equal((await get(['old'])).models[0].shutdown,'2025-12-01');
  assert.equal(calls,2);
  time+=86400000;
  await get(['old']);
  assert.equal(calls,3);
  assert.equal((await modelSchedule(null)(['old'])).state,'offline');
  assert.equal((await modelSchedule(null)([])).state,'unconfigured');
});
