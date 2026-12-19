import assert from 'node:assert/strict';
import test from 'node:test';
import { guideFor } from '../question-guides.mjs';
import { BANK } from '../question-bank.mjs';
import { POLICY } from '../policy.mjs';
import { Store } from '../domain.mjs';
import { createProvider, Jobs, validateEvaluation } from '../provider.mjs';
import { groundedInput, compileGrounded } from '../grounded-evaluation.mjs';
import { labelsFor, profileFor, coachingPrompt, CODES } from '../rubric.mjs';
import { evaluateCorpus, replaySample } from '../scripts/evaluation-check.mjs';
import sample from '../fixtures/luna-20261215.json' with {type:'json'};
import { cases, comparisons } from '../fixtures/evaluation-ko.mjs';
import { batches, fixture, mockObservations } from '../fixtures/evaluation-fixture.mjs';

const row = id => cases.find(c => c.id === id);
const mock = (rows, interview = fixture(rows)) => mockObservations(interview, rows);
const score = rows => {
  const i = fixture(rows);
  return validateEvaluation(compileGrounded(mock(rows, i), i), i);
};
const env = { AI_MODEL: 'offline-only', AI_PROVIDER: 'openai', OPENAI_API_KEY: 'stub' };

test('실제 Luna 합성 응답 2회는 동일한 입력과 프롬프트에서 점수, 초점, 인용을 검증한다',()=>{
  const report=replaySample(sample);
  assert.equal(report.runs,2);
  assert.equal(report.quotes,58);
  assert.deepEqual(report.failures,[]);
  assert.ok(report.results.every(x=>x.range<=5 && x.focusVariants===1 && x.checkSetVariants===1));
  assert.throws(()=>replaySample({...sample,inputHash:'changed'}),/do not match/);
  const fake=structuredClone(sample);
  fake.observations[0].items[0].observations[0].quote='없었던 말';
  assert.ok(replaySample(fake).failures.length);
});

test('상황형에서 확인 뒤 한 조치의 순서는 인용을 묶거나 나눠도 동일하고 후속 조치와 구분한다',()=>{
  const head='상대의 필요한 부분을 파악한 뒤';
  const tail='제가 담당자에게 도움을 요청하겠습니다.';
  const first='I1 E1 J1', second='I3 E3 S1 J3';
  const together=(a,b,extra='')=>[1,a+' '+b,first+' '+second+' S2 S3'+extra];
  const grade=(a,b,annotations)=>score([{...row('ordinary'),text:a+' '+b,annotations}]).items[0];
  const whole=grade(head,tail,[together(head,tail)]);
  const split=grade(head,tail,[[1,head,first],[1,tail,second]]);
  assert.deepEqual(whole.scores,split.scores);
  assert.deepEqual(whole.nextCheck,split.nextCheck);
  assert.equal(whole.improvement,split.improvement);
  assert.equal(split.criteria.find(c=>c.code==='S2').quote,head+' '+tail);
  assert.ok(!whole.criteria.some(c=>c.code==='S3'));
  const withCheck=tail+' 이후 해결됐는지 다시 묻겠습니다.';
  assert.ok(grade(head,withCheck,[together(head,withCheck,' I4 E4')]).criteria.some(c=>c.code==='S3'));
  const noLink='요청 사항은 파악했습니다.';
  assert.ok(!grade(noLink,tail,[[1,noLink,first],[1,tail,second]]).criteria.some(c=>c.code==='S2'));
  assert.ok(!grade(head,tail,[[1,head,first],[1,tail,'I3 S1']]).criteria.some(c=>c.code==='S2'));
  // No joining across omitted text, repeated spans, or contradictions.
  for(const gap of [' 할 수 없는 상황이라 ',' '+head+' ']){
    const r=grade(head+gap,tail,[[1,head,first],[1,tail,second]]);
    assert.ok(!r.criteria.some(c=>c.code==='S2'));
  }
  const contradictory=score([{...row('ordinary'),text:head+' '+tail,annotations:[[1,head,first],[1,tail,second]],
    conflicts:[[1,head],[1,tail]]}]).items[0];
  assert.ok(!contradictory.criteria.some(c=>c.code==='S2'));
});

