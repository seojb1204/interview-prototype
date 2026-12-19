import { VISUAL_VERSION } from './visual-feedback.mjs';
import { reviewScores } from './score-review.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomInt } from 'node:crypto';
import { POLICY, BANK_POLICY, EXAMPLES } from './policy.mjs';
import { BANK_EDITIONS, BANK_VERSION, BANK_OPTIONS, selectBank } from './question-bank.mjs';
import {configurePractice, writable, pendingVoice} from './practice.mjs';

export class Fault extends Error { constructor(status, message) { super(message); this.status = status; } }
export function requireThat(ok, status, message) { if (!ok) throw new Fault(status, message); }
export const now = () => new Date().toISOString();
export function str(v, max = 12000) { requireThat(typeof v === 'string' && v.length <= max, 400, '입력 형식을 확인해 주세요.'); return v.trim(); }
// One small projection per interview. Keep answers, feedback text, drafts,
// transcripts and storage keys out of list queries. Authorization is never cached.
function summarize(i) {
  const result = reviewScores(i.result);
  const roots = i.turns.filter(t => !t.parent);
  return {
    id: i.id, owner: i.owner, studentName: i.studentName, createdAt: i.createdAt,
    mode: i.mode, status: i.status, hidden: Boolean(i.hidden), score: result?.score, ...(result?.reviewRequired ? {reviewRequired:true} : {}),
    mock: i.result?.mock, airline: i.settings.airline, questionStyle: i.settings.questionStyle,
    rootCount: roots.length, answeredCount: roots.filter(t => t.answer?.text).length,
    submittedCount: roots.filter(t => t.answer).length,
    videoCount: i.turns.filter(t => t.video?.key).length,
    feedbackCount: i.feedback?.length || 0,
    // Used for filtering only. Never part of the public list contract.
    visibility: i.visibility, professor: i.professor, consentEpoch: i.consentEpoch,
    authors: (i.feedback || []).map(f => f.author)
  };
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.catalog = new Map();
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
    this.db.exec('CREATE TABLE IF NOT EXISTS question_metadata(question TEXT PRIMARY KEY REFERENCES questions(id), data TEXT); CREATE TABLE IF NOT EXISTS followup_candidates(airline TEXT PRIMARY KEY, data TEXT)');
    const installed = this.db.prepare('SELECT 1 FROM meta WHERE key=?');
    if(BANK_EDITIONS.some(e => !installed.get(e.version))) this.transaction(()=>{
      for(const { version, questions, candidates } of BANK_EDITIONS){
        if(installed.get(version)) continue;
        for(const q of questions){
          this.db.prepare('INSERT INTO questions(id,text,category,source,example) VALUES(?,?,?,?,?)').run(q.id,q.text,q.category,q.source,q.example);
          this.db.prepare('INSERT INTO question_metadata VALUES(?,?)').run(q.id,JSON.stringify(q.metadata));
        }
        for(const [airline,items] of Object.entries(candidates || {})) this.db.prepare('INSERT INTO followup_candidates VALUES(?,?)').run(airline,JSON.stringify(items));
        this.db.prepare('INSERT INTO meta VALUES(?,?)').run(version,'1');
      }
    });
    if (!this.db.prepare('SELECT 1 FROM meta WHERE key=?').get('seed')) {
      this.transaction(() => {
        for (const [category, text] of EXAMPLES) this.db.prepare('INSERT INTO questions VALUES(?,?,?,?,?)').run(randomUUID(), text, category, '프로토타입 예시 · 실제 기출 아님', 1);
        this.db.prepare('INSERT INTO meta VALUES(?,?)').run('seed', '1');
      });
    }
    // This SQLite file is owned by a single server process. Stream startup
    // recovery so even long interviews are not all materialized at once.
    const interrupted = [];
    for (const row of this.db.prepare('SELECT data FROM interviews').iterate()) {
      const i = JSON.parse(row.data);
      this.catalog.set(i.id, summarize(i));
      if (['evaluating', 'following'].includes(i.status) || i.turns.some(t => t.voice?.processing)) {
        interrupted.push(i.id);
      }
    }
    for (const id of interrupted) {
      const i = this.get(id);
      if (['evaluating', 'following'].includes(i.status)) {
        i.status = i.status === 'evaluating' ? 'evaluation_failed' : 'followup_failed';
        i.error = '서버가 중단되었습니다. 저장된 답변으로 재시도할 수 있습니다.';
      }
      for (const t of i.turns) if (t.voice?.processing) {
        t.voice.processing = false;
        t.voice.status = 'failed';
      }
      this.save(i);
    }
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    this.stagedSummaries = new Map();
    try {
      const result = fn();
      this.db.exec('COMMIT');
      for (const [id, item] of this.stagedSummaries) this.catalog.set(id, item);
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.stagedSummaries = null;
    }
  }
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
  save(i) {
    const entry = summarize(i);
    this.db.prepare('INSERT INTO interviews VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(i.id, i.owner, JSON.stringify(i));
    (this.stagedSummaries || this.catalog).set(i.id, entry);
    return i;
  }
  allowed(actor, i, links) {
    if (actor.role === 'admin' || actor.id === i.owner) return true;
    if(actor.role==='professor'&&this.professorScope==='all-new'&&i.visibility==='all-professors-v1')return true;
    if (actor.role !== 'professor') return false;
    const l = links ? links.get(i.owner) : this.link(i.owner);
    return l?.professor === actor.id && Boolean(l.consent) && l.epoch === i.consentEpoch && i.professor === actor.id;
  }
  read(actor,id) { const i = this.get(id); requireThat(this.allowed(actor,i),403,'이 기록에 접근할 권한이 없습니다.'); if(actor.role==='admin') this.audit(actor.id,'read-interview',id); return i; }
  own(actor,id) { const i=this.get(id); requireThat(i.owner===actor.id,403,'본인의 면접만 수정할 수 있습니다.'); return i; }
  summaries(actor) {
    if (actor.role === 'admin') this.audit(actor.id, 'list-interviews', 'all');
    const links = actor.role === 'professor'
      ? new Map(this.db.prepare('SELECT * FROM links WHERE professor=? AND consent=1')
        .all(actor.id).map(row => [row.student, row])) : null;
    const result = [];
    for (const item of this.catalog.values()) {
      if (!this.allowed(actor, item, links) || (actor.role === 'student' && item.hidden)) continue;
      const { visibility, professor, consentEpoch, authors, ...publicItem } = item;
      if (actor.role !== 'student') publicItem.myFeedback = authors.includes(actor.id);
      result.push(publicItem);
    }
    return result;
  }
  list(actor) { return this.summaries(actor).map(i => this.get(i.id)); }
  questions() { return this.db.prepare('SELECT q.*, m.data AS metadata FROM questions q LEFT JOIN question_metadata m ON m.question=q.id ORDER BY m.data IS NOT NULL, q.rowid').all().map(q=>({...q,metadata:q.metadata?JSON.parse(q.metadata):null})); }
  putQuestion(actor, b) {
    requireThat(actor.role==='admin',403,'관리자 권한이 필요합니다.');
    const text=str(b.text,2000), category=str(b.category,100), source=str(b.source,500);
    requireThat(text && category && source && typeof b.example==='boolean',400,'질문·분류·출처·예시 여부를 입력하세요.');
    const id=b.id ? str(b.id,100) : randomUUID();
    requireThat(!this.db.prepare('SELECT 1 FROM question_metadata WHERE question=?').get(id),409,'출처가 연결된 질문은행 문항은 새 질문으로 등록해 수정하세요.');
    this.db.prepare('INSERT INTO questions VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text,category=excluded.category,source=excluded.source,example=excluded.example').run(id,text,category,source,+b.example);
    this.audit(actor.id,'question-write',id); return id;
  }
  repeatQuestions(actor, b) {
    const repeat = b.repeat;
    requireThat(repeat && !Array.isArray(repeat) && b.questionIds === undefined, 400, '다시 연습할 기록만 선택해 주세요.');
    const previous = this.own(actor, str(repeat.interviewId, 100));
    requireThat(previous.status === 'complete', 409, '평가가 끝난 면접만 다시 연습할 수 있습니다.');
    requireThat(previous.settings.airline === b.airline && previous.settings.questionStyle === b.questionStyle,
      400, '이전 면접과 동일한 질문 구성을 사용해 주세요.');
    const roots = previous.turns.filter(t => !t.parent);
    const first = roots.find(t => t.id === repeat.firstTurnId);
    requireThat(first, 400, '다시 연습할 원질문을 선택해 주세요.');
    // Question snapshots only. The new attempt gets fresh IDs, sharing settings,
    // media choices and clocks. Follow-ups depend on the new answers.
    return [first, ...roots.filter(t => t !== first)].map(t => ({
      id: t.questionId, text: t.question, source: t.source, example: t.example,
      category: t.category, metadata: t.metadata
    }));
  }
  start(actor,b) {
    requireThat(actor.role==='student',403,'학생 계정으로 면접을 시작하세요.');
    requireThat(['basic','followup'].includes(b.mode) && typeof b.saveAudio==='boolean',400,'면접 설정을 확인하세요.');
    const requestId=str(b.requestId,100); requireThat(requestId,400,'요청 ID가 필요합니다.');
    const existing = this.db.prepare("SELECT id FROM interviews WHERE owner=? AND json_extract(data, '$.requestId')=? LIMIT 1")
      .get(actor.id, requestId);
    if (existing) return this.get(existing.id);
    const bankMode=b.airline!==undefined;
    let qs;
    if (b.repeat !== undefined) qs = this.repeatQuestions(actor, b);
    else if (!bankMode) qs = this.questions().filter(q => !q.metadata);
    if(bankMode){
      requireThat(typeof b.airline==='string' && Object.hasOwn(BANK_OPTIONS,b.airline) &&
        typeof b.questionStyle==='string' && Object.hasOwn(BANK_OPTIONS[b.airline],b.questionStyle),400,'항공사와 출제 방식을 확인하세요.');
      requireThat(!b.questionIds?.length,400,'항공사 면접은 시스템이 질문을 선택합니다.');
      if(!b.repeat){
        const count=BANK_OPTIONS[b.airline][b.questionStyle];
        qs=selectBank(this.questions(),b.airline,b.questionStyle,count);
        requireThat(qs.length===count,409,'선택한 방식의 질문이 부족합니다. 다른 출제 방식을 선택하세요.');
      }
    } else
    if (b.questionIds?.length) {
      requireThat(Array.isArray(b.questionIds) && new Set(b.questionIds).size===b.questionIds.length,400,'중복 질문을 선택할 수 없습니다.');
      qs=b.questionIds.map(id=>qs.find(q=>q.id===id)); requireThat(qs.every(Boolean),400,'질문을 다시 선택하세요.');
    } else if (!b.repeat) { for(let j=qs.length-1;j>0;j--) { const k=randomInt(j+1); [qs[j],qs[k]]=[qs[k],qs[j]]; } qs=qs.slice(0,POLICY.questionCount); }
    requireThat(qs.length,400,'등록된 질문이 없습니다.');
    const l=this.link(actor.id), i={id:randomUUID(),requestId,owner:actor.id,studentName:actor.name,createdAt:now(),mode:b.mode,saveAudio:b.saveAudio,
      aiProcessing:'automatic-v1',professor:l?.consent?l.professor:null,consentEpoch:l?.consent?l.epoch:null,
      settings:bankMode?{...BANK_POLICY,airline:b.airline,questionStyle:b.questionStyle,questionCount:qs.length,bankVersion:BANK_VERSION}:{...POLICY},status:'active',hidden:false,revision:0,turns:qs.map(q=>({id:randomUUID(),questionId:q.id,question:q.text,source:q.source,example:Boolean(q.example),category:q.category,metadata:q.metadata,parent:null,answer:null,draft:'',draftVersion:0})),feedback:[],result:null};
    configurePractice(i,b);
    if (i.settings.practice?.video && this.visuals?.enabled) i.visualVersion=VISUAL_VERSION;
    if(this.professorScope==='all-new') i.visibility='all-professors-v1';
    return this.save(i);
  }
  draft(actor,id,b) {
    const i=this.own(actor,id), t=i.turns.find(t=>t.id===b.turnId);
    requireThat(i.status==='active' && t && !t.answer && t.id===i.turns.find(t=>!t.answer)?.id,409,'현재 답변을 수정할 수 없습니다.');
    if(i.settings.practice)requireThat(t.clock,409,'질문 준비를 시작하세요.');writable(t);
    requireThat(!pendingVoice(t),409,'진행 중인 녹음을 제출하거나 버린 후 수정하세요.');
    requireThat(b.version===t.draftVersion,409,'다른 창에서 저장된 답변이 있습니다. 새로 열어 확인하세요.');
    t.draft=str(b.text); t.draftVersion++; this.save(i); return i;
  }
  answer(actor,id,b,internal=false) {
    const i=this.own(actor,id), t=i.turns.find(t=>t.id===b.turnId); requireThat(t,400,'질문을 확인하세요.');
    if(t.answer) return i; // Immutable turn ID is the idempotency key.
    if(!internal){if(i.settings.practice)requireThat(t.clock,409,'질문 준비를 시작하세요.');writable(t);}
    requireThat(!pendingVoice(t),409,'진행 중인 녹음을 제출하거나 버린 후 답변하세요.');
    requireThat(i.status==='active' && t.id===i.turns.find(t=>!t.answer)?.id,409,'현재 질문만 답변할 수 있습니다.');
    requireThat(b.version===t.draftVersion,409,'저장 버전이 다릅니다. 새로 열어 확인하세요.');
    requireThat(typeof b.skipped==='boolean',400,'건너뛰기 상태가 필요합니다.');
    const text=str(b.text); requireThat(b.skipped || text,400,'답변을 입력하거나 건너뛰기를 선택하세요.');
    t.answer={text:b.skipped?'':text,originalTranscript:t.originalTranscript??null,transcriptionVersion:t.transcriptionVersion??null,editedText:b.skipped?'':text,version:1,usedVersion:1,skipped:b.skipped,completedAt:now()}; t.draft=''; i.revision++;
    const root=t.parent||t.id,count=i.turns.filter(x=>x.parent===root).length;
    if(i.mode==='followup' && (!t.parent || i.settings.evaluationUnit==='root-group') && !b.skipped && text && count<i.settings.followupsPerQuestion) { i.status='followup_failed'; i.pendingTurn=t.id; }
    if (this.visuals && i.visualVersion && t.video?.key && !b.skipped) {
      const commit=()=>{
        this.save(i);
        this.visuals.enqueue(i,t);
        return i;
      };
      // Automatic transcription already has an audio + answer transaction.
      return this.stagedSummaries ? commit() : this.transaction(commit);
    }
    return this.save(i);
  }
  hide(actor,id) { const i=this.own(actor,id); i.hidden=true; return this.save(i); }
  feedback(actor,id,text,expected = null) {
    const i=this.read(actor,id); requireThat(['admin','professor'].includes(actor.role) && i.status==='complete',403,'완료한 면접에만 교수자 피드백을 남길 수 있습니다.');
    text=str(text,10000); requireThat(text,400,'피드백을 입력하세요.');
    const previous = i.feedback.find(f => f.author === actor.id);
    // A lost response may be retried after the write. Never replace a different
    // edit based on an old copy. Pre-version feedback used its creation time.
    if (previous?.text === text) return i;
    requireThat(previous ? expected != null && expected === (previous.version ?? previous.at) : expected === null,
      409,'다른 창에서 피드백을 변경했습니다. 저장된 내용과 비교해 주세요.');
    i.feedback = i.feedback.filter(f => f.author !== actor.id);
    i.feedback.push({author:actor.id,name:actor.name,text,at:now(),version:randomUUID()});
    return this.save(i);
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
