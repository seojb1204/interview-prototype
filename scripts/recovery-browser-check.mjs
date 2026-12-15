// Browser/network failure injection is confined to the synthetic localhost app.
// No real microphones, accounts, service credentials or remote storage.
import assert from 'node:assert/strict';
import { createProvider } from '../provider.mjs';
import { startQaApp } from './qa-app.mjs';
import { localChrome,localPage,failOnce,loseReplyOnce } from './qa-browser.mjs';

if (!process.env.FFMPEG_PATH) throw Error('Set FFMPEG_PATH for the real microphone and video processing path');
const provider = createProvider({},true);
provider.status.voice = 'mock';
const transcript = '먼저 두 승객이 요청한 내용을 확인하고 동료에게 도움을 요청하겠습니다.';
let calls = 0, fail = false, evaluations = 0;
provider.transcribe = async bytes => {
  calls++;
  assert.ok(bytes.length > 1000);
  if (fail) { fail = false; throw Error('Injected speech recognition failure'); }
  return transcript;
};
const evaluate = provider.evaluate;
provider.evaluate = async interview => {
  evaluations++;
  if (evaluations === 1) throw Error('Injected evaluation failure');
  return evaluate(interview);
};

function instrumentDevices() {
  Object.defineProperty(navigator,'userAgent',{configurable:true,value:'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile'});
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const test = window.testDevices = { tracks:[], deny:false };
  navigator.mediaDevices.getUserMedia = async options => {
    if (test.deny) throw new DOMException('Synthetic denial','NotAllowedError');
    if (test.hold) await new Promise(resolve => { test.release = resolve; });
    const stream = await get(options);
    test.tracks.push(...stream.getTracks());
    return stream;
  };
}

async function assertClosed(page) {
  assert.equal(await page.evaluate(() => window.testDevices.tracks.filter(t => t.readyState === 'live').length),0);
}
const app = await startQaApp({ provider,seed:false });
let browser, s, page;
const step = text => console.log('OK · ' + text);
const waitText = (selector,text) => page.locator(selector).filter({ hasText:text }).first().waitFor();
const review = () => page.waitForFunction(() => document.querySelector('#text-answer[open] #answer-text')?.value &&
  !document.querySelector('#answer-text').disabled);
const waitQuestion = number => waitText('.question-head .badge','원질문 ' + number + ' /');
const waitAnswer = () => page.waitForFunction(() =>
  document.querySelector('[data-action="voice-start"]:not([hidden]):not(:disabled)'));
const currentId = () => page.url().split('/').at(-1);
const current = () => app.store.get(currentId());
const count = path => s.requests.filter(r => r.endsWith('/' + path)).length;

async function settings({ prep=0,seconds=90,video=true,review=true,saveAudio=true } = {}) {
  await s.click('면접 시작하기');
  await s.wait('#prepare-seconds');
  await page.locator('#prepare-seconds').fill(String(prep));
  await page.locator('#answer-seconds').fill(String(seconds));
  if (video) await page.locator('[name=recordVideo]').check();
  if (review) await page.locator('[name=reviewTranscript]').check();
  if (saveAudio) await page.locator('[name=saveAudio]').check();
  await page.locator('[name=sharingNotice]').check();
}
async function record(ms=1600) {
  await s.click('녹음 시작');
  await s.button('녹음 종료').waitFor();
  await page.waitForTimeout(ms);
}

