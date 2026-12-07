import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createProvider,validateEvaluation} from '../provider.mjs';
import {BANK_POLICY,POLICY} from '../policy.mjs';
if(!process.argv.includes('--live'))throw Error('Explicit --live required');
const question='다른 승객도 도움을 요청하는데 한 승객이 본인에게만 계속 요청하면 어떻게 하겠습니까?';
const short='요청 내용을 먼저 확인하겠습니다. 다른 승객의 긴급한 요청이 있으면 우선순위를 설명하고 동료에게 필요한 정보를 전달해 도움을 부탁하겠습니다. 이후 요청이 해결됐는지 다시 확인하겠습니다.';
const cases=[
 ['short',short],['repeated',short+' '+short],
 ['vague','저는 누구보다 친절하고 항상 고객을 최우선으로 생각합니다. 끝까지 최선을 다해 모든 고객을 만족시키겠습니다.'],
 ['unrelated','어제 축구를 봤습니다. 좋아하는 팀이 이겨서 좋았습니다. 주말에도 축구만 볼 생각입니다.'],
 ['blank',''],['supplemented','요청 내용을 먼저 확인하겠습니다.']
];
function fixture(settings){return {settings,revision:7,turns:[...cases.map(([id,text])=>({id,question,category:'상황',parent:null,answer:{text,skipped:!text}})),{id:'tail',parent:'supplemented',question:'다른 요청과 협력은 어떻게 하겠습니까?',category:'상황',answer:{text:'다른 승객의 긴급한 요청이 있으면 우선순위를 설명하고 동료에게 필요한 정보를 전달해 도움을 부탁하겠습니다. 이후 요청이 해결됐는지 다시 확인하겠습니다.',skipped:false}}]};}
const p=createProvider(process.env),report={model:process.env.AI_MODEL,synthetic:true,startedAt:new Date().toISOString(),runs:[],calls:[],checks:[]};
const actualFetch=globalThis.fetch;
globalThis.fetch=async(url,opts)=>{const begin=Date.now(),r=await actualFetch(url,opts);if(new URL(url).hostname==='api.openai.com'){const json=await r.clone().json().catch(()=>({}));report.calls.push({status:r.status,ms:Date.now()-begin,usage:json.usage});}return r;};
try{
 for(let n=0;n<3;n++){
  const results=await Promise.all([POLICY,BANK_POLICY].map(async settings=>{const i=fixture(settings),raw=await p.evaluate(i);report.raw ||= [];report.raw.push({run:n+1,version:settings.rubricVersion,result:raw});try{return validateEvaluation(raw,i);}catch(e){if(settings===POLICY)return {validationFailed:true,error:e.message,items:raw.items};throw e;}}));
  report.runs.push({old:results[0],improved:results[1]});
  console.log(JSON.stringify({run:n+1,old:results[0].validationFailed?'existing-validation-failure':results[0].score,improved:results[1].items.map(x=>({id:x.turnId,score:x.score}))}));
 }
 const check=(name,ok)=>{report.checks.push({name,passed:ok});};
 const scores=id=>report.runs.map(r=>r.improved.items.find(x=>x.turnId===id).score);
 check('unanswered-zero',scores('blank').every(x=>x===0));
 check('unrelated-zero',scores('unrelated').every(x=>x===0));
 check('specific-beats-vague',scores('short').every((s,n)=>s>scores('vague')[n]));
 check('repetition-no-bonus-over-five',scores('short').every((s,n)=>Math.abs(s-scores('repeated')[n])<=5));
 check('followup-equivalent-within-five',scores('short').every((s,n)=>Math.abs(s-scores('supplemented')[n])<=5));
 check('repeat-range-within-five',cases.every(([id])=>Math.max(...scores(id))-Math.min(...scores(id))<=5));
 const i=fixture(BANK_POLICY);i.settings={...BANK_POLICY,airline:'LJ'};
 const adequate={...i,turns:[i.turns[0]]};const f=await p.followup(adequate,adequate.turns[0]);
 check('followup-contract',typeof f.done==='boolean' && typeof f.question==='string' && (f.done?f.question==='':f.question.trim().length>0));report.followup=f;
 console.log(JSON.stringify({checks:report.checks}));assert.ok(report.checks.every(x=>x.passed),'Quality checks failed; inspect report before deployment');
}finally{globalThis.fetch=actualFetch;await mkdir(new URL('../test-results/quality/',import.meta.url),{recursive:true});await writeFile(new URL('../test-results/quality/report.json',import.meta.url),JSON.stringify(report,null,2));}
