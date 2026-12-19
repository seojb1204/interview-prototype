import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { createProvider } from '../provider.mjs';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { BANK } from '../question-bank.mjs';
import { compileGrounded } from '../grounded-evaluation.mjs';
import { CODES } from '../rubric.mjs';

async function harness(provider,dev=true,env={}) {
  // Let Windows choose an available port; random ports can hit OS exclusions.
  const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));
  const port=reservation.address().port;await new Promise(r=>reservation.close(r));
  const origin=`http://127.0.0.1:${port}`;
  const app=await createApp({env:{...env,APP_ORIGIN:origin},dbPath:':memory:',dev,provider:provider||createProvider({},true)});
  await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
  async function client(id){let cookie='',csrf='';
    async function call(url,data,extra={}) {const raw=extra.raw;const response=await fetch(origin+url,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf,...(data===undefined?{}:{'Content-Type':raw?'audio/webm':'application/json'}),...extra.headers},body:data===undefined?undefined:raw?data:JSON.stringify(data)});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const type=response.headers.get('content-type');const body=type?.includes('application/json')?await response.json():await response.text();return {status:response.status,body,headers:response.headers};}
    if(id){assert.equal((await call('/auth/dev',{id:'dev-'+id})).status,200);csrf=(await call('/api/me')).body.csrf;}
    return call;
  }
  return {app,client,origin};
}

test('HTTP: 평가 모델 설정 표시는 관리자 전용이며 개발 환경에서 외부 공지를 조회하지 않는다',async t=>{
  const env={AI_PROVIDER:'openai',OPENAI_API_KEY:'private-test',AI_MODEL:'qa-1',AI_FALLBACK_MODELS:'qa-2'};
  const {app,client}=await harness(createProvider(env,false,()=>{throw Error('No external requests');}));
  t.after(()=>app.close());
  const path='/api/admin/evaluation';
  for(const [role,status] of [[null,401],['student-a',403],['professor',403],['admin',200]]){
    const call=await client(role), response=await call(path);
    assert.equal(response.status,status);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.ok(!JSON.stringify(response.body).includes('private-test'));
    if(status===200){
      assert.equal(response.body.state,'offline');
      assert.deepEqual(response.body.models,[{name:'qa-1'},{name:'qa-2'}]);
    }
  }
});

test('HTTP: 앱과 배경 파일만 조건부 스트리밍하며 계정과 미디어 응답은 캐시하지 않는다', async t => {
  const { app,origin,client } = await harness(undefined,true,{ MEDIA_ENABLED:'true' });
  t.after(() => app.close());
  for (const path of ['/','/app.js','/style.css','/practice-ui.js','/vendor/vision_bundle.mjs',
    '/models/selfie_segmenter.tflite','/vendor/wasm/vision_wasm_internal.wasm']) {
    const url = origin + path;
    const initial = await fetch(url,{ method:'HEAD' });
    assert.equal(initial.status,200);
    const length = Number(initial.headers.get('content-length'));
    assert.ok(length > 100);
    if (path.endsWith('.wasm')) assert.equal(initial.headers.get('content-type'),'application/wasm');
    assert.equal((await initial.arrayBuffer()).byteLength,0);
    const data = await fetch(url);
    assert.equal((await data.arrayBuffer()).byteLength,length);
    assert.equal((await fetch(url,{ headers:{ 'If-None-Match':initial.headers.get('etag') } })).status,304);
  }
  const user = await client('student-a');
  assert.equal((await user('/api/me')).headers.get('cache-control'),'no-store');
  assert.equal((await user('/api/interviews')).headers.get('etag'),null);
  assert.equal((await user('/vendor/package.json')).status,404);
  assert.equal((await user('/server.mjs')).status,404);
});

test('HTTP: CSV 250행은 질문 목록을 한 번만 읽고 재등록 시 중복을 건너뛴다', async t => {
  const { app,client } = await harness();
  t.after(() => app.close());
  const admin = await client('admin');
  const csv = ['text,category,source,example',...Array.from({length:250},(_,n) => '질문' + n + ',공통,사례,true')].join('\n');
  let scans = 0;
  const questions = app.store.questions.bind(app.store);
  app.store.questions = () => { scans++; return questions(); };
  assert.equal((await admin('/api/admin/csv-import',{ csv })).body.added,250);
  assert.equal(scans,1);
  assert.equal((await admin('/api/admin/csv-import',{ csv })).body.added,0);
  assert.equal(scans,2);
});