async function recordedInterview() {
  await settings();
  await page.evaluate(() => { window.testDevices.deny = true; });
  await s.click('시작 전 카메라·마이크 점검');
  await waitText('#test-message','오버레이');
  await page.evaluate(() => { window.testDevices.deny = false; });
  await s.click('점검 다시 시도');
  await page.waitForFunction(() => document.querySelector('#test-preview')?.videoWidth > 0);
  assert.equal(count('voice-begin') + count('video-begin'),0);
  await s.click('점검 종료');
  await assertClosed(page);
  step('시작 전 권한 거부, 점검 재시도, 전송 없음, 장치 종료');
  await failOnce(page,'**/prepare');
  await s.click('면접 시작하기 →');
  await s.button('시간 다시 확인').waitFor();
  assert.equal(await s.button('녹음 시작').isDisabled(),true);
  await s.click('시간 다시 확인');
  await waitAnswer();
  await page.evaluate(() => { window.testDevices.deny = true; });
  await s.click('녹음 시작');
  await waitText('#practice-status','오버레이');
  assert.equal(count('voice-begin'),0);
  await page.evaluate(() => { window.testDevices.deny = false; });
  const before = await page.evaluate(() => {
    window.testDevices.hold = true;
    return window.testDevices.tracks.length;
  });
  await s.click('녹음 다시 시도');
  await s.click('녹음 준비 취소');
  assert.doesNotMatch(await page.locator('#practice-status').innerText(),/오버레이/);
  await waitAnswer();
  await page.evaluate(() => {
    window.testDevices.hold = false;
    window.testDevices.release();
  });
  await page.waitForFunction(n => window.testDevices.tracks.length > n,before);
  await assertClosed(page);
  assert.equal(count('voice-begin'),0);
  step('문항 준비 오류 재시도, 권한 거부, 지연된 허용 취소 후 장치 반환');

  await loseReplyOnce(page,'**/voice-begin');
  await loseReplyOnce(page,/\/video-chunk\?/);
  await loseReplyOnce(page,'**/voice-finish');
  await record();
  await s.screenshot('capture-390');
  const stop = await s.button('녹음 종료').boundingBox();
  assert.ok(stop.y >= 0 && stop.y + stop.height <= 844);
  await s.click('녹음 종료');
  await s.button('다시 시도').waitFor();
  await assertClosed(page);
  assert.equal(calls,0,'영상 전송을 확인하기 전 인식 요청 금지');
  await s.screenshot('retry-390');
  await s.click('다시 시도');
  await page.waitForFunction(() => document.querySelector('#practice-status')?.innerText.includes('연결할 수 없습니다'));
  assert.equal(calls,1);
  await s.click('다시 시도');
  await review();
  assert.equal(calls,1,'이미 성공한 인식을 재요청하면 안 됩니다.');
  assert.equal(count('video-finish'),1);
  const answer = page.locator('#answer-text');
  assert.equal(await answer.inputValue(),transcript);
  const edited = '먼저 긴급한 요청부터 확인하고, 기다리는 승객에게 예상 시간을 안내하겠습니다.';
  await loseReplyOnce(page,'**/draft');
  await answer.fill(edited);
  await waitText('#save-state','저장됨');
  await loseReplyOnce(page,'**/answer');
  await s.click('답변 완료 →');
  await waitQuestion(2);
  assert.equal(current().turns[0].answer.originalTranscript,transcript);
  assert.equal(current().turns[0].answer.text,edited);
  assert.equal(current().turns[0].speechAnalysis.syllables,transcript.match(/[가-힣]/g).length);
  assert.ok(current().turns[0].video.key);
  step('녹음 시작·영상 조각·음성 인식·글 저장·제출 응답 유실과 중복 방지');

  await waitAnswer();
  await page.locator('#background-mode').selectOption('blur');
  await failOnce(page,'**/video-finish');
  await record();
  await s.click('녹음 종료');
  await s.button('영상 제외하고 제출').waitFor();
  s.confirm();
  await s.click('영상 제외하고 제출');
  await review();
  await s.click('답변 완료 →');
  await waitQuestion(3);
  assert.ok(!current().turns[1].video && current().turns[1].audioId);
  await assertClosed(page);
  step('영상 저장 실패 후 명시적인 음성만 제출');

  await waitAnswer();
  await page.locator('#skip-camera').check();
  await record(1800);
  await page.evaluate(() => {
    const mic = window.testDevices.tracks.find(t => t.readyState === 'live' && t.kind === 'audio');
    mic.stop();
    mic.dispatchEvent(new Event('ended'));
  });
  await s.button('녹음한 구간 제출').waitFor();
  assert.equal(calls,2);
  await s.click('녹음한 구간 제출');
  await review();
  await s.click('답변 완료 →');
  await waitQuestion(4);
  assert.equal(current().turns[2].answer.text,transcript);
  assert.equal(calls,3);
  step('마이크 트랙 종료 시 부분 녹음 자동 제출 방지와 선택 제출');

  await waitAnswer();
  await record(1100);
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{ value:true,configurable:true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await s.button('녹음한 구간 제출').waitFor();
  await assertClosed(page);
  assert.equal(calls,3);
  s.confirm();
  await s.click('녹음 버리고 텍스트로 답변');
  await waitAnswer();
  await s.click('건너뛰기');
  await waitQuestion(5);
  assert.ok(!current().turns[3].video && current().turns[3].answer.skipped);
  step('화면 전환 이벤트 모의, 명시적 폐기, 남은 시간 내 건너뛰기');

  await waitAnswer();
  fail = true;
  await record();
  await s.click('녹음 종료');
  await s.button('다시 시도').waitFor();
  assert.equal(calls,4);
  await page.reload();
  await waitText('#practice-status','전송이 끝난 녹음');
  await s.click('다시 시도');
  await review();
  await s.click('답변 완료 →');
  await s.button('면접 종료하고 평가 받기').waitFor();
  assert.equal(calls,5);
  await s.click('면접 종료하고 평가 받기');
  await s.click('평가 재시도');
  await s.wait('.score');
  assert.equal(evaluations,2);
  assert.equal(current().revision,5);
  assert.equal(current().result.score,60);
  assert.equal(current().result.mock,true);
  assert.equal(current().result.inputVersion,5);
  assert.equal(await page.locator('.recorded-video').count(),2);
  assert.equal(await page.locator('audio').count(),4);
  assert.equal(s.requests.filter(x => /GET .*\/(video|audio)\//.test(x)).length,0,'미디어는 재생할 때만 요청');
  step('인식 실패 후 새로고침과 재시도, 평가 재시도, 모의 60점, 미디어 지연 로딩');
  return current();
}

async function pastReview(completed) {
  const teacher = await localPage(browser,app.origin);
  const other = await localPage(browser,app.origin);
  const turn = completed.turns[0];
  const endpoint = app.origin + '/api/interviews/' + completed.id;
  const result = endpoint + '/video/' + turn.id;
  const audio = app.origin + '/api/audio/' + turn.audioId;
  await teacher.login('교수자');
  await other.login('학생 B');
  await teacher.click('학생별 활동');
  await teacher.click('미작성 1건');
  await teacher.click('결과 보기');
  await teacher.wait('#question-0');
  const data = await (await teacher.page.request.get(endpoint)).json();
  assert.ok(data.turns[0].video.available);
  assert.ok(!JSON.stringify(data).includes(turn.video.key),'교수자용 인터뷰 응답에 비공개 키 포함 금지');
  assert.ok(!JSON.stringify(data).includes(turn.voice.id),'교수자용 인터뷰 응답에 녹음 시도 ID 포함 금지');
  for (const url of [result,audio]) {
    assert.equal((await other.page.request.get(url)).status(),403);
    const partial = await teacher.page.request.get(url,{ headers:{ Range:'bytes=0-31' } });
    assert.equal(partial.status(),206);
    assert.equal((await partial.body()).length,32);
    assert.equal(partial.headers()['cache-control'],'no-store');
  }
  const video = teacher.page.locator('#question-0 video');
  assert.equal(await video.getAttribute('preload'),'none');
  await video.evaluate(v => v.play());
  await teacher.page.waitForFunction(() => document.querySelector('#question-0 video').currentTime > .12);
  await teacher.page.locator('#question-0 .play-rate').selectOption('1.5');
  assert.equal(await video.evaluate(v => v.playbackRate),1.5);
  await teacher.page.locator('#question-0 [data-by="-5"]').click();
  await video.evaluate(v => v.pause());
  await teacher.page.locator('#question-0 audio').evaluate(a => a.play());
  await teacher.page.waitForFunction(() => document.querySelector('#question-0 audio').currentTime > .05);
  await teacher.page.locator('#question-0 audio').evaluate(a => a.pause());
  await teacher.page.locator('#question-0 .media').evaluate(panel => panel.scrollIntoView({ block:'center' }));
  await teacher.screenshot('teacher-playback');
  assert.equal(await teacher.button('영상 삭제').count(),0);
  await teacher.click('피드백 작성·수정');
  await teacher.page.locator('#feedback').fill('합성 면접입니다. 요청을 확인하는 문장을 한 번 더 연습해 보세요.');
  await teacher.click('피드백 저장');
  await teacher.wait('.comment');
  await s.click('나의 연습 기록');
  await s.click('결과 보기');
  await s.click('교수자 피드백 1개');
  await waitText('#comments','한 번 더 연습');
  const remove = page.locator('#question-0 [data-action="video-delete"]');
  s.confirm(false);
  await remove.click();
  assert.ok(app.store.get(completed.id).turns[0].video.key);
  s.confirm();
  await remove.click();
  await waitText('#question-0 .media','삭제된 영상');
  assert.equal((await teacher.page.request.get(result)).status(),404);
  assert.equal((await teacher.page.request.get(audio)).status(),200);
  assert.equal(current().result.score,60);
  assert.equal(current().turns[0].answer.text,turn.answer.text);
  assert.equal(await page.locator('#question-0 video').count(),0);
  assert.equal(await page.locator('.recorded-video').count(),1);
  await other.click('로그아웃');
  await other.login('관리자');
  await other.click('결과 보기');
  await other.wait('#question-4 video');
  other.confirm();
  await other.click('영상 삭제');
  await other.page.locator('#question-4 video').waitFor({ state:'detached' });
  assert.equal(current().turns[4].video.deleted,true);
  teacher.check();
  other.check();
  await teacher.context.close();
  await other.context.close();
  step('교수자 배속 재생·Range·글 피드백, 학생 기록 재조회·삭제, 관리자 삭제, 타 학생 차단');
}

async function timerRecovery() {
  await page.setViewportSize({ width:820,height:980 });
  await settings({ prep:2,seconds:10,video:false,review:false,saveAudio:false });
  await s.click('면접 시작하기 →');
  await waitText('#practice-clock','준비');
  assert.ok(await s.button('녹음 시작').isDisabled());
  const deadline = current().turns[0].clock.deadline;
  await page.reload();
  await waitAnswer();
  assert.equal(current().turns[0].clock.deadline,deadline);
  await page.locator('#text-answer summary').click();
  await page.locator('#answer-text').fill('마감 전 서버 저장 내용');
  await waitText('#save-state','저장됨');
  await failOnce(page,'**/expire');
  await s.button('시간 다시 확인').waitFor();
  await s.screenshot('expired-820');
  assert.ok(await page.locator('#answer-text').isDisabled());
  await s.click('시간 다시 확인');
  await waitQuestion(2);
  assert.equal(current().turns[0].answer.text,'마감 전 서버 저장 내용');
  assert.equal(current().turns[0].clock.deadline,deadline);
  step('준비 중 잠금, 새로고침 마감 유지, 시간 종료 요청 실패와 복구');
  await waitAnswer();
  await record(1500);
  const before = calls;
  await page.reload();
  await waitText('#practice-status','이전 녹음이 중단');
  assert.equal(await s.button('다시 시도').count(),0);
  s.confirm();
  await s.click('녹음 버리고 텍스트로 답변');
  await waitAnswer();
  assert.equal(calls,before);
  await page.locator('#answer-text').fill('중단 뒤 텍스트로 진행');
  await s.click('답변 완료 →');
  await waitQuestion(3);
  assert.equal(current().turns[1].answer.text,'중단 뒤 텍스트로 진행');
  assert.equal(current().turns[1].voice.status,'discarded');
  step('녹음 도중 새로고침 후 불완전한 파일 자동 제출 방지');
  await waitAnswer();
  await record(1000);
  await waitQuestion(4);
  assert.equal(current().turns[2].answer.text,transcript);
  assert.equal(current().turns[2].audioId,undefined);
  assert.equal(calls,before + 1);
  await assertClosed(page);
  step('녹음 자동 종료와 제출, 별도 음성 미보관');
}

async function releaseOnNavigation() {
  await settings({ review:false });
  await s.click('면접 시작하기 →');
  await waitAnswer();
  await page.locator('#background-mode').selectOption('office');
  await s.click('카메라·마이크 점검');
  await waitText('#camera-status','카메라');
  await s.click('연습실 홈');
  await s.wait('.hero');
  await assertClosed(page);
  const activeId = app.store.summaries(app.store.user('dev-student-a')).at(-1).id;
  await s.click('이어서 연습하기 →');
  await waitAnswer();
  assert.equal(currentId(),activeId);
  await s.click('카메라·마이크 점검');
  await waitText('#camera-status','카메라');
  await s.click('로그아웃');
  await s.button('학생 A').waitFor();
  await assertClosed(page);
  step('미리보기에서 홈 이동과 로그아웃 시 모든 장치 해제');
}
try {
  browser = await localChrome();
  s = await localPage(browser,app.origin,{ viewport:{width:390,height:844},hasTouch:true,isMobile:true });
  page = s.page;
  page.setDefaultTimeout(14000);
  await page.addInitScript(instrumentDevices);
  await page.evaluate(instrumentDevices);
  await s.login('학생 A');
  if (process.argv.includes('--permissions-only')) {
    await settings();
    await s.click('면접 시작하기 →');
    await waitAnswer();
    const deadline = current().turns[0].clock.deadline;
    const draft = '제가 먼저 요청을 확인하겠습니다.';
    await page.locator('#text-answer').evaluate(el => { el.open = true; });
    await page.locator('#answer-text').fill(draft);
    await page.evaluate(() => { window.testDevices.deny = true; });
    await s.click('카메라·마이크 점검');
    await waitText('#camera-status','오버레이');
    await page.evaluate(() => { window.testDevices.deny = false; });
    await s.click('점검 다시 시도');
    await page.waitForFunction(() => document.querySelector('#camera-preview')?.videoWidth > 0);
    assert.doesNotMatch(await page.locator('#camera-status').innerText(),/오버레이/);
    assert.equal(await page.locator('#answer-text').inputValue(),draft);
    assert.equal(current().turns[0].clock.deadline,deadline);
    assert.equal(count('voice-begin') + count('video-begin'),0);
    step('미리보기 권한 재시도 후 초안과 기존 마감 유지, 녹음·영상 전송 없음');
  } else {
    const completed = await recordedInterview();
    await pastReview(completed);
    await timerRecovery();
    await releaseOnNavigation();
  }
  s.check();
  console.log(JSON.stringify({ passed:true,mockTranscripts:calls,mockEvaluations:evaluations }));
} catch (error) {
  if (page) {
    console.log((await page.locator('main').innerText()).slice(0,850),s.errors);
    console.log(s.requests.slice(-12));
    await s.screenshot('recovery-error');
  }
  throw error;
} finally {
  await browser?.close();
  await app.close();
}
