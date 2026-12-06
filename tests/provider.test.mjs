import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvider } from '../provider.mjs';
import { POLICY } from '../policy.mjs';

test('기존 동의 미선택 기록도 요청 시 추가 질문·평가 전송 가능, 동의 이력은 변경하지 않음',async()=>{
 const original=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async()=>{calls++;return {ok:true,json:async()=>({output:[{content:[{type:'output_text',text:'{"question":"행동을 설명해 주세요","items":[],"summary":"시험"}'}]}]})};};
  const p=createProvider({AI_PROVIDER:'openai',AI_MODEL:'test',OPENAI_API_KEY:'test-only-placeholder'});
  const i={externalConsent:false,settings:POLICY,turns:[]};
  await p.followup(i,{question:'질문',answer:{text:'답변'}});await p.evaluate(i);
  assert.equal(calls,2);assert.equal(i.externalConsent,false);
 }finally{globalThis.fetch=original;}
});

test('현재 음성 모델의 언어 필드와 WAV·WebM·MP4 확장자 (모의 HTTP)',async()=>{
 const original=globalThis.fetch;
 try{
  const p=createProvider({AI_PROVIDER:'openai',TRANSCRIPTION_MODEL:'gpt-transcribe',OPENAI_API_KEY:'test-only-placeholder'});
  for(const [mime,ext] of [['audio/wav','wav'],['audio/webm;codecs=opus','webm'],['audio/mp4','mp4']]){
   globalThis.fetch=async(url,options)=>{assert.equal(options.body.get('languages[]'),'ko');assert.equal(options.body.has('language'),false);assert.equal(options.body.get('file').name,`answer.${ext}`);return {ok:true,json:async()=>({text:'한국어 인식 결과'})};};
   assert.equal(await p.transcribe(Buffer.from('fixture'),mime),'한국어 인식 결과');
  }
  await assert.rejects(p.transcribe(Buffer.from('fixture'),'text/plain'),{status:400});
 }finally{globalThis.fetch=original;}
});

test('실제 API 어댑터 계약: 구조화 요청·store=false·확정 답변만 사용 (모의 HTTP)',async()=>{
  const original=globalThis.fetch;const captured=[];
  globalThis.fetch=async(url,options)=>{captured.push({url,options});return {ok:true,json:async()=>({output:[{content:[{type:'output_text',text:JSON.stringify({question:'구체적인 행동은 무엇인가요?'})}]}]})};};
  try{const provider=createProvider({AI_PROVIDER:'openai',AI_MODEL:'test-model',OPENAI_API_KEY:'test-only-placeholder'});const i={externalConsent:true,settings:POLICY};const result=await provider.followup(i,{question:'질문',draft:'미확정 내용',answer:{text:'확정 답변'}});assert.equal(result.question,'구체적인 행동은 무엇인가요?');const payload=JSON.parse(captured[0].options.body);assert.equal(captured[0].url,'https://api.openai.com/v1/responses');assert.equal(payload.store,false);assert.equal(payload.text.format.strict,true);assert.deepEqual(JSON.parse(payload.input),{question:'질문',answer:'확정 답변'});assert.equal(payload.input.includes('미확정'),false);}
  finally{globalThis.fetch=original;}
});
test('실제 API 어댑터 오류·거부는 민감 응답을 노출하지 않음 (모의 HTTP)',async()=>{const original=globalThis.fetch;const provider=createProvider({AI_PROVIDER:'openai',AI_MODEL:'test-model',OPENAI_API_KEY:'test-only-placeholder'});try{globalThis.fetch=async()=>({ok:false,status:401,json:async()=>({error:'private detail'})});await assert.rejects(provider.followup({externalConsent:true},{question:'q',answer:{text:'a'}}),e=>e.status===503&&!e.message.includes('private'));globalThis.fetch=async()=>({ok:true,json:async()=>({output:[{content:[{type:'refusal',refusal:'refused'}]}]})});await assert.rejects(provider.followup({externalConsent:true},{question:'q',answer:{text:'a'}}),{status:502});}finally{globalThis.fetch=original;}});
test('음성 API multipart 형식과 모델 설정 (모의 HTTP)',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');assert.equal(options.body.get('model'),'test-speech');assert.equal(options.body.get('language'),'ko');assert.equal(options.body.get('file').name,'answer.webm');return {ok:true,json:async()=>({text:'인식된 텍스트'})};};const p=createProvider({AI_PROVIDER:'openai',TRANSCRIPTION_MODEL:'test-speech',OPENAI_API_KEY:'test-only-placeholder'});assert.equal(await p.transcribe(Buffer.from('fixture'),'audio/webm'),'인식된 텍스트');}finally{globalThis.fetch=original;}});
