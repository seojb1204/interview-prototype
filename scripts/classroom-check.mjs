import {strict as assert} from 'node:assert';
// Real loopback HTTP, local object store + FFmpeg, mocked transcription and AI.
// Optional --seconds=90 or --seconds=600 also exercises the private audio spool.
import {localChrome,localPage} from './qa-browser.mjs';
import {compileGrounded} from '../grounded-evaluation.mjs';
import {CODES} from '../rubric.mjs';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {limitedHost,sample} from './classroom-host.mjs';
import {makeClip} from './visual-fixture.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startQaApp} from './qa-app.mjs';
import {createProvider} from '../provider.mjs';
const seconds=Number(process.argv.find(x=>x.startsWith('--seconds='))?.slice(10)||3);
assert.ok([3,90,600].includes(seconds));
const ffmpeg=process.env.FFMPEG_PATH;
assert.ok(ffmpeg);
const limited=process.argv.includes('--linux-limit'),vision=process.argv.includes('--vision');
const rounds=process.argv.includes('--two-rounds')?2:1;
if (rounds===2) assert.ok(vision && limited);
if(vision)assert.ok(limited && seconds>=90);
assert.ok(!(limited && process.argv.includes('--browser')));
const media = (video,source) => execFileSync(ffmpeg, ['-loglevel','error','-nostdin',
  ...(source ? ['-stream_loop','-1','-i',source] : video ? ['-f','lavfi','-i','testsrc2=size=320x180:rate=12'] : []),
  '-f','lavfi','-i','sine=frequency=570:sample_rate=48000','-t',String(seconds),
  ...(source ? ['-filter_threads','1','-vf','scale=960:540','-r','20'] : []),
  ...(video ? ['-c:v','libvpx','-deadline','realtime','-b:v',source?'450k':'80k','-threads','1'] : []),
  '-c:a','libopus','-b:a','48k','-f','webm','pipe:1'],{windowsHide:true,maxBuffer:64*1024*1024});
