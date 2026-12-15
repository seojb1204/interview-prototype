// Always uses an in-memory database. Can also run against a git archive of the baseline.
import assert from 'node:assert/strict';
import { Store } from '../domain.mjs';

const store = new Store(':memory:');
try {
  const students = Array.from({length: 60}, (_, n) =>
    store.addUser('s' + n, n + '@example.test', '가상 학생 ' + n));
  const professor = store.addUser('p', 'p@example.test', '검토자', 'professor');
  store.professorScope = 'all-new';
  const request = { mode: 'basic', saveAudio: false, requestId: 'first', sharingNoticeAccepted: true };
  const example = store.start(students[0], request);
  const count = 1200;
  store.transaction(() => {
    for (let n = 0; n < count; n++) {
      const student = students[n % students.length];
      const i = structuredClone(example);
      i.id = 'entry-' + n;
      i.requestId = 'request-' + n;
      i.owner = student.id;
      i.studentName = student.name;
      i.createdAt = new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
      i.status = 'complete';
      i.revision = i.turns.length;
      i.turns.forEach(t => {
        t.answer = { text: '고객의 요청과 팀 역할을 확인했습니다. '.repeat(40), skipped: false };
        t.speechAnalysis = { pauses: Array.from({length: 8}, (_, k) => ({start: k*2, end: k*2+1})) };
      });
      i.result = { mock: true, score: n % 101, summary: '테스트', items: i.turns.map(t =>
        ({ turnId: t.id, status: 'answered', strength: '예시 피드백 '.repeat(20), improvement: '연습 '.repeat(40) })) };
      store.save(i);
    }
  });
  const summary = actor => store.summaries ? store.summaries(actor) : store.list(actor).map(i =>
    ({ id: i.id, owner: i.owner, studentName: i.studentName, createdAt: i.createdAt, mode: i.mode,
      status: i.status, hidden: i.hidden, score: i.result?.score, mock: i.result?.mock }));
  function measure(run, expected) {
    const samples = [], heap = [];
    assert.equal(run().length, expected);
    for (let n = 0; n < 15; n++) {
      global.gc?.();
      const before = process.memoryUsage().heapUsed;
      const start = performance.now();
      const result = run();
      samples.push(performance.now() - start);
      heap.push(Math.max(0, process.memoryUsage().heapUsed - before) / 1048576);
      assert.equal(result.length, expected);
    }
    const at = (arr, index) => +arr.sort((a,b) => a-b)[index].toFixed(3);
    return { medianMs: at(samples, 7), maxMs: at(samples, 14), medianHeapDeltaMiB: at(heap, 7) };
  }
  const result = {
    synthetic: true, node: process.version, runs: 15, records: count+1, students: students.length,
    jsonMiB: +(store.db.prepare('SELECT sum(length(CAST(data AS BLOB))) n FROM interviews').get().n / 1048576).toFixed(2),
    student: measure(() => summary(students[0]), 21),
    professor: measure(() => summary(professor), count+1),
    retry: measure(() => [store.start(students[0], request)], 1),
    processPeakMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1)
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  store.db.close();
}