test('HTTP: 보관 음성 부분 재생도 동의·세션·소유권 조건을 따르고 범위를 확인한다', async t => {
  const provider = createProvider({}, true);
  provider.transcribe = async () => '합성 음성의 모의 인식 결과';
  const { app, client } = await harness(provider);
  t.after(() => app.close());
  const student = await client('student-a'), other = await client('student-b');
  const teacher = await client('professor'), admin = await client('admin'), guest = await client();
  await admin('/api/admin/assign', { student: 'dev-student-a', professor: 'dev-professor' });
  await student('/api/consent', { granted: true });
  const i = (await student('/api/interviews', { requestId: 'range', mode: 'basic', saveAudio: true })).body;
  const recorded = await student('/api/interviews/' + i.id + '/transcribe?turn=' + i.turns[0].id,
    Buffer.from('0123456789'), { raw: true });
  const path = '/api/audio/' + recorded.body.turns[0].audioId;
  const read = (user, range) => user(path, undefined, { headers: { Range: range } });
  const part = await read(teacher, 'bytes=2-5');
  assert.equal(part.status, 206);
  assert.equal(part.body, '2345');
  assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(part.headers.get('cache-control'), 'no-store');
  assert.equal((await read(student, 'bytes=-4')).body, '6789');
  assert.equal((await read(student, 'bytes=8-')).body, '89');
  for (const invalid of ['bytes=12-16', 'bytes=-0', 'bytes=2-1', 'bytes=0-1,4-5']) {
    assert.equal((await read(student, invalid)).status, 416);
  }
  assert.equal((await read(guest, 'bytes=1-2')).status, 401);
  assert.equal((await read(other, 'bytes=1-2')).status, 403);
  await student('/api/consent', { granted: false });
  assert.equal((await read(teacher, 'bytes=1-2')).status, 403);
  await student('/api/logout', {});
  assert.equal((await read(student, 'bytes=1-2')).status, 401);
});

test('HTTP: 전체 교수자 신규 공개·영상 인증/범위 요청/삭제·세션 권한 해제',async()=>{
 const {app,client}=await harness(undefined,true,{MEDIA_ENABLED:'true',PROFESSOR_SCOPE:'all-new'});try{
  const a=await client('student-a'),b=await client('student-b'),p=await client('professor'),admin=await client('admin'),guest=await client();
  let i=(await a('/api/interviews',{mode:'basic',saveAudio:false,requestId:'media-http',practice:{prepareSeconds:0,answerSeconds:30,video:true}})).body;const turn=i.turns[0].id;
  assert.equal((await p('/api/interviews/'+i.id)).status,200);assert.equal((await b('/api/interviews/'+i.id)).status,403);
  await a(`/api/interviews/${i.id}/prepare`,{turnId:turn});i=(await a(`/api/interviews/${i.id}/voice-begin`,{turnId:turn})).body;const attemptId=i.turns[0].voice.id;
  const upload=(await a(`/api/interviews/${i.id}/video-begin`,{turnId:turn,attemptId,mime:'video/webm',background:'original'})).body.uploadId;
  assert.equal((await b(`/api/interviews/${i.id}/video-chunk?upload=${upload}&seq=0`,Buffer.from('videodata'),{raw:true,headers:{'Content-Type':'video/webm'}})).status,403);
  assert.equal((await a(`/api/interviews/${i.id}/video-chunk?upload=${upload}&seq=0`,Buffer.from('videodata'),{raw:true,headers:{'Content-Type':'video/webm'}})).status,200);
  assert.equal((await a(`/api/interviews/${i.id}/video-finish`,{uploadId:upload,parts:1,duration:1})).status,200);
  const url=`/api/interviews/${i.id}/video/${turn}`;
  assert.equal((await guest(url)).status,401);assert.equal((await b(url)).status,403);const r=await p(url,undefined,{headers:{Range:'bytes=1-3'}});assert.equal(r.status,206);assert.equal(r.body,'ide');assert.equal(r.headers.get('cache-control'),'no-store');
  await admin('/api/admin/role',{id:'dev-professor',role:'student'});assert.equal((await p(url)).status,401);
  assert.equal((await b(`/api/interviews/${i.id}/video-delete`,{turnId:turn})).status,403);assert.equal((await a(`/api/interviews/${i.id}/video-delete`,{turnId:turn})).status,200);assert.equal((await a(url)).status,404);
 }finally{await app.close();}
});

