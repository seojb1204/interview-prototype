import test from 'node:test';
import assert from 'node:assert/strict';
import { fileMatch, statusContract, checkRelease, publicFileAllowed } from '../scripts/release-check.mjs';
import { Store } from '../domain.mjs';

test('release verifier accepts the local camera UI but no recording, private API or runtime path',()=>{
  assert.ok(publicFileAllowed('/camera-review.js'));
  for (const path of ['/api/interviews','/api/interviews/i/camera','/api/interviews/i/video/t',
    '/vision-runtime/libmediapipe.so','/camera-review.js?x','//remote.example/']) {
    assert.equal(publicFileAllowed(path),false);
  }
});

test('공개 응답 비교는 줄바꿈, 실제 변경, 이진 변경을 구분한다', () => {
  const lf = Buffer.from('연습\n');
  const crlf = Buffer.from('연습\r\n');
  assert.equal(fileMatch('app.js',lf,lf).exact,true);
  const normalized = fileMatch('app.js',lf,crlf);
  assert.equal(normalized.exact,false);
  assert.equal(normalized.lineEndingsOnly,true);
  assert.equal(fileMatch('app.js',lf,Buffer.from('수정\n')).lineEndingsOnly,false);
  assert.equal(fileMatch('selfie_segmenter.tflite',lf,crlf).lineEndingsOnly,undefined);
});

test('공개 설정은 차이만 남기며 임의의 응답 값은 보고하지 않는다', async () => {
  const normal = {dev:false,mediaEnabled:true,professorScope:'all-new',policy:{},airlines:{},
    bankOptions:{},bankVersion:'v1',ai:{},google:'configured-unverified'};
  assert.equal(statusContract(normal).matches,true);
  assert.equal(statusContract(normal,false,true).matches,false);
  assert.equal(statusContract({...normal,videoAnalysis:true},false,true).matches,true);
  assert.equal(statusContract(normal,true).matches,false);
  assert.equal(statusContract({...normal,dongseol:false},true).matches,false);
  assert.equal(statusContract({...normal,dongseol:true},true).matches,true);
  const other = {...normal,dongseol:true,flag:'do-not-persist'};
  delete other.google;
  const diff = statusContract(other);
  assert.deepEqual(diff,{matches:false,extra:['dongseol','flag'],missing:['google'],dongseol:true});
  assert.ok(!JSON.stringify(diff).includes('do-not-persist'));
  let requests = 0;
  await assert.rejects(checkRelease('main',async () => { requests++; }),/complete commit/);
  assert.equal(requests,0);
});

test('피드백은 교수자별 버전으로 충돌을 확인하고, 응답이 유실되어도 한 번만 반영한다', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  store.professorScope = 'all-new';
  const s = store.addUser('s','s@example.test','학생');
  const p = store.addUser('p','p@example.test','교수 A','professor');
  const q = store.addUser('q','q@example.test','교수 B','professor');
  const i = store.start(s,{mode:'basic',requestId:'mix',saveAudio:false,sharingNoticeAccepted:true});
  i.status = 'complete';
  store.save(i);
  const conflict = e => e.status === 409;
  const original = store.feedback(p,i.id,'첫 의견',null).feedback[0];
  assert.deepEqual(store.feedback(p,i.id,'첫 의견',null).feedback,[original]);
  assert.throws(() => store.feedback(p,i.id,'다른 초안',null),conflict);
  const second = store.feedback(q,i.id,'별도 의견',null).feedback[1];
  const changed = store.feedback(p,i.id,'수정 후',original.version).feedback;
  assert.deepEqual(changed[0],second);
  assert.notEqual(changed[1].version,original.version);
  assert.throws(() => store.feedback(p,i.id,'시간이 지난 수정',original.version),conflict);
  assert.throws(() => store.feedback(p,i.id,'버전 미지정'),conflict);
  assert.throws(() => store.feedback(p,i.id,'다른 작성자의 버전',second.version),conflict);
  assert.throws(() => store.feedback(s,i.id,'수정 후',changed[1].version),e => e.status === 403);
  assert.deepEqual(store.feedback(p,i.id,'수정 후',original.version).feedback,changed);
  const legacy = store.get(i.id);
  delete legacy.feedback[1].version;
  store.save(legacy);
  assert.equal(store.feedback(p,i.id,'기존 버전 수정',changed[1].at).feedback[1].text,'기존 버전 수정');
  assert.throws(() => store.feedback(p,i.id,'오래된 날짜',changed[1].at),conflict);
});
