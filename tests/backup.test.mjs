import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,readdirSync,copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('일관된 WAL 백업을 별도 DB로 복구하면 백업 시점 기록 유지',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'interview-backup-'));
 const source=path.join(dir,'source.sqlite'),db=new DatabaseSync(source);
 try{
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE answers(id INTEGER PRIMARY KEY, answer TEXT)');
  db.prepare('INSERT INTO answers VALUES(1,?)').run('가상 시험 답변');
  const r=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/backup.mjs',import.meta.url))],{env:{...process.env,DB_PATH:source},encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  db.prepare('UPDATE answers SET answer=? WHERE id=1').run('백업 이후 변경');
  const filename=readdirSync(path.join(dir,'backups')).find(n=>n.endsWith('.sqlite'));
  const restored=path.join(dir,'restored.sqlite');copyFileSync(path.join(dir,'backups',filename),restored);
  const copy=new DatabaseSync(restored);
  try{assert.equal(copy.prepare('SELECT answer FROM answers WHERE id=1').get().answer,'가상 시험 답변');assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}finally{copy.close();}
 }finally{db.close();}
});
