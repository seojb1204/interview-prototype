import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomInt } from 'node:crypto';
import { POLICY, EXAMPLES } from './policy.mjs';

export class Fault extends Error { constructor(status, message) { super(message); this.status = status; } }
export function requireThat(ok, status, message) { if (!ok) throw new Fault(status, message); }
export const now = () => new Date().toISOString();
export function str(v, max = 12000) { requireThat(typeof v === 'string' && v.length <= max, 400, '입력 형식을 확인해 주세요.'); return v.trim(); }
export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, role TEXT);
      CREATE TABLE IF NOT EXISTS links(student TEXT PRIMARY KEY REFERENCES users(id), professor TEXT REFERENCES users(id), epoch TEXT, consent INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY, student TEXT, professor TEXT, event TEXT, at TEXT);
      CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, text TEXT, category TEXT, source TEXT, example INTEGER);
      CREATE TABLE IF NOT EXISTS interviews(id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id), data TEXT);
      CREATE TABLE IF NOT EXISTS audio(id TEXT PRIMARY KEY, interview TEXT REFERENCES interviews(id), turn TEXT, mime TEXT, bytes BLOB, UNIQUE(interview,turn));
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user TEXT REFERENCES users(id), csrf TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, actor TEXT, action TEXT, target TEXT, at TEXT);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);`);
    if (!this.db.prepare('SELECT 1 FROM meta WHERE key=?').get('seed')) {
      this.transaction(() => {
        for (const [category, text] of EXAMPLES) this.db.prepare('INSERT INTO questions VALUES(?,?,?,?,?)').run(randomUUID(), text, category, '프로토타입 예시 · 실제 기출 아님', 1);
        this.db.prepare('INSERT INTO meta VALUES(?,?)').run('seed', '1');
      });
    }
    // One server process owns this SQLite file. Interrupted jobs keep immutable input.
    for (const i of this.all()) if (['evaluating', 'following'].includes(i.status)) {
      i.status = i.status === 'evaluating' ? 'evaluation_failed' : 'followup_failed';
      i.error = '서버가 중단되었습니다. 저장된 답변으로 재시도할 수 있습니다.'; this.save(i);
    }
  }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch(e) { this.db.exec('ROLLBACK'); throw e; } }
  user(id) { return this.db.prepare('SELECT * FROM users WHERE id=?').get(id); }
  addUser(id, email, name, role = 'student') {
    this.db.prepare('INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(id, email, name, role); return this.user(id);
  }
  audit(actor, action, target) { this.db.prepare('INSERT INTO audit VALUES(?,?,?,?,?)').run(randomUUID(), actor, action, target, now()); }
  link(student) { return this.db.prepare('SELECT * FROM links WHERE student=?').get(student); }
  assign(actor, student, professor) {
    requireThat(actor.role === 'admin', 403, '관리자 권한이 필요합니다.');
    requireThat(this.user(student)?.role === 'student' && this.user(professor)?.role === 'professor', 400, '학생과 교수자 역할을 확인해 주세요.');
    this.transaction(() => {
      this.db.prepare('INSERT INTO links VALUES(?,?,?,0) ON CONFLICT(student) DO UPDATE SET professor=excluded.professor,epoch=excluded.epoch,consent=0').run(student, professor, randomUUID());
      this.db.prepare('INSERT INTO history VALUES(?,?,?,?,?)').run(randomUUID(), student, professor, 'assigned-consent-reset', now());
      this.audit(actor.id, 'assign', student);
    });
  }
  consent(actor, granted) {
    requireThat(actor.role === 'student' && typeof granted === 'boolean', 400, '학생 본인만 동의를 변경할 수 있습니다.');
    const l = this.link(actor.id); requireThat(l, 409, '담당 교수자가 아직 지정되지 않았습니다.');
    if (Boolean(l.consent) === granted) return;
    this.transaction(() => {
      this.db.prepare('UPDATE links SET consent=?,epoch=? WHERE student=?').run(+granted, randomUUID(), actor.id);
      this.db.prepare('INSERT INTO history VALUES(?,?,?,?,?)').run(randomUUID(), actor.id, l.professor, granted ? 'granted' : 'revoked', now());
    });
  }
  changeRole(actor, id, role) {
    requireThat(actor.role === 'admin', 403, '관리자 권한이 필요합니다.');
    requireThat(['student','professor','admin'].includes(role) && this.user(id), 400, '역할을 확인해 주세요.');
    requireThat(actor.id !== id, 409, '자신의 관리자 권한은 변경할 수 없습니다.');
    this.transaction(() => {
      this.db.prepare('UPDATE users SET role=? WHERE id=?').run(role,id);
      this.db.prepare('UPDATE links SET consent=0,epoch=? WHERE student=? OR professor=?').run(randomUUID(),id,id);
      this.db.prepare('DELETE FROM sessions WHERE user=?').run(id);
      this.audit(actor.id, 'role:'+role, id);
    });
  }
  all() { return this.db.prepare('SELECT data FROM interviews').all().map(r=>JSON.parse(r.data)); }
  get(id) { const r = this.db.prepare('SELECT data FROM interviews WHERE id=?').get(id); requireThat(r,404,'기록을 찾을 수 없습니다.'); return JSON.parse(r.data); }
  save(i) { this.db.prepare('INSERT INTO interviews VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(i.id,i.owner,JSON.stringify(i)); return i; }
  allowed(actor, i) {
    if (actor.role === 'admin' || actor.id === i.owner) return true;
    const l = this.link(i.owner);
    return actor.role === 'professor' && l?.professor === actor.id && Boolean(l.consent) && l.epoch === i.consentEpoch && i.professor === actor.id;
  }
  read(actor,id) { const i = this.get(id); requireThat(this.allowed(actor,i),403,'이 기록에 접근할 권한이 없습니다.'); if(actor.role==='admin') this.audit(actor.id,'read-interview',id); return i; }
  own(actor,id) { const i=this.get(id); requireThat(i.owner===actor.id,403,'본인의 면접만 수정할 수 있습니다.'); return i; }
  list(actor) { if(actor.role==='admin') this.audit(actor.id,'list-interviews','all'); return this.all().filter(i=>this.allowed(actor,i) && !(actor.role==='student' && i.hidden)); }
  questions() { return this.db.prepare('SELECT * FROM questions ORDER BY rowid').all(); }
  putQuestion(actor, b) {
    requireThat(actor.role==='admin',403,'관리자 권한이 필요합니다.');
    const text=str(b.text,2000), category=str(b.category,100), source=str(b.source,500);
    requireThat(text && category && source && typeof b.example==='boolean',400,'질문·분류·출처·예시 여부를 입력하세요.');
    const id=b.id ? str(b.id,100) : randomUUID();
    this.db.prepare('INSERT INTO questions VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text,category=excluded.category,source=excluded.source,example=excluded.example').run(id,text,category,source,+b.example);
    this.audit(actor.id,'question-write',id); return id;
  }
  start(actor,b) {
    requireThat(actor.role==='student',403,'학생 계정으로 면접을 시작하세요.');
    requireThat(['basic','followup'].includes(b.mode) && typeof b.saveAudio==='boolean',400,'면접 설정을 확인하세요.');
    const requestId=str(b.requestId,100); requireThat(requestId,400,'요청 ID가 필요합니다.');
    const existing=this.all().find(i=>i.owner===actor.id && i.requestId===requestId); if(existing) return existing;
    let qs=this.questions();
    if (b.questionIds?.length) {
      requireThat(Array.isArray(b.questionIds) && new Set(b.questionIds).size===b.questionIds.length,400,'중복 질문을 선택할 수 없습니다.');
      qs=b.questionIds.map(id=>qs.find(q=>q.id===id)); requireThat(qs.every(Boolean),400,'질문을 다시 선택하세요.');
    } else { for(let j=qs.length-1;j>0;j--) { const k=randomInt(j+1); [qs[j],qs[k]]=[qs[k],qs[j]]; } qs=qs.slice(0,POLICY.questionCount); }
    requireThat(qs.length,400,'등록된 질문이 없습니다.');
    const l=this.link(actor.id), i={id:randomUUID(),requestId,owner:actor.id,studentName:actor.name,createdAt:now(),mode:b.mode,saveAudio:b.saveAudio,
      externalConsent:b.externalConsent===true,professor:l?.consent?l.professor:null,consentEpoch:l?.consent?l.epoch:null,
      settings:{...POLICY},status:'active',hidden:false,revision:0,turns:qs.map(q=>({id:randomUUID(),question:q.text,source:q.source,example:Boolean(q.example),parent:null,answer:null,draft:'',draftVersion:0})),feedback:[],result:null};
    return this.save(i);
  }
  draft(actor,id,b) {
    const i=this.own(actor,id), t=i.turns.find(t=>t.id===b.turnId);
    requireThat(i.status==='active' && t && !t.answer && t.id===i.turns.find(t=>!t.answer)?.id,409,'현재 답변을 수정할 수 없습니다.');
    requireThat(b.version===t.draftVersion,409,'다른 창에서 저장된 답변이 있습니다. 새로 열어 확인하세요.');
    t.draft=str(b.text); t.draftVersion++; this.save(i); return i;
  }
  answer(actor,id,b) {
    const i=this.own(actor,id), t=i.turns.find(t=>t.id===b.turnId); requireThat(t,400,'질문을 확인하세요.');
    if(t.answer) return i; // Immutable turn ID is the idempotency key.
    requireThat(i.status==='active' && t.id===i.turns.find(t=>!t.answer)?.id,409,'현재 질문만 답변할 수 있습니다.');
    requireThat(b.version===t.draftVersion,409,'저장 버전이 다릅니다. 새로 열어 확인하세요.');
    requireThat(typeof b.skipped==='boolean',400,'건너뛰기 상태가 필요합니다.');
    const text=str(b.text); requireThat(b.skipped || text,400,'답변을 입력하거나 건너뛰기를 선택하세요.');
    t.answer={text:b.skipped?'':text,originalTranscript:t.originalTranscript??null,transcriptionVersion:t.transcriptionVersion??null,editedText:b.skipped?'':text,version:1,usedVersion:1,skipped:b.skipped,completedAt:now()}; t.draft=''; i.revision++;
    if(i.mode==='followup' && !t.parent && !b.skipped && text && i.settings.followupsPerQuestion>0) { i.status='followup_failed'; i.pendingTurn=t.id; }
    return this.save(i);
  }
  hide(actor,id) { const i=this.own(actor,id); i.hidden=true; return this.save(i); }
  feedback(actor,id,text) {
    const i=this.read(actor,id); requireThat(['admin','professor'].includes(actor.role) && i.status==='complete',403,'완료한 면접에만 교수자 피드백을 남길 수 있습니다.');
    text=str(text,10000); requireThat(text,400,'피드백을 입력하세요.');
    i.feedback=i.feedback.filter(f=>f.author!==actor.id); i.feedback.push({author:actor.id,name:actor.name,text,at:now()}); return this.save(i);
  }
}

export function csvPreview(input) {
  input=str(input,300000).replace(/^\uFEFF/,'');
  const rows=[]; let row=[], value='', quoted=false;
  for(let n=0;n<input.length;n++) { const c=input[n];
    if(c==='"') { if(quoted && input[n+1]==='"') {value+='"';n++;} else if(!quoted && value) throw new Fault(400,'CSV 따옴표 형식이 잘못되었습니다.'); else quoted=!quoted; }
    else if(c===',' && !quoted) {row.push(value);value='';}
    else if(c==='\n' && !quoted) {row.push(value.replace(/\r$/,''));rows.push(row);row=[];value='';}
    else value+=c;
  }
  requireThat(!quoted,400,'닫히지 않은 CSV 따옴표가 있습니다.'); row.push(value.replace(/\r$/,'')); if(row.some(Boolean))rows.push(row);
  requireThat(JSON.stringify(rows.shift())===JSON.stringify(['text','category','source','example']),400,'CSV 머리글: text,category,source,example');
  const seen=new Set(); return rows.map((r,n)=>{
    const errors=[]; if(r.length!==4)errors.push('열은 4개여야 합니다.');
    if(!r[0]?.trim() || r[0].length>2000)errors.push('질문 필수, 2000자 이하');
    if(!r[1]?.trim() || r[1].length>100)errors.push('분류 필수, 100자 이하');
    if(!r[2]?.trim() || r[2].length>500)errors.push('출처 필수, 500자 이하');
    if(!['true','false'].includes(r[3]))errors.push('example은 true 또는 false');
    if(seen.has(r[0]?.trim()))errors.push('파일 안의 중복 질문'); seen.add(r[0]?.trim());
    return {row:n+2,text:r[0]?.trim(),category:r[1]?.trim(),source:r[2]?.trim(),example:r[3]==='true',errors};
  });
}
