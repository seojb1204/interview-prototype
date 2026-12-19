import {createHash,createHmac} from 'node:crypto';
import {mkdir,copyFile,stat,unlink} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {requireThat} from './domain.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex'),hmac=(k,s)=>createHmac('sha256',k).update(s).digest();
const safe=k=>{requireThat(/^[a-f0-9-]{36}$/.test(k),400,'잘못된 영상 식별자입니다.');return k;};
export function byteRange(size, range) {
  let start = 0, end = size - 1, status = 200;
  const headers = { 'content-length': String(size), 'accept-ranges': 'bytes' };
  if (range !== undefined) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    requireThat(m && (m[1] || m[2]) && m.slice(1).every(x => Number.isSafeInteger(Number(x))),
      416, '재생 범위가 잘못되었습니다.');
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    requireThat(start <= end && start < size, 416, '재생 범위를 벗어났습니다.');
    status = 206;
    headers['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
    headers['content-length'] = String(end - start + 1);
  }
  return { status, headers, start, end };
}

export class LocalObjects{
  constructor(root){this.root=root;}
  async put(key,file){await mkdir(this.root,{recursive:true,mode:0o700});await copyFile(file,path.join(this.root,safe(key)));}
  async get(key,range,signal){const file=path.join(this.root,safe(key));let size;try{size=(await stat(file)).size;}catch{requireThat(false,404,'영상을 찾을 수 없습니다.');}
    const { start, end, status, headers } = byteRange(size, range);
    return {status,headers,body:createReadStream(file,{start,end,signal})};}
  async delete(key){await unlink(path.join(this.root,safe(key))).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
// Minimal SigV4 adapter: private bucket, server-authenticated streaming only.
export class S3Objects {
  constructor(env, request = fetch) {
    this.bucket = env.VIDEO_BUCKET;
    this.region = env.VIDEO_REGION;
    this.key = env.VIDEO_ACCESS_KEY_ID;
    this.secret = env.VIDEO_SECRET_ACCESS_KEY;
    this.token = env.VIDEO_SESSION_TOKEN;
    this.fetch = request;
    requireThat(this.bucket && /^[a-z0-9.-]+$/.test(this.bucket) && this.region &&
      /^[a-z0-9-]+$/.test(this.region) && this.key && this.secret,500,'비공개 영상 저장소 설정이 필요합니다.');
  }

  async request(method,key,{file,range,signal} = {}) {
    safe(key);
    const host = `${this.bucket}.s3.${this.region}.amazonaws.com`;
    const uri = `/interviews/${key}`;
    const stamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g,'');
    const day = stamp.slice(0,8);
    let digest = hash(''),size;
    if (file) {
      const h = createHash('sha256');
      for await (const c of createReadStream(file)) h.update(c);
      digest = h.digest('hex');
      size = (await stat(file)).size;
    }
    const headers = { host,'x-amz-date':stamp,'x-amz-content-sha256':digest };
    if (this.token) headers['x-amz-security-token'] = this.token;
    if (range) headers.range = range;
    if (file) {
      headers['content-length'] = String(size);
      headers['x-amz-server-side-encryption'] = 'AES256';
    }
    const names = Object.keys(headers).sort();
    const canonical = names.map(n => `${n}:${headers[n]}\n`).join('');
    const scope = `${day}/${this.region}/s3/aws4_request`;
    const canonicalRequest = [method,uri,'',canonical,names.join(';'),digest].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256',stamp,scope,hash(canonicalRequest)].join('\n');
    const signing = hmac(hmac(hmac(hmac('AWS4'+this.secret,day),this.region),'s3'),'aws4_request');
    const signature = createHmac('sha256',signing).update(stringToSign).digest('hex');
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;

    const stream = file && createReadStream(file);
    const failure = '영상 저장소 요청에 실패했습니다. 다시 시도하세요.';
    let response;
    try {
      response = await this.fetch(`https://${host}${uri}`,{
        method,headers,...(file ? { body:stream, duplex:'half' } : {}),
        signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),redirect:'error'
      });
    } catch {
      requireThat(false,503,failure);
    } finally {
      stream?.destroy();
    }
    if (!response.ok || (method === 'GET' && response.status !== (range ? 206 : 200))) {
      await response.body?.cancel().catch(() => {});
      if (method === 'GET' && response.status === 404) requireThat(false,404,'저장된 영상을 찾을 수 없습니다.');
      if (method === 'GET' && response.status === 416) requireThat(false,416,'재생 범위를 벗어났습니다.');
      requireThat(false,503,failure);
    }
    return response;
  }

  async put(key,file) {
    const response = await this.request('PUT',key,{file});
    await response.body?.cancel();
  }

  async get(key,range,signal) {
    const response = await this.request('GET',key,{range,signal});
    const headers = {};
    for (const k of ['content-length','content-range','accept-ranges']) {
      if (response.headers.has(k)) headers[k] = response.headers.get(k);
    }
    return { status:response.status,headers,body:response.body };
  }

  async delete(key) {
    const response = await this.request('DELETE',key);
    await response.body?.cancel();
  }
}
