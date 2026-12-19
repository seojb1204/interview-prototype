import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { Store } from '../domain.mjs';
import { beginVoice, prepareTurn } from '../practice.mjs';
import { LocalObjects } from '../object-store.mjs';
import { VideoUploads } from '../video.mjs';
import { VoiceSessions } from '../voice.mjs';
import { MediaQueue } from '../media-queue.mjs';
import { summarizeVisual } from '../visual-feedback.mjs';
import { VisualJobs } from '../visual-jobs.mjs';

const still=[.5,.35,.14,4,1];
const aside=[.2,.35,.1,12,16];
const result=summarizeVisual(Array(8).fill(still),1,8);
test('camera scores use only valid samples and locate the longest uninterrupted issue',()=>{
  const report=summarizeVisual([still,aside,null,aside,aside,aside,still,still].map(v=>v||'missing'),1,8);
  assert.equal(report.valid,7);
  assert.equal(report.score,43);
  for(const item of report.metrics) {
    assert.equal(item.count,7);
    assert.equal(item.passed,3);
    assert.deepEqual(item.span,{start:3,end:6});
    assert.ok(item.tip);
  }
  const partial=summarizeVisual(Array(6).fill([.5,.32,.03,0,null]),1,6);
  assert.equal(partial.score,100);
  assert.equal(partial.metrics.length,2);
  assert.throws(()=>summarizeVisual([[.4,.3,.02,NaN,1]],1,4));
  assert.ok(!/감정|성격|자신감|표정|눈맞춤|시선|identity|landmarks|faceId/.test(JSON.stringify(report)));
});
test('short, incomplete, ambiguous, small or absent faces are withheld, never scored zero',()=>{
  for (const [frames,duration,reason] of [
    [[still,still,still],3,'short'],[[still,still,still,still],10,'incomplete'],
    [[still,still,'multi',still,still],5,'multiple'],
    [Array(6).fill('missing'),6,'visibility'],[Array(6).fill('small'),6,'visibility']
  ]) {
    const value=summarizeVisual(frames,1,duration);
    assert.equal(value.status,'unavailable');
    assert.equal(value.reason,reason);
    assert.equal(value.score,undefined);
  }
});

async function lab(t,{review=false,before=false,duration=8,run}={}) {
  const root=await mkdtemp(path.join(tmpdir(),'mi-visual-'));
  const dir=path.join(root,'analysis'), filename=path.join(root,'synthetic.sqlite');
  const queue=new MediaQueue(), objects=new LocalObjects(path.join(root,'objects'));
  const ctx={queue,objects,dir,now:Date.now(),reads:0};
  const get=objects.get.bind(objects);
  objects.get=async (...args)=>{ctx.reads++;return get(...args);};
  const open=async(store)=>{
    ctx.store=store;
    ctx.worker=store.visuals=new VisualJobs(store,{objects,queue,directory:dir,automatic:false,
      now:()=>ctx.now,analyze:run || (async file=>{
        assert.equal((await readFile(file)).toString(),'synthetic');
        return result;
      })});
    await ctx.worker.start();
    ctx.videos=new VideoUploads(store,objects,path.join(root,'uploads'),null,queue);
  };
  const store=new Store(filename);
  await open(store);
  t.after(async()=>{
    await ctx.worker.close();
    ctx.store.db.close();
    assert.equal(path.dirname(root),tmpdir());
    assert.ok(path.basename(root).startsWith('mi-visual-'));
    await rm(root,{recursive:true,force:true});
  });
  ctx.reopen=async()=>{
    await ctx.worker.close();
    ctx.store.db.close();
    await open(new Store(filename));
  };
  const user=ctx.user=store.addUser('synthetic','a@example.test','합성 계정');
  if(before) store.visuals=null;
  const i=store.start(user,{mode:'basic',requestId:'one',airline:'ZE',questionStyle:'application',
    saveAudio:false,practice:{prepareSeconds:0,answerSeconds:90,video:true,reviewTranscript:review}});
  store.visuals=ctx.worker;
  const id=ctx.id=i.id, turnId=ctx.turn=i.turns[0].id;
  prepareTurn(store,user,id,turnId);
  const attemptId=beginVoice(store,user,id,{turnId}).turns[0].voice.id;
  const {uploadId}=await ctx.videos.begin(user,id,{turnId,attemptId,mime:'video/webm',background:'original'});
  await ctx.videos.chunk(user,id,uploadId,0,Buffer.from('synthetic'));
  await ctx.videos.finish(user,id,{uploadId,parts:1,duration});
  const voice=new VoiceSessions(store,{async transcribe(){return '저는 먼저 의견을 듣겠습니다.';}},null,queue);
  voice.receive(user,id,turnId,attemptId,0,'audio/webm',Buffer.from('sample'));
  ctx.confirm=()=>voice.finish(user,id,{turnId,attemptId,parts:1});
  ctx.row=()=>ctx.store.db.prepare('SELECT * FROM visual_jobs WHERE turn=?').get(turnId);
  ctx.publish=()=>{
    const i=ctx.store.get(id);
    i.status='complete';
    return ctx.store.save(i);
  };
  return ctx;
}