test('10개 항공사 85문항의 유형별 기준과 변형·서류 문항의 실제 질문 의도', () => {
  assert.equal(BANK.length, 85);
  const profile = q => profileFor({ ...q, questionId: q.id });
  for (const q of BANK) {
    const guide = guideFor({questionId:q.id});
    assert.ok(guide.intent.length >= 10 && /\[.+?\]/.test(guide.example));
    assert.equal(Object.keys(labelsFor(profile(q))).length, 16);
    for (const code of CODES) assert.ok(coachingPrompt(profile(q), code));
  }
  assert.equal(profile(BANK.find(q => q.id === 'bank-v1-KE-4-1')), '상황');
  assert.equal(profile(BANK.find(q => q.id === 'bank-v1-KE-3-0')), '소개');
  assert.equal(profile(BANK.find(q => q.id === 'bank-v1-7C-1-1')), '의견');
  assert.equal(new Set(BANK.map(q => guideFor({questionId:q.id}).example)).size,BANK.length);
  assert.equal(new Set(BANK.map(profile)).size,7);
  assert.equal(new Set(cases.map(c => c.bank.split('-')[0])).size, 6);
});

test('다음 연습은 이미 인정된 기준과 중복되지 않고 질문 유형에 맞는다', () => {
  for (const { rows } of batches()) {
    for (const item of score(rows).items) {
      if (!item.nextCheck) continue;
      assert.ok(!item.criteria.some(c => c.code === item.nextCheck.code));
      assert.equal(item.nextCheck.label, labelsFor(item.profile)[item.nextCheck.code]);
      assert.equal(item.improvement, coachingPrompt(item.profile, item.nextCheck.code));
    }
  }
  const example = score([row('motivation-average')]).items[0];
  assert.match(example.improvement, /관심이 생긴 첫 장면/);
  assert.ok(example.criteria.some(c => c.label === '준비 행동'));
  assert.doesNotMatch(example.improvement, /준비/);
});

test('수기 표시한 근거의 5회 재생과 답변 쌍 검증, 응답 순서에 독립적인 점수', () => {
  const report = evaluateCorpus();
  assert.equal(cases.length, 35);
  assert.equal(report.pairChecks, comparisons.length * 5);
  assert.deepEqual(report.failures, []);
  assert.ok(report.results.every(r => !r.range && r.focusVariants === 1 && r.checkSetVariants === 1));
  const runs = Array.from({ length: 2 }, () => batches().map(({ rows, interview }) => mock(rows, interview)));
  runs[1][0].items[0].observations.length = 0;
  const bad = evaluateCorpus(runs);
  assert.ok(bad.failures.some(f => f.reason === 'repeat range'));
  assert.ok(bad.failures.some(f => f.pair?.includes('specific')));
});

test('같은 원문 속 실제 문장을 엉뚱한 항목에 붙인 경우 점수가 동일해도 별도 표시한다',() => {
  const runs = Array.from({length:2},() => batches().map(({rows,interview}) => mock(rows,interview)));
  const observations = runs[1][0].items[0].observations;
  // Move just one check. Collapsing all 16 onto one span now withholds the grade.
  observations[0].checks = observations[0].checks.filter(c => c !== 'E2');
  observations[1].checks.push('E2');
  const report = evaluateCorpus(runs);
  assert.deepEqual(report.failures,[]);
  assert.equal(report.correspondence.review.length,1);
  const [notice] = report.correspondence.review;
  assert.equal(notice.id,'specific');
  assert.ok(notice.differentEvidence.includes('E2'));
  assert.ok(report.correspondence.sameSourceAndSpan < report.correspondence.sameCheck);
});

test('반복되는 중간 문장을 지워 원문에 없는 인용을 만들지 않으며 순서가 달라도 근거가 안정적이다',() => {
  const a = '내용을 확인하겠습니다.', b = '동료에게 도움을 부탁하겠습니다.';
  const row = { bank:'LJ-1-1',status:'answered',text:[a,b,a,'이유를 설명하겠습니다.'].join(' '),
    annotations:[[1,b,'E2'],[1,a,'E2']] };
  const i = fixture([row]), raw = mock([row],i);
  assert.ok(row.text.includes(groundedInput(i).turns[0].answers[0].text));
  const result = compileGrounded(raw,i);
  raw.items[0].observations.reverse();
  assert.deepEqual(compileGrounded(raw,i),result);
  assert.equal(result.items[0].evidence,a);
});

