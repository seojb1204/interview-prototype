import test from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { createProvider } from '../provider.mjs';
import { POLICY } from '../policy.mjs';
import { fixture } from '../fixtures/evaluation-fixture.mjs';
import { cases } from '../fixtures/evaluation-ko.mjs';

test('기존 항공사 면접은 운영의 0~4단계 응답을 유지하고 v2 형식과 혼용하지 않는다',async()=>{
  const i=fixture([cases.find(row => row.id==='specific')]);
  i.settings={...i.settings,rubricVersion:'type-aware-grouped-zero-v1'};
  let level=2;
  const p=createProvider({AI_PROVIDER:'openai',OPENAI_API_KEY:'offline',AI_MODEL:'offline'},false,async(_url,options)=>{
    const request=JSON.parse(options.body);
    assert.equal(request.text.format.name,'grouped_evaluation');
    const schema=request.text.format.schema.properties.items.items;
    assert.deepEqual(schema.properties.judgment.enum,[0,1,2,3,4]);
    assert.equal(schema.properties.scores,undefined);
    const data={items:[{turnId:i.turns[0].id,intent:4,evidenceLevel:level,structure:1,judgment:3}]};
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(data)}]}]});
  });
  const [item]=(await p.evaluate(i)).items;
  assert.deepEqual(item.scores,[25,12.5,5,22.5]);
  assert.equal(item.intent,undefined);
  level=2.5;
  await assert.rejects(p.evaluate(i),{status:502});
});

test('데모는 환경에 키가 있어도 음성·내용·꼬리질문을 외부로 전송하지 않는다',async t => {
  t.mock.method(globalThis,'fetch',async () => { throw Error('unexpected network'); });
  const provider = createProvider({
    AI_PROVIDER:'openai',OPENAI_API_KEY:'offline-fixture',AI_MODEL:'offline-text',
    TRANSCRIPTION_PROVIDER:'groq',GROQ_API_KEY:'offline-fixture',TRANSCRIPTION_MODEL:'offline-voice'
  },true);
  assert.equal(provider.status.voice,'disconnected');
  await assert.rejects(provider.transcribe(Buffer.from('local'),'audio/wav'),{status:503});
  const turn = { id:'fixture',question:'연습',answer:{ text:'연습' } };
  const interview = { settings:POLICY,turns:[turn] };
  assert.equal((await provider.evaluate(interview)).mock,true);
  assert.equal((await provider.followup(interview,turn)).mock,true);
  assert.equal(globalThis.fetch.mock.callCount(),0);
});

