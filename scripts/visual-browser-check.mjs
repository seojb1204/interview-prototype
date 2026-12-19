// Fake devices, independent browser contexts and local media storage.
// --native feeds a known synthetic Y4M camera into Chrome's MediaRecorder.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startQaApp } from './qa-app.mjs';
import { localPage,localChrome } from './qa-browser.mjs';
import { createProvider } from '../provider.mjs';
import { summarizeVisual } from '../visual-feedback.mjs';
import { makeClip,engine } from './visual-fixture.mjs';

const native=process.argv.includes('--native');
const folder=await mkdtemp(join(tmpdir(),'myinterview-qa-camera-'));
const held=Promise.withResolvers(), uploaded=Promise.withResolvers();
let app,browser,reads=0;
try {
  const extra=[];
  const real=native ? await engine() : null;
  if (native) {
    const file=join(folder,'synthetic.y4m');
    makeClip(file,'change');
    extra.push('--use-file-for-fake-video-capture='+file);
  }
  const provider={...createProvider({},true),async transcribe(){
    return '첫 비행에 긴장한 승객에게 안내문을 드리고, 비행 중 궁금한 점이 없는지 확인하겠습니다.';
  }};
  provider.status.voice='mock';
  const visualAnalyzer=async(file,video,signal)=>{
    uploaded.resolve();
    const report=native ? await real(file,video,signal) :
      summarizeVisual(Array(8).fill([.18,.34,.04,2,3]),1,8);
    await held.promise;
    return report;
  };
  app=await startQaApp({seed:false,provider,visualAnalyzer});
  const objects=app.store.visuals.objects, get=objects.get.bind(objects);
  objects.get=(key,range,signal)=>{if (signal) reads++;return get(key,range,signal);};
  const {origin}=app;
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  browser=await localChrome(extra);
  const mobile=await localPage(browser,origin,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const teacher=await localPage(browser,origin),admin=await localPage(browser,origin),other=await localPage(browser,origin);
  await mobile.login('학생 A');
  await teacher.login('교수자');
  await admin.login('관리자');
  await other.login('학생 B');
  await mobile.click('면접 시작하기');
  const page=mobile.page;
  await page.locator('#airline').selectOption('ZE');
  await page.locator('#prepare-seconds').fill('0');
  await page.locator('[name=recordVideo]').check();
  await page.locator('[name=saveAudio]').check();
  assert.match(await page.locator('#setup-form').innerText(),/구도와 고개/);
  await mobile.click('면접 시작하기 →');
  await mobile.wait('.question');
  await mobile.click('녹음 시작');
  await mobile.button('녹음 종료').waitFor();
  await page.waitForTimeout(native ? 11600 : 4500);
  await mobile.click('녹음 종료');
  await mobile.button('면접 종료하고 평가 받기').waitFor({timeout:15000});
  const id=page.url().split('/').at(-1);
  const api=origin+'/api/interviews/'+id;
  const read=async(client,url=api)=>{const r=await client.page.request.get(url); assert.equal(r.status(),200); return r.json();};
  await Promise.race([uploaded.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('not scheduled')),8000).unref())]);
  for (const client of [mobile,teacher,admin]) {
    assert.deepEqual(await read(client,api+'/camera'),{});
    assert.equal((await read(client)).camera,undefined);
  }
  assert.equal((await other.page.request.get(api+'/camera')).status(),403);
  await mobile.click('면접 종료하고 평가 받기');
  await mobile.wait('#camera-overview');
  assert.match(await page.locator('#camera-overview').innerText(),/분석 중/);
  const grade=(await read(mobile)).result.score;
  await teacher.click('면접 기록');
  await teacher.click('결과 보기');
  const pg=teacher.page,field=pg.locator('#feedback');
  await field.fill('이 문장은 분석이 끝나도 유지되어야 합니다.');
  await pg.locator('.recorded-video').evaluate(v=>{v.dataset.same='yes';});
  held.resolve();
  await Promise.all([page,pg].map(p=>p.locator('.camera-metrics').waitFor({timeout:20000})));
  const i=await read(mobile), turn=i.turns[0],report=i.camera[turn.id];
  assert.equal(reads,1);
  assert.equal(i.result.score,grade);
  assert.equal(report.status,'ready');
  assert.ok(!('key' in turn.video));
  assert.ok(report.metrics.some(m=>m.span));
  const adminReport=await read(admin,api+'/camera');
  assert.deepEqual(adminReport,i.camera);
  assert.deepEqual((await read(teacher)).camera,i.camera);
  assert.ok(!/attemptId|mediaKey|landmarks|attempts|objectKey/.test(JSON.stringify(adminReport)));
  assert.equal(await field.inputValue(),'이 문장은 분석이 끝나도 유지되어야 합니다.');
  assert.equal(await pg.locator('.recorded-video').getAttribute('data-same'),'yes');
  assert.equal(await teacher.button('영상 삭제').count(),0);
  await teacher.click('영상 피드백 보기');
  await teacher.screenshot('camera-professor-1280');
  await mobile.click('영상 피드백 보기');
  await mobile.screenshot('camera-student-390');
  const seek=page.locator('.camera-report [data-video]').first();
  const at=Number(await seek.getAttribute('data-at'));
  if (native) assert.equal(await page.locator('.camera-report [data-video]').count(),2);
  await page.locator('audio').evaluate(a=>a.play());
  await seek.click();
  await page.waitForFunction(at=>{
    const v=document.querySelector('.recorded-video');
    return !v.paused && v.currentTime>=at && document.querySelector('audio').paused;
  },at);
  assert.ok(await page.locator('.recorded-video').evaluate(v=>v.getBoundingClientRect().top>=0 && v.getBoundingClientRect().bottom<=innerHeight));
  await page.locator('video').first().evaluate(v=>v.pause());
  await page.reload();
  await mobile.wait('.camera-metrics');
  assert.equal(reads,1);
  mobile.confirm();
  await mobile.click('영상 삭제');
  await page.locator('.camera-report').waitFor({state:'detached'});
  assert.equal(await page.locator('.camera-overview:visible').count(),0);
  assert.deepEqual(await read(teacher,api+'/camera'),{});
  assert.equal((await teacher.page.request.get(api+'/video/'+turn.id)).status(),404);
  const after=await read(mobile);
  assert.equal(after.result.score,grade);
  assert.ok(after.turns[0].audioId && after.turns[0].answer.text);
  assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM visual_jobs').get().n,0);
  for(const ctx of [teacher,mobile,admin,other]) ctx.check();
  console.log(JSON.stringify({native,reads,score:report.score,samples:report.total,valid:report.valid,at,
    onlyAfterCompletion:true,roleChecks:true,savedDraft:true,removedWithVideo:true}));
} finally {
  held.resolve();
  await browser?.close();
  await app?.close();
  await rm(folder,{recursive:true,force:true});
}
