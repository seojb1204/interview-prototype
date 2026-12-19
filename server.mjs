import http from 'node:http';
import { makeBroker } from './dongseol.mjs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Store, Fault, requireThat, csvPreview, str } from './domain.mjs';
import { createProvider, Jobs } from './provider.mjs';
import { modelSchedule } from './model-policy.mjs';
import { POLICY } from './policy.mjs';
import { MediaQueue, MediaReplies } from './media-queue.mjs';
import { reviewScores } from './score-review.mjs';
import { AIRLINES, BANK_OPTIONS, BANK_VERSION } from './question-bank.mjs';
import { verifyGoogleToken, googleJson } from './google-auth.mjs';
import {prepareTurn,beginVoice,canDiscardVoice,discardVoice,expireTurn,writable} from './practice.mjs';
import {VoiceSessions} from './voice.mjs';
import {LocalObjects,S3Objects,byteRange} from './object-store.mjs';
import {VideoUploads} from './video.mjs';
import {VisualJobs} from './visual-jobs.mjs';
import {visualEngine} from './visual-engine.mjs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const ROOT=path.dirname(fileURLToPath(import.meta.url));
const token=()=>randomBytes(32).toString('base64url');
const cookie=(req,key)=>req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(key+'='))?.slice(key.length+1);
async function body(req,limit=1000000) { const chunks=[];let size=0;for await(const c of req){size+=c.length;requireThat(size<=limit,413,'요청 크기가 너무 큽니다. 녹음을 나누거나 텍스트를 사용하세요.');chunks.push(c);}return Buffer.concat(chunks); }
async function json(req) {try{const data=JSON.parse((await body(req)).toString()||'{}');requireThat(data && typeof data==='object' && !Array.isArray(data),400,'요청 내용을 확인하세요.');return data;}catch(e){if(e instanceof Fault)throw e;throw new Fault(400,'JSON 입력이 잘못되었습니다.');}}
function materialLabel(turn) {
  const m = turn.metadata;
  return m?.kind === 'application' ? m.sourceYear + ' · ' + m.sourceKind : undefined;
}
function send(res,status,data,headers={}) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});
  res.end(JSON.stringify(data,(key,value) => {
    if (key === 'result' && value) return reviewScores(value);
    // Serve video through the authorized interview route. Private object keys
    // and upload/attempt handles are not playback links for reviewers.
    if (key === 'video' && value?.key) {
      const { key:objectKey, attemptId, ...metadata } = value;
      return { ...metadata, available:true };
    }
    if (key === 'voice' && value?.id && res.actor && !res.student) {
      return { status:value.status };
    }
    if (res.student && value?.metadata) {
      return { ...value,materialLabel:materialLabel(value),metadata:undefined,source:'',example:undefined,questionId:undefined };
    }
    return value;
  }));
}
// The deployed reviewer view contains submitted text only, including during
// an active interview and after a feedback or administrative media update.
function recordFor(actor, interview,visuals) {
  const camera=visuals?.reports(interview);
  const extra=camera && Object.keys(camera).length ? {camera} : {};
  if (actor.id === interview.owner) return {...interview,...extra};
  const {id,owner,studentName,createdAt,mode,status,hidden,result,feedback} = interview;
  const {airline,disclaimer,rubric,rubricVersion} = interview.settings;
  const turns = interview.turns.map(t => {
    const item = { id:t.id,question:t.question,parent:t.parent,answer:null,materialLabel:materialLabel(t) };
    if (!t.answer) return item;
    item.answer = { skipped:t.answer.skipped,text:t.answer.skipped ? '' : t.answer.text };
    if (!t.answer.skipped) {
      item.audioId = t.audioId;
      if (t.video?.key) item.video = {available:true};
      else if (t.video?.deleted) item.video = {deleted:true};
      item.speechAnalysis = t.speechAnalysis;
    }
    return item;
  });
  return {id,owner,studentName,createdAt,mode,status,hidden,turns,result,feedback,...extra,
    settings:{airline,disclaimer,rubric,rubricVersion,questionStyle:interview.settings.questionStyle}};
}

