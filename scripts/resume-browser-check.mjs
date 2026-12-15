// Additional recovery checks on data generated during this process.
// Chrome's fake inputs, real MediaRecorders, local FFmpeg and in-memory stores.
import assert from 'node:assert/strict';
import { createProvider } from '../provider.mjs';
import { startQaApp } from './qa-app.mjs';
import { localChrome,localPage,failOnce } from './qa-browser.mjs';

if (!process.env.FFMPEG_PATH) throw Error('Set FFMPEG_PATH');
const provider = createProvider({},true);
provider.status.voice = 'mock';
let calls = 0;
provider.transcribe = async () => '테스트 답변 ' + ++calls;
const app = await startQaApp({ seed:false,provider });
const ok = text => console.log('OK · ' + text);
const textAt = (p,selector,text) => p.locator(selector).filter({ hasText:text }).first().waitFor();
const question = (p,n) => textAt(p,'.question-head .badge','원질문 ' + n + ' /');
const ready = p => p.locator('[data-action="voice-start"]:not([hidden]):not(:disabled)').waitFor();
const answer = p => p.locator('#answer-text');
const saved = p => textAt(p,'#save-state','서버에 저장됨');
const button = (p,name) => p.getByRole('button',{ name,exact:true });
const showText = async p => {
  await ready(p);
  if (!await answer(p).isVisible()) await p.locator('#text-answer summary').click();
};
let browser,s,page,second;
const record = async () => {
  await s.click('녹음 시작');
  await s.button('녹음 종료').waitFor();
  await page.waitForTimeout(1400);
};
const assertClosed = async () => {
  assert.equal(await page.evaluate(() => window.testTracks.filter(t => t.readyState === 'live').length),0);
};
const current = () => app.store.get(page.url().split('/').at(-1));

async function cameraAndOffline() {
  await page.evaluate(() => {
    window.testTracks = [];
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async args => {
      const stream = await get(args);
      window.testTracks.push(...stream.getTracks());
      return stream;
    };
  });
  await s.click('면접 시작하기');
  await page.locator('#prepare-seconds').fill('0');
  await page.locator('#answer-seconds').fill('120');
  for (const name of ['sharingNotice','recordVideo','reviewTranscript']) {
    await page.locator('input[name='+name+']').check();
  }
  await s.click('면접 시작하기 →');
  await ready(page);
  const deadline = current().turns[0].clock.deadline;
  await failOnce(page,'**/models/selfie_segmenter.tflite');
  await page.locator('#background-mode').selectOption('blur');
  await s.click('카메라·마이크 점검');
  await textAt(page,'#camera-status','배경 처리');
  assert.equal(await page.locator('#background-mode').inputValue(),'blur');
  assert.equal(await page.locator('#camera-preview').isVisible(),false);
  assert.ok(!current().turns[0].voice);
  assert.ok(!s.requests.some(r => r.endsWith('/video-begin')));
  await assertClosed();
  ok('효과 모델 실패 시 원본 영상 자동 저장 없이 장치 반환');

  await page.locator('#background-mode').selectOption('original');
  await record();
  await page.evaluate(() => {
    const camera = window.testTracks.find(t => t.kind === 'video' && t.readyState === 'live');
    camera.stop();
    camera.dispatchEvent(new Event('ended'));
  });
  await s.button('녹음한 구간 제출').waitFor();
  await assertClosed();
  assert.equal(calls,0);
  s.confirm();
  await s.click('녹음 버리고 텍스트로 답변');
  await ready(page);
  assert.ok(!current().turns[0].video);
  ok('카메라 트랙 종료 후 자동 제출 없이 명시적으로 폐기');

  await record();
  await s.context.setOffline(true);
  await page.waitForTimeout(1400);
  await s.click('녹음 종료');
  await s.button('다시 시도').waitFor();
  await assertClosed();
  assert.equal(calls,0);
  assert.equal(current().turns[0].answer,null);
  const actions = await page.locator('.retry-actions button:visible').allTextContents();
  assert.equal(actions[0],'다시 시도');
  s.confirm(false);
  await s.click('다시 녹음');
  await s.button('다시 시도').waitFor();
  await s.screenshot('offline-390');
  await s.context.setOffline(false);
  await s.click('다시 시도');
  await page.waitForFunction(() => document.querySelector('#answer-text')?.value === '테스트 답변 1');
  await ready(page);
  const previous = current().turns[0];
  assert.ok(previous.video?.key);
  assert.equal(calls,1);
  assert.equal(previous.clock.deadline,deadline);
  ok('Chrome 오프라인 전환 중 영상·음성 중단과 재접속 후 같은 녹음 저장');

  await page.locator('#skip-camera').check();
  let warning;
  page.once('dialog',async d => { warning = d.message(); await d.dismiss(); });
  await s.click('녹음 시작');
  await ready(page);
  assert.match(warning,/이전 영상이 삭제/);
  assert.equal(current().turns[0].video.key,previous.video.key);
  s.confirm();
  await record();
  await failOnce(page,'**/video-delete');
  await s.click('녹음 종료');
  await s.button('다시 시도').waitFor();
  assert.equal(current().turns[0].video.key,previous.video.key);
  assert.equal(calls,1);
  await s.click('다시 시도');
  await page.waitForFunction(() => document.querySelector('#answer-text')?.value === '테스트 답변 2');
  await ready(page);
  await s.click('답변 완료 →');
  await question(page,2);
  const updated = current().turns[0];
  assert.equal(updated.answer.text,'테스트 답변 2');
  assert.equal(updated.video.deleted,true);
  assert.equal(updated.clock.deadline,deadline);
  const video = '/api/interviews/' + current().id + '/video/' + updated.id;
  assert.equal((await page.request.get(app.origin + video)).status(),404);
  ok('인식문 확인 단계 재녹음 취소, 영상 삭제 오류, 중복 인식 없는 음성만 교체');
}

