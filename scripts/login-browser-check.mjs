// Exercise the real browser redirects, cookies, nonce, PKCE and JWT verification
// without visiting Google. Only this process creates and signs these identities.
import assert from 'node:assert/strict';
import { createHash,generateKeyPairSync,sign } from 'node:crypto';
import { createServer } from 'node:net';
import { createApp } from '../server.mjs';
import { localChrome,localPage } from './qa-browser.mjs';

const { privateKey,publicKey } = generateKeyPairSync('rsa',{ modulusLength:2048 });
const key = { ...publicKey.export({ format:'jwk' }), kid:'offline',alg:'RS256',use:'sig' };
const id = 'offline-client';
const reservation = createServer();
await new Promise(resolve => reservation.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:' + reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
let auth, scenario, tokenCalls = 0, keyCalls = 0;
const jwt = claims => {
  const encoded = [ { alg:'RS256',kid:'offline' },claims ].map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return encoded + '.' + sign('RSA-SHA256',Buffer.from(encoded),privateKey).toString('base64url');
};
async function googleFetch(url, options) {
  if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
    keyCalls++;
    return { ok:true,json:async () => ({ keys:[key] }) };
  }
  assert.equal(url,'https://oauth2.googleapis.com/token');
  assert.equal(options.body.get('client_id'),id);
  const challenge = createHash('sha256').update(options.body.get('code_verifier')).digest('base64url');
  assert.equal(challenge,auth.get('code_challenge'));
  tokenCalls++;
  const time = Math.floor(Date.now()/1000);
  const claims = {
    aud:id,iat:time,exp:time+300,iss:'https://accounts.google.com',
    sub:scenario === 'collision' ? 'another-id' : 'offline-student',
    name:'연습 학생',email:'offline@example.test',email_verified:true,
    nonce:scenario === 'wrong-nonce' ? 'unrelated' : auth.get('nonce')
  };
  return { ok:true,json:async () => ({ id_token:jwt(claims) }) };
}
const app = await createApp({ dbPath:':memory:',env:{
  APP_ORIGIN:origin,GOOGLE_CLIENT_ID:id,GOOGLE_CLIENT_SECRET:'non-secret-test-value'
},googleFetch });
let browser;
try {
  await new Promise(resolve => app.server.listen(Number(new URL(origin).port),'127.0.0.1',resolve));
  browser = await localChrome();
  const s = await localPage(browser,origin,{ viewport:{ width:390,height:844 } });
  const { page } = s;
  await page.route(origin + '/auth/google',async route => {
    const response = await route.fetch({ maxRedirects:0 });
    const destination = new URL(response.headers().location);
    assert.equal(destination.origin,'https://accounts.google.com');
    auth = destination.searchParams;
    assert.equal(auth.get('redirect_uri'),origin + '/auth/google/callback');
    assert.equal(auth.get('code_challenge_method'),'S256');
    const callback = new URL(auth.get('redirect_uri'));
    callback.searchParams.set('state',scenario === 'expired' ? 'invalid' : auth.get('state'));
    if (scenario === 'cancel') callback.searchParams.set('error','access_denied');
    else callback.searchParams.set('code','synthetic-only-code');
    await route.fulfill({ response, status:302,headers:{
      ...response.headers(),location:callback.href
    } });
  });
  const link = page.getByRole('link',{ name:'Google로 로그인 →' });
  await link.waitFor();
  assert.equal(await s.button('학생 A').count(),0);
  for (const [name,expected] of [['cancel','취소'],['expired','만료'],['wrong-nonce','계정을 확인']]) {
    scenario = name;
    await link.click();
    await page.getByRole('alert').filter({ hasText:expected }).waitFor();
    assert.equal(page.url(),origin + '/');
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM users').get().n,0);
  }
  assert.equal(tokenCalls,1);
  await s.screenshot('google-error');
  scenario = 'good';
  await link.click();
  await s.button('면접 시작하기').waitFor();
  const me = await (await page.request.get(origin + '/api/me')).json();
  assert.equal(me.user.role,'student');
  assert.equal(me.user.name,'연습 학생');
  assert.equal(page.url(),origin + '/');
  assert.ok(!(await page.evaluate(() => document.cookie)).includes('sid'));
  const cookies = await s.context.cookies();
  assert.ok(cookies.some(c => c.name === 'sid' && c.httpOnly));
  assert.ok(!cookies.some(c => c.name === 'oauth_state'));
  const first = cookies.find(c => c.name === 'sid').value;
  const otherTab = await s.context.newPage();
  await otherTab.goto(origin);
  await otherTab.getByRole('button',{ name:'면접 시작하기',exact:true }).waitFor();
  await s.click('로그아웃');
  await otherTab.getByRole('alert').filter({ hasText:'로그인이 만료' }).waitFor();
  assert.equal(await otherTab.getByRole('button',{ name:'면접 시작하기',exact:true }).count(),0);
  await otherTab.close();
  await link.waitFor();
  assert.equal((await page.request.get(origin + '/api/me')).status(),401);
  scenario = 'collision';
  await link.click();
  await page.getByRole('alert').waitFor();
  assert.equal((await page.request.get(origin + '/api/me')).status(),401);
  const admin = app.store.addUser('local-admin','staff@example.test','관리자','admin');
  app.store.changeRole(admin,me.user.id,'professor');
  scenario = 'good';
  await link.click();
  await s.button('학생별 활동').waitFor();
  assert.notEqual((await s.context.cookies()).find(c => c.name === 'sid').value,first);
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM users').get().n,2);
  assert.equal((await (await page.request.get(origin + '/api/me')).json()).user.role,'professor');
  assert.equal(tokenCalls,4);
  assert.equal(keyCalls,4);
  s.check();
  console.log(JSON.stringify({ passed:true, realGoogle:false, testSignature:true, tokenCalls, keyCalls,
    cases:['cancel','expired','nonce','register','cross-tab logout','collision','role-preserving login'] }));
} finally {
  await browser?.close();
  await app.close();
}