test('긴 WAV는 표준 multipart로 나눠 전송하며 공급자별 필드와 바이트를 유지한다',async t => {
  const bytes = Buffer.alloc(4*1024*1024+70001,0x56);
  bytes.write('RIFF',0);
  bytes.write('WAVE',8);
  bytes.write('\\경계 테스트',65532);
  const requests = [];
  const server = createServer(async (incoming,res) => {
    const parts = [];
    for await (const part of incoming) parts.push(part);
    requests.push({ headers:incoming.headers,bytes:Buffer.concat(parts) });
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({text:'합성 결과'}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const name of ['openai','groq']) {
    const model = name === 'openai' ? 'gpt-transcribe' : 'offline-model';
    const language = name === 'openai' ? 'languages[]' : 'language';
    const provider = createProvider({
      OPENAI_API_KEY:'fake',GROQ_API_KEY:'fake',TRANSCRIPTION_PROVIDER:name,TRANSCRIPTION_MODEL:model
    },false,async (_,opts) => {
      const original = opts.body;
      async function* check() {
        for await (const chunk of original) {
          assert.ok(chunk.length <= 65536);
          yield chunk;
        }
      }
      return fetch('http://127.0.0.1:' + server.address().port,{ ...opts,body:check() });
    });
    assert.equal(await provider.transcribe(bytes,'audio/wav'),'합성 결과');
    const message = requests.at(-1);
    assert.equal(message.bytes.length,Number(message.headers['content-length']));
    assert.match(message.headers['content-type'],/^multipart\/form-data; boundary=/);
    const form = await new Response(message.bytes,{headers:message.headers}).formData();
    assert.deepEqual([...form.keys()],['model',language,'file']);
    assert.equal(form.get(language),'ko');
    assert.equal(form.get('model'),model);
    const file = form.get('file');
    assert.equal(file.type,'audio/wav');
    assert.equal(file.name,'answer.wav');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  }
});

test('Groq 음성은 별도 키로 전송하고 채점·추가 질문은 OpenAI에 유지',async()=>{
 const original=globalThis.fetch;const requests=[];
 const env={AI_PROVIDER:'openai',AI_MODEL:'unchanged-text-model',OPENAI_API_KEY:'openai-test',TRANSCRIPTION_PROVIDER:'groq',TRANSCRIPTION_MODEL:'whisper-large-v3-turbo',GROQ_API_KEY:'groq-test'};
 try{
  globalThis.fetch=async(url,options)=>{
   requests.push(url);
   if(url==='https://api.groq.com/openai/v1/audio/transcriptions'){
    assert.equal(options.headers.Authorization,'Bearer groq-test');assert.equal(options.headers['Content-Type'],undefined);
    assert.equal(options.body.get('model'),'whisper-large-v3-turbo');assert.equal(options.body.get('language'),'ko');assert.equal(options.body.has('languages[]'),false);
    return {ok:true,json:async()=>({text:'인식 결과'})};
   }
   assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(options.headers.Authorization,'Bearer openai-test');
   assert.equal(JSON.parse(options.body).model,'unchanged-text-model');
   return {ok:true,json:async()=>({output:[{content:[{type:'output_text',text:'{"question":"질문","items":[],"summary":"시험"}'}]}]})};
  };
  const p=createProvider(env);
  for(const mime of ['audio/wav','audio/webm;codecs=opus','audio/mp4','audio/ogg'])assert.equal(await p.transcribe(Buffer.from('fixture'),mime),'인식 결과');
  await p.followup({},{question:'q',answer:{text:'a'}});await p.evaluate({settings:POLICY,turns:[]});
  assert.equal(requests.length,6);assert.equal(p.status.voiceProvider,'groq');assert.equal(p.status.model,'unchanged-text-model');
 }finally{globalThis.fetch=original;}
});

test('Groq 키 누락·잘못된 제공자는 다른 제공자로 자동 전송하지 않음',async()=>{
 const original=globalThis.fetch;
 try{globalThis.fetch=async()=>{assert.fail('must not send');};
  for(const name of ['groq','unknown']){
   const p=createProvider({AI_PROVIDER:'openai',OPENAI_API_KEY:'openai-test',TRANSCRIPTION_PROVIDER:name,TRANSCRIPTION_MODEL:'whisper-large-v3-turbo'});
   assert.equal(p.status.voice,'disconnected');await assert.rejects(p.transcribe(Buffer.from('fixture'),'audio/wav'),{status:503});
  }
 }finally{globalThis.fetch=original;}
});

test('Groq 거부·연결 실패·빈 응답·긴 응답은 비밀정보 없이 오류 처리',async()=>{
 const original=globalThis.fetch;const p=createProvider({TRANSCRIPTION_PROVIDER:'groq',TRANSCRIPTION_MODEL:'whisper-large-v3-turbo',GROQ_API_KEY:'groq-test'});
 try{
  for(const status of [401,429,500]){globalThis.fetch=async()=>({ok:false,status,json:async()=>({error:'private groq-test'})});await assert.rejects(p.transcribe(Buffer.from('fixture'),'audio/wav'),e=>e.status===503&&!e.message.includes('groq-test'));}
  globalThis.fetch=async()=>{throw new Error('private groq-test');};await assert.rejects(p.transcribe(Buffer.from('fixture'),'audio/wav'),e=>e.status===503&&!e.message.includes('groq-test'));
  for(const text of ['', ' ', 'a'.repeat(12001)]){globalThis.fetch=async()=>({ok:true,json:async()=>({text})});await assert.rejects(p.transcribe(Buffer.from('fixture'),'audio/wav'),{status:502});}
 }finally{globalThis.fetch=original;}
});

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
test('제공자 출력에 모의 표시를 주입하거나 미완료·거절된 경우 평가를 허용하지 않는다',async () => {
  const answer = json => ({ type:'output_text',text:JSON.stringify(json) });
  for (const [status,content] of [
    ['completed',[answer({mock:true})]],
    ['incomplete',[answer({items:[]})]],
    ['completed',[answer({items:[]}),{ type:'refusal' }]]
  ]) {
    const p = createProvider({AI_PROVIDER:'openai',AI_MODEL:'offline',OPENAI_API_KEY:'unused'},
      false,async () => Response.json({status,output:[{content}]}));
    await assert.rejects(p.evaluate({settings:POLICY,turns:[]}),{status:502});
  }
});

test('음성 API multipart 형식과 모델 설정 (모의 HTTP)',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');assert.equal(options.body.get('model'),'test-speech');assert.equal(options.body.get('language'),'ko');assert.equal(options.body.get('file').name,'answer.webm');return {ok:true,json:async()=>({text:'인식된 텍스트'})};};const p=createProvider({AI_PROVIDER:'openai',TRANSCRIPTION_MODEL:'test-speech',OPENAI_API_KEY:'test-only-placeholder'});assert.equal(await p.transcribe(Buffer.from('fixture'),'audio/webm'),'인식된 텍스트');}finally{globalThis.fetch=original;}});