test('HTTP: 항공사 출제·내부 출처 비공개·타인 수정 차단·묶음 결과 5개·미답변0',async()=>{
 const {app,client}=await harness();try{
  const a=await client('student-a'),b=await client('student-b'),admin=await client('admin');
  assert.equal((await admin('/api/questions')).body.filter(q=>q.metadata).length,BANK.length);
  assert.ok((await a('/api/questions')).body.every(q=>!q.metadata));
  let i=(await a('/api/interviews',{mode:'basic',saveAudio:false,airline:'EK',questionStyle:'past',requestId:'bank-http'})).body;
  assert.equal(i.turns.length,5);assert.ok(i.turns.every(t=>t.source===''&&!t.metadata&&!t.questionId));
  assert.equal((await b('/api/interviews/'+i.id)).status,403);
  for(const turn of i.turns){const data={turnId:turn.id,text:'',skipped:true,version:0};assert.equal((await b('/api/interviews/'+i.id+'/answer',data)).status,403);i=(await a('/api/interviews/'+i.id+'/answer',data)).body;}
  i=(await a('/api/interviews/'+i.id+'/evaluate',{})).body;assert.equal(i.result.items.length,5);assert.equal(i.result.score,0);assert.equal(i.result.unit,'root-group');
  const q=(await admin('/api/questions')).body.find(q=>q.metadata);assert.equal((await admin('/api/admin/questions',{...q,example:Boolean(q.example),text:'다른 내용'})).status,409);
 }finally{await app.close();}
});

test('HTTP: 과대 채점은 문항·합계·교수자 목록에서 보류하고 인용문은 검토용으로 남긴다',async t=>{
 const provider=createProvider({},true);
 provider.evaluate=async i=>compileGrounded({items:i.turns.map(turn=>({
   turnId:turn.id,status:'answered',conflicts:[],observations:[{answerIndex:1,quote:turn.answer.text,checks:CODES}]
 }))},i);
 const {app,client}=await harness(provider,true,{PROFESSOR_SCOPE:'all-new'});t.after(()=>app.close());
 const s=await client('student-a'),p=await client('professor');
 const i=(await s('/api/interviews',{mode:'basic',saveAudio:false,airline:'ZE',questionStyle:'application',requestId:'hold'})).body;
 const url='/api/interviews/'+i.id,text='승객을 늘 친절하게 대하고 최선을 다하겠습니다.';
 await s(url+'/answer',{turnId:i.turns[0].id,version:0,skipped:false,text});
 const result=(await s(url+'/evaluate',{})).body.result;
 assert.equal(result.score,null);
 assert.equal(result.items[0].criteria.length,16);
 for(const actor of [s,p]){
   const summary=(await actor('/api/interviews')).body[0];
   assert.equal(summary.reviewRequired,true);assert.equal(summary.score,null);
   assert.ok(!JSON.stringify(summary).includes(text));
   const saved=(await actor(url)).body.result;
   assert.equal(saved.items[0].score,null);assert.equal(saved.items[0].strength,'');
   assert.equal(saved.items[0].evidence,text);
 }
});

