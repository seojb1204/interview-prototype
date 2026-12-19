import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeClip,engine } from './visual-fixture.mjs';

const analyze=await engine();
const dir=await mkdtemp(join(tmpdir(),'mi-synthetic-vision-'));
const results={};
try {
  for (const mode of ['aligned','shifted','tilted','change','close','multiple','empty']) {
    const ext=mode==='tilted'||mode==='empty'?'mp4':'webm';
    const file=join(dir,mode+'.'+ext);
    makeClip(file,mode);
    const start=performance.now();
    const r=await analyze(file,{duration:12,mime:'video/'+ext},new AbortController().signal);
    const metrics=Object.fromEntries((r.metrics||[]).map(m=>[m.id,m.score]));
    const spans=r.metrics?.map(m=>m.span?.start??null);
    results[mode]={ms:Math.round(performance.now()-start),valid:r.valid,score:r.score,reason:r.reason,metrics,spans};
    console.log(mode,JSON.stringify(results[mode]));
  }
  assert.equal(results.aligned.score,100);
  assert.equal(results.shifted.metrics.framing,0);
  assert.equal(results.tilted.metrics.head,0);
  assert.equal(results.tilted.metrics.shoulders,0);
  assert.ok(Math.abs(results.change.spans[0]-3)<=1 && Math.abs(results.change.spans[1]-8)<=1);
  assert.equal(results.close.metrics.shoulders,undefined);
  assert.equal(results.multiple.reason,'multiple');
  assert.equal(results.empty.reason,'visibility');
  assert.equal(results.empty.score,undefined);
  await assert.rejects(analyze(join(dir,'no-file.webm'),{duration:10,mime:'video/webm'},new AbortController().signal));
  await assert.rejects(analyze(join(dir,'aligned.webm'),{duration:12,mime:'video/webm'},AbortSignal.abort()));
} finally {await rm(dir,{recursive:true,force:true});}
