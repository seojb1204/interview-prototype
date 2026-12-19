import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from '../fixtures/evaluation-ko.mjs';
import { fixture, mockObservations } from '../fixtures/evaluation-fixture.mjs';
import { compileGrounded } from '../grounded-evaluation.mjs';
import { validateEvaluation } from '../provider.mjs';
import { CODES } from '../rubric.mjs';

// The view imports the browser history controller.
globalThis.history = {};
const { coachingFor } = await import('../public/review.js');
delete globalThis.history;

function feedback(id, overcredit=false) {
  const rows=[cases.find(c=>c.id===id)];
  const input=fixture(rows);
  const raw=mockObservations(input,rows);
  if(overcredit) raw.items[0].observations=[{answerIndex:1,quote:rows[0].text,checks:CODES}];
  const item=validateEvaluation(compileGrounded(raw,input),input).items[0];
  return {item,feedback:coachingFor(item)};
}

test('미답변, 무관, 모순, 원론적인 답변에 칭찬 대신 구체적인 보완 과제를 준다',()=>{
  for(const id of ['blank','offtopic','conflict','vague','padded','instruction']){
    const {feedback:f}=feedback(id);
    assert.ok(f.issue && f.action,id);
    assert.ok(!f.strength,id);
  }
  const motivation=feedback('motivation-average').feedback;
  assert.match(motivation.issue,/준비한 일.*계기/);
  assert.match(motivation.action,/업무/);
  const legacy=coachingFor({score:70,scores:[20,10,20,20],improvement:'행동을 설명하세요.'},[20,40,20,20]);
  assert.match(legacy.issue,/구체적 근거/);
  const ordinary=feedback('ordinary').feedback;
  assert.match(ordinary.issue,/기준/);
  assert.match(ordinary.action,/급한/);
  assert.ok(ordinary.strength);
  assert.ok(!feedback('specific').feedback.issue);
});

test('모델이 원론적인 한 문장에 모든 항목을 잘못 부여하면 근거 재검토를 표시한다',()=>{
  const {item,feedback:f}=feedback('vague',true);
  assert.equal(item.score,null);
  assert.deepEqual(item.scores,[null,null,null,null]);
  assert.equal(item.reviewRequired,true);
  assert.equal(item.strength,'');
  assert.equal(f.review,true);
  assert.equal(coachingFor({...item,conflicts:[{quote:'두 가지'},{quote:'한 가지'}]}).review,true);
  assert.ok(!f.strength);
  assert.ok(!coachingFor({status:'unrelated',strength:'무조건 칭찬'}).strength);
});
