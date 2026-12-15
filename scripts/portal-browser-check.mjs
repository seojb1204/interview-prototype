// Test the complete portal round trip without connecting to any identity,
// model or storage service. Only generated records and capture signals are used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { startQaApp } from './qa-app.mjs';
import { localChrome } from './qa-browser.mjs';
import { createProvider } from '../provider.mjs';
import { installSignal } from '../fixtures/av-signal.js';

const pending = new Map(), sessions = new Set(), problems = [], visits = [];
const testBroker = async (url,options) => {
  const payload=JSON.parse(options.body), op=new URL(url).pathname.split('/').at(-1);
  if (op === 'exchange') {
    const row=pending.get(payload.code);
    assert.equal(createHash('sha256').update(payload.verifier).digest('base64url'),row.challenge);
    pending.delete(payload.code);
    return Response.json({sub:row.id,sid:crypto.randomUUID(),email:row.id+'@example.test',name:row.id==='learner'?'가상 학생':'가상 교수',
      ttl:row.remember ? 2592000 : 28800});
  }
  if (op==='bind') sessions.add(payload.local);
  if (op==='logout') sessions.delete(payload.local);
  return Response.json({active:sessions.has(payload.local)});
};
const provider=createProvider({},true);
provider.status.voice='mock';
provider.transcribe=async ()=>'요청을 확인하고 담당자와 협력했습니다.';
const app=await startQaApp({seed:false,provider,testBroker});
app.store.addUser('google-coach','coach@example.test','가상 교수','professor');
const {origin}=app;
const browser=await localChrome();
await mkdir('test-results/portal',{recursive:true});

