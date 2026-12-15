// Compare the same synthetic records and roles at reproducible viewport sizes.
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { startQaApp } from './qa-app.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseline = process.argv.includes('--before');
const folder = 'test-results/' + (baseline ? 'before' : 'after');
await mkdir(folder, { recursive: true });
const app = await startQaApp();
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await browser.newPage({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  page.setDefaultTimeout(5000);
  const errors = [], screens = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const click = async name => button(name).click();
  const capture = async label => {
    for (const [width, height] of [[1280,900], [820,1000], [390,844], [320,720]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0,0); });
      await page.screenshot({ path: folder + '/' + label + '-' + width + '.png', animations: 'disabled' });
      const info = await page.evaluate(() => {
        const nav = document.querySelector('nav');
        return { overflow: document.documentElement.scrollWidth - innerWidth,
          clippedNav: nav && nav.scrollWidth - nav.clientWidth, title: document.querySelector('h1')?.innerText };
      });
      screens.push({ label, width, ...info });
      if (!baseline) {
        assert.equal(info.overflow, 0, label + ' ' + width);
        assert.ok(!info.clippedNav, 'Navigation clipped at ' + label + ' ' + width);
      }
    }
    await page.setViewportSize({ width:1280, height:900 });
  };
  await page.goto(app.origin);
  await button('학생 A').waitFor();
  await capture('login');
  await click('학생 A');
  await button('면접 시작하기').waitFor();
  await capture('home');
  await click('나의 연습 기록');
  await page.locator('h1').filter({ hasText:'나의 연습 기록' }).waitFor();
  await capture('records');
  await click('결과 보기');
  await page.locator('.score').waitFor();
  await capture('review');
  await page.locator('main h3').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path:folder + '/review-detail.png', animations:'disabled', fullPage:true });
  await click('면접 시작하기');
  await page.locator('#airline').waitFor();
  await capture('setup');
  await click('로그아웃');
  await click('교수자');
  await button('학생별 활동').waitFor();
  await capture('teacher');
  await click('학생별 활동');
  await page.locator('h1').filter({ hasText:'학생별 활동' }).waitFor();
  await capture('students');
  await click('면접 기록');
  await page.locator('h1').filter({ hasText:'면접 기록' }).waitFor();
  await capture('inbox');
  await click('결과 보기');
  await page.locator('#feedback').waitFor();
  await capture('feedback');
  await click('로그아웃');
  await click('관리자');
  await click('질문 · 계정 관리');
  await page.locator('#csv-text').waitFor();
  await capture('admin');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ folder, count:screens.length, overflow:screens.filter(s => s.overflow || s.clippedNav) }));
} finally {
  await browser?.close();
  await app.close();
}
