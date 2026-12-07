import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createApp} from '../server.mjs';
import {createProvider} from '../provider.mjs';

if(!process.argv.includes('--live'))throw new Error('Explicit --live is required for real API calls.');
if(!process.env.OPENAI_API_KEY)throw new Error('OPENAI_API_KEY is required.');
const audioDir=new URL('../test-results/live/',import.meta.url);
await (await import('node:fs/promises')).mkdir(audioDir,{recursive:true});
const realFetch=globalThis.fetch;
const calls=[];
globalThis.fetch=async(url,options)=>{
 const started=Date.now();const r=await realFetch(url,options);
 if(['api.openai.com','api.groq.com'].includes(new URL(url).hostname)){
  const entry={host:new URL(url).hostname,path:new URL(url).pathname,status:r.status,ms:Date.now()-started};
  if(!r.ok){const d=await r.clone().json().catch(()=>({}));entry.code=/^[a-z_0-9-]+$/i.test(d.error?.code||'')?d.error.code:'unknown';}
  calls.push(entry);console.log(JSON.stringify(entry));
 }
 return r;
};
const fixture=new URL('sample-ko.wav',audioDir);
if(process.argv.includes('--make-audio')){
 const r=await fetch('https://api.openai.com/v1/audio/speech',{method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:'gpt-4o-mini-tts',voice:'alloy',input:'팀 과제에서 의견이 달랐을 때 저는 각자의 의견을 듣고 역할을 나누었습니다. 그 결과 발표를 기한 안에 마쳤습니다.',instructions:'한국어로 명확하게 읽으세요.',response_format:'wav'}),signal:AbortSignal.timeout(60000)});
 assert.equal(r.status,200,'Synthetic fixture creation failed');await writeFile(fixture,Buffer.from(await r.arrayBuffer()));process.exit(0);
}
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const origin=`http://127.0.0.1:${port}`;
// This isolated loopback/in-memory harness must not inherit production login restrictions.
const app=await createApp({env:{...process.env,NODE_ENV:'test',APP_ORIGIN:origin},dbPath:':memory:',dev:true,provider:createProvider(process.env)});
await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
let cookie='',csrf='';
async function api(path,data,mime){const r=await fetch(origin+path,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf,...(data===undefined?{}:{'Content-Type':mime||'application/json'})},body:data===undefined?undefined:mime?data:JSON.stringify(data)});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];const body=await r.json();assert.ok(r.ok,JSON.stringify(body));return body;}
const report={models:{text:process.env.AI_MODEL,speech:process.env.TRANSCRIPTION_MODEL,speechProvider:process.env.TRANSCRIPTION_PROVIDER||process.env.AI_PROVIDER},syntheticAudio:true,checks:[],calls};
try{
 await api('/auth/dev',{id:'dev-student-a'});csrf=(await api('/api/me')).csrf;
 const qs=await api('/api/questions');
 let i=await api('/api/interviews',{requestId:crypto.randomUUID(),mode:'followup',saveAudio:false,questionIds:[qs[0].id]});
 const base='/api/interviews/'+i.id;
 for(const [ext,mime] of [['wav','audio/wav'],['webm','audio/webm'],['mp4','audio/mp4']]){
  const bytes=await readFile(new URL('sample-ko.'+ext,audioDir));
  i=await api(base+'/transcribe?turn='+i.turns[0].id,bytes,mime);
  const transcript=i.turns[0].originalTranscript;
  assert.ok(transcript.includes('의견')&&transcript.includes('역할')&&transcript.includes('발표'),transcript);
  assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM audio WHERE interview=?').get(i.id).n,0);
  report.checks.push({name:'transcribe-'+ext,passed:true,transcript});
 }
 i=await api(base+'/answer',{turnId:i.turns[0].id,text:i.turns[0].draft,version:i.turns[0].draftVersion,skipped:false});
 i=await api(base+'/followup',{});
 assert.equal(i.status,'active');assert.equal(i.turns.length,2);assert.equal(i.turns[1].source,'AI 생성 질문 · 실제 기출 아님');
 report.checks.push({name:'followup',passed:true,question:i.turns[1].question});
 i=await api(base+'/answer',{turnId:i.turns[1].id,text:'',version:0,skipped:true});
 i=await api(base+'/evaluate',{});
 assert.equal(i.status,'complete');assert.ok(!i.result.mock);assert.equal(i.result.items.find(x=>x.turnId===i.turns[1].id).score,0);
 report.checks.push({name:'evaluation',passed:true,score:i.result.score,items:i.result.items,summary:i.result.summary});
 const before=calls.length;await api(base+'/evaluate',{});assert.equal(calls.length,before);
 report.checks.push({name:'completed-evaluation-no-repeat-api',passed:true});
 const speechHost=process.env.TRANSCRIPTION_PROVIDER==='groq'?'api.groq.com':'api.openai.com';
 assert.equal(calls.filter(c=>c.path.endsWith('/audio/transcriptions')&&c.host===speechHost&&c.status===200).length,3);
 assert.equal(calls.filter(c=>c.path==='/v1/responses'&&c.host==='api.openai.com'&&c.status===200).length,2);
 console.log(JSON.stringify({checks:report.checks.map(x=>({name:x.name,passed:x.passed})),calls}));
}finally{await writeFile(new URL('live-report.json',audioDir),JSON.stringify(report,null,2));await app.close();}
