// Run only on an isolated backup copy, never the live database.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../domain.mjs';
import {BANK} from '../question-bank.mjs';
const file=process.argv[2];if(!file||!file.endsWith('preflight.sqlite'))throw Error('Isolated preflight.sqlite copy required');
let db=new DatabaseSync(file);const old=db.prepare('SELECT id,data FROM interviews').all();const questions=db.prepare('SELECT * FROM questions').all();db.close();
let s=new Store(file);
for(const q of questions)assert.deepEqual({...s.db.prepare('SELECT * FROM questions WHERE id=?').get(q.id)},{...q});
for(const i of old){const before=JSON.parse(i.data),after=s.get(i.id);if(['following','evaluating'].includes(before.status)){assert.equal(after.status,before.status==='following'?'followup_failed':'evaluation_failed');assert.deepEqual(after.turns,before.turns);assert.deepEqual(after.result,before.result);}else assert.deepEqual(after,before);}
assert.equal(s.questions().filter(q=>q.metadata).length,BANK.length);const count=s.questions().length;s.db.close();s=new Store(file);assert.equal(s.questions().length,count);s.db.close();
console.log(JSON.stringify({migration:'passed',oldInterviews:old.length,oldQuestions:questions.length,bankQuestions:BANK.length,idempotent:true}));