const publicFiles = new Set([
  '/', '/app.js', '/ui.js', '/admin.js', '/input-meter.js', '/navigation.js', '/records.js', '/review.js', '/camera-review.js', '/setup.js',
  '/style.css', '/practice-ui.js', '/speech-analysis.js', '/video-capture.js', '/chunk-queue.js'
]);
const modelAsset = /^\/vendor\/(vision_bundle\.mjs|wasm\/vision_wasm_(?:module_)?internal\.(?:js|wasm))$/;

// Only called for the explicit asset names above. Never read an entire 15 MB
// WASM module for every simultaneous student or cache a private recording here.
async function sendAsset(req,res,urlPath,mediaAsset) {
  const file = urlPath === '/' ? 'index.html' : urlPath.slice(1);
  const location = file.startsWith('vendor/')
    ? path.join(ROOT,'node_modules/@mediapipe/tasks-vision',file.slice(7))
    : path.join(ROOT,'public',file);
  const { mtimeMs,size } = await stat(location);
  const tag = 'W/"' + size.toString(16) + '-' + mtimeMs.toString(16) + '"';
  const content = {
    '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
    '.css':'text/css; charset=utf-8', '.html':'text/html; charset=utf-8', '.wasm':'application/wasm'
  }[path.extname(file)] || 'application/octet-stream';
  res.setHeader('Cache-Control',mediaAsset ? 'public,max-age=86400' : 'no-cache');
  res.setHeader('ETag',tag);
  if (req.headers['if-none-match'] === tag) { res.writeHead(304); return res.end(); }
  res.writeHead(200,{ 'Content-Type':content,'Content-Length':size });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(location),res);
}

