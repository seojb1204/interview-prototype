import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../domain.mjs';
import { beginVoice, discardVoice, expireTurn, prepareTurn } from '../practice.mjs';
import { VoiceSessions } from '../voice.mjs';

function fixture(t, { reviewTranscript = false, prepare = true } = {}) {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const actor = store.addUser('a', 'a@example.test', '가상 학생');
  const interview = store.start(actor, {
    requestId: 'practice-test', mode: 'basic', saveAudio: false,
    practice: { prepareSeconds: 0, answerSeconds: 30, reviewTranscript }
  });
  const id = interview.id, turnId = interview.turns[0].id;
  if (prepare) prepareTurn(store, actor, id, turnId);
  const start = (extra = {}) => beginVoice(store, actor, id, { turnId, ...extra }).turns[0];
  const get = () => store.get(id).turns[0];
  const voice = new VoiceSessions(store, { transcribe: async () => '두 요청의 순서를 확인합니다.' });
  return { store, actor, id, turnId, start, get, voice };
}

test('준비 전에는 녹음을 열 수 없고 재시도·동시 시작으로 현재 녹음을 바꾸지 않는다', t => {
  const { store, actor, id, turnId, start, get } = fixture(t, { prepare: false });
  assert.throws(() => start(), { status: 409 });
  prepareTurn(store, actor, id, turnId);
  const first = start({ requestId: 'start-1', version: 0 });
  assert.equal(start({ requestId: 'start-1', version: 0 }).voice.id, first.voice.id);
  assert.throws(() => start({ requestId: 'start-2' }), { status: 409 });
  assert.equal(get().voice.id, first.voice.id);
  assert.throws(() => discardVoice(store, actor, id, { turnId }), { status: 409 });
  discardVoice(store, actor, id, { turnId, attemptId: first.voice.id });
  store.draft(actor, id, { turnId, text: '다른 탭에서 저장', version: 0 });
  assert.throws(() => start({ version: 0 }), { status: 409 });
  assert.notEqual(start({ version: 1 }).voice.id, first.voice.id);
  assert.equal(get().clock.deadline, first.clock.deadline);
});

test('시도 식별자 누락은 입력 오류로 처리하고 초안·음성 제출 경합을 막는다', async t => {
  const { store, actor, id, turnId, start, get, voice } = fixture(t);
  await assert.rejects(voice.finish(actor, id, { turnId }), { status: 409 });
  const attemptId = start().voice.id;
  const answer = { turnId, text: '새 초안', skipped: false, version: 0 };
  assert.throws(() => store.draft(actor, id, answer), { status: 409 });
  assert.throws(() => store.answer(actor, id, answer), { status: 409 });
  const args = [actor, id, turnId, attemptId, 0, 'audio/webm', Buffer.from('part')];
  voice.receive(...args);
  assert.throws(() => expireTurn(store, actor, id, turnId, get().clock.deadline), { status: 409 });
  await voice.finish(actor, id, { turnId, attemptId, parts: 1 });
  assert.equal(get().answer.text, '두 요청의 순서를 확인합니다.');
  assert.equal(voice.buffers.size, 0);
  assert.equal(store.db.prepare('SELECT count(*) n FROM audio').get().n, 0);
});

test('인식문 검토 단계에는 늦은 녹음 조각·재처리로 수정한 글을 덮어쓰지 않는다', async t => {
  const { store, actor, id, turnId, start, get, voice } = fixture(t, { reviewTranscript: true });
  const attemptId = start().voice.id;
  const args = [actor, id, turnId, attemptId, 0, 'audio/webm', Buffer.from('part')];
  voice.receive(...args);
  const body = { turnId, attemptId, parts: 1 };
  await voice.finish(actor, id, body);
  store.draft(actor, id, { turnId, version: 1, text: '정정된 인식문' });
  assert.throws(() => voice.receive(...args), { status: 409 });
  await voice.finish(actor, id, body);
  assert.equal(get().draft, '정정된 인식문');
  assert.equal(get().transcripts.length, 1);
  assert.equal(get().voice.status, 'review');
  assert.equal(get().answer, null);
});

test('잘못된 첫 조각은 메모리를 낭비하지 않고 긴 녹음도 매 조각마다 DB를 다시 쓰지 않는다', t => {
  const { store, actor, id, turnId, start, voice } = fixture(t);
  const attempt = start().voice.id;
  const send = n => voice.receive(actor, id, turnId, attempt, n, 'audio/webm', Buffer.from('part'));
  assert.throws(() => send(5), { status: 400 });
  assert.equal(voice.buffers.size, 0);
  const before = store.db.prepare('SELECT total_changes() n').get().n;
  for (let n = 0; n < 120; n++) send(n);
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n - before, 1);
  voice.sweep(Date.now() + 31 * 60000);
  assert.equal(voice.buffers.size, 0);
});

test('인식에 실패한 완전한 음성만 페이지를 다시 연 후 재시도할 수 있다', async t => {
  const { store,actor,id,turnId,start,voice } = fixture(t, { reviewTranscript:true });
  const attemptId = start().voice.id;
  const request = { turnId,attemptId,parts:1 };
  const other = store.addUser('b','b@example.test','다른 학생');
  assert.throws(() => voice.progress(other,id,request), { status:403 });
  assert.throws(() => voice.progress(actor,id,{ turnId,attemptId:'absent' }), { status:409 });
  voice.receive(actor,id,turnId,attemptId,0,'audio/webm',Buffer.from('complete'));
  assert.equal(voice.progress(actor,id,request).retryable,false);
  assert.equal(voice.progress(actor,id,request).accepted,1);
  voice.provider.transcribe = async () => { throw Error('주입한 오류'); };
  await assert.rejects(voice.finish(actor,id,request));
  assert.equal(voice.progress(actor,id,request).retryable,true);
  voice.provider.transcribe = async () => '복구한 인식문';
  await voice.finish(actor,id,request);
  assert.deepEqual(voice.progress(actor,id,request),{
    accepted:0,processing:false,status:'review',retryable:false
  });
  assert.throws(() => discardVoice(store,actor,id,{ ...request,version:0 }), { status:409 });
  assert.equal(store.get(id).turns[0].draft,'복구한 인식문');
});
