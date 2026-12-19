// Loopback only, synthetic accounts/records and no credentials. This process
// never loads .env or uses a real provider. The optional disk DB is temporary.
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createApp } from '../server.mjs';
import { createProvider, validateEvaluation } from '../provider.mjs';
import { compileGrounded } from '../grounded-evaluation.mjs';
import { cases } from '../fixtures/evaluation-ko.mjs';
import { fixture, mockObservations } from '../fixtures/evaluation-fixture.mjs';
import { BANK } from '../question-bank.mjs';

export async function startQaApp({ seed = true, media = true, provider = createProvider({}, true),
  scope = 'all-new', ffmpeg = process.env.FFMPEG_PATH, visualAnalyzer, temporaryDb=false, testBroker } = {}) {
  const reserve = createServer();
  await new Promise((resolve, reject) => reserve.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const app = await createApp({
    env: { APP_ORIGIN: origin, MEDIA_ENABLED: String(media), PROFESSOR_SCOPE: scope, FFMPEG_PATH: ffmpeg,
      ...(testBroker ? { DS_ORIGIN:'https://portal.example.test/dongseol', DS_CLIENT_KEY:'offline'.repeat(6) } : {}) },
    dbPath: temporaryDb ? ':temporary:' : ':memory:', dev: true, provider, visualAnalyzer, brokerFetch:testBroker
  });
  if (seed) seedRecords(app.store);
  await new Promise((resolve, reject) => app.server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return app;
}

export function seedRecords(store) {
  const teacher = store.user('dev-professor');
  for (const [n, owner] of ['a', 'b', 'a', 'b', 'a', 'a'].entries()) {
    const student = store.user('dev-student-' + owner);
    const setup = { mode: 'basic', airline: 'LJ', questionStyle: 'mixed', requestId: 'synthetic-' + n,
      practice: { prepareSeconds: 20, answerSeconds: 90 }, saveAudio: false, sharingNoticeAccepted: true };
    const record = store.start(student, setup);
    record.createdAt = new Date(Date.UTC(2026, 11, 9 + n, 4, 20)).toISOString();
    if (n === 1 || n === 4) {
      store.save(record);
      continue;
    }
    // A deterministic, clearly labeled local review of all five question
    // families. Different owners and feedback states exercise the list filters.
    const rows = [
      cases.find(c => c.id === (n === 5 ? 'ordinary' : 'specific')),
      { ...cases.find(c => c.id === 'motivation-average'), bank: 'LJ-2-0',
        text: '관광을 전공한 학생입니다. 다양한 승객과 소통하고 싶어 진에어에 지원했습니다. 매일 영어 듣기를 연습하고 있습니다.',
        annotations: [[1, '관광을 전공한 학생입니다.', 'I3'],
          [1, '다양한 승객과 소통하고 싶어 진에어에 지원했습니다.', 'I1 I2 E3 S1 J2'],
          [1, '매일 영어 듣기를 연습하고 있습니다.', 'I4 E2 S2 J3']] },
      { ...cases.find(c => c.id === 'blank'), bank: 'LJ-3-0' },
      { ...cases.find(c => c.id === 'experience'), bank: 'LJ-4-0' },
      { ...cases.find(c => c.id === 'blank'), bank: 'LJ-5-1' }
    ];
    const sample = fixture(rows);
    record.turns = sample.turns.map(turn => {
      const question = BANK.find(q => q.id === turn.questionId);
      return { ...turn, id: crypto.randomUUID(), draft: '', draftVersion: 0, speechAnalysis: undefined,
        metadata: question.metadata, source: question.source, example: Boolean(question.example) };
    });
    record.status = 'complete';
    record.revision = record.turns.length;
    record.completedAt = record.createdAt;
    const raw = mockObservations(record, rows);
    record.result = { ...validateEvaluation(compileGrounded(raw, record), record), mock: true };
    store.save(record);
    if (n === 0 || n === 3) store.feedback(teacher, record.id, '두 분의 요청을 확인한 뒤 기다리는 분께 무엇을 설명할지도 말해 보세요.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await startQaApp();
  console.log('MyInterview local QA · synthetic records, mock evaluation, no STT · ' + app.origin);
  const stop = async () => { await app.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdin.on('data', input => { if (input.toString().trim() === 'stop') void stop(); });
}
