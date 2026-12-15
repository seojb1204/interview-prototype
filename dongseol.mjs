import {randomBytes, createHash} from 'node:crypto';
import {requireThat} from './domain.mjs';

const random = () => randomBytes(32).toString('base64url');
export function makeBroker(env, transport = fetch) {
  if (!env.DS_ORIGIN) return null;
  if (!/^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/dongseol)?$/.test(env.DS_ORIGIN) || !(env.DS_CLIENT_KEY?.length>=32))
    throw Error('동설 인증 설정을 확인하세요.');
  const pending = new Map();
  async function call(action,body) {
    let result;
    try {
      result = await transport('http://127.0.0.1:8191/interview/'+action,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
        headers:{'Authorization':'Bearer '+env.DS_CLIENT_KEY,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
    } catch {
      requireThat(false,503,'동설 인증에 연결할 수 없습니다.');
    }
    requireThat(result.ok,result.status===400?400:503,'동설 로그인을 다시 시도하세요.');
    return result.json();
  }
  return {
    call,
    begin(res,passive,remember){
      for(const [k,v] of pending) if(v.until<Date.now()) pending.delete(k);
      requireThat(pending.size<3000,503,'잠시 후 다시 시도하세요.');
      const state=random(), verifier=random();
      const code_challenge=createHash('sha256').update(verifier).digest('base64url');
      pending.set(state,{passive,verifier,until:Date.now()+600000});
      const q=new URLSearchParams({client:'interview',state,code_challenge,remember:remember?'1':'0',passive:passive?'1':'0'});
      res.writeHead(303,{'Location':env.DS_ORIGIN+'/authorize?'+q,'Cache-Control':'no-store',
        'Set-Cookie':'__Host-ds_flow='+state+'; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=600'});
      res.end();
    },
    async finish(url,browser){
      const state=url.searchParams.get('state'), entry=pending.get(state);
      requireThat(entry && browser===state && entry.until>Date.now(),400,'로그인 요청을 확인하세요.');
      pending.delete(state);
      const code=url.searchParams.get('code');
      const claims=code?await call('exchange',{code,verifier:entry.verifier}):null;
      return {claims,passive:entry.passive};
    }
  };
}
