import { createPublicKey, verify } from 'node:crypto';
import { Fault, requireThat } from './domain.mjs';

// Keys are supplied only by the fixed Google JWKS endpoint in the caller.
export function verifyGoogleToken(idToken, keys, {clientId, nonce, time=Date.now()/1000}) {
  try {
    requireThat(typeof idToken==='string' && idToken.length<32000,401,'Google 인증 토큰이 잘못되었습니다.');
    const parts=idToken.split('.');requireThat(parts.length===3,401,'Google 인증 토큰이 잘못되었습니다.');
    const header=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    requireThat(header.alg==='RS256' && typeof header.kid==='string',401,'Google 서명 형식이 잘못되었습니다.');
    const jwk=keys?.find(k=>k.kid===header.kid && k.kty==='RSA' && (!k.use || k.use==='sig') && (!k.alg || k.alg==='RS256'));
    requireThat(jwk && verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url')),401,'Google 서명을 확인할 수 없습니다.');
    requireThat(['https://accounts.google.com','accounts.google.com'].includes(claims.iss) && claims.aud===clientId && (!claims.azp || claims.azp===clientId),401,'이 서비스에서 사용할 수 없는 Google 인증입니다.');
    requireThat(Number.isFinite(claims.exp) && claims.exp>time && Number.isFinite(claims.iat) && claims.iat<=time+60 && (!claims.nbf || (Number.isFinite(claims.nbf) && claims.nbf<=time+60)),401,'Google 인증 시간이 유효하지 않습니다.');
    requireThat(typeof nonce==='string' && nonce.length>0 && claims.nonce===nonce,401,'Google 로그인 요청이 일치하지 않습니다.');
    requireThat(claims.email_verified===true && typeof claims.email==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email) && claims.email.length<=320 && typeof claims.sub==='string' && claims.sub.length>0 && claims.sub.length<=255,401,'검증된 Google 계정 정보가 필요합니다.');
    return claims;
  } catch(e) { if(e instanceof Fault)throw e;throw new Fault(401,'Google 인증 토큰을 확인할 수 없습니다.'); }
}

export async function googleJson(url,options={},fetchImpl=fetch) {
  try {
    const response=await fetchImpl(url,{...options,signal:AbortSignal.timeout(15000)});
    requireThat(response.ok,502,'Google 인증 서버가 요청을 처리하지 못했습니다. 로그인부터 다시 시도하세요.');
    return await response.json();
  } catch(e) {if(e instanceof Fault)throw e;throw new Fault(503,'Google 인증 서버에 연결하지 못했습니다. 잠시 후 다시 로그인하세요.');}
}
