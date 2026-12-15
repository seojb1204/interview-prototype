// Linux only. Rootless nginx + a private systemd user scope for the app,
// SQLite and FFmpeg. The multipart sink, generator and clients stay outside.
// No .env, live storage, identity or transcription service is used.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const file=fileURLToPath(import.meta.url);
const root=resolve(dirname(file),'..');
const host='127.0.0.1';
const url=port=>'http://'+host+':'+port;
const ffmpeg=process.env.FFMPEG_PATH || 'ffmpeg';
const mib=n=>+(Number(n)/1048576).toFixed(2);
async function listen(server){
  server.listen(0,host);
  await once(server,'listening');
  return server.address().port;
}
async function worker(){
  const dir=process.cwd();
  assert.ok(dirname(dir)===tmpdir() && /^myinterview-proxy-[\w-]+$/.test(basename(dir)));
  const [port,sink]=process.argv.slice(3).map(Number);
  assert.ok([port,sink].every(n=>Number.isInteger(n)&&n>1024&&n<=65535));
  const cg='/sys/fs/cgroup'+readFileSync('/proc/self/cgroup','utf8').trim().split('::')[1];
  const read=k=>readFileSync(join(cg,k),'utf8').trim();
  assert.equal(+read('memory.high'),192*1048576);
  assert.equal(+read('memory.max'),256*1048576);
  assert.equal(+read('pids.max'),64);
  const local = globalThis.fetch;
  globalThis.fetch=()=>{throw Error('External requests disabled');};
  const {createApp}=await import(pathToFileURL(join(dir,'server.mjs')));
  const {createProvider}=await import(pathToFileURL(join(dir,'provider.mjs')));
  const provider=createProvider({TRANSCRIPTION_PROVIDER:'groq',TRANSCRIPTION_MODEL:'fixture',
    GROQ_API_KEY:'offline-only'},false,(_address,options)=>local(url(sink)+'/synthetic',options));
  const app=await createApp({dev:true,env:{APP_ORIGIN:url(port),MEDIA_ENABLED:'true',FFMPEG_PATH:ffmpeg,
    PROFESSOR_SCOPE:'all-new'},provider,dbPath:join(dir,'generated.sqlite')});
  try{
    const upstream=await listen(app.server);
    writeFileSync('ready',String(upstream));
    for(let n=0;n<1800 && !existsSync('stop');n++) await wait(100);
    assert.ok(existsSync('stop'));
    assert.equal(app.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(app.store.db.prepare('PRAGMA foreign_key_check').all().length,0);
  }finally{
    await app.close();
    const values=Object.fromEntries(read('memory.events').split('\n').map(x=>x.split(' ')).map(([key,n])=>[key,+n]));
    writeFileSync('results.json',JSON.stringify({highMiB:192,limitMiB:256,memoryPeakMiB:mib(read('memory.peak')),
      tasksPeak:existsSync(join(cg,'pids.peak')) ? +read('pids.peak') : null,events:values}));
  }
}

async function run(){
  const dir=mkdtempSync(join(tmpdir(),'myinterview-proxy-'));
  const report={node:process.version,synthetic:true,nginx:{maxMiB:20,timeoutSeconds:90},multipart:[]};
  const sink=createServer(async(req,res)=>{
    assert.equal(req.url,'/synthetic');
    let bytes=0;
    for await(const part of req) bytes+=part.length;
    report.multipart.push(bytes);
    const ok=bytes===+req.headers['content-length'] && bytes>18*1048576 && req.headers['content-type'].startsWith('multipart/form-data;');
    await wait(150);
    res.writeHead(ok?200:400,{'Content-Type':'application/json','Connection':'close'});
    res.end(JSON.stringify({text:'승객의 요청을 확인하고 동료에게 상황을 전달했습니다.'}));
  });
  let nginx, backend, backendExit, proxyExit, reserve;
  const env={LANG:'C.UTF-8',PATH:process.env.PATH,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH,
    FFMPEG_PATH:ffmpeg,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS,
    XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,TMPDIR:tmpdir()};
  try {
    for(const n of readdirSync(root).filter(n=>/^[\w-]+\.mjs$/.test(n)))copyFileSync(join(root,n),join(dir,n));
    mkdirSync(join(dir,'public'));
    copyFileSync(join(root,'public/speech-analysis.js'),join(dir,'public/speech-analysis.js'));
    copyFileSync(join(root,'package.json'),join(dir,'package.json'));
    const generate=(...args)=>execFileSync(ffmpeg,['-nostdin','-hide_banner','-loglevel','error',...args],{cwd:dir,env});
    generate('-f','lavfi','-i','testsrc2=size=192x108:rate=3','-f','lavfi','-i','sine=f=330:r=16000',
      '-t','600','-af',"volume=enable='lt(mod(t,4),1)':volume=0",'-c:v','libvpx','-deadline','realtime',
      '-b:v','90k','-c:a','libopus','-b:a','48k','-threads','1','video.webm');
    generate('-i','video.webm','-map','0:a','-c','copy','audio.webm');
    const audio=readFileSync(join(dir,'audio.webm')), video=readFileSync(join(dir,'video.webm'));
    report.inputMiB=[mib(audio.length),mib(video.length)];
    const receiver=await listen(sink);
    reserve=createServer();
    const port=await listen(reserve);
    backend=spawn('systemd-run',['--user','--scope','--quiet','-p','MemoryHigh=192M','-p','MemoryMax=256M',
      '-p','MemorySwapMax=0','-p','TasksMax=64',process.execPath,file,'--worker',String(port),String(receiver)],
      {cwd:dir,env,stdio:['ignore','inherit','inherit']});
    backendExit=once(backend,'exit');
    for(let n=0;n<120 && !existsSync(join(dir,'ready')) && backend.exitCode===null;n++) await wait(100);
    reserve.close();
    const upstream=Number(readFileSync(join(dir,'ready'),'utf8'));
    assert.ok(Number.isInteger(upstream)&&upstream>1024);
    writeFileSync(join(dir,'nginx.conf'),`pid nginx.pid;
error_log stderr error;
events { worker_connections 64; }
http {
  access_log off;
  client_body_temp_path body;
  proxy_temp_path cache;
  fastcgi_temp_path fastcgi;
  scgi_temp_path scgi;
  uwsgi_temp_path uwsgi;
  server {
    listen 127.0.0.1:${port};
    client_max_body_size 20m;
    location / {
      proxy_pass http://127.0.0.1:${upstream};
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_read_timeout 90s;
      proxy_send_timeout 90s;
    }
  }
}`);
    nginx=spawn('nginx',['-p',dir+'/','-c','nginx.conf','-g','daemon off;','-e','stderr'],
      {cwd:dir,env,stdio:['ignore','ignore','inherit']});
    proxyExit=once(nginx,'exit');
    const origin=url(port);
    for(let n=0;n<50 && nginx.exitCode===null;n++){
      if ((await fetch(origin+'/healthz').catch(()=>null))?.ok) break;
      await wait(50);
    }
    assert.equal(nginx.exitCode,null);
    async function login(role){
      let cookie='',token='';
      const call=async(path,body,expected=200,headers={})=>{
        const raw=Buffer.isBuffer(body);
        const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(95000),
          headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':token,'Content-Type':'application/json',...headers},
          body:raw?body:JSON.stringify(body)});
        if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
        if(r.status!==expected) throw Error(path.split('?')[0]+' '+r.status+' '+(await r.text()).slice(0,200));
        if (r.headers.get('content-type')?.includes('application/json'))return r.json();
        assert.equal(r.headers.get('cache-control'),'no-store');
        assert.equal(r.headers.get('content-range')?.startsWith('bytes 100-199/'),true);
        assert.equal((await r.arrayBuffer()).byteLength,100);
      };
      if(role){
        await call('/auth/dev',{id:'dev-'+role});
        token=(await call('/api/me')).csrf;
      }
      return call;
    }
    const [a,b,p,guest]=await Promise.all(['student-a','student-b','professor',null].map(login));
    const prepare=async(client,n)=>{
      const row=await client('/api/interviews',{mode:'basic',requestId:'trial-'+n,sharingNoticeAccepted:true,
        saveAudio:true,practice:{video:true,prepareSeconds:0,answerSeconds:600}},201);
      const path='/api/interviews/'+row.id+'/',turnId=row.turns[0].id;
      await client(path+'prepare',{turnId});
      const attemptId=(await client(path+'voice-begin',{turnId})).turns[0].voice.id;
      const {uploadId}=await client(path+'video-begin',{turnId,attemptId,mime:'video/webm',background:'original'});
      async function upload(prefix,bytes,type){
        let k=0;
        for(let pos=0;pos<bytes.length;pos+=1048576){
          const args=[path+prefix+'&seq='+k,bytes.subarray(pos,pos+1048576),200,{'Content-Type':type+'/webm'}];
          await client(...args);
          if(!k)await client(...args); // lost acknowledgement
          k++;
        }
        return k;
      }
      const [parts,clips]=await Promise.all([
        upload('voice-chunk?turn='+turnId+'&attempt='+attemptId,audio,'audio'),
        upload('video-chunk?upload='+uploadId,video,'video')]);
      return {path,turnId,client,finish:async()=>{
        await client(path+'video-finish',{uploadId,parts:clips,duration:600});
        const params={turnId,attemptId,parts};
        const result=await client(path+'voice-finish',params);
        const turn=result.turns[0];
        assert.equal(turn.speechAnalysis.status,'estimate');
        assert.equal((await client(path+'voice-finish',params)).turns[0].audioId,turn.audioId);
        assert.ok(turn.audioId && turn.video.available);
        assert.ok(!Object.hasOwn(turn.video,'key') && !Object.hasOwn(turn.video,'attemptId'));
        return [path+'video/'+turnId,'/api/audio/'+turn.audioId];
      }};
    };
    const jobs=await Promise.all([prepare(a,1),prepare(b,2)]);
    const at=performance.now();
    const media=await Promise.all(jobs.map(job=>job.finish()));
    report.finishMs=Math.round(performance.now()-at);
    assert.equal(report.multipart.length,2);
    for(const [index,paths] of media.entries()){
      const {client,path,turnId}=jobs[index];
      for(const endpoint of paths){
        const range={Range:'bytes=100-199'};
        await guest(endpoint,undefined,401,range);
        await (index===0?b:a)(endpoint,undefined,403,range);
        await client(endpoint,undefined,206,range);
        await p(endpoint,undefined,206,range);
      }
      await p(path+'video-delete',{turnId},403);
      await client(path+'video-delete',{turnId});
      await p(paths[0],undefined,404);
    }
    report.authorizedRanges=8;
    report.deniedRanges=8;
    report.deletedVideos=2;
  }catch(error){
    report.failed=true;
    throw error;
  }finally{
    if(reserve?.listening) reserve.close();
    if(nginx && nginx.exitCode===null) nginx.kill('SIGQUIT');
    if(proxyExit)await proxyExit;
    writeFileSync(join(dir,'stop'),'stop');
    const result=backendExit ? await backendExit : [];
    sink.close();
    if(existsSync(join(dir,'results.json')))report.app=JSON.parse(readFileSync(join(dir,'results.json')));
    assert.equal(dirname(dir),tmpdir());
    assert.ok(basename(dir).startsWith('myinterview-proxy-'));
    rmSync(dir,{recursive:true,force:true});
    if (!report.failed) assert.equal(result[0],0,'The isolated application worker must exit cleanly');
    if(report.failed)console.error('Proxy check failed',JSON.stringify(report));
  }
  assert.equal(report.app.events.oom,0);
  assert.equal(report.app.events.oom_kill,0);
  assert.ok(report.finishMs < 90000 && report.app.memoryPeakMiB <= 256);
  console.log(JSON.stringify(report));
}
assert.ok(process.platform==='linux' && process.getuid()!==0,'Requires Linux and a non-root systemd user session');
if(process.argv[2]==='--worker') await worker();
else await run();
