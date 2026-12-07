import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createApp} from '../server.mjs';
if(!process.argv.includes('--live'))throw Error('--live required');
const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const origin=`http://127.0.0.1:${port}`,app=await createApp({env:{...process.env,NODE_ENV:'test',APP_ORIGIN:origin},dbPath:':memory:',dev:true});
await new Promise(r=>app.server.listen(port,'127.0.0.1',r));let cookie='',csrf='';
async function api(path,data){const r=await fetch(origin+path,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];const b=await r.json();assert.ok(r.ok,JSON.stringify(b));return b;}
const report={synthetic:true,checks:[],model:process.env.AI_MODEL};
try{
 await api('/auth/dev',{id:'dev-student-a'});csrf=(await api('/api/me')).csrf;
 let i=await api('/api/interviews',{requestId:crypto.randomUUID(),mode:'followup',saveAudio:false,airline:'LJ',questionStyle:'variant'});const id=i.id;
 assert.equal(i.turns.length,5);assert.ok(i.turns.every(t=>!t.metadata&&!t.source));
 const root=i.turns[0].id;let followups=0;
 while(i.turns.find(t=>!t.answer)?.id===root||i.turns.find(t=>!t.answer)?.parent===root){
  const t=i.turns.find(t=>!t.answer);i=await api(`/api/interviews/${id}/answer`,{turnId:t.id,text:'팀 행사 안내를 맡았을 때 요청을 먼저 확인하고 긴급도를 설명했습니다. 저는 동료에게 필요한 정보를 전달해 역할을 나누었고 이후 해결 여부를 확인했습니다.',skipped:false,version:t.draftVersion});
  if(i.status==='followup_failed'){i=await api(`/api/interviews/${id}/followup`,{});followups=i.turns.filter(t=>t.parent===root).length;assert.ok(followups<=3);}
 }
 while(i.turns.some(t=>!t.answer)){const t=i.turns.find(t=>!t.answer);i=await api(`/api/interviews/${id}/answer`,{turnId:t.id,text:'',skipped:true,version:t.draftVersion});}
 i=await api(`/api/interviews/${id}/evaluate`,{});assert.equal(i.status,'complete');assert.equal(i.result.unit,'root-group');assert.equal(i.result.items.length,5);assert.equal(i.result.items.filter(x=>x.status==='unanswered'&&x.score===0).length,4);
 const expected=Math.round(i.result.items.reduce((n,x)=>n+x.score,0)/5);assert.equal(i.result.score,expected);
 assert.deepEqual((await api(`/api/interviews/${id}/evaluate`,{})).result,i.result);
 report.checks=['five-questions','student-source-hidden','adaptive-followup-max-three','grouped-five-results','four-unanswered-zero','repeat-result-preserved'];report.followups=followups;report.result=i.result;console.log(JSON.stringify({passed:true,checks:report.checks,followups,score:i.result.score}));
}finally{await app.close();await mkdir(new URL('../test-results/bank/',import.meta.url),{recursive:true});await writeFile(new URL('../test-results/bank/live.json',import.meta.url),JSON.stringify(report,null,2));}
