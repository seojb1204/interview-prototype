// Local Chrome only. No real accounts, data, AI calls or external resources.
import assert from 'node:assert/strict';
import { startQaApp } from './qa-app.mjs';
import { localChrome, localPage } from './qa-browser.mjs';
import { createProvider, validateEvaluation } from '../provider.mjs';
import { compileGrounded } from '../grounded-evaluation.mjs';
import { applicationGuide } from '../application-questions.mjs';

const observation = '저는 이스타항공에서 친근함을 떠올립니다.';
const suggestion = '첫 비행을 하는 어린이에게 기념 엽서를 건네는 서비스를 제안합니다.';
const provider = { ...createProvider({},true), async evaluate(i) {
  const items = [{ turnId:i.turns[0].id, status:'answered', conflicts:[], observations:[
    { answerIndex:1, quote:observation, checks:['I2','E2'] },
    { answerIndex:1, quote:suggestion, checks:['I1','S1'] }
  ] }];
  return { ...validateEvaluation(compileGrounded({items},i),i), mock:true };
} };

async function verify(app,browser) {
  const s = await localPage(browser,app.origin,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const {page} = s;
  await s.login('학생 A');
  await s.click('면접 시작하기');
  const company = page.locator('#airline'), style = page.locator('#question-style');
  const total = page.locator('#time-total');
  await company.waitFor();
  await page.locator('#prepare-seconds').fill('0');
  assert.equal(await style.inputValue(),'mixed');
  for (const [code,n] of Object.entries({KE:3,OZ:4,'7C':4,LJ:4,RS:1,BX:3,YP:2,ZE:1})) {
    await company.selectOption(code);
    if (['KE','OZ','7C','LJ'].includes(code)) await style.selectOption('application');
    else assert.equal(await style.locator('option').count(),1);
    assert.equal(await style.inputValue(),'application');
    assert.equal(await style.locator('option:checked').innerText(),'서류 기출 기반 · '+n+'문항');
    assert.ok((await total.innerText()).startsWith('원질문 '+n+'개'));
  }
  await company.selectOption('EK');
  assert.equal(await style.inputValue(),'mixed');
  assert.equal(await style.locator('option[value=application]').count(),0);
  assert.match(await total.innerText(),/원질문 5개/);
  await company.selectOption('legacy');
  assert.equal(await style.isVisible(),false);
  await company.selectOption('ZE');
  assert.equal(await total.innerText(),'원질문 1개 · 최대 1분 30초');
  await s.screenshot('application-setup-390');
  await page.locator('input[name=sharingNotice]').check();
  await s.click('면접 시작하기 →');
  await s.wait('.question');
  assert.match(await page.locator('.question-head').innerText(),/2026 3차 · 서류 기출 기반/);
  const question = await page.locator('.question').innerText();
  assert.match(question,/이스타항공/);
  if (!await page.locator('#text-answer').evaluate(el => el.open)) await page.locator('#text-answer summary').click();
  await page.locator('#answer-text').fill(observation+' '+suggestion);
  await s.click('답변 완료 →');
  await s.click('면접 종료하고 평가 받기');
  await s.wait('.review-question');
  assert.equal(await page.locator('.review-question').count(),1);
  const intent = applicationGuide('bank-app-ZE-26-3-1').intent;
  assert.ok((await page.locator('#question-0').innerText()).includes(intent));
  await page.locator('#question-0').evaluate(el => el.scrollIntoView({block:'start'}));
  await s.screenshot('application-feedback-390');
  await s.click('이 질문부터 다시 연습');
  await s.wait('.repeat-preview');
  assert.equal(await page.locator('.repeat-preview blockquote').innerText(),question);
  assert.match(await total.innerText(),/원질문 1개/);

  const p = await localPage(browser,app.origin);
  await p.login('교수자');
  await p.click('면접 기록');
  const query = p.page.locator('#record-query');
  await query.fill('대한항공');
  assert.equal(await p.page.locator('.record').count(),0);
  await query.fill('이스타항공 서류 기출');
  assert.equal(await p.page.locator('.record').count(),1);
  await p.click('결과 보기');
  await p.wait('#question-0');
  const review = await p.page.locator('#question-0').innerText();
  for (const text of [question,intent,suggestion,'2026 3차 · 서류 기출 기반']) assert.ok(review.includes(text));
  await p.screenshot('application-professor-1280');

  const admin = await localPage(browser,app.origin,{viewport:{width:320,height:720}});
  await admin.login('관리자');
  await admin.click('질문 · 계정 관리');
  const picker = admin.page.locator('#question-id');
  await picker.selectOption('bank-app-7C-24-1');
  assert.equal(await picker.locator('option[value^=bank-app-]').count(),22);
  assert.match(await picker.locator('option:checked').innerText(),/제주항공 · 2024 · 서류 주제 재구성/);
  assert.match(await admin.page.locator('#question-source').inputValue(),/claude\.ai.*#s10$/);
  assert.equal(await admin.button('질문 저장').isEnabled(),false);
  assert.equal(await admin.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  for (const test of [s,p,admin]) test.check();
}

const browser = await localChrome();
try {
  const app = await startQaApp({seed:false,media:false,provider});
  try { await verify(app,browser); } finally { await app.close(); }
  console.log(JSON.stringify({passed:true,airlines:8,applicationQuestions:22,practice:true,
    teacherSearch:true,adminReadOnly:true,viewports:[390,1280,320],mockAI:true}));
} finally { await browser.close(); }