async function screen(id, mobile) {
  const context=await browser.newContext({permissions:['camera','microphone'],locale:'ko-KR',isMobile:mobile,
    hasTouch:mobile,viewport:mobile?{width:390,height:844}:{width:1280,height:900}});
  await context.route('**/*',async route=>{
    const start=new URL(route.request().url());
    if (start.origin!==origin) {
      if (['blob:','data:'].includes(start.protocol)) return route.continue();
      problems.push('Unexpected external destination');
      return route.abort();
    }
    if (start.pathname!=='/auth/google') return route.continue();
    // Redirect targets can bypass Playwright route handlers. Stop at the
    // application's 303 and answer the broker challenge entirely in process.
    const response=await route.fetch({maxRedirects:0});
    assert.equal(response.status(),303);
    const u=new URL(response.headers().location);
    if(u.origin!=='https://portal.example.test'||u.pathname!=='/dongseol/authorize') {
      problems.push('Unexpected external destination');
      return route.abort();
    }
    const q=u.searchParams,passive=q.get('passive')==='1',remember=q.get('remember')==='1';
    const back=new URL(origin+'/auth/google/callback');
    back.searchParams.set('state',q.get('state'));
    visits.push({id,passive,remember});
    if(!passive) {
      const code=crypto.randomUUID();
      pending.set(code,{id,remember,challenge:q.get('code_challenge')});
      back.searchParams.set('code',code);
    }
    return route.fulfill({response,headers:{...response.headers(),location:back.href}});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>problems.push(error.message));
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const snap=async name=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:'test-results/portal/'+name+'.png',animations:'disabled'});
  };
  await page.goto(origin);
  await page.waitForURL(origin+'/?ds=checked');
  await page.getByRole('link',{name:'Google로 로그인 →'}).waitFor();
  if(mobile) await snap('login-390');
  await page.locator(mobile?'a[href="/auth/google?remember=1"]':'a[href="/auth/google"]').click();
  await page.getByRole('button',{name:'로그아웃'}).waitFor();
  // The Playwright URL filter hides Secure cookies on an HTTP loopback.
  // Chromium accepts them on loopback and sends them to the server.
  const cookies=await context.cookies();
  assert.equal((await page.evaluate(async()=> (await fetch('/api/me')).status)),200);
  assert.ok(cookies.find(c=>c.name==='__Host-ds_interview'&&c.httpOnly&&c.secure));
  assert.equal(cookies.some(c=>c.name==='__Host-ds_flow'),false);
  assert.equal(await page.locator('a[data-action="hub"]').count(),1);
  return {click,page,snap,context};
}
try{
  const s=await screen('learner',true);
  const p=await screen('coach',false);
  await s.page.evaluate(installSignal);
  await s.click('나의 연습 기록');
  await s.page.locator('#record-query').waitFor();
  await s.page.goBack();
  await s.page.waitForFunction(()=>location.hash==='#home' && document.querySelector('.hero'));
  await s.page.goForward();
  await s.page.locator('#record-query').waitFor();
  await s.click('면접 시작하기');
  await s.page.locator('#prepare-seconds').fill('0');
  await s.page.locator('#answer-seconds').fill('90');
  for (const name of ['sharingNotice','recordVideo','saveAudio']) await s.page.locator('input[name='+name+']').check();
  await s.click('면접 시작하기 →');
  await s.page.locator('#practice-clock').waitFor();
  const id=s.page.url().split('/').at(-1);
  await s.click('녹음 시작');
  await s.page.getByRole('button',{name:'녹음 종료',exact:true}).waitFor();
  await s.page.goBack();
  await s.page.waitForURL('**/#interview/'+id);
  await s.page.getByText('녹음을 제출하거나 버린 뒤 이동하세요.',{exact:true}).waitFor();
  await s.snap('recording-390');
  await s.page.waitForTimeout(3400);
  await s.click('녹음 종료');
  await s.page.getByText('저장된 답변 1개 확인',{exact:true}).waitFor();
  assert.equal(await s.page.locator('#toast').isVisible(),false);
  for(let n=2;n<=5;n++){
    const area=s.page.locator('#answer-text');
    await s.page.locator('#text-answer:not([open]) > summary').click({timeout:800}).catch(()=>{});
    await area.fill('면접 연습용 합성 답변 '+n+'번입니다.');
    await s.click('답변 완료 →');
    await s.page.getByText('저장된 답변 '+n+'개 확인',{exact:true}).waitFor();
  }
  await s.click('면접 종료하고 평가 받기');
  await s.page.locator('#comments').waitFor();
  await s.snap('review-390');
  const row=app.store.get(id);
  assert.equal(row.status,'complete');
  assert.ok(row.turns[0].audioId && row.turns[0].video.key);
  await p.click('면접 기록');
  await p.click('결과 보기');
  await p.click('피드백 작성·수정');
  const video=p.page.locator('video.recorded-video').first();
  await video.evaluate(async v=>{v.muted=true; await v.play()});
  await p.page.waitForFunction(()=>document.querySelector('video.recorded-video').currentTime>.1);
  await video.evaluate(v=>v.pause());
  await p.page.locator('#feedback').fill('다음에는 처리 결과를 덧붙여 주세요.');
  p.page.once('dialog',dialog=>dialog.dismiss());
  await p.page.goBack();
  await p.page.waitForURL('**/#interview/'+id);
  assert.ok((await p.page.locator('#feedback').inputValue()).includes('처리 결과'));
  await p.click('피드백 저장');
  await p.page.waitForSelector('.comment');
  await p.snap('review-professor');
  await s.click('나의 연습 기록');
  await s.click('결과 보기');
  assert.match(await s.page.locator('#comments').innerText(),/처리 결과/);
  await s.click('로그아웃');
  await s.page.waitForURL('**/?ds=expired');
  assert.equal((await s.context.request.get(origin+'/api/me')).status(),401);
  sessions.clear();
  await p.page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await p.page.waitForURL('**/?ds=expired');
  assert.equal(await p.page.locator('#feedback').count(),0);
  assert.deepEqual(problems,[]);
  assert.equal(visits.length,4);
  console.log(JSON.stringify({passed:true,chrome:browser.version(),visits,realMediaRecorder:true,
    screens:['390x844','1280x900'],roleFlow:'student-record-submit-teacher-play-comment-student-return-logout',
    auth:'simulated broker',providers:'mock',storage:'local',externalRequests:0}));
} finally {
  await browser.close();
  await app.close();
}