function sampleVideo(){
  if (!vision) return media(true);
  const dir=mkdtempSync(join(tmpdir(),'mi-class-')),clip=join(dir,'source.webm');
  try { makeClip(clip,'change');return media(true,clip); }
  finally {rmSync(dir,{recursive:true,force:true});}
}
const video=sampleVideo(), audio=media(false);
let asr=0;
const provider={...createProvider({},true),async transcribe(){asr++;await delay(85);return sample;}};
provider.status.voice='mock';
const app=limited ? await limitedHost(vision,rounds) : await startQaApp({seed:false,media:true,provider,ffmpeg});
const host=app.origin;
assert.equal(new URL(host).hostname,'127.0.0.1');
const http=globalThis.fetch;
globalThis.fetch=(url,options)=>{assert.equal(new URL(url).origin,host);return http(url,options)};
const summary={students:15,seconds,synthetic:true,audioBytes:audio.length,videoBytes:video.length};
async function client(id){
 let cookie='',token='';
 const api=async(path,body,expected=[200],headers={})=>{
  const r=await fetch(host+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Origin:host,Cookie:cookie,'X-CSRF-Token':token,'Content-Type':'application/json',...headers},
    body:Buffer.isBuffer(body)?body:JSON.stringify(body)});
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
  const data=r.headers.get('content-type')?.includes('application/json')?await r.json():Buffer.from(await r.arrayBuffer());
  if(!expected.includes(r.status))throw Error(path.split('?')[0]+' HTTP '+r.status+' '+data?.error);
  return {data,status:r.status};
 };
 await api('/auth/dev',{id});
 token=(await api('/api/me')).data.csrf;
 return api;
}
async function student(n,round=1) {
  const id='dev-case-'+n;
  app.store?.addUser(id,'case'+n+'@example.test','합성'+n,'student');
  const api=await client(id);
  const i=(await api('/api/interviews',{airline:'ZE',questionStyle:'application',mode:'basic',requestId:'request-'+n+'-'+round,saveAudio:true,practice:{video:true,prepareSeconds:0,answerSeconds:Math.max(90,seconds)}},[201])).data;
  const path='/api/interviews/'+i.id+'/',turnId=i.turns[0].id;
  const time=(await api(path+'prepare',{turnId})).data.interview.turns[0].clock.deadline;
  return {api,path,turnId,time};
}
async function submit(people) {
 const begin=async p=>{
  const {turnId,api,path}=p;
  const voice=(await api(path+'voice-begin',{turnId})).data;
  assert.equal(voice.turns[0].clock.deadline,p.time);
  const attemptId=p.attemptId=voice.turns[0].voice.id;
  const res=await api(path+'video-begin',{turnId,attemptId,mime:'video/webm',background:'original'},[200]);
  p.uploadId=res.data.uploadId;
  return true;
 };
 const before=performance.now();
 await Promise.all(people.map(begin));
 summary.started=(summary.started||0)+people.length;
 async function chunks(p,prefix,bytes,type) {
  let seq=0;
  for (let pos=0;pos<bytes.length;pos+=256*1024){
    await p.api(p.path+prefix+'&seq='+seq,bytes.subarray(pos,pos+256*1024),[200],{'Content-Type':type+'/webm'});
    seq++;
  }
  return seq;
 }
 await Promise.all(people.map(async p=>{
  [p.videoParts,p.audioParts]=await Promise.all([
   chunks(p,'video-chunk?upload='+p.uploadId,video,'video'),
   chunks(p,'voice-chunk?turn='+p.turnId+'&attempt='+p.attemptId,audio,'audio')
  ]);
 }));
 summary.submittedBytes=(summary.submittedBytes||0)+people.length*(video.length+audio.length);
 const finish=async(p,action,params)=>{
   let r=await p.api(p.path+action,{...params,waitForMedia:true},[200,202]);
   while (r.status===202){
     assert.ok(r.data.mediaTicket);
     r=await p.api(p.path+action,{mediaTicket:r.data.mediaTicket},[200,202]);
   }
 };
 await Promise.all(people.map(p=>finish(p,'video-finish',{uploadId:p.uploadId,parts:p.videoParts,duration:seconds})));
 await Promise.all(people.map(p=>finish(p,'voice-finish',{turnId:p.turnId,attemptId:p.attemptId,parts:p.audioParts})));
 summary.finishMs=Math.round(performance.now()-before);
 if (rounds>1) (summary.roundMs ??= []).push(summary.finishMs);
 summary.manualRetries=0;
 const prof=await client('dev-professor');
 let sessions=0,reviews=0,blocked=0;
 for(const [index,p] of people.entries()){
  const row=(await p.api(p.path+'evaluate',{})).data;
  assert.equal(row.status,'complete');assert.equal(row.result.items.length,1);
  const t=row.turns[0];assert.equal(t.answer.text,sample);assert.ok(t.video.available&&t.audioId);
  sessions++;
  const suffix=p.path+'video/'+t.id;
  const range=await prof(suffix,undefined,[206],{Range:'bytes=100-199'});
  assert.equal(range.data.length,100);reviews++;
  await people[(index+1)%people.length].api(suffix,undefined,[403]);blocked++;
 }
 if (!limited) assert.equal(asr,15);
 Object.assign(summary,{asrMockCalls:limited?undefined:asr,savedAndEvaluated:(summary.savedAndEvaluated||0)+sessions,
   professorRead206:(summary.professorRead206||0)+reviews,otherStudentDenied403:(summary.otherStudentDenied403||0)+blocked});
 return before;
}
try {
 const people=[];
 let before;
 for(let round=1;round<=rounds;round++) {
   const group=await Promise.all(Array.from({length:15},(_,n)=>student(n,round)));
   const start=await submit(group);
   before??=start;
   people.push(...group);
   if (round<rounds) {
     const first=(await group[0].api(group[0].path+'camera')).data;
     assert.equal(first[group[0].turnId]?.status,'pending');
     summary.overlap=true;
   }
 }
 if (!limited) summary.peakNodeKiB=process.resourceUsage().maxRSS;
 if (vision) {
   const pending=new Set(people);
   const elapsed=[],latencies=[];
   while(pending.size){
     for (const p of pending){
       const t=performance.now();
       const result=(await p.api(p.path+'camera')).data[p.turnId];
       latencies.push(performance.now()-t);
       assert.ok(result && ['pending','ready'].includes(result.status),JSON.stringify(result));
       if(result.status==='ready'){
         assert.ok(result.metrics.length>=2);
         pending.delete(p);
         elapsed.push(Math.round(performance.now()-before));
       }
     }
     assert.ok(performance.now()-before<1200000,'Analysis timeout');
     if(pending.size)await delay(1000);
   }
   latencies.sort((a,b)=>a-b);
   summary.analysis={ready:elapsed.length,firstMs:elapsed[0],lastMs:elapsed.at(-1),
     pollP95Ms:Math.round(latencies[Math.floor(latencies.length*.95)]),maxPollMs:Math.round(latencies.at(-1))};
 }
 if(process.argv.includes('--browser')) {
   const browser=await localChrome();
   try {
    // Hold every admission lease before requesting a new timed question.
    const holders=await Promise.all(Array.from({length:20},(_,n)=>student(100+n)));
    const s=await localPage(browser,host,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const pg=s.page;
    provider.transcribe=async()=>'승객을 늘 친절하게 대하고 최선을 다하겠습니다.';
    provider.evaluate=async i=>{
      const raw={items:[{turnId:i.turns[0].id,status:'answered',observations:[
        {answerIndex:1,quote:i.turns[0].answer.text,checks:CODES}],conflicts:[]}]};
      return {...compileGrounded(raw,i),mock:true};
    };
    await s.login('학생 A');
    const setup=async()=>{
      await s.click('면접 시작하기');
      await pg.locator('#airline').selectOption('ZE');
      await pg.locator('#prepare-seconds').fill('0');
      assert.equal(await pg.locator('[name=sharingNotice]').count(),0);
      await pg.locator('input[name=recordVideo]').check();
      const wait=pg.waitForResponse(r=>r.url().endsWith('/prepare')&&r.status()===429);
      await s.click('면접 시작하기 →');
      await wait;
      await s.button('영상 없이 시작').waitFor();
      assert.equal(await pg.locator('#skip-camera').isVisible(),false);
      assert.equal(await pg.locator('.question').isVisible(),false);
      const id=pg.url().split('/').at(-1);
      assert.equal(app.store.get(id).turns[0].clock,undefined);
      return id;
    };
    const id=await setup();
    await s.screenshot('classroom-wait-390');
    await pg.waitForTimeout(900);
    const available=Date.now();
    await holders[0].api(holders[0].path+'answer',{turnId:holders[0].turnId,version:0,skipped:true,text:''});
    await s.wait('.question');
    const {answerAt,deadline}=app.store.get(id).turns[0].clock;
    assert.ok(answerAt>=available);
    assert.equal(deadline-answerAt,90000);
    await s.click('녹음 시작');
    await s.button('녹음 종료').waitFor();
    await pg.waitForTimeout(1700);
    await s.click('녹음 종료');
    await s.click('면접 종료하고 평가 받기');
    await s.wait('.review-pending');
    assert.equal(await pg.locator('.score').count(),0);
    assert.ok(!/100점|100 \/ 100/.test(await pg.locator('main').innerText()));
    await s.screenshot('classroom-held-390');
    const p=await localPage(browser,host);
    await p.login('교수자');
    await p.click('면접 기록');
    await p.page.locator('#record-category').selectOption('review');
    const row=p.page.locator('.record');
    assert.equal(await row.count(),1);
    assert.ok((await row.innerText()).includes('AI 평가 검토 필요'));
    assert.equal(await row.locator('.row-score').count(),0);
    await p.click('결과 보기');
    await p.wait('.review-pending');
    await p.screenshot('classroom-professor-1280');
    await student(200);
    const omitted=await setup();
    await s.click('영상 없이 시작');
    await s.wait('.question');
    await s.button('녹음 시작').waitFor();
    assert.equal(app.store.get(omitted).turns[0].omitVideo,true);
    assert.equal(await pg.locator('#skip-camera').count(),0);
    await s.click('녹음 시작');
    await s.button('녹음 종료').waitFor();
    await pg.waitForTimeout(1500);
    await s.click('녹음 종료');
    await s.button('면접 종료하고 평가 받기').waitFor();
    assert.ok(app.store.get(omitted).turns[0].answer.text);
    for(const surface of [s,p])surface.check();
    summary.ui={noLostTime:true,audioOnly:true,gradeHeld:true,reviewFilter:true};
   } finally {await browser.close()}
 }
 console.log(JSON.stringify(summary));
} finally {await app.close();}
