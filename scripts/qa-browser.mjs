import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

export async function localChrome(extra = []) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
  return chromium.launch({ headless:true, channel:process.env.QA_BROWSER || 'chrome', args:[
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--disable-background-networking', ...extra
  ] });
}

export async function localPage(browser, origin, options = {}) {
  const context = await browser.newContext({ permissions:['microphone','camera'],
    timezoneId:'Asia/Seoul', locale:'ko-KR', viewport:{ width:1280, height:900 }, ...options });
  const errors = [], outside = [], requests = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || ['blob:','data:'].includes(url.protocol)) return route.continue();
    outside.push(url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', request => {
    const url = new URL(request.url());
    requests.push(request.method() + ' ' + url.pathname);
  });
  await page.goto(origin);
  const button = name => page.getByRole('button',{ name,exact:true });
  const click = name => button(name).click();
  const wait = selector => page.locator(selector).first().waitFor();
  const login = async name => {
    await click(name);
    await button('로그아웃').waitFor();
  };
  const confirm = (accept = true) => page.once('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());
  const screenshot = async name => {
    await mkdir('test-results/flows',{ recursive:true });
    await page.screenshot({ path:'test-results/flows/' + name + '.png',animations:'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
  };
  const check = () => {
    assert.deepEqual(errors, [], 'Uncaught browser errors · ' + errors.join(' / '));
    assert.deepEqual(outside, [], 'Unexpected external resource');
  };
  return { page,context,button,click,wait,login,confirm,screenshot,check,requests,errors };
}

export async function failOnce(page, pattern, message = '테스트용 일시 오류') {
  await page.route(pattern, route => route.fulfill({
    status:503, contentType:'application/json', body:JSON.stringify({ error:message })
  }), { times:1 });
}

export async function loseReplyOnce(page, pattern) {
  await page.route(pattern, async route => {
    await route.fetch();
    await route.abort('connectionreset');
  }, { times:1 });
}
