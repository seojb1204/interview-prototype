import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../domain.mjs';
import { createProvider, Jobs } from '../provider.mjs';
import { EVIDENCE_VERSION } from '../policy.mjs';

const sample = { mode:'basic', saveAudio:false, requestId:'again', airline:'LJ', questionStyle:'mixed' };
function setup(t) {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const student = store.addUser('student', 's@example.test', '학생');
  const other = store.addUser('student2', 's2@example.test', '다른 학생');
  const first = store.start(student, { ...sample, requestId:'original', saveAudio:true });
  const repeat = { interviewId:first.id, firstTurnId:first.turns[3].id };
  return { store, student, other, first, repeat };
}

test('원질문 5개를 고른 순서로만 재연습하고 기존 기록과 답변·음성·영상·피드백·동의를 분리한다', async t => {
  const { store, student, first, repeat } = setup(t);
  for (const turn of first.turns) {
    store.answer(student, first.id, { turnId:turn.id, version:0, text:'비공개 이전 답변', skipped:false });
  }
  await new Jobs(store, createProvider({}, true)).run(student, first.id, 'evaluate');
  const previous = store.get(first.id);
  previous.settings.rubricVersion = 'old';
  previous.turns[0].clock = { deadline:1 };
  previous.turns[0].audioId = 'audio-file';
  previous.turns[0].video = { key:'video-file' };
  previous.turns[0].originalTranscript = '과거 인식문';
  previous.turns.push({ id:'tail', parent:first.turns[0].id, question:'기존 꼬리질문' });
  previous.feedback.push({ author:'p', text:'비공개 피드백' });
  store.save(previous);
  store.professorScope = 'all-new';
  const start = { ...sample, repeat, mode:'followup', practice:{ prepareSeconds:5, answerSeconds:10 } };
  assert.throws(() => store.start(student, start), /열람 범위/);
  start.sharingNoticeAccepted = true;
  const next = store.start(student, start);
  assert.notEqual(next.id, previous.id);
  assert.equal(next.id, store.start(student, start).id);
  assert.equal(next.visibility, 'all-professors-v1');
  assert.equal(next.settings.rubricVersion, EVIDENCE_VERSION);
  assert.equal(next.settings.practice.video, false);
  assert.equal(next.saveAudio, false);
  assert.equal(next.mode, 'followup');
  assert.equal(next.result, null);
  assert.deepEqual(next.feedback, []);
  assert.deepEqual(next.turns.map(t => t.question), [3,0,1,2,4].map(k => first.turns[k].question));
  assert.ok(next.turns.every(t => !t.clock && t.answer === null && !t.parent && t.metadata &&
    !first.turns.find(old => old.id === t.id)));
  assert.doesNotMatch(JSON.stringify(next), /비공개|기존 꼬리질문|과거 인식문|audio-file|video-file/);
  assert.deepEqual(store.get(first.id), previous);
});

test('타인·미완료·임의 질문·항공사 변경을 재연습에 사용할 수 없다', t => {
  const { store, student, other, first, repeat } = setup(t);
  assert.throws(() => store.start(other, { ...sample, repeat }), e => e.status === 403);
  assert.throws(() => store.start(student, { ...sample, repeat }), e => e.status === 409);
  first.status = 'complete';
  first.turns.push({ id:'tail', parent:first.turns[0].id });
  store.save(first);
  for (const override of [{ repeat:null }, { airline:undefined }, { airline:'KE' },
    { questionIds:[] }, { questionStyle:'past' }, { repeat:{ ...repeat, firstTurnId:'tail' } }]) {
    assert.throws(() => store.start(student, { ...sample, repeat, ...override }), e => e.status === 400);
  }
  assert.equal(store.summaries(student).length, 1);
});

test('직접 선택한 질문은 관리자 편집 뒤에도 이전 문구와 순서를 유지한다', t => {
  const { store, student } = setup(t);
  const admin = store.addUser('admin', 'a@example.test', '관리자', 'admin');
  const ids = store.questions().slice(0,2).map(q => q.id);
  const opts = { mode:'basic', saveAudio:false };
  const previous = store.start(student, { ...opts, questionIds:ids, requestId:'direct' });
  previous.status = 'complete';
  store.save(previous);
  store.putQuestion(admin, { id:ids[0], text:'다른 질문', category:'기타', source:'예시', example:true });
  const next = store.start(student, { ...opts, requestId:'again', repeat:{
    interviewId:previous.id, firstTurnId:previous.turns[1].id } });
  assert.deepEqual(next.turns.map(t => t.question), previous.turns.map(t => t.question).reverse());
});