test('only a committed, non-skipped answer creates a job, and only completion reveals the report',async t=>{
  const c=await lab(t,{review:true});
  assert.equal(c.row(),undefined);
  const i=await c.confirm();
  assert.equal(i.turns[0].voice.status,'review');
  assert.equal(c.row(),undefined);
  const answer={turnId:c.turn,skipped:false,text:'제가 확인하겠습니다.',version:i.turns[0].draftVersion};
  const done=c.store.answer(c.user,c.id,answer);
  c.store.answer(c.user,c.id,answer);
  assert.equal(c.row().state,'queued');
  await Promise.all([c.worker.runOne(),c.worker.runOne()]);
  assert.equal(c.reads,1);
  assert.deepEqual(c.worker.reports(done),{});
  assert.deepEqual(c.worker.reports(c.publish())[c.turn],result);
  assert.equal(c.store.get(c.id).camera,undefined);
  await c.videos.remove(c.user,c.id,c.turn);
  assert.equal(c.row(),undefined);
  assert.deepEqual(await readdir(c.dir),[]);
});
test('old records and skipped confirmed videos are never scheduled',async t=>{
  const old=await lab(t,{before:true});
  await old.confirm();
  await old.reopen();
  await old.worker.runOne();
  assert.equal(old.reads,0);
  assert.equal(old.row(),undefined);
  const skip=await lab(t,{review:true});
  const i=await skip.confirm();
  skip.store.answer(skip.user,i.id,{turnId:skip.turn,skipped:true,text:'',version:i.turns[0].draftVersion});
  assert.equal(skip.row(),undefined);
});
test('the known duration of a short clip is enough to withhold without a GET',async t=>{
  const c=await lab(t,{duration:3});
  await c.confirm();
  await c.worker.runOne();
  assert.equal(c.reads,0);
  assert.equal(c.row().attempts,0);
  assert.equal(c.worker.reports(c.publish())[c.turn].reason,'short');
});
test('rollback also removes queued work and saved answer',async t=>{
  const c=await lab(t,{review:true});
  const i=await c.confirm();
  assert.throws(()=>c.store.transaction(()=>{
    c.store.answer(c.user,i.id,{turnId:c.turn,skipped:false,text:'연습',version:i.turns[0].draftVersion});
    assert.ok(c.row());
    throw Error('interrupted');
  }),/interrupted/);
  assert.equal(c.row(),undefined);
  assert.equal(c.store.get(c.id).turns[0].answer,null);
});
test('persistent budget survives restart, backs off, and stops after three GET requests',async t=>{
  const c=await lab(t,{run:async()=>{throw Error('temporary');}});
  await c.confirm();
  await c.worker.runOne();
  assert.equal(c.reads,1);
  assert.equal(c.row().attempts,1);
  await c.worker.runOne();
  assert.equal(c.reads,1);
  await c.reopen();
  c.now+=15000;
  await c.worker.runOne();
  assert.equal(c.row().attempts,2);
  c.now+=60000;
  await c.worker.runOne();
  await c.reopen();
  await c.worker.runOne();
  assert.equal(c.reads,3);
  assert.equal(c.row().state,'failed');
  assert.deepEqual(c.worker.reports(c.publish())[c.turn],{status:'failed'});
  assert.deepEqual(await readdir(c.dir),[]);
});
test('unclean shutdown consumes its reserved read, drops only owned scratch files, and resumes',async t=>{
  const c=await lab(t);
  await c.confirm();
  c.store.db.exec("UPDATE visual_jobs SET state='processing', attempts=1");
  await writeFile(path.join(c.dir,randomUUID()+'.video'),'interrupted');
  await writeFile(path.join(c.dir,'keep.txt'),'unrelated');
  await c.reopen();
  assert.deepEqual(await readdir(c.dir),['keep.txt']);
  await c.worker.runOne();
  assert.equal(c.row().attempts,2);
  assert.equal(c.row().state,'done');
  assert.equal(c.reads,1);
  c.store.db.exec("UPDATE visual_jobs SET state='processing',attempts=3,report=NULL");
  await c.reopen();
  await c.worker.runOne();
  assert.equal(c.row().state,'failed');
  assert.equal(c.reads,1);
});
test('foreground jobs take priority, and deleting a clip prevents stale publication',async t=>{
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  const c=await lab(t,{run:async (path,video,signal)=>{started.resolve(signal);return finish.promise;}});
  await c.confirm();
  const foreground=Promise.withResolvers();
  const busy=c.queue.run(()=>foreground.promise);
  await c.worker.runOne();
  assert.equal(c.reads,0);
  foreground.resolve();await busy;
  const job=c.worker.runOne();
  const signal=await started.promise;
  assert.deepEqual(c.worker.reports(c.publish())[c.turn],{status:'pending'});
  await c.videos.remove(c.user,c.id,c.turn);
  assert.equal(signal.aborted,true);
  finish.resolve(result);
  await job;
  assert.equal(c.row(),undefined);
  assert.deepEqual(await readdir(c.dir),[]);
});
