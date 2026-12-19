import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { VISUAL_VERSION, summarizeVisual } from './visual-feedback.mjs';

const limit=3;
const ownFile=/^[a-f0-9-]{36}\.(?:video|frames)$/;
const discard=file=>unlink(file).catch(e=>{if (e.code!=='ENOENT') throw e;});

// Like the upload spool, this queue has one service process and one worker.
// Do not reconstruct jobs by scanning historical recordings. Each committed
// new answer gets at most one row. The GET budget is debited before I/O.
export class VisualJobs {
  constructor(store,{objects,analyze,queue,directory,automatic=true,now=Date.now}) {
    this.store=store;
    this.db=store.db;
    this.objects=objects;
    this.analyze=analyze;
    this.queue=queue;
    this.dir=path.resolve(directory);
    this.now=now;
    this.automatic=automatic;
    this.enabled=Boolean(objects && analyze);
    this.db.exec(`CREATE TABLE IF NOT EXISTS visual_jobs(
      turn TEXT PRIMARY KEY, interview TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
      media TEXT NOT NULL UNIQUE, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      due INTEGER NOT NULL, report TEXT);
      CREATE INDEX IF NOT EXISTS visual_interview ON visual_jobs(interview);
      CREATE INDEX IF NOT EXISTS visual_ready ON visual_jobs(state,due);`);
  }
  async start() {
    await mkdir(this.dir,{recursive:true,mode:0o700});
    for (const name of await readdir(this.dir)) {
      if (ownFile.test(name)) await discard(path.join(this.dir,name));
    }
    this.db.prepare(`UPDATE visual_jobs SET state=CASE WHEN attempts>=? THEN 'failed' ELSE 'queued' END,
      due=? WHERE state='processing'`).run(limit,this.now());
    this.schedule(0);
  }
  enqueue(i,t) {
    if (!this.enabled || i.visualVersion!==VISUAL_VERSION || !t.video?.key ||
        !t.answer || t.answer.skipped || t.video.attemptId!==t.voice?.id) return;
    // The muxer has already measured these clips. Nothing can be scored
    // below four seconds, so skip the storage read altogether.
    if (t.video.duration>0 && t.video.duration<4) {
      const report=summarizeVisual([],1,t.video.duration);
      this.db.prepare(`INSERT INTO visual_jobs(turn,interview,media,state,due,report)
        VALUES(?,?,?,'done',?,?) ON CONFLICT(turn) DO NOTHING`)
        .run(t.id,i.id,t.video.key,this.now(),JSON.stringify(report));
      return;
    }
    this.db.prepare(`INSERT INTO visual_jobs(turn,interview,media,state,due)
      VALUES(?,?,?,'queued',?) ON CONFLICT(turn) DO NOTHING`).run(t.id,i.id,t.video.key,this.now());
    this.schedule(0);
  }
  forget(media) {
    this.db.prepare('DELETE FROM visual_jobs WHERE media=?').run(media);
    if (this.active?.media===media) this.active.controller.abort();
  }
  // Caller supplies an authorized record. Never return internal object IDs,
  // timestamps of attempts or raw landmark data to any browser.
  reports(i) {
    if (i.status!=='complete' || i.visualVersion!==VISUAL_VERSION) return {};
    const rows=this.db.prepare('SELECT * FROM visual_jobs WHERE interview=?').all(i.id);
    const reports={};
    for (const row of rows) {
      const t=i.turns.find(t=>t.id===row.turn);
      if (!t?.answer || t.answer.skipped || t.video?.key!==row.media) continue;
      reports[t.id]=row.report ? JSON.parse(row.report) :
        {status:row.state==='failed'||!this.enabled?'failed':'pending'};
    }
    return reports;
  }
  schedule(ms) {
    if (!this.enabled || !this.automatic || this.closed || this.active) return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{
      this.runOne().catch(()=>{
        console.warn('영상 분석 대기열을 다시 확인합니다.');
        this.schedule(15000);
      });
    },ms);
    this.timer.unref();
  }
  async runOne() {
    if (this.closed || !this.enabled || this.active) return;
    const row=this.db.prepare(`SELECT * FROM visual_jobs WHERE state='queued'
      ORDER BY due,rowid LIMIT 1`).get();
    if (!row) return;
    const delay=row.due-this.now();
    if (delay>0 || this.queue.busy) return this.schedule(Math.max(500,delay));
    const i=this.store.get(row.interview), t=i.turns.find(t=>t.id===row.turn);
    if (i.visualVersion!==VISUAL_VERSION || !t?.answer || t.answer.skipped || t.video?.key!==row.media) {
      this.forget(row.media);
      return this.schedule(0);
    }
    const claimed=this.db.prepare(`UPDATE visual_jobs SET state='processing',attempts=attempts+1
      WHERE media=? AND state='queued' AND attempts<?`).run(row.media,limit);
    if (!claimed.changes) throw Error('Cannot claim video');
    const controller=new AbortController();
    this.active={media:row.media,controller};
    try {
      const work=this.process(t.video,controller.signal);
      this.active.done=work;
      const result=await work;
      this.db.prepare(`UPDATE visual_jobs SET state='done',report=? WHERE media=? AND state='processing'`)
        .run(JSON.stringify(result),row.media);
    } catch (error) {
      const fail=row.attempts+1>=limit || error.status===404;
      const due=this.now()+(row.attempts===0?15000:60000);
      this.db.prepare(`UPDATE visual_jobs SET state=?,due=? WHERE media=? AND state='processing'`)
        .run(fail?'failed':'queued',due,row.media);
    } finally {
      this.active=null;
      this.schedule(100);
    }
  }
  async process(video,signal) {
    if (!(video.bytes>0 && video.bytes<=200*1024*1024)) throw Error('Invalid media length');
    const file=path.join(this.dir,randomUUID()+'.video');
    let count=0;
    const bound=new Transform({transform(chunk,encoding,next) {
      count+=chunk.length;
      if (count>video.bytes) return next(Error('Excess bytes'));
      next(null,chunk);
    }});
    const response=await this.objects.get(video.key,undefined,signal);
    const stream=response.body instanceof Readable ? response.body : Readable.fromWeb(response.body);
    try {
      await pipeline(stream,bound,createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
      if (count!==video.bytes || response.status!==200) throw Error('Incomplete video');
      return await this.queue.run(async()=>{
        signal.throwIfAborted();
        return this.analyze(file,video,signal);
      },2);
    } finally { await discard(file); }
  }
  async close() {
    this.closed=true;
    clearTimeout(this.timer);
    this.active?.controller.abort();
    await this.active?.done?.catch(()=>{});
  }
}