test('HTTP: 학생과 교수자에게 서류 문항 연도와 성격만 표시하고 출처 주소와 내부 ID는 숨긴다',async()=>{
 const {app,client}=await harness(undefined,true,{PROFESSOR_SCOPE:'all-new'});try{
  const a=await client('student-a'),b=await client('student-b'),p=await client('professor'),admin=await client('admin');
  const options=(await a('/api/status')).body.bankOptions;
  assert.deepEqual(options.YP,{application:2});
  assert.deepEqual(options.KE,{mixed:5,past:5,variant:5,application:3});
  const data={mode:'basic',saveAudio:false,airline:'YP',questionStyle:'application',requestId:'yp-http',sharingNoticeAccepted:true};
  assert.equal((await a('/api/interviews',{...data,questionStyle:'past'})).status,400);
  const i=(await a('/api/interviews',data)).body;
  assert.equal(i.settings.questionCount,2);
  const url='/api/interviews/'+i.id;
  assert.equal((await b(url)).status,403);
  for(const record of [i,(await a(url)).body,(await p(url)).body,(await admin(url)).body]){
   assert.equal(record.settings.questionStyle,'application');
   assert.deepEqual(record.turns.map(q=>q.materialLabel),['2026 2차 · 서류 기출 기반','2026 2차 · 서류 주제 재구성']);
   assert.ok(record.turns.every(q=>!q.questionId&&!q.source&&!q.metadata));
   assert.doesNotMatch(JSON.stringify(record),/claude\.ai|bank-app-/);
  }
  const q=(await admin('/api/questions')).body.find(q=>q.metadata?.kind==='application');
  assert.match(q.source,/claude\.ai/);
  assert.equal((await admin('/api/admin/questions',{...q,example:true,text:'바꾸기'})).status,409);
 }finally{await app.close();}
});

test('HTTP: 복구 플래그는 새 은행 시작만 차단하고 기존 묶음 기록 완료를 보존',async()=>{
 const {app,client}=await harness(undefined,true,{BANK_ENABLED:'false'});try{
  const a=await client('student-a');assert.deepEqual((await a('/api/status')).body.airlines,{});
  assert.deepEqual((await a('/api/status')).body.bankOptions,{});
  const input={mode:'basic',airline:'KE',questionStyle:'mixed',saveAudio:false,requestId:'disable-bank'};
  assert.equal((await a('/api/interviews',input)).status,503);
  let i=app.store.start(app.store.user('dev-student-a'),input);
  assert.equal((await a('/api/interviews/'+i.id)).status,200);
  for(const t of i.turns)i=(await a('/api/interviews/'+i.id+'/answer',{turnId:t.id,version:0,skipped:true,text:''})).body;
  i=(await a('/api/interviews/'+i.id+'/evaluate',{})).body;assert.equal(i.result.score,0);assert.equal(i.result.unit,'root-group');
  assert.equal((await a('/api/interviews',{mode:'basic',saveAudio:false,requestId:'legacy-ok'})).status,201);
 }finally{await app.close();}
});
test('HTTP: 인증·CSRF·서버 권한·동의·피드백·숨김·철회 전체 흐름',async()=>{const {app,client}=await harness();try{
 const guest=await client();assert.equal((await guest('/api/interviews')).status,401);const a=await client('student-a'),b=await client('student-b'),p=await client('professor'),admin=await client('admin');
 assert.equal((await a('/api/admin/users')).status,403);assert.equal((await a('/api/consent',{granted:true},{headers:{'X-CSRF-Token':'wrong'}})).status,403);assert.equal((await a('/api/consent',{granted:true},{headers:{Origin:'https://evil.invalid'}})).status,403);
 await admin('/api/admin/assign',{student:'dev-student-a',professor:'dev-professor'});await a('/api/consent',{granted:true});
 const q=(await a('/api/questions')).body[0];let i=(await a('/api/interviews',{requestId:'http-flow',mode:'basic',saveAudio:false,questionIds:[q.id]})).body;
 assert.equal((await b('/api/interviews/'+i.id)).status,403);assert.equal((await p('/api/interviews/'+i.id)).status,200);
 i=(await a('/api/interviews/'+i.id+'/answer',{turnId:i.turns[0].id,text:'팀원의 의견을 듣고 역할을 나누었습니다.',version:0,skipped:false})).body;
 assert.equal((await a('/api/interviews/'+i.id+'/evaluate',{})).body.status,'complete');assert.equal((await p('/api/interviews/'+i.id+'/feedback',{text:'행동을 더 구체적으로 설명해 보세요.'})).status,200);
 assert.equal((await a('/api/interviews/'+i.id)).body.feedback[0].text,'행동을 더 구체적으로 설명해 보세요.');await a('/api/interviews/'+i.id+'/hide',{});
 assert.equal((await a('/api/interviews')).body.length,0);assert.equal((await p('/api/professor/students')).body[0].count,1);assert.equal((await admin('/api/interviews')).body.length,1);
 await a('/api/consent',{granted:false});assert.equal((await p('/api/interviews/'+i.id)).status,403);assert.equal((await p('/api/professor/students')).body.length,0);assert.equal((await b('/api/interviews/'+i.id+'/feedback',{text:'bad'})).status,403);
 }finally{await app.close();}});