export async function createApp({env=process.env,dev=false,demo=false,dbPath,provider,visualAnalyzer,googleFetch=fetch,brokerFetch=fetch,scheduleFetch=dev || demo ? null : fetch}={}) {
  requireThat(!(env.NODE_ENV==='production' && (dev||demo)),500,'운영 환경에서는 개발 로그인을 사용할 수 없습니다.');
  requireThat(!demo || dev,500,'모의 AI는 개발 환경에서만 사용할 수 있습니다.');
  const origin=env.APP_ORIGIN||`http://127.0.0.1:${env.PORT||4173}`;
  const urlOrigin=new URL(origin); requireThat(urlOrigin.pathname==='/' && urlOrigin.origin===origin,500,'APP_ORIGIN은 경로 없는 origin이어야 합니다.');
  requireThat(!dev || ['127.0.0.1','localhost'].includes(urlOrigin.hostname),500,'개발 로그인은 루프백 주소에서만 가능합니다.');
  requireThat(env.NODE_ENV!=='production' || urlOrigin.protocol==='https:',500,'운영 환경에는 HTTPS가 필요합니다.');
  const ds = makeBroker(env,brokerFetch);
  const hash = value => createHash('sha256').update((ds ? 'ds:' : '') + value).digest('hex');
  const sidCookie = ds ? '__Host-ds_interview' : 'sid';
  const tempDb=dev && dbPath===':temporary:';
  const sandbox=tempDb || (env.MEDIA_ENABLED==='true' && dev && dbPath===':memory:')
    ? await mkdtemp(path.join(tmpdir(),'myinterview-media-')) : null;
  const filename=tempDb ? path.join(sandbox,'generated.sqlite') : dbPath||path.resolve(ROOT,env.DB_PATH||(dev?'data/development.sqlite':'data/interview.sqlite'));
  if(filename!==':memory:')await mkdir(path.dirname(filename),{recursive:true});
  const store=new Store(filename);provider ||=createProvider(env,demo);const jobs=new Jobs(store,provider), oauth=new Map(), voiceJobs=new Map();
  const schedule = modelSchedule(scheduleFetch);
  const mediaQueue = new MediaQueue(2,56), replies = new MediaReplies();
  const voice=new VoiceSessions(store,provider,env.FFMPEG_PATH,mediaQueue);
  const mediaEnabled=env.MEDIA_ENABLED==='true';
  const objects = mediaEnabled ? (dev
    ? new LocalObjects(path.join(sandbox || path.join(ROOT, 'data'), 'private-video'))
    : new S3Objects(env)) : null;
  const staging = sandbox ? path.join(sandbox, 'staging')
    : env.VIDEO_STAGING_PATH || path.join(path.dirname(filename), 'video-staging');
  const videos = objects ? new VideoUploads(store, objects, staging, env.FFMPEG_PATH,mediaQueue) : null;
  // Releases opt in explicitly. Plain development/test runs never discover
  // local model files implicitly and legacy interviews have no version tag.
  const enabled=env.VIDEO_ANALYSIS_ENABLED==='true' || (!dev && env.VIDEO_ANALYSIS_ENABLED===undefined &&
    existsSync(path.join(ROOT,'vision-runtime','ENABLED')));
  if (enabled && videos && !visualAnalyzer) {
    visualAnalyzer=await visualEngine({ffmpeg:env.FFMPEG_PATH,python:env.VIDEO_PYTHON_PATH||'/usr/bin/python3'});
  }
  const visuals=videos && new VisualJobs(store,{objects,analyze:visualAnalyzer,queue:mediaQueue,
    directory:path.join(staging,'analysis')});
  if (visuals) {
    store.visuals=visuals;
    await visuals.start();
  }
  const releaseUnusedAudio = setInterval(() => voice.sweep(), 60_000);
  releaseUnusedAudio.unref();
  // Same one-hour inactivity cutoff as begin(). Clean staging even if
  // nobody else records this afternoon. This never scans saved objects.
  const releaseStaging = videos && setInterval(() => {
    videos.sweep().catch(() => console.warn('임시 영상 정리를 다음 주기에 다시 시도합니다.'));
  },15 * 60_000);
  releaseStaging?.unref();
  store.professorScope=env.PROFESSOR_SCOPE==='all-new'?'all-new':'assigned';
  const secure=ds || urlOrigin.protocol==='https:'?'; Secure':'';
  if(dev)for(const [id,name,role] of [['student-a','김하늘','student'],['student-b','이서윤','student'],['professor','박교수','professor'],['admin','관리자','admin']])store.addUser('dev-'+id,id+'@example.test',name,role);
  function session(req) {
    const value=cookie(req,sidCookie);requireThat(value,401,'로그인이 필요합니다.');
    const s=store.db.prepare('SELECT * FROM sessions WHERE hash=? AND expires>?').get(hash(value),Date.now());requireThat(s,401,'세션이 만료되었습니다. 다시 로그인하세요.');
    requireThat(dev || !s.user.startsWith('dev-'),401,'개발 세션은 일반 실행 환경에서 사용할 수 없습니다.');
    return {...s,actor:store.user(s.user)};
  }
  function login(res,user,sid=token(),ttl=28800) {
    const csrf=token();store.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(sid),user.id,csrf,Date.now()+ttl*1000);
    return {'Set-Cookie':`${sidCookie}=${sid}; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=${ttl}`};
  }
  function sameOrigin(req) {requireThat(req.headers.origin===origin,403,'허용되지 않은 요청 출처입니다.');}
  const clearState = `oauth_state=; HttpOnly; SameSite=Lax; Path=/auth/google${secure}; Max-Age=0`;
  const server=http.createServer(async(req,res)=>{
    let signInFailure;
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy',`microphone=(self), camera=${mediaEnabled?'(self)':'()'}`);
    try {
      requireThat(req.headers.host===urlOrigin.host,403,'허용되지 않은 호스트입니다.');
      const url=new URL(req.url,origin), p=url.pathname, method=req.method;
      if(p==='/healthz' && method==='GET') {store.db.prepare('SELECT 1').get();return send(res,200,{status:'ok'});}
      if (method === 'GET' || method === 'HEAD') {
        if (p === '/favicon.ico') {
          res.writeHead(204,{ 'Cache-Control':'public,max-age=86400' });
          return res.end();
        }
        const mediaAsset = mediaEnabled && (p === '/models/selfie_segmenter.tflite' || modelAsset.test(p));
        if (mediaAsset || publicFiles.has(p)) return await sendAsset(req,res,p,mediaAsset);
      }
      if(p==='/api/status' && method==='GET')return send(res,200,{dev,mediaEnabled,videoAnalysis:Boolean(visuals?.enabled),professorScope:store.professorScope,policy:POLICY,airlines:env.BANK_ENABLED==='false'?{}:AIRLINES,bankOptions:env.BANK_ENABLED==='false'?{}:BANK_OPTIONS,bankVersion:BANK_VERSION,ai:provider.status,...(ds?{dongseol:true}:{}),google:Boolean(ds || env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)?'configured-unverified':'disconnected'});
      if(p==='/auth/dev' && method==='POST') {
        requireThat(dev && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress),404,'경로를 찾을 수 없습니다.');sameOrigin(req);
        const b=await json(req),user=store.user(b.id);requireThat(user && user.id.startsWith('dev-'),400,'개발 계정을 선택하세요.');
        const old=cookie(req,sidCookie);if(old)store.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(old));
        return send(res,200,{ok:true},login(res,user));
      }
      if(p==='/auth/google' && method==='GET') {
        signInFailure = 'unavailable';
        if (ds) return ds.begin(res,url.searchParams.get('passive') === '1',url.searchParams.get('remember') === '1');
        requireThat(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,503,'Google 로그인 미연결: 서버 OAuth 설정이 필요합니다.');
        for(const [key,v] of oauth)if(v.expires<Date.now())oauth.delete(key);
        const state=token(),nonce=token(),verifier=token();oauth.set(state,{nonce,verifier,expires:Date.now()+600000});
        const q=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:origin+'/auth/google/callback',response_type:'code',scope:'openid email profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
        res.writeHead(302,{'Cache-Control':'no-store',Location:'https://accounts.google.com/o/oauth2/v2/auth?'+q,'Set-Cookie':`oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/auth/google${secure}; Max-Age=600`});return res.end();
      }
      if(p==='/auth/google/callback' && method==='GET') {
        signInFailure = 'expired';
        if (ds) {
          const {claims,passive} = await ds.finish(url,cookie(req,'__Host-ds_flow'));
          signInFailure = 'failed';
          const clearFlow = '__Host-ds_flow=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0';
          res.setHeader('Cache-Control','no-store');
          if (!claims || (passive && !store.user('google-' + claims.sub))) {
            res.writeHead(303,{Location:'/?ds=checked','Set-Cookie':clearFlow});
            return res.end();
          }
          requireThat(typeof claims.sub === 'string' && claims.sub && typeof claims.email === 'string' &&
            claims.email && typeof claims.sid === 'string' && claims.sid &&
            Number.isSafeInteger(claims.ttl) && claims.ttl > 0,502,'동설 로그인 정보를 확인하세요.');
          const id = 'google-' + claims.sub;
          const emailOwner = store.db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE AND id<>?');
          const checkEmail = () => requireThat(!emailOwner.get(claims.email,id),409,'기존 계정 연결을 확인하세요.');
          checkEmail();
          const raw = token();
          await ds.call('bind',{local:hash(raw),sid:claims.sid});
          const headers = store.transaction(() => {
            checkEmail();
            const role = claims.email.toLowerCase() === env.ADMIN_EMAIL?.toLowerCase() ? 'admin' : 'student';
            const user = store.addUser(id,claims.email,claims.name || claims.email,role);
            const old = cookie(req,sidCookie);
            if (old) store.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(old));
            return login(res,user,raw,claims.ttl);
          });
          res.writeHead(303,{Location:'/','Set-Cookie':[headers['Set-Cookie'],clearFlow]});
          return res.end();
        }
        const state = url.searchParams.get('state'), pending = oauth.get(state);
        requireThat(pending && pending.expires > Date.now() && cookie(req,'oauth_state') === state,400,
          '로그인 요청이 만료되었거나 유효하지 않습니다. 처음부터 다시 시도하세요.');
        oauth.delete(state);
        signInFailure = url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed';
        requireThat(url.searchParams.get('code') && !url.searchParams.get('error'),400,'Google 로그인이 완료되지 않았습니다.');
        const data=await googleJson('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:url.searchParams.get('code'),client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:origin+'/auth/google/callback',grant_type:'authorization_code',code_verifier:pending.verifier})},googleFetch);
        const jwks=await googleJson('https://www.googleapis.com/oauth2/v3/certs',{},googleFetch);
        const claims=verifyGoogleToken(data.id_token,jwks.keys,{clientId:env.GOOGLE_CLIENT_ID,nonce:pending.nonce});
        const id = 'google-' + claims.sub;
        const emailOwner = store.db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE AND id<>?').get(claims.email,id);
        if (emailOwner) throw new Fault(409,'계정 정보를 확인하지 못했습니다. 관리자에게 문의하세요.');
        const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim().slice(0,200) : claims.email;
        const user = store.addUser(id,claims.email,name,claims.email.toLowerCase()===env.ADMIN_EMAIL?.toLowerCase()?'admin':'student');
        const old=cookie(req,sidCookie);if(old)store.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(old));
        const sessionHeaders = login(res,user);
        res.writeHead(302,{ Location:'/', 'Cache-Control':'no-store',
          'Set-Cookie':[sessionHeaders['Set-Cookie'],clearState] });
        return res.end();
      }
      let s=session(req);
      if (ds) {
        requireThat((await ds.call('check',{local:s.hash})).active === true,401,'동설 로그인이 만료되었습니다.');
        s=session(req); // Role changes and logout can land during the broker round trip.
      }
      const actor=s.actor;
      res.actor=actor;
      res.student=actor.role==='student';
      if(method!=='GET') {sameOrigin(req);requireThat(req.headers['x-csrf-token']===s.csrf,403,'요청 확인 토큰이 잘못되었습니다. 페이지를 다시 여세요.');}
      if(p==='/api/me' && method==='GET')return send(res,200,{user:actor,serverNow:Date.now(),csrf:s.csrf,link:store.link(actor.id),professor:store.user(store.link(actor.id)?.professor||'')?.name});
      if(p==='/api/logout' && method==='POST') {
        if(ds) await ds.call('logout',{local:s.hash});
        store.db.prepare('DELETE FROM sessions WHERE hash=?').run(s.hash);
        return send(res,200,{ok:true},{'Set-Cookie':`${sidCookie}=; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=0`});
      }
      if(p==='/api/questions' && method==='GET')return send(res,200,store.questions().filter(q=>actor.role!=='student'||!q.metadata));
      if(p==='/api/consent' && method==='POST'){store.consent(actor,(await json(req)).granted);return send(res,200,{ok:true});}
      if(p==='/api/interviews' && method==='GET')return send(res,200,store.summaries(actor));
      if(p==='/api/interviews' && method==='POST'){const b=await json(req);requireThat(!b.practice?.video||mediaEnabled,503,'영상 저장 기능은 아직 운영에 활성화되지 않았습니다.');requireThat(env.BANK_ENABLED!=='false'||b.airline===undefined,503,'항공사 질문은행 점검 중입니다. 기존 질문으로 연습해 주세요.');return send(res,201,store.start(actor,b));}
      const mediaMatch=p.match(/^\/api\/interviews\/([^/]+)\/video\/([^/]+)$/);
      if(mediaMatch&&method==='GET'){requireThat(videos,503,'영상 기능이 비활성화되었습니다.');const i=store.read(actor,mediaMatch[1]),t=i.turns.find(t=>t.id===mediaMatch[2]);requireThat(t?.video?.key,404,'보관된 영상이 없습니다.');if(req.headers.range)byteRange(t.video.bytes,req.headers.range);const r=await objects.get(t.video.key,req.headers.range);res.writeHead(r.status,{'Content-Type':t.video.mime,'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin',...r.headers});await pipeline(r.body instanceof Readable?r.body:Readable.fromWeb(r.body),res);return;}
      const match=p.match(/^\/api\/interviews\/([^/]+)(?:\/(draft|answer|followup|evaluate|hide|feedback|transcribe|prepare|voice-begin|voice-chunk|voice-progress|voice-finish|voice-discard|expire|video-begin|video-chunk|video-finish|video-cancel|video-delete|camera))?$/);
      if(match) {
        const [,id,action]=match;
        if(!action && method==='GET')return send(res,200,recordFor(actor,store.read(actor,id),visuals));
        if(action==='camera' && method==='GET') {
          const i=store.read(actor,id);
          return send(res,200,visuals?.reports(i) || {});
        }
        requireThat(method==='POST',405,'지원하지 않는 요청 방식입니다.');
        if(action?.startsWith('video-'))requireThat(videos,503,'영상 기능이 비활성화되었습니다.');
        if(action==='video-chunk'){videos.own(actor,id,url.searchParams.get('upload'));return send(res,200,await videos.chunk(actor,id,url.searchParams.get('upload'),Number(url.searchParams.get('seq')),await body(req,4*1024*1024)));}
        if(action==='voice-chunk'){
          const receivedAt=Date.now(),turnId=url.searchParams.get('turn'),attempt=url.searchParams.get('attempt');voice.check(actor,id,turnId,attempt);
          const bytes=await body(req,2*1024*1024);return send(res,200,voice.receive(actor,id,turnId,attempt,Number(url.searchParams.get('seq')),req.headers['content-type']||'',bytes,receivedAt));
        }
        if(action==='transcribe') {
          let i=store.own(actor,id);const turnId=url.searchParams.get('turn'),t=i.turns.find(t=>t.id===turnId);
          requireThat(i.status==='active' && t && !t.answer && i.turns.find(t=>!t.answer)?.id===turnId,409,'현재 질문의 음성만 인식할 수 있습니다.');
          requireThat(!i.settings.practice,409,'새 면접의 녹음 처리 경로를 사용하세요.');
          const mime=req.headers['content-type']?.split(';')[0];requireThat(['audio/webm','audio/ogg','audio/mp4','audio/wav'].includes(mime),400,'지원하지 않는 녹음 형식입니다.');
          const key=id+':'+turnId;requireThat(!voiceJobs.has(key),409,'음성 인식이 이미 진행 중입니다.');voiceJobs.set(key,true);
          try {
            const bytes=await body(req,20*1024*1024);requireThat(bytes.length>0,400,'녹음 파일이 비어 있습니다.');
            const transcript=await provider.transcribe(bytes,mime);i=store.own(actor,id);const latest=i.turns.find(t=>t.id===turnId);
            requireThat(i.status==='active' && !latest.answer && latest.draftVersion===t.draftVersion,409,'인식 중 답변이 변경되었습니다. 저장된 답변을 확인하세요.');
            latest.transcriptionVersion=(latest.transcriptionVersion||0)+1;
            latest.transcripts ||= []; latest.transcripts.push({version:latest.transcriptionVersion,text:transcript,at:new Date().toISOString()});
            latest.originalTranscript=transcript;latest.draft=transcript;latest.draftVersion++;
            store.transaction(()=>{if(i.saveAudio) {
              latest.audioId ||= randomUUID();store.db.prepare('INSERT INTO audio VALUES(?,?,?,?,?) ON CONFLICT(interview,turn) DO UPDATE SET mime=excluded.mime,bytes=excluded.bytes').run(latest.audioId,id,turnId,mime,bytes);
            }store.save(i);});
            return send(res,200,i);
          }finally{voiceJobs.delete(key);}
        }
        const b=await json(req);
        if ((action==='video-finish'||action==='voice-finish') && (b.waitForMedia===true || b.mediaTicket!==undefined)) {
          store.own(actor,id);
          const waiting=await replies.wait(actor.id,id,action,b,async()=>{
            if(action==='video-finish') return videos.finish(actor,id,b);
            videos?.assertSettled(id,b.attemptId);
            return voice.finish(actor,id,b);
          });
          return waiting ? send(res,202,waiting) : send(res,200,store.own(actor,id));
        }
        if(action==='video-begin')return send(res,200,await videos.begin(actor,id,b));
        if(action==='video-finish')return send(res,200,await videos.finish(actor,id,b));
        if(action==='video-cancel') {
          if (b.attemptId) {
            // Explicitly let an owner abandon the video part of an interrupted
            // attempt. Never affect an earlier video or an answered question.
            const { t } = voice.check(actor,id,b.turnId,b.attemptId);
            requireThat(!t.voice.processing,409,'이미 녹음을 처리하고 있습니다.');
            await videos.discard(actor,id,b.attemptId);
          } else await videos.cancel(actor,id,b.uploadId);
          return send(res,200,{ok:true});
        }
        if (action === 'video-delete') {
          if (Object.hasOwn(b,'replaceForAttempt')) {
            await videos.removePrevious(actor,id,b.turnId,b.replaceForAttempt);
            return send(res,200,{ ok:true });
          }
          return send(res,200,recordFor(actor,await videos.remove(actor,id,b.turnId),visuals));
        }
        if(action==='prepare')return send(res,200,{interview:prepareTurn(store,actor,id,b.turnId,Date.now(),videos,b.withoutVideo===true),serverNow:Date.now()});
        if(action==='voice-progress') return send(res,200,voice.progress(actor,id,b));
        if(action==='voice-begin')return send(res,200,beginVoice(store,actor,id,b));
        if (action === 'voice-discard') {
          canDiscardVoice(store,actor,id,b);
          // Keep the turn locked if storage is temporarily unavailable.
          if (videos) await videos.discard(actor,id,b.attemptId);
          const latest = discardVoice(store,actor,id,b);
          voice.release(b.attemptId);
          return send(res,200,latest);
        }
        if (action === 'voice-finish') {
          store.own(actor,id);
          videos?.assertSettled(id,b.attemptId);
          return send(res,200,await voice.finish(actor,id,b));
        }
        if(action==='expire')return send(res,200,expireTurn(store,actor,id,b.turnId));
        if(action==='draft')return send(res,200,store.draft(actor,id,b));
        if(action==='answer')return send(res,200,store.answer(actor,id,b));
        if(action==='followup'||action==='evaluate')return send(res,200,recordFor(actor,await jobs.run(actor,id,action),visuals));
        if(action==='hide')return send(res,200,store.hide(actor,id));
        if(action==='feedback')return send(res,200,recordFor(actor,store.feedback(actor,id,b.text,b.expected),visuals));
      }
      const audioMatch=p.match(/^\/api\/audio\/([^/]+)$/);
      if(audioMatch && method==='GET') {
        const key = audioMatch[1];
        const a = store.db.prepare('SELECT interview,mime,length(bytes) AS size FROM audio WHERE id=?').get(key);
        requireThat(a,404,'녹음이 없습니다.');
        store.read(actor,a.interview);
        const { status, start, end, headers } = byteRange(a.size, req.headers.range);
        // Only materialize the authorized range. Node can send a Uint8Array directly.
        const { bytes } = store.db.prepare('SELECT substr(bytes,?,?) AS bytes FROM audio WHERE id=?')
          .get(start + 1, end - start + 1, key);
        res.writeHead(status, { ...headers, 'Content-Type':a.mime, 'Cache-Control':'no-store',
          'Cross-Origin-Resource-Policy':'same-origin' });
        return res.end(bytes);
      }
      if(p==='/api/professor/students' && method==='GET') {
        requireThat(['professor','admin'].includes(actor.role),403,'교수자 권한이 필요합니다.');
        const students = new Map();
        for (const i of store.summaries(actor)) {
          if (!students.has(i.owner)) {
            students.set(i.owner, { id: i.owner, name: store.user(i.owner)?.name, count: 0, last: i.createdAt });
          }
          const entry = students.get(i.owner);
          entry.count++;
          if (entry.last < i.createdAt) entry.last = i.createdAt;
        }
        return send(res, 200, [...students.values()]);
      }
      if(p.startsWith('/api/admin/')) {
        requireThat(actor.role==='admin',403,'관리자 권한이 필요합니다.');
        if (p === '/api/admin/evaluation' && method === 'GET') {
          const info = provider.modelState?.() || {models:[],current:null,unavailable:[]};
          const result = await schedule(info.models);
          requireThat(session(req).actor.role === 'admin',403,'관리자 권한이 필요합니다.');
          return send(res,200,{...result,current:info.current,unavailable:info.unavailable});
        }
        if(p==='/api/admin/users' && method==='GET'){store.audit(actor.id,'list-users','all');return send(res,200,store.db.prepare('SELECT * FROM users').all().map(u=>({...u,link:store.link(u.id)})));}
        if(p==='/api/admin/audit' && method==='GET')return send(res,200,store.db.prepare('SELECT * FROM audit ORDER BY at DESC LIMIT 100').all());
        if(method==='POST') {
          const b=await json(req);
          if(p==='/api/admin/assign'){store.assign(actor,b.student,b.professor);return send(res,200,{ok:true});}
          if(p==='/api/admin/role'){store.changeRole(actor,b.id,b.role);return send(res,200,{ok:true});}
          if(p==='/api/admin/questions')return send(res,200,{id:store.putQuestion(actor,b)});
          if(p==='/api/admin/csv-preview')return send(res,200,csvPreview(b.csv));
          if(p==='/api/admin/csv-import') {
            const rows=csvPreview(b.csv);requireThat(rows.length && rows.every(r=>!r.errors.length),400,'오류를 모두 수정한 후 가져오세요.');
            const added = store.transaction(() => {
              const key = q => JSON.stringify([q.text,q.source]);
              const existing = new Set(store.questions().map(key));
              let count = 0;
              for (const row of rows) {
                if (existing.has(key(row))) continue;
                store.putQuestion(actor,row);
                existing.add(key(row));
                count++;
              }
              return count;
            });
            return send(res,200,{added});
          }
        }
      }
      throw new Fault(404,'경로를 찾을 수 없습니다.');
    } catch(e) {
      if (res.headersSent) return res.end();
      if (signInFailure && req.headers.accept?.includes('text/html')) {
        // Redirect to a fixed, local fragment. Never reflect OAuth codes,
        // identity claims, raw provider errors or an arbitrary return URL.
        const headers = { Location:'/#login-' + signInFailure, 'Cache-Control':'no-store' };
        if (signInFailure !== 'expired') headers['Set-Cookie'] = ds
          ? '__Host-ds_flow=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0' : clearState;
        res.writeHead(303,headers);
        return res.end();
      }
      send(res,e instanceof Fault ? e.status : 500,{
        error:e instanceof Fault ? e.message : '서버 처리에 실패했습니다. 저장된 기록을 확인한 뒤 다시 시도하세요.'
      });
    }
  });
  return {server,store,jobs,origin,close:async()=>{
    clearInterval(releaseUnusedAudio);
    clearInterval(releaseStaging);
    await new Promise(resolve => server.close(resolve));
    await visuals?.close();
    await mediaQueue.idle();
    await videos?.cleaning?.catch(() => {});
    voice.close();
    store.db.close();
    if (sandbox) {
      requireThat(path.dirname(path.resolve(sandbox)) === path.resolve(tmpdir()) &&
        path.basename(sandbox).startsWith('myinterview-media-'), 500, '임시 경로 오류');
      await rm(sandbox, { recursive: true, force: true, maxRetries: 3 });
    }
  }};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const app=await createApp({dev:process.argv.includes('--dev'),demo:process.argv.includes('--demo')});
  app.server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log(`모의면접 프로토타입: ${app.origin} (${process.argv.includes('--demo')?'모의 AI · 실제 AI 아님':process.env.AI_PROVIDER==='openai' && process.env.OPENAI_API_KEY && process.env.AI_MODEL?'OpenAI 설정 적용 · 실제 API 사용':'실제 연결 설정 필요'})`));
}
