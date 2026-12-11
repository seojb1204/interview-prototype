// Actual S3, isolated in-memory users/database. Never creates production sessions.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {createApp} from '../server.mjs';
import {createProvider} from '../provider.mjs';
import {S3Objects} from '../object-store.mjs';
import {prepareTurn,beginVoice} from '../practice.mjs';
if(!process.argv.includes('--live'))throw Error('--live required');
const temp=await mkdtemp(path.join(tmpdir(),'interview-s3-check-'));
let app,key;
const objects=new S3Objects(process.env);
try{
 const file=path.join(temp,'sample.webm');
 execFileSync(process.env.FFMPEG_PATH,['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=320x240:r=15','-f','lavfi','-i','sine=frequency=440:sample_rate=16000','-t','2','-c:v','libvpx','-threads','1','-c:a','libopus',file],{stdio:'ignore'});
 const bytes=await readFile(file),reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const origin=`http://127.0.0.1:${port}`;
 app=await createApp({env:{...process.env,NODE_ENV:'test',APP_ORIGIN:origin,MEDIA_ENABLED:'true',PROFESSOR_SCOPE:'all-new',VIDEO_STAGING_PATH:temp},dbPath:':memory:',provider:createProvider({},true)});
 await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
 const s=app.store,a=s.addUser('s3-test-student','s3-test@example.test','Storage test'),b=s.addUser('s3-test-other','other@example.test','Other'),p=s.addUser('s3-test-professor','professor@example.test','Professor','professor');
 const sessions=new Map();for(const user of [a,b,p]){const sid=randomUUID(),csrf=randomUUID();s.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update(sid).digest('hex'),user.id,csrf,Date.now()+60000);sessions.set(user.id,{sid,csrf});}
 async function request(user,url,body,headers={}){const auth=user?sessions.get(user.id):{};return fetch(origin+url,{method:body===undefined?'GET':'POST',headers:{...(user?{Cookie:`sid=${auth.sid}`,'X-CSRF-Token':auth.csrf}:{}),Origin:origin,'Content-Type':Buffer.isBuffer(body)?'video/webm':'application/json',...headers},body:body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});}
 s.professorScope='assigned';const old=s.start(a,{mode:'basic',requestId:'old',saveAudio:false});s.professorScope='all-new';assert.equal(s.allowed(p,old),false);
 const i=s.start(a,{mode:'basic',requestId:'new',saveAudio:false,sharingNoticeAccepted:true,practice:{prepareSeconds:0,answerSeconds:30,video:true}}),turn=i.turns[0].id;
 prepareTurn(s,a,i.id,turn);const attempt=beginVoice(s,a,i.id,{turnId:turn}).turns[0].voice.id;
 let r=await request(a,`/api/interviews/${i.id}/video-begin`,{turnId:turn,attemptId:attempt,mime:'video/webm',background:'original'});assert.equal(r.status,200);key=(await r.json()).uploadId;
 r=await request(a,`/api/interviews/${i.id}/video-chunk?upload=${key}&seq=0`,bytes);assert.equal(r.status,200);
 r=await request(a,`/api/interviews/${i.id}/video-finish`,{uploadId:key,parts:1,duration:2});assert.equal(r.status,200);assert.equal((await r.json()).turns[0].video.key,key);
 const url=`/api/interviews/${i.id}/video/${turn}`;
 r=await request(a,url);assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes);
 r=await request(p,url,undefined,{Range:'bytes=0-63'});assert.equal(r.status,206);assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes.subarray(0,64));
 assert.equal((await request(b,url)).status,403);assert.equal((await request(null,url)).status,401);
 r=await fetch(`https://${process.env.VIDEO_BUCKET}.s3.${process.env.VIDEO_REGION}.amazonaws.com/interviews/${key}`);assert.equal(r.status,403);await r.arrayBuffer();
 r=await request(a,`/api/interviews/${i.id}/video-delete`,{turnId:turn});assert.equal(r.status,200);assert.equal((await request(a,url)).status,404);
 await assert.rejects(objects.get(key));key=null;
 console.log(JSON.stringify({actualS3:true,realVideoBytes:bytes.length,upload:true,byteIdenticalDownload:true,professorRange206:true,otherStudent403:true,anonymous401:true,publicS3Denied:true,deleted:true,oldRecordsPrivate:true,isolatedMemoryDatabase:true,googleLogin:'not-exercised',ai:'mock-not-exercised'}));
}finally{
 if(key)await objects.delete(key);
 if(app)await app.close();
 assert.equal(path.dirname(temp),tmpdir());assert.ok(path.basename(temp).startsWith('interview-s3-check-'));await rm(temp,{recursive:true,force:true});
}
