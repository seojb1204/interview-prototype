import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { createApp } from '../server.mjs';

const origin = 'https://interview.example.test';
const brokerOrigin = 'https://login.example.test/dongseol';
const digest = s => createHash('sha256').update(s).digest('hex');
const claims = {sub:'123456',email:'sample@example.test',name:'테스트',sid:'local-only',ttl:28800};
async function setup(t) {
  const codes = new Map(), linked = new Set(), calls = [];
  const fakeBroker = async (url,{body,method}) => {
    const route = new URL(url);
    assert.equal(route.origin,'http://127.0.0.1:8191');
    assert.equal(method,'POST');
    const op = route.pathname.split('/').at(-1);
    const data = JSON.parse(body);
    calls.push(op);
    if (op === 'exchange') {
      const code = codes.get(data.code);
      if (!code) return new Response('',{status:400});
      assert.equal(createHash('sha256').update(data.verifier).digest('base64url'),code.challenge);
      codes.delete(data.code);
      return Response.json(code.claims);
    }
    if (op === 'bind') linked.add(data.local);
    if (op === 'logout') linked.delete(data.local);
    return Response.json({active:linked.has(data.local)});
  };
  const app = await createApp({env:{ APP_ORIGIN:origin,NODE_ENV:'production',DS_ORIGIN:brokerOrigin,
    DS_CLIENT_KEY:'mock'.repeat(8), ADMIN_EMAIL:'admin@example.test',PROFESSOR_SCOPE:'all-new' },
    dbPath:':memory:',brokerFetch:fakeBroker,googleFetch:async()=>{throw Error('Unexpected OAuth call');}});
  await new Promise(ok=>app.server.listen(0,'127.0.0.1',ok));
  t.after(()=>app.close());
  function send(path,cookie='',payload,csrf='') {
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.server.address().port,path,method:payload?'POST':'GET',
        headers:{host:'interview.example.test',origin,cookie,'X-CSRF-Token':csrf,'content-type':'application/json'}},res=>{
        const chunks = [];
        res.on('data',b=>chunks.push(b));
        res.on('end',()=>{
          const text=Buffer.concat(chunks).toString();
          resolve({status:res.statusCode,body:text ? JSON.parse(text) : null,
            location:res.headers.location,cookies:res.headers['set-cookie']||[]});
        });
      });
      req.once('error',reject);
      req.end(payload && JSON.stringify(payload));
    });
  }
  async function start(flags,who) {
    const response = await send('/auth/google'+flags);
    assert.equal(response.status,303);
    const redirect = new URL(response.location);
    assert.equal(redirect.origin+redirect.pathname,brokerOrigin+'/authorize');
    const q = redirect.searchParams;
    assert.equal(q.get('client'),'interview');
    assert.equal(q.get('passive'),flags.includes('passive=1')?'1':'0');
    assert.equal(q.get('remember'),flags.includes('remember=1')?'1':'0');
    const code = crypto.randomUUID();
    if (who) codes.set(code,{challenge:q.get('code_challenge'),claims:who});
    const path='/auth/google/callback?state='+q.get('state')+(who?'&code='+code:'');
    const cookie = response.cookies[0].split(';')[0];
    return {path,cookie,finish:()=>send(path,cookie)};
  }
  async function signIn(who,flags='') {
    const flow=await start(flags,who);
    const done=await flow.finish();
    assert.equal(done.location,'/');
    const c=done.cookies.find(c=>c.startsWith('__Host-ds_interview='));
    for(const flag of ['HttpOnly','SameSite=Lax','Path=/','Secure','Max-Age='+who.ttl]) assert.ok(c.includes(flag));
    const cookie=c.split(';')[0];
    const me=(await send('/api/me',cookie)).body;
    return {cookie,me,call:(path,data)=>send(path,cookie,data,me.csrf)};
  }
  return {app,send,start,signIn,calls,linked};
}