test('HTTP: 음성 미보관·보관 접근권한·인식 실패 시 초안 보존',async()=>{const provider=createProvider({},true);let fail=false;provider.transcribe=async()=>{if(fail)throw new Error('secret-provider-error');return '최초 음성 인식 결과';};const {app,client}=await harness(provider);try{const a=await client('student-a'),b=await client('student-b'),admin=await client('admin');const q=(await a('/api/questions')).body[0];
 for(const saveAudio of [false,true]) {let i=(await a('/api/interviews',{requestId:crypto.randomUUID(),mode:'basic',saveAudio,questionIds:[q.id]})).body;const base='/api/interviews/'+i.id;const t=i.turns[0];
  let r=await a(base+'/transcribe?turn='+t.id,Buffer.from('test audio fixture'),{raw:true});assert.equal(r.status,200);i=r.body;assert.equal(i.turns[0].originalTranscript,'최초 음성 인식 결과');
  if(saveAudio){assert.ok(i.turns[0].audioId);assert.equal((await b('/api/audio/'+i.turns[0].audioId)).status,403);assert.equal((await admin('/api/audio/'+i.turns[0].audioId)).status,200);}else{assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM audio WHERE interview=?').get(i.id).n,0);}
  fail=true;r=await a(base+'/transcribe?turn='+t.id,Buffer.from('again'),{raw:true});assert.equal(r.status,500);assert.ok(!r.body.error.includes('secret'));assert.equal((await a(base)).body.turns[0].draft,'최초 음성 인식 결과');fail=false;
  const done=await a(base+'/answer',{turnId:t.id,text:'학생이 수정한 최종 답변',version:i.turns[0].draftVersion,skipped:false});assert.equal(done.body.turns[0].answer.originalTranscript,'최초 음성 인식 결과');assert.equal(done.body.turns[0].answer.editedText,'학생이 수정한 최종 답변');
 }
 }finally{await app.close();}});
test('HTTP: CSV 일괄 등록은 오류 전체 거부·재요청 중복 없음',async()=>{const {app,client}=await harness();try{const admin=await client('admin');const csv='text,category,source,example\n새 질문,공통,테스트,true';const before=app.store.questions().length;assert.equal((await admin('/api/admin/csv-import',{csv:csv+'\n오류,,,false'})).status,400);assert.equal(app.store.questions().length,before);assert.equal((await admin('/api/admin/csv-import',{csv})).body.added,1);assert.equal((await admin('/api/admin/csv-import',{csv})).body.added,0);}finally{await app.close();}});
test('운영 모드 개발 로그인·모의 AI 차단, 기본 서버에 개발 로그인 없음',async()=>{await assert.rejects(createApp({env:{NODE_ENV:'production',APP_ORIGIN:'https://example.test'},dev:true,dbPath:':memory:'}),{status:500});const {app,client}=await harness(undefined,false);try{const guest=await client();assert.equal((await guest('/auth/dev',{id:'dev-admin'})).status,404);assert.equal((await guest('/auth/google')).status,503);app.store.addUser('dev-admin','old@test','이전 개발 관리자','admin');app.store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update('old-dev-token').digest('hex'),'dev-admin','old-csrf',Date.now()+10000);assert.equal((await guest('/api/me',undefined,{headers:{Cookie:'sid=old-dev-token'}})).status,401);}finally{await app.close();}});
