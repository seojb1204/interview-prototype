import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { verifyGoogleToken, googleJson } from '../google-auth.mjs';
import { createApp } from '../server.mjs';

const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'};
const base=()=>({iss:'https://accounts.google.com',aud:'test-client',azp:'test-client',sub:'123456',email:'student@example.test',email_verified:true,nonce:'test-nonce',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600});
function jwt(claims,header={alg:'RS256',kid:'test-key'}){const input=[header,claims].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');}
const options={clientId:'test-client',nonce:'test-nonce'};
test('Google 서명 토큰 정상 검증 (로컬 테스트 키, 실제 Google 로그인 아님)',()=>{assert.equal(verifyGoogleToken(jwt(base()),[key],options).sub,'123456');});
for(const [name,changes] of [
 ['잘못된 audience',{aud:'other-client'}],['잘못된 authorized party',{azp:'other-client'}],['잘못된 issuer',{iss:'https://evil.example'}],
 ['nonce 불일치',{nonce:'other-nonce'}],['만료',{exp:1}],['미래 발급',{iat:Date.now()/1000+600}],['이메일 미검증',{email_verified:false}],
 ['이메일 누락',{email:null}],['빈 subject',{sub:''}],['문자열 만료',{exp:'9999999999'}]
])test('Google 거부: '+name,()=>{assert.throws(()=>verifyGoogleToken(jwt({...base(),...changes}),[key],options),{status:401});});
test('Google 변조 서명·잘못된 알고리즘·잘못된 JSON 거부',()=>{const good=jwt(base());const parts=good.split('.');parts[1]=Buffer.from(JSON.stringify({...base(),email:'attacker@example.test'})).toString('base64url');assert.throws(()=>verifyGoogleToken(parts.join('.'),[key],options),{status:401});assert.throws(()=>verifyGoogleToken(jwt(base(),{alg:'none',kid:'test-key'}),[key],options),{status:401});assert.throws(()=>verifyGoogleToken('invalid.invalid.invalid',[key],options),{status:401});});
test('Google 네트워크 실패는 안전한 오류이며 원문을 노출하지 않음',async()=>{await assert.rejects(googleJson('https://example.invalid',{},async()=>{throw new Error('secret-upstream-detail');}),e=>e.status===503&&!e.message.includes('secret'));await assert.rejects(googleJson('https://example.invalid',{},async()=>({ok:false})),{status:502});});
test('OAuth HTTP: state·PKCE·서명 검증·세션 생성·재사용 거부 (Google 응답 모의)',async()=>{
 const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
 const origin=`http://127.0.0.1:${port}`;let nonce,challenge,calls=0;
 const googleFetch=async(url,options)=>{calls++;if(url.endsWith('/token')){assert.equal(options.body.get('redirect_uri'),origin+'/auth/google/callback');assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),challenge);return {ok:true,json:async()=>({id_token:jwt({...base(),nonce})})};}return {ok:true,json:async()=>({keys:[key]})};};
 const app=await createApp({env:{APP_ORIGIN:origin,GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-only-placeholder'},dbPath:':memory:',googleFetch});
 await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
 try{
  const start=await fetch(origin+'/auth/google',{redirect:'manual'});assert.equal(start.status,302);const location=new URL(start.headers.get('location'));assert.equal(location.origin,'https://accounts.google.com');nonce=location.searchParams.get('nonce');challenge=location.searchParams.get('code_challenge');assert.equal(location.searchParams.get('code_challenge_method'),'S256');
  const callback=origin+'/auth/google/callback?code=test-code&state='+location.searchParams.get('state');const stateCookie=start.headers.get('set-cookie').split(';')[0];
  const response=await fetch(callback,{redirect:'manual',headers:{Cookie:stateCookie}});assert.equal(response.status,302);const sid=response.headers.get('set-cookie');assert.ok(sid.includes('HttpOnly'));assert.ok(sid.includes('SameSite=Lax'));assert.equal(calls,2);
  const me=await fetch(origin+'/api/me',{headers:{Cookie:sid.split(';')[0]}});assert.equal(me.status,200);assert.equal((await me.json()).user.role,'student');
  const replay=await fetch(callback,{redirect:'manual',headers:{Cookie:stateCookie}});assert.equal(replay.status,400);assert.equal(calls,2);
  const start2=await fetch(origin+'/auth/google',{redirect:'manual'});const l2=new URL(start2.headers.get('location'));const cross=await fetch(origin+'/auth/google/callback?code=test-code&state='+l2.searchParams.get('state'),{redirect:'manual',headers:{Cookie:stateCookie}});assert.equal(cross.status,400);assert.equal(calls,2);
 }finally{await app.close();}
});
