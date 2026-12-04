import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, createHash, createPublicKey, verify } from 'node:crypto';
import { Store, Fault, requireThat, csvPreview, str } from './domain.mjs';
import { createProvider, Jobs } from './provider.mjs';
import { POLICY } from './policy.mjs';

const ROOT=path.dirname(fileURLToPath(import.meta.url));
const hash=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const cookie=(req,key)=>req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(key+'='))?.slice(key.length+1);
async function body(req,limit=1000000) { const chunks=[];let size=0;for await(const c of req){size+=c.length;requireThat(size<=limit,413,'요청 크기가 너무 큽니다. 녹음을 나누거나 텍스트를 사용하세요.');chunks.push(c);}return Buffer.concat(chunks); }
async function json(req) {try{return JSON.parse((await body(req)).toString()||'{}');}catch(e){if(e instanceof Fault)throw e;throw new Fault(400,'JSON 입력이 잘못되었습니다.');}}
function send(res,status,data,headers={}) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));}
export async function createApp({env=process.env,dev=false,demo=false,dbPath,provider}={}) {
  requireThat(!(env.NODE_ENV==='production' && (dev||demo)),500,'운영 환경에서는 개발 로그인을 사용할 수 없습니다.');
  requireThat(!demo || dev,500,'모의 AI는 개발 환경에서만 사용할 수 있습니다.');
  const origin=env.APP_ORIGIN||`http://127.0.0.1:${env.PORT||4173}`;
  const urlOrigin=new URL(origin); requireThat(urlOrigin.pathname==='/' && urlOrigin.origin===origin,500,'APP_ORIGIN은 경로 없는 origin이어야 합니다.');
  requireThat(!dev || ['127.0.0.1','localhost'].includes(urlOrigin.hostname),500,'개발 로그인은 루프백 주소에서만 가능합니다.');
  requireThat(env.NODE_ENV!=='production' || urlOrigin.protocol==='https:',500,'운영 환경에는 HTTPS가 필요합니다.');
  const filename=dbPath||path.resolve(ROOT,env.DB_PATH||(dev?'data/development.sqlite':'data/interview.sqlite'));
  if(filename!==':memory:')await mkdir(path.dirname(filename),{recursive:true});
  const store=new Store(filename);provider ||=createProvider(env,demo);const jobs=new Jobs(store,provider), oauth=new Map(), voiceJobs=new Map();
  const secure=urlOrigin.protocol==='https:'?'; Secure':'';
  if(dev)for(const [id,name,role] of [['student-a','김하늘','student'],['student-b','이서윤','student'],['professor','박교수','professor'],['admin','관리자','admin']])store.addUser('dev-'+id,id+'@example.test',name,role);
  function session(req) {
    const value=cookie(req,'sid');requireThat(value,401,'로그인이 필요합니다.');
    const s=store.db.prepare('SELECT * FROM sessions WHERE hash=? AND expires>?').get(hash(value),Date.now());requireThat(s,401,'세션이 만료되었습니다. 다시 로그인하세요.');
    requireThat(dev || !s.user.startsWith('dev-'),401,'개발 세션은 일반 실행 환경에서 사용할 수 없습니다.');
    return {...s,actor:store.user(s.user)};
  }
  function login(res,user) {
    const sid=token(),csrf=token();store.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(sid),user.id,csrf,Date.now()+8*3600000);
    return {'Set-Cookie':`sid=${sid}; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=28800`};
  }
  function sameOrigin(req) {requireThat(req.headers.origin===origin,403,'허용되지 않은 요청 출처입니다.');}
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy','microphone=(self), camera=()');
    try {
      requireThat(req.headers.host===urlOrigin.host,403,'허용되지 않은 호스트입니다.');
      const url=new URL(req.url,origin), p=url.pathname, method=req.method;
      if(method==='GET' && ['/','/app.js','/style.css'].includes(p)) {
        const file=p==='/'?'index.html':p.slice(1), type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html';
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-cache'});res.end(await readFile(path.join(ROOT,'public',file)));return;
      }
      if(p==='/api/status' && method==='GET')return send(res,200,{dev,policy:POLICY,ai:provider.status,google:Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)?'configured-unverified':'disconnected'});
      if(p==='/auth/dev' && method==='POST') {
        requireThat(dev && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress),404,'경로를 찾을 수 없습니다.');sameOrigin(req);
        const b=await json(req),user=store.user(b.id);requireThat(user && user.id.startsWith('dev-'),400,'개발 계정을 선택하세요.');
        const old=cookie(req,'sid');if(old)store.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(old));
        return send(res,200,{ok:true},login(res,user));
      }
      if(p==='/auth/google' && method==='GET') {
        requireThat(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,503,'Google 로그인 미연결: 서버 OAuth 설정이 필요합니다.');
        for(const [key,v] of oauth)if(v.expires<Date.now())oauth.delete(key);
        const state=token(),nonce=token(),verifier=token();oauth.set(state,{nonce,verifier,expires:Date.now()+600000});
        const q=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:origin+'/auth/google/callback',response_type:'code',scope:'openid email profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
        res.writeHead(302,{Location:'https://accounts.google.com/o/oauth2/v2/auth?'+q,'Set-Cookie':`oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/auth/google${secure}; Max-Age=600`});return res.end();
      }
      if(p==='/auth/google/callback' && method==='GET') {
        const state=url.searchParams.get('state'),pending=oauth.get(state);oauth.delete(state);
        requireThat(pending && pending.expires>Date.now() && cookie(req,'oauth_state')===state && url.searchParams.get('code'),400,'로그인 요청이 만료되었거나 유효하지 않습니다. 처음부터 다시 시도하세요.');
        const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:url.searchParams.get('code'),client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:origin+'/auth/google/callback',grant_type:'authorization_code',code_verifier:pending.verifier}),signal:AbortSignal.timeout(15000)});
        requireThat(r.ok,502,'Google 인증 교환에 실패했습니다.');const data=await r.json();
        const parts=data.id_token?.split('.');requireThat(parts?.length===3,502,'Google 인증 결과가 잘못되었습니다.');
        const header=JSON.parse(Buffer.from(parts[0],'base64url')),claims=JSON.parse(Buffer.from(parts[1],'base64url'));
        requireThat(header.alg==='RS256',401,'인증 서명 형식이 잘못되었습니다.');
        const jwks=await fetch('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(15000)});requireThat(jwks.ok,502,'Google 서명키 조회 실패');
        const jwk=(await jwks.json()).keys.find(k=>k.kid===header.kid);requireThat(jwk && verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url')),401,'Google 서명을 확인할 수 없습니다.');
        requireThat(['https://accounts.google.com','accounts.google.com'].includes(claims.iss) && claims.aud===env.GOOGLE_CLIENT_ID && claims.exp>Date.now()/1000 && claims.iat<=Date.now()/1000+60 && claims.nonce===pending.nonce && claims.email_verified===true && typeof claims.sub==='string',401,'Google 인증 정보가 유효하지 않습니다.');
        const id='google-'+claims.sub,user=store.addUser(id,claims.email,claims.name||claims.email,claims.email.toLowerCase()===env.ADMIN_EMAIL?.toLowerCase()?'admin':'student');
        const old=cookie(req,'sid');if(old)store.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(old));
        res.writeHead(302,{Location:'/',...login(res,user)});return res.end();
      }
      const s=session(req),actor=s.actor;
      if(method!=='GET') {sameOrigin(req);requireThat(req.headers['x-csrf-token']===s.csrf,403,'요청 확인 토큰이 잘못되었습니다. 페이지를 다시 여세요.');}
      if(p==='/api/me' && method==='GET')return send(res,200,{user:actor,csrf:s.csrf,link:store.link(actor.id),professor:store.user(store.link(actor.id)?.professor||'')?.name});
      if(p==='/api/logout' && method==='POST'){store.db.prepare('DELETE FROM sessions WHERE hash=?').run(s.hash);return send(res,200,{ok:true},{'Set-Cookie':`sid=; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=0`});}
      if(p==='/api/questions' && method==='GET')return send(res,200,store.questions());
      if(p==='/api/consent' && method==='POST'){store.consent(actor,(await json(req)).granted);return send(res,200,{ok:true});}
      if(p==='/api/interviews' && method==='GET')return send(res,200,store.list(actor).map(i=>({id:i.id,owner:i.owner,studentName:i.studentName,createdAt:i.createdAt,mode:i.mode,status:i.status,hidden:i.hidden,score:i.result?.score,mock:i.result?.mock})));
      if(p==='/api/interviews' && method==='POST')return send(res,201,store.start(actor,await json(req)));
      const match=p.match(/^\/api\/interviews\/([^/]+)(?:\/(draft|answer|followup|evaluate|hide|feedback|transcribe))?$/);
      if(match) {
        const [,id,action]=match;
        if(!action && method==='GET')return send(res,200,store.read(actor,id));
        requireThat(method==='POST',405,'지원하지 않는 요청 방식입니다.');
        if(action==='transcribe') {
          let i=store.own(actor,id);const turnId=url.searchParams.get('turn'),t=i.turns.find(t=>t.id===turnId);
          requireThat(i.status==='active' && t && !t.answer && i.turns.find(t=>!t.answer)?.id===turnId,409,'현재 질문의 음성만 인식할 수 있습니다.');
          requireThat(i.externalConsent,403,'음성의 외부 AI 전송 동의가 필요합니다.');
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
        if(action==='draft')return send(res,200,store.draft(actor,id,b));
        if(action==='answer')return send(res,200,store.answer(actor,id,b));
        if(action==='followup'||action==='evaluate')return send(res,200,await jobs.run(actor,id,action));
        if(action==='hide')return send(res,200,store.hide(actor,id));
        if(action==='feedback')return send(res,200,store.feedback(actor,id,b.text));
      }
      const audioMatch=p.match(/^\/api\/audio\/([^/]+)$/);
      if(audioMatch && method==='GET') {
        const a=store.db.prepare('SELECT * FROM audio WHERE id=?').get(audioMatch[1]);requireThat(a,404,'녹음이 없습니다.');store.read(actor,a.interview);
        res.writeHead(200,{'Content-Type':a.mime,'Cache-Control':'no-store'});return res.end(Buffer.from(a.bytes));
      }
      if(p==='/api/professor/students' && method==='GET') {
        requireThat(['professor','admin'].includes(actor.role),403,'교수자 권한이 필요합니다.');
        const list=store.list(actor);return send(res,200,[...new Set(list.map(i=>i.owner))].map(id=>{const records=list.filter(i=>i.owner===id);return {id,name:store.user(id)?.name,count:records.length,last:records.map(i=>i.createdAt).sort().at(-1)};}));
      }
      if(p.startsWith('/api/admin/')) {
        requireThat(actor.role==='admin',403,'관리자 권한이 필요합니다.');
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
            let added=0;store.transaction(()=>{for(const row of rows)if(!store.questions().some(q=>q.text===row.text && q.source===row.source)){store.putQuestion(actor,row);added++;}});return send(res,200,{added});
          }
        }
      }
      throw new Fault(404,'경로를 찾을 수 없습니다.');
    } catch(e) {if(!res.headersSent)send(res,e instanceof Fault?e.status:500,{error:e instanceof Fault?e.message:'서버 처리에 실패했습니다. 저장된 기록을 확인한 뒤 다시 시도하세요.'});else res.end();}
  });
  return {server,store,jobs,origin,close:async()=>{await new Promise(resolve=>server.close(resolve));store.db.close();}};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const app=await createApp({dev:process.argv.includes('--dev'),demo:process.argv.includes('--demo')});
  app.server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log(`모의면접 프로토타입: ${app.origin} (${process.argv.includes('--demo')?'모의 AI · 실제 AI 아님':'실제 연결 설정 필요'})`));
}
