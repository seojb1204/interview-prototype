import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../domain.mjs';
import { Jobs, createProvider } from '../provider.mjs';

test('기록 요약은 본문과 파일 키를 제외하고 숨김, 동의 철회, 역할과 피드백을 즉시 반영한다', async t => {
  const s = new Store(':memory:');
  t.after(() => s.db.close());
  const student = s.addUser('s', 's@example.test', '연습생');
  const other = s.addUser('o', 'o@example.test', '연습생');
  const teacher = s.addUser('p', 'p@example.test', '담당', 'professor');
  const staff = s.addUser('q', 'q@example.test', '교수자', 'professor');
  const admin = s.addUser('a', 'a@example.test', '관리자', 'admin');
  s.assign(admin, student.id, teacher.id);
  s.consent(student, true);
  const opts = { mode: 'basic', questionIds: [s.questions()[0].id], saveAudio: false };
  const i = s.start(student, { ...opts, requestId: 'before' });
  s.answer(student, i.id, { turnId: i.turns[0].id, version: 0, text: '본문 비공개', skipped: false });
  await new Jobs(s, createProvider({}, true)).run(student, i.id, 'evaluate');
  const saved = s.feedback(teacher, i.id, '개별 코칭 비공개');
  saved.turns[0].video = { key: 'storage-key' };
  s.save(saved);
  const [summary] = s.summaries(teacher);
  for (const value of ['본문', '개별 코칭', 'storage-key', 'consentEpoch', 'authors', 'draft', 'turns']) {
    assert.equal(JSON.stringify(summary).includes(value), false);
  }
  assert.equal(summary.myFeedback, true);
  assert.equal(summary.answeredCount, 1);
  assert.equal(summary.videoCount, 1);
  assert.equal(s.summaries(student)[0].feedbackCount, 1);
  assert.deepEqual(s.summaries(other), []);
  assert.deepEqual(s.summaries(staff), []);
  s.hide(student, i.id);
  assert.deepEqual(s.summaries(student), []);
  assert.equal(s.summaries(teacher).length, 1);
  s.professorScope = 'all-new';
  const shared = s.start(student, { ...opts, requestId: 'after', sharingNoticeAccepted: true });
  s.consent(student, false);
  s.consent(student, true);
  assert.deepEqual(s.summaries(teacher).map(x => x.id), [shared.id]);
  assert.equal(s.summaries(staff).length, 1);
  s.changeRole(admin, staff.id, 'student');
  assert.deepEqual(s.summaries(s.user(staff.id)), []);
  s.professorScope = 'assigned';
  assert.deepEqual(s.summaries(teacher), []);
  assert.equal(s.summaries(admin).length, 2);
});

test('롤백과 호출자 변경은 저장된 기록이나 다음 조회 결과를 바꾸지 않는다', t => {
  const s = new Store(':memory:');
  t.after(() => s.db.close());
  const a = s.addUser('a', 'a@example.test', '연습생');
  const i = s.start(a, { mode: 'basic', requestId: 'one', saveAudio: false });
  const before = s.summaries(a);
  assert.throws(() => s.transaction(() => {
    s.hide(a, i.id);
    throw Error('rollback');
  }), /rollback/);
  s.summaries(a)[0].status = 'complete';
  assert.deepEqual(s.summaries(a), before);
  assert.equal(s.get(i.id).hidden, false);
});
