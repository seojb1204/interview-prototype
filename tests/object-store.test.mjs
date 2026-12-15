// An in-process transport for protocol tests. There is no S3 client,
// server, filesystem credential lookup or outgoing network request.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID,createHash } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { byteRange,S3Objects } from '../object-store.mjs';

const env = { VIDEO_BUCKET:'myinterview-fixture', VIDEO_REGION:'test-region',
  VIDEO_ACCESS_KEY_ID:'local-fixture', VIDEO_SECRET_ACCESS_KEY:'not-a-key', VIDEO_SESSION_TOKEN:'stub-token' };

test('비공개 저장소 인터페이스는 로컬 합성 파일로 서명·스트리밍·부분 재생·삭제를 검증한다',async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'myinterview-store-'));
  t.after(async () => {
    assert.equal(path.dirname(dir),tmpdir());
    assert.ok(path.basename(dir).startsWith('myinterview-store-'));
    await rm(dir,{ recursive:true,force:true });
  });
  const key = randomUUID(),file = path.join(dir,'synthetic');
  const bytes = Buffer.alloc(230123,0x36);
  await writeFile(file,bytes);
  const requests = [];
  let received,parts = 0;
  const objects = new S3Objects(env,async (url,options) => {
    requests.push({ url,...options });
    if (options.method === 'PUT') {
      const chunks = [];
      for await (const part of options.body) chunks.push(part);
      parts = chunks.length;
      received = Buffer.concat(chunks);
      return new Response(null,{status:200});
    }
    if (options.method === 'DELETE') {
      received = null;
      return new Response(null,{status:204});
    }
    const { start,end,status,headers } = byteRange(received.length,options.headers.range);
    return new Response(received.slice(start,end+1),{ status,headers:{ ...headers,'x-amz-id-2':'private',etag:'private' } });
  });
  await objects.put(key,file);
  assert.deepEqual(received,bytes);
  assert.ok(parts > 1);
  const upload = requests[0];
  assert.equal(upload.duplex,'half');
  assert.equal(upload.headers['content-length'],String(bytes.length));
  assert.equal(upload.headers['x-amz-content-sha256'],createHash('sha256').update(bytes).digest('hex'));
  assert.equal(upload.headers['x-amz-server-side-encryption'],'AES256');
  for (const range of [undefined,'bytes=5-15','bytes=-60','bytes=230100-']) {
    const result = await objects.get(key,range);
    const expected = byteRange(bytes.length,range);
    assert.deepEqual(result.headers,expected.headers);
    assert.equal(result.status,expected.status);
    assert.deepEqual(Buffer.from(await new Response(result.body).arrayBuffer()),bytes.subarray(expected.start,expected.end+1));
    if (range) assert.match(requests.at(-1).headers.authorization,/;range;/);
  }
  await objects.delete(key);
  assert.equal(received,null);
  for (const r of requests) {
    assert.equal(r.url,'https://myinterview-fixture.s3.test-region.amazonaws.com/interviews/'+key);
    assert.equal(r.redirect,'error');
    assert.equal(r.headers['x-amz-security-token'],'stub-token');
    assert.match(r.headers.authorization,/^AWS4-HMAC-SHA256 Credential=local-fixture\/\d{8}\/test-region\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[a-f0-9]{64}$/);
    const signed = Object.keys(r.headers).filter(name => name !== 'authorization').sort().join(';');
    assert.ok(r.headers.authorization.includes('SignedHeaders=' + signed + ','));
    assert.ok(!JSON.stringify(r.headers).includes(env.VIDEO_SECRET_ACCESS_KEY));
  }
});

test('저장소 오류는 접근 정보 없이 정해진 상태로 전달하고 실패한 응답 스트림을 닫는다',async () => {
  const key = randomUUID();
  for (const [upstream,status] of [[404,404],[403,503],[500,503],[416,416],[200,503]]) {
    let closed = false;
    const objects = new S3Objects(env,async () => new Response(new ReadableStream({
      cancel:() => { closed = true; }
    }),{ status:upstream }));
    await assert.rejects(objects.get(key,'bytes=20-39'),{status});
    assert.ok(closed);
  }
  let called = 0;
  const objects = new S3Objects(env,async () => { called++; throw Error('fixture-detail'); });
  await assert.rejects(objects.delete('bad'),{status:400});
  assert.equal(called,0);
  await assert.rejects(objects.delete(key),e => e.status === 503 && !e.message.includes('fixture-detail'));
  assert.throws(() => new S3Objects({},() => {}),{status:500});
});
