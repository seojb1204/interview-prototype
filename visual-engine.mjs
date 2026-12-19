import path from 'node:path';
import { access, open, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { summarizeVisual } from './visual-feedback.mjs';

const worker = fileURLToPath(new URL('vision-worker.py',import.meta.url));
const installed = fileURLToPath(new URL('vision-runtime/',import.meta.url));

function exit(child) {
  return new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>code===0 ? resolve() : reject(Error('Video worker unavailable')));
  });
}

export async function visualEngine({ffmpeg,python,runtime=installed,libraryPath}) {
  if (!ffmpeg || !python) throw Error('Missing video analysis executable');
  await Promise.all([worker,ffmpeg,python,...['face_landmarker.task','pose_landmarker_lite.task',
    process.platform==='win32'?'libmediapipe.dll':'libmediapipe.so'].map(f=>path.join(runtime,f))].map(f=>access(f)));
  // Never pass service environment variables (especially cloud credentials).
  const env={OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',
    MALLOC_ARENA_MAX:'1',MALLOC_MMAP_THRESHOLD_:'131072',MALLOC_TRIM_THRESHOLD_:'65536',MALLOC_TOP_PAD_:'65536'};
  if (process.platform==='win32') Object.assign(env,{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH});
  if (libraryPath) env.LD_LIBRARY_PATH=libraryPath; // isolated Linux fixtures
  return async function analyze(file,video,signal) {
    const {duration,mime}=video;
    const step=Math.max(1,Math.ceil(duration/180));
    const options={env,windowsHide:true};
    const abort=AbortSignal.any([signal,AbortSignal.timeout(150000)]);
    abort.throwIfAborted();
    const args=[
      '-nostdin','-threads','1','-filter_threads','1','-max_pixels','2400000','-max_alloc','67108864',
      '-protocol_whitelist','file','-f',mime==='video/mp4'?'mov':'matroska','-i',file,
      '-t',String(duration),'-map','0:v:0','-an','-sn','-dn',
      '-vf','fps=1/'+step+':start_time=0,scale=384:384:force_original_aspect_ratio=decrease',
      '-frames:v','181','-threads','1','-pix_fmt','rgb24','-c:v','ppm','-f','image2pipe','pipe:1'
    ];
    // On the small Linux host avoid running both decoders at once. The
    // anonymous file has no directory entry even if the worker crashes.
    // At most 181 small samples, no audio and no persistent thumbnails.
    let samples, decoder, model, output='';
    const jobs=[];
    const stop=()=>{ decoder?.kill('SIGKILL'); model?.kill('SIGKILL'); };
    abort.addEventListener('abort',stop,{once:true});
    try {
      if (process.platform==='linux') {
        const tmp=path.join(path.dirname(file),randomUUID()+'.frames');
        samples=await open(tmp,'wx+',0o600);
        await unlink(tmp);
        abort.throwIfAborted();
      }
      decoder=spawn(ffmpeg,args,{...options,stdio:['ignore',samples?.fd ?? 'pipe','ignore']});
      jobs.push(exit(decoder));
      if (samples) { await jobs[0]; abort.throwIfAborted(); }
      model=spawn(python,['-I','-B',worker,runtime],{...options,stdio:[samples?.fd ?? 'pipe','pipe','ignore']});
      model.stdout.setEncoding('utf8');
      model.stdout.on('data',data=>{
        output+=data;
        if (output.length>32768) stop();
      });
      jobs.push(exit(model));
      if (!samples) jobs.push(pipeline(decoder.stdout,model.stdin));
      await Promise.all(jobs);
      abort.throwIfAborted();
      if (!output.trim()) throw Error('No video frames');
      const frames=output.trim().split(/\r?\n/).map(line=>JSON.parse(line));
      return summarizeVisual(frames,step,duration);
    } catch (e) {
      stop();
      await Promise.allSettled(jobs);
      throw e;
    } finally {
      abort.removeEventListener('abort',stop);
      await samples?.close();
    }
  };
}