async function conflict() {
  await showText(page);
  await s.context.setOffline(true);
  await answer(page).fill('연결이 끊긴 동안 작성했습니다.');
  await textAt(page,'#save-state','저장 실패');
  assert.equal(current().turns[1].draft,'');
  await s.context.setOffline(false);
  await saved(page);
  assert.equal(current().turns[1].draft,await answer(page).inputValue());
  ok('연결 복구 시 재입력 없이 텍스트 초안 저장');

  second = await s.context.newPage();
  second.on('pageerror',error => s.errors.push(error.message));
  await second.goto(page.url());
  await showText(second);
  const draftA = '먼저 요청하신 내용을 확인하겠습니다.';
  const draftB = '동료에게 도움을 요청하겠습니다.';
  await answer(page).fill(draftA);
  await saved(page);
  await answer(second).fill(draftB);
  await textAt(second,'#draft-conflict',draftA);
  assert.equal(await answer(second).inputValue(),draftB);
  assert.equal(current().turns[1].draft,draftA);
  await button(second,'연습실 홈').click();
  await textAt(second,'#draft-conflict',draftA);
  assert.equal(await answer(second).inputValue(),draftB);
  second.once('dialog',dialog => dialog.accept());
  await button(second,'이 창의 글로 저장').click();
  await saved(second);
  assert.equal(current().turns[1].draft,draftB);
  await answer(page).fill('첫 번째 창에서 다른 내용을 적습니다.');
  await textAt(page,'#draft-conflict',draftB);
  await page.locator('#draft-conflict').evaluate(el => el.scrollIntoView({block:'end'}));
  assert.equal(await page.locator('#toast').isVisible(),false);
  await s.screenshot('draft-conflict-390');
  s.confirm();
  await s.click('저장된 내용 불러오기');
  await page.waitForFunction(text => document.querySelector('#answer-text')?.value === text,draftB);
  await ready(page);
  assert.equal(await answer(page).inputValue(),draftB);
  ok('다른 창의 초안과 비교 후 선택한 버전만 저장하고 서버 기록 불러오기');

  await answer(second).fill('확정한 두 번째 창의 답변입니다.');
  await button(second,'답변 완료 →').click();
  await question(second,3);
  await s.click('답변 완료 →');
  await textAt(page,'#draft-conflict','이미 제출');
  assert.equal(await answer(page).inputValue(),draftB);
  assert.equal(await s.button('이 창의 글로 저장').count(),0);
  assert.equal(current().turns[1].answer.text,'확정한 두 번째 창의 답변입니다.');
  s.confirm();
  await s.click('저장된 내용 불러오기');
  await question(page,3);
  await second.close();
  ok('먼저 확정한 답변을 변경하지 않고 다른 창에 실제 제출 결과 표시');
}

async function clock() {
  await s.click('면접 시작하기');
  await page.locator('#prepare-seconds').fill('0');
  await page.locator('#answer-seconds').fill('10');
  await page.locator('[name=sharingNotice]').check();
  await s.click('면접 시작하기 →');
  await showText(page);
  await answer(page).fill('절전 직전의 초안입니다.');
  await saved(page);
  const end = current().turns[0].clock.deadline;
  await page.evaluate(() => {
    const now = performance.now();
    Object.defineProperty(performance,'now',{ configurable:true,value:() => now });
    Object.defineProperty(document,'hidden',{ configurable:true,value:true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(Math.max(0,end-Date.now())+250);
  assert.ok(!current().turns[0].answer);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await question(page,2);
  await page.evaluate(() => { delete performance.now; });
  assert.equal(current().turns[0].answer.text,'절전 직전의 초안입니다.');
  assert.equal(current().turns[0].clock.deadline,end);
  ok('절전 중 브라우저 시계 정지 모의, 돌아올 때 서버 마감 시각과 초안 확인');
}

try {
  browser = await localChrome();
  s = await localPage(browser,app.origin,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page = s.page;
  page.setDefaultTimeout(14000);
  await s.login('학생 A');
  await cameraAndOffline();
  await conflict();
  await clock();
  s.check();
  console.log(JSON.stringify({ passed:true,transcriptions:calls }));
} catch (error) {
  if (s) {
    console.log((await page.locator('main').innerText()).slice(0,900),s.errors,s.requests.slice(-10));
    await s.screenshot('resume-error');
  }
  throw error;
} finally {
  await browser?.close();
  await app.close();
}