test('준비와 맞춤 안내의 문장 틀, 모순 근거, 결과의 다음 문항 추천이 실제 답변을 따른다',() => {
  const r = score(['preparation-weak','tailored-partial','specific','blank'].map(row));
  assert.match(r.items[0].intent,/어려움/);
  assert.match(r.items[0].example,/연습/);
  assert.doesNotMatch(r.items[0].improvement,/지원 이유|관심이 생긴/);
  assert.match(r.items[1].example,/여행객/);
  assert.doesNotMatch(r.items[1].improvement,/긴급|협력/);
  assert.equal(r.practiceTurnId,r.items[0].turnId);
  assert.ok(r.summary.includes(r.items[0].improvement));
  const full = score(['specific','blank'].map(row));
  assert.equal(full.practiceTurnId,full.items[1].turnId);
  const i = fixture([row('conflict')]);
  const raw = mock([row('conflict')],i);
  raw.items[0].observations[0].checks.push('J2');
  const item = compileGrounded(raw,i).items[0];
  assert.equal(item.strength,'');
  assert.ok(!item.criteria.some(c => c.code === 'J2'));
});

test('미답변은 호출하지 않고 0점 분모에 포함, 무관 답변 근거는 서버가 원문에서 생성', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected HTTP'); });
  const empty = fixture([row('blank'), row('blank')]);
  const result = validateEvaluation(await createProvider(env).evaluate(empty), empty);
  assert.equal(result.score, 0);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  const mixed = score([row('blank'), row('offtopic'), row('specific-tail')]);
  assert.equal(mixed.score, 33);
  assert.equal(mixed.items[1].evidence, row('offtopic').text);
  assert.equal(mixed.items[1].strength, '');
  assert.equal(mixed.items[2].criteria.find(c => c.code === 'E4').sourceTurnId, 'turn-2-1');
});

test('내용 요청에 확정문만 전송하며 반복한 문장·수정 전 인식본·미디어·개인정보를 배제한다', async t => {
  const rows = ['specific-repeat', 'asr-corrected', 'specific-tail', 'blank'].map(row);
  const interview = fixture(rows);
  interview.studentName = '절대 전송하지 않는 이름';
  interview.turns[0].video = { key: 'private-object' };
  const input = groundedInput(interview);
  assert.equal(input.turns[0].answers[0].text, row('specific').text);
  assert.equal(input.turns[1].answers[0].text, row('specific').text);
  assert.equal(input.turns[2].answers.length, 2);
  assert.equal(input.turns.length, 3);
  assert.doesNotMatch(JSON.stringify(input), /전송하지 않는 이름|임시 내용|다른 인식본|private-object|speechAnalysis|syllables|studentName|draft|annotations|expected/);
  const raw = mock(rows, interview);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.store, false);
    assert.equal(request.text.format.strict, true);
    assert.equal(request.text.format.name, 'grounded_evaluation');
    assert.deepEqual(JSON.parse(request.input), input);
    return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify(raw) }] }] });
  });
  const result = validateEvaluation(await createProvider(env).evaluate(interview), interview);
  assert.equal(result.score, 75);
  assert.equal(globalThis.fetch.mock.callCount(), 1);
  const altered = structuredClone(interview);
  altered.turns[0].speechAnalysis.syllablesPerMinute = 30;
  altered.turns[0].video = null;
  assert.deepEqual(groundedInput(altered), input);
});

test('잘못된 인용·다른 답변·누락·중복·항목 위조·모순 표시를 거부한다', () => {
  const rows = ['specific-tail', 'conflict', 'offtopic'].map(row);
  const interview = fixture(rows);
  for (const mutate of [
    raw => raw.items.pop(),
    raw => raw.items[0].turnId = raw.items[1].turnId,
    raw => raw.items[0].observations[0].quote = '승객 300명을 인솔했습니다.',
    raw => raw.items[0].observations[0].quote = ' ',
    raw => raw.items[0].observations[0].answerIndex = 2,
    raw => raw.items[0].observations[0].checks = ['I5'],
    raw => raw.items[0].observations[1].quote = row('specific').text,
    raw => raw.items[1].conflicts.pop(),
    raw => raw.items[1].conflicts[0] = raw.items[1].conflicts[1],
    raw => raw.items[2].observations = [{ answerIndex: 1, quote: '야구', checks: ['I1'] }],
    raw => raw.items[0] = null,
    raw => raw.items[1].observations = [null],
    raw => raw.items[2].status = 'unanswered'
  ]) {
    const invalid = mock(rows, interview);
    mutate(invalid);
    assert.throws(() => compileGrounded(invalid, interview), {status: 502});
  }
});