test('동설의 자동 확인은 신규 가입 없이 복귀하고 명시적으로 로그인한 뒤 원래 역할과 세션 수명을 보존한다', async t => {
  const {app,send,start,signIn,linked}=await setup(t);
  const status=(await send('/api/status')).body;
  assert.equal(status.dongseol,true);
  assert.equal(status.dev,false);
  assert.equal((await (await start('?passive=1')).finish()).location,'/?ds=checked');
  assert.equal((await (await start('?passive=1',claims)).finish()).location,'/?ds=checked');
  assert.equal(app.store.user('google-'+claims.sub),undefined);
  const first=await signIn(claims);
  assert.equal(first.me.user.role,'student');
  assert.equal(linked.has(digest('ds:'+first.cookie.split('=')[1])),true);
  assert.equal((await first.call('/api/logout',{})).status,200);
  assert.equal((await first.call('/api/me')).status,401);
  assert.equal(linked.size,0);
  const admin=app.store.addUser('staff','staff@example.test','관리자','admin');
  app.store.changeRole(admin,first.me.user.id,'professor');
  const again=await signIn({...claims,ttl:2592000},'?remember=1');
  assert.equal(again.me.user.role,'professor');
  const passive=await signIn(claims,'?passive=1');
  assert.equal(passive.me.user.role,'professor');
  linked.clear();
  assert.equal((await passive.call('/api/interviews')).status,401);
  assert.equal((await again.call('/api/me')).status,401);
});

test('동설 취소·세션 불일치·중복 콜백·이메일 충돌 시 새 세션을 만들지 않는다',async t=>{
  const {app,send,start,calls}=await setup(t);
  const login=await start('',claims);
  assert.equal((await send(login.path)).status,400);
  assert.equal(calls.length,0);
  assert.equal((await login.finish()).status,303);
  assert.equal((await login.finish()).status,400);
  const other=await start('',{...claims,sub:'another'});
  assert.equal((await other.finish()).status,409);
  assert.equal(calls.filter(x=>x==='bind').length,1);
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM sessions').get().n,1);
});

test('진행 중 면접·피드백을 조회해도 교수자와 관리자에게 원고, 이전 전사본과 미제출 영상 정보를 보내지 않는다',async t=>{
  const {app,signIn}=await setup(t);
  const s=await signIn(claims);
  const student=s.me.user;
  const p={...claims,sub:'22',email:'teacher@example.test'};
  app.store.addUser('google-'+p.sub,p.email,'교수자','professor');
  const staff=[await signIn(p),await signIn({...claims,sub:'33',email:'admin@example.test'})];
  const row=app.store.start(student,{mode:'basic',requestId:'projection',saveAudio:true,sharingNoticeAccepted:true});
  const turn=row.turns[0], path='/api/interviews/'+row.id;
  Object.assign(turn,{draft:'비공개 원고',transcripts:[{text:'비공개 초벌'}],voice:{id:'sensitive-attempt'},
    audioId:'synthetic-audio',video:{key:'sensitive-object'}});
  app.store.save(row);
  assert.equal((await s.call(path)).body.turns[0].draft,'비공개 원고');
  for(const reviewer of staff) {
    const detail=(await reviewer.call(path)).body;
    assert.equal(detail.turns[0].answer,null);
    assert.doesNotMatch(JSON.stringify(detail),/비공개|sensitive|synthetic-audio|"draft"|transcripts|audioId|video|voice/);
  }
  turn.answer={text:'확정한 문장',skipped:false,originalTranscript:'비공개 원문'};
  row.status='complete';
  app.store.save(row);
  for(const reviewer of staff) {
    const result=await reviewer.call(path+'/feedback',{text:'피드백',expected:null});
    assert.equal(result.status,200);
    const view=result.body.turns[0];
    assert.deepEqual(view.answer,{text:'확정한 문장',skipped:false});
    assert.deepEqual(view.video,{available:true});
    assert.equal(view.audioId,'synthetic-audio');
    assert.doesNotMatch(JSON.stringify(result.body),/비공개|sensitive/);
  }
});
