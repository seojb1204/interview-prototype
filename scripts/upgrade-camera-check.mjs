// Exercise the exact last production schema, using generated users only.
// Requires the pinned revision in Git history. Never reads a deployed DB.
import { execFileSync } from 'node:child_process';
import { writeFile,rm,mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { Store } from '../domain.mjs';
import { VisualJobs } from '../visual-jobs.mjs';
import { MediaQueue } from '../media-queue.mjs';
const before='5f3af88198e7b6f089f2288f75accb88ee007ad4';
const dir=await mkdtemp(join(tmpdir(),'mi-update-test-'));
const file=join(dir,'generated.sqlite');
globalThis.fetch=()=>{throw Error('Offline only');};
let s;
try {
  for (const n of ['domain','practice','policy','question-bank']) await writeFile(join(dir,n+'.mjs'),execFileSync('git',['show',before+':'+n+'.mjs'],{windowsHide:true}));
  const old=(await import(pathToFileURL(join(dir,'domain.mjs')))).Store;
  const reopen=Revision=>{
    s?.db.close();
    s=new Revision(file);s.professorScope='all-new';
    assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(s.db.prepare('PRAGMA foreign_key_check').all().length,0);
  };
  reopen(old);
  const owner=s.addUser('s1','s1@example.test','Synthetic A');
  const other=s.addUser('s2','s2@example.test','Synthetic B');
  const prof=s.addUser('t','t@example.test','Synthetic T','professor');
  const admin=s.addUser('a','a@example.test','Synthetic Admin','admin');
  const base={mode:'basic',saveAudio:false,practice:{video:true,prepareSeconds:0,answerSeconds:90}};
  const i=s.start(owner,{...base,requestId:'old',sharingNoticeAccepted:true});
  i.turns[0].video={key:crypto.randomUUID(),attemptId:crypto.randomUUID(),duration:20,bytes:5};
  i.turns[0].answer={text:'합성 문항',skipped:false};
  s.save(i);
  s.professorScope='assigned';
  const older=s.start(owner,{...base,requestId:'older'});
  const data=()=>s.db.prepare("SELECT data FROM interviews WHERE id IN (?,?) ORDER BY id").all(i.id,older.id);
  const saved=data(), bank=s.questions().filter(q=>q.metadata);
  assert.equal(bank.length,63);
  const check=()=>{
    assert.deepEqual(data(),saved);assert.deepEqual(s.questions().filter(q=>q.metadata).slice(0,63),bank);
    assert.equal(s.read(prof,i.id).id,i.id);assert.equal(s.read(admin,older.id).id,older.id);
    assert.throws(()=>s.read(prof,older.id),{status:403});assert.throws(()=>s.read(other,i.id),{status:403});
  };
  let reads=0;
  const start=async()=>{
    reopen(Store);
    s.visuals=new VisualJobs(s,{queue:new MediaQueue(),objects:{get(){reads++;throw Error();}},analyze:()=>null,directory:join(dir,'work')});
    await s.visuals.start(); await s.visuals.runOne();
    check();
    assert.equal(s.questions().filter(q=>q.metadata).length,85);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM visual_jobs").get().n,0);
    assert.equal(reads,0);
  };
  await start();
  const savedNew=s.start(owner,{...base,airline:'ZE',questionStyle:'application',requestId:'new'});
  assert.equal(savedNew.visualVersion,'camera-1');
  assert.equal(savedNew.sharingNoticeAt,undefined);
  assert.equal(s.read(prof,savedNew.id).id,savedNew.id);
  await s.visuals.close();
  reopen(old);check();assert.equal(s.get(savedNew.id).turns[0].question,savedNew.turns[0].question);
  await start();await s.visuals.close();
  console.log(JSON.stringify({before,oldRowsUnchanged:2,existingBank:63,added:22,rollbackRead:true,reinstall:true,historyGets:reads,access:true,integrity:true}));
} finally {
  s?.db.close();await rm(dir,{force:true,recursive:true});
}