test('모델의 점수나 인물 추정·허위 경험을 표시하지 않고 실제 근거를 중복 가산하지 않는다', () => {
  const rows = [row('ordinary')], interview = fixture(rows), raw = mock(rows, interview);
  const before = compileGrounded(raw, interview);
  const claim = '표정에서 자신감이 부족하며 승객 300명을 인솔했습니다.';
  raw.summary = claim;
  Object.assign(raw.items[0], { strength: claim, improvement: claim, example: claim, scores: [25, 25, 20, 30] });
  raw.items[0].observations.push(...raw.items[0].observations);
  assert.deepEqual(compileGrounded(raw, interview), before);
  assert.equal(validateEvaluation(before, interview).score, 50);
  for (const change of [
    r => r.items[0].scores[0] = 25, r => r.items[0].strength = claim,
    r => r.items[0].improvement = claim, r => r.items[0].criteria.pop(),
    r => r.summary = claim
  ]) {
    const changed = structuredClone(before);
    change(changed);
    assert.throws(() => validateEvaluation(changed, interview), { status: 502 });
  }
  assert.match(score([row('experience-conflict')]).items[0].improvement, /두 문장/);
  assert.match(score([row('variant')]).items[0].example, /하겠습니다/);
});

test('구버전의 필수 개선점 누락·실제 답변에 없는 인용·성격이나 자신감 단정은 저장 전 차단한다', () => {
  const i = fixture([row('ordinary')]);
  i.settings = POLICY;
  for (const strength of ['“고객 만족도 99%”를 달성했습니다.', '목소리를 보니 자신감이 부족합니다.', '지원자는 내성적인 사람입니다.', '자신감이 부족한 것이 목소리에서 드러납니다.', '자세로 볼 때\n긴장한 성격입니다.']) {
    const value = { summary: '연습', items: [{
      turnId: i.turns[0].id, status: 'answered', evidence: '요청', strength,
      improvement: '다음 행동을 말해 보세요.', example: '', scores: [10, 10, 10, 10]
    }] };
    assert.throws(() => validateEvaluation(value, i), {status: 502});
    value.items[0].strength = '요청을 확인했습니다.';
    value.items[0].improvement = '';
    assert.throws(() => validateEvaluation(value, i), {status: 502});
  }
});

test('실패한 근거 대조 후 잠긴 답변으로 재시도하며 저장된 결과를 재채점하지 않는다', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const student = store.addUser('mock', 'm@example.test', '가상 지원자');
  let i = store.start(student, { airline: 'LJ', questionStyle: 'mixed', mode: 'basic', saveAudio: false, requestId: 'replay' });
  for (const [n, turn] of i.turns.entries()) {
    i = store.answer(student, i.id, { turnId: turn.id, version: 0, text: n ? '' : '요청을 듣겠습니다.', skipped: n !== 0 });
  }
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const raw = { items: [{ turnId: i.turns[0].id, status: 'answered', conflicts: [],
      observations: [{ answerIndex: 1, quote: ++calls === 1 ? '없는 인용' : '요청을 듣겠습니다.', checks: ['I1'] }] }] };
    return Response.json({ output: [{content: [{ type: 'output_text', text: JSON.stringify(raw) }]}] });
  });
  const jobs = new Jobs(store, createProvider(env));
  await assert.rejects(jobs.run(student, i.id, 'evaluate'), {status: 502});
  assert.equal(store.get(i.id).status, 'evaluation_failed');
  assert.deepEqual(store.get(i.id).turns, i.turns);
  const complete = await jobs.run(student, i.id, 'evaluate');
  assert.equal(complete.status, 'complete');
  assert.equal(complete.result.inputVersion, i.revision);
  assert.deepEqual((await jobs.run(student, i.id, 'evaluate')).result, complete.result);
  assert.equal(calls, 2);
});
