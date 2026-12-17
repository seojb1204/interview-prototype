// Disk-only rehearsal using a pinned Git revision and synthetic rows. Does not accept
// real DB paths or credentials. Old application code is never run against a live DB.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../domain.mjs';
import { createProvider, Jobs } from '../provider.mjs';
import { EVIDENCE_VERSION } from '../policy.mjs';

const base = '20fef662d31136d78aefbc3d67a54aa691cc35bc';
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'myinterview-upgrade-'));
const db = join(dir, 'generated.sqlite');
globalThis.fetch = async () => { throw Error('Offline only'); };
let store;
function reopen(Revision) {
  store?.db.close();
  store = new Revision(db);
  store.professorScope = 'all-new';
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
}
const start = (student,id) => store.start(student, { requestId:id, mode:'basic',
  airline:'LJ', questionStyle:'mixed', saveAudio:true, sharingNoticeAccepted:true });
function answerAll(student,row) {
  for (const turn of row.turns) store.answer(student,row.id,{
    turnId:turn.id,version:turn.draftVersion,skipped:false,text:'연습용으로 승객의 요청을 확인한 뒤 안내했습니다.'
  });
}
const denied = (actor,id) => assert.throws(() => store.read(actor,id), error => error.status === 403);
try {
  for (const file of ['domain','provider','question-bank','policy','evaluation','practice']) {
    const name = file + '.mjs';
    writeFileSync(join(dir,name), execFileSync('git',['show',base + ':' + name], {cwd:root,windowsHide:true}));
  }
  const oldDomain = await import(pathToFileURL(join(dir,'domain.mjs')));
  const oldProvider = await import(pathToFileURL(join(dir,'provider.mjs')));
  reopen(oldDomain.Store);
  const s = store.addUser('owner','a@example.test','연습 학생');
  const other = store.addUser('other','b@example.test','다른 학생');
  const p = store.addUser('prof','p@example.test','담당','professor');
  const p2 = store.addUser('reader','r@example.test','미배정','professor');
  const admin = store.addUser('admin','admin@example.test','관리자','admin');
  store.assign(admin,s.id,p.id);
  store.consent(s,true);
  store.professorScope = 'assigned';
  const legacy = start(s,'assigned');
  store.professorScope = 'all-new';
  const first = start(s,'old');
  const active = start(s,'draft');
  answerAll(s,first);
  await new oldProvider.Jobs(store,oldProvider.createProvider({},true)).run(s,first.id,'evaluate');
  const old = store.feedback(p,first.id,'이전 버전에서 작성한 의견입니다.');
  old.turns[0].audioId = 'audio';
  old.turns[0].video = {key:'synthetic-object',bytes:16};
  store.save(old);
  const audio = Buffer.from('synthetic fixture only');
  store.db.prepare('INSERT INTO audio VALUES(?,?,?,?,?)').run('audio',first.id,old.turns[0].id,'audio/webm',audio);
  const draft = store.draft(s,active.id,{ turnId:active.turns[0].id,version:0,text:'이전 버전의 원고' });
  const v1 = old.settings.rubricVersion;
  assert.notEqual(v1,EVIDENCE_VERSION);
  const previousBank = store.questions().filter(q=>q.metadata);
  assert.equal(previousBank.length,63);

  reopen(Store);
  function verifyBank() {
    const bank = store.questions().filter(q=>q.metadata);
    assert.deepEqual(bank.filter(q=>q.metadata.kind!=='application'),previousBank);
    assert.equal(bank.filter(q=>q.metadata.kind==='application').length,22);
    assert.equal(new Set(bank.map(q=>q.id)).size,85);
  }
  verifyBank();
  assert.deepEqual(store.read(p,first.id),old);
  assert.deepEqual(store.get(active.id),draft);
  denied(other,first.id);
  denied(p2,legacy.id);
  assert.equal(store.read(p,legacy.id).id,legacy.id);
  assert.equal(store.read(p2,first.id).id,first.id);
  const jobs = new Jobs(store,createProvider({},true));
  answerAll(s,draft);
  await jobs.run(s,draft.id,'evaluate');
  assert.equal(store.get(draft.id).result.rubricVersion,v1);
  const repeat = store.start(s,{mode:'basic', requestId:'repeat',airline:'LJ',questionStyle:'mixed',
    repeat:{interviewId:first.id,firstTurnId:first.turns[3].id},saveAudio:false,sharingNoticeAccepted:true});
  assert.equal(repeat.turns[0].question,old.turns[3].question);
  assert.equal(repeat.settings.rubricVersion,EVIDENCE_VERSION);
  assert.equal(repeat.feedback.length,0);
  assert.ok(repeat.turns.every(t => !t.audioId && !t.video && !t.answer));
  answerAll(s,repeat);
  await jobs.run(s,repeat.id,'evaluate');
  const fresh = store.feedback(p2,repeat.id,'새 기록에만 남기는 의견입니다.',null);
  assert.equal(fresh.result.rubricVersion,EVIDENCE_VERSION);
  const latest = start(s,'pending');
  const unsubmitted = store.draft(s,latest.id,{turnId:latest.turns[0].id,text:'새 평가용 원고',version:0});
  const rows = [old,store.get(draft.id),fresh,unsubmitted,legacy];
  assert.equal(store.summaries(p).length,rows.length);
  const verify = () => {
    for (const row of rows) {
      assert.deepEqual(store.read(s,row.id),row);
      denied(other,row.id);
    }
    assert.deepEqual(store.read(p2,repeat.id),fresh);
    denied(p2,legacy.id);
    assert.deepEqual(Buffer.from(store.db.prepare('SELECT bytes FROM audio WHERE id=?').get('audio').bytes),audio);
  };
  reopen(oldDomain.Store);
  verify();
  reopen(Store);
  verify();
  verifyBank();
  store.consent(s,false);
  store.consent(s,true);
  denied(p,legacy.id);
  assert.equal(store.read(p,first.id).id,first.id);
  store.changeRole(admin,p2.id,'student');
  denied(store.user(p2.id),repeat.id);
  console.log(JSON.stringify({base, synthetic:true, oldToNew:true, versions:[v1,EVIDENCE_VERSION],
    rows:rows.length, integrityChecks:4, rollbackRead:true, reupgrade:true, roleAndConsent:true,
    previousQuestionsPreserved:previousBank.length, applicationQuestions:22,
    limitation:'Read-only old code path on v2 rows. No old evaluator on v2, live users or real objects.'}));
} finally {
  store?.db.close();
  rmSync(dir,{recursive:true,force:true});
}
