import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { createProvider } from '../provider.mjs';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';

async function harness(provider,dev=true) {
  // Let Windows choose an available port; random ports can hit OS exclusions.
  const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));
  const port=reservation.address().port;await new Promise(r=>reservation.close(r));
  const origin=`http://127.0.0.1:${port}`;
  const app=await createApp({env:{APP_ORIGIN:origin},dbPath:':memory:',dev,provider:provider||createProvider({},true)});
  await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
  async function client(id){let cookie='',csrf='';
    async function call(url,data,extra={}) {const raw=extra.raw;const response=await fetch(origin+url,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf,...(data===undefined?{}:{'Content-Type':raw?'audio/webm':'application/json'}),...extra.headers},body:data===undefined?undefined:raw?data:JSON.stringify(data)});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const type=response.headers.get('content-type');const body=type?.includes('application/json')?await response.json():await response.text();return {status:response.status,body,headers:response.headers};}
    if(id){assert.equal((await call('/auth/dev',{id:'dev-'+id})).status,200);csrf=(await call('/api/me')).body.csrf;}
    return call;
  }
  return {app,client,origin};
}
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
 for(const saveAudio of [false,true]) {let i=(await a('/api/interviews',{requestId:crypto.randomUUID(),mode:'basic',saveAudio,externalConsent:true,questionIds:[q.id]})).body;const base='/api/interviews/'+i.id;const t=i.turns[0];
  let r=await a(base+'/transcribe?turn='+t.id,Buffer.from('test audio fixture'),{raw:true});assert.equal(r.status,200);i=r.body;assert.equal(i.turns[0].originalTranscript,'최초 음성 인식 결과');
  if(saveAudio){assert.ok(i.turns[0].audioId);assert.equal((await b('/api/audio/'+i.turns[0].audioId)).status,403);assert.equal((await admin('/api/audio/'+i.turns[0].audioId)).status,200);}else{assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM audio WHERE interview=?').get(i.id).n,0);}
  fail=true;r=await a(base+'/transcribe?turn='+t.id,Buffer.from('again'),{raw:true});assert.equal(r.status,500);assert.ok(!r.body.error.includes('secret'));assert.equal((await a(base)).body.turns[0].draft,'최초 음성 인식 결과');fail=false;
  const done=await a(base+'/answer',{turnId:t.id,text:'학생이 수정한 최종 답변',version:i.turns[0].draftVersion,skipped:false});assert.equal(done.body.turns[0].answer.originalTranscript,'최초 음성 인식 결과');assert.equal(done.body.turns[0].answer.editedText,'학생이 수정한 최종 답변');
 }
 }finally{await app.close();}});
test('HTTP: CSV 일괄 등록은 오류 전체 거부·재요청 중복 없음',async()=>{const {app,client}=await harness();try{const admin=await client('admin');const csv='text,category,source,example\n새 질문,공통,테스트,true';const before=app.store.questions().length;assert.equal((await admin('/api/admin/csv-import',{csv:csv+'\n오류,,,false'})).status,400);assert.equal(app.store.questions().length,before);assert.equal((await admin('/api/admin/csv-import',{csv})).body.added,1);assert.equal((await admin('/api/admin/csv-import',{csv})).body.added,0);}finally{await app.close();}});
test('운영 모드 개발 로그인·모의 AI 차단, 기본 서버에 개발 로그인 없음',async()=>{await assert.rejects(createApp({env:{NODE_ENV:'production',APP_ORIGIN:'https://example.test'},dev:true,dbPath:':memory:'}),{status:500});const {app,client}=await harness(undefined,false);try{const guest=await client();assert.equal((await guest('/auth/dev',{id:'dev-admin'})).status,404);assert.equal((await guest('/auth/google')).status,503);app.store.addUser('dev-admin','old@test','이전 개발 관리자','admin');app.store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update('old-dev-token').digest('hex'),'dev-admin','old-csrf',Date.now()+10000);assert.equal((await guest('/api/me',undefined,{headers:{Cookie:'sid=old-dev-token'}})).status,401);}finally{await app.close();}});
