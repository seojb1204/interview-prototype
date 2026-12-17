if(!process.env.PLAYWRIGHT_MODULE)throw Error('Set PLAYWRIGHT_MODULE to an existing playwright ESM file URL');
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
import {createApp} from '../server.mjs';
import {createServer} from 'node:net';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const origin=`http://127.0.0.1:${port}`,app=await createApp({env:{APP_ORIGIN:origin},dev:true,demo:true,dbPath:':memory:'});await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
let browser;try{
 browser=await chromium.launch({headless:true,channel:'chrome'});const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin);await page.getByRole('button',{name:'학생 A',exact:true}).click();await page.getByRole('button',{name:'면접 시작하기',exact:true}).click();
 await page.locator('#airline').waitFor();await page.locator('#prepare-seconds').fill('0');assert.equal(await page.locator('#airline option').count(),11);await page.locator('#airline').selectOption('LJ');await page.locator('#question-style').selectOption('mixed');await page.locator('input[value=followup]').check();
 await mkdir('test-results/bank',{recursive:true});await page.screenshot({path:'test-results/bank/setup.png',fullPage:true});
 await page.getByRole('button',{name:'면접 시작하기 →',exact:true}).click();if(!await page.locator('#text-answer').evaluate(e=>e.open))await page.locator('#text-answer summary').click();await page.locator('#answer-text').fill('요청을 먼저 확인하고 동료와 협력하겠습니다.');await page.getByRole('button',{name:'답변 완료 →',exact:true}).click();
 await page.getByRole('heading',{name:'그 판단의 이유를 구체적으로 설명해 주세요.'}).waitFor();if(!await page.locator('#text-answer').evaluate(e=>e.open))await page.locator('#text-answer summary').click();await page.locator('#answer-text').fill('긴급한 요청을 우선하고 담당 동료에게 필요한 정보를 전달한 뒤 확인하겠습니다.');await page.getByRole('button',{name:'답변 완료 →',exact:true}).click();
 for(let n=0;n<4;n++){await page.getByRole('button',{name:'건너뛰기',exact:true}).click();}
 await page.getByRole('button',{name:'면접 종료하고 평가 받기',exact:true}).click();await page.getByRole('heading',{name:'오늘의 연습을 돌아보세요.'}).waitFor();
 assert.match(await page.locator('.score').innerText(),/^15/);assert.equal(await page.locator('h4').count(),1);assert.match(await page.locator('main').innerText(),/미답변 0점/);
 await page.screenshot({path:'test-results/bank/result.png',fullPage:true});
 const inspection=await page.evaluate(async()=>{const me=await (await fetch('/api/me')).json();const question=await (await fetch('/api/questions')).json();const records=await (await fetch('/api/interviews')).json();const i=await (await fetch('/api/interviews/'+records[0].id)).json();return {question,interview:i};});
 assert.ok(inspection.question.every(q=>!q.metadata));assert.ok(inspection.interview.turns.filter(t=>!t.parent).every(t=>!t.metadata&&!t.source));assert.equal(inspection.interview.result.items.length,5);
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'면접 시작하기',exact:true}).click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:'test-results/bank/mobile.png',fullPage:true});
 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,flow:'선택→원답변→꼬리답변→4개건너뛰기→15점→모바일설정',mockAI:true,realBrowser:true}));
}finally{await browser?.close();await app.close();}
