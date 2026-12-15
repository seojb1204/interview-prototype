import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkQueue } from '../public/chunk-queue.js';

test('큰 조각을 나눠 한 번에 하나씩 전송하고 확인한 영상 조각은 즉시 해제한다', async () => {
  const seen = [];
  let active = 0;
  const q = new ChunkQueue({ maxPart:3, send:async (seq,blob) => {
    assert.equal(active++,0);
    assert.equal(seq,seen.length);
    seen.push(await blob.text());
    active--;
    return { accepted:seq };
  } });
  q.add(new Blob(['abcdefg']));
  q.add(new Blob(['hi']));
  assert.equal(await q.flush(),4);
  assert.equal(q.backlog,0);
  assert.deepEqual(seen,['abc','def','g','hi']);
  assert.ok(q.parts.every(x => x === null));
});

test('응답 유실 후 실패한 번호부터 재시도하고 보관 음성은 서버가 받은 개수로 재개한다', async () => {
  const seen = [];
  let fail = true, errors = 0, pressure = 0;
  const q = new ChunkQueue({ maxPart:2, retain:true, maxBacklog:4, onPressure:() => pressure++,
    onFailure:() => errors++, send:async seq => {
      seen.push(seq);
      if (seq === 1 && fail) { fail = false; throw Error('유실'); }
      return { accepted:seq };
    } });
  q.add(new Blob(['abcde']));
  await assert.rejects(q.flush(),/유실/);
  q.add(new Blob(['fgh']));
  assert.equal(pressure,1);
  assert.equal(errors,1);
  assert.equal(q.sent,1);
  assert.equal(q.backlog,6);
  assert.equal(await q.flush(true),5);
  assert.deepEqual(seen,[0,1,1,2,3,4]);
  assert.throws(() => q.resume(6));
  q.resume(3);
  assert.equal(q.backlog,3);
  assert.equal(await q.flush(true),5);
  assert.deepEqual(seen.slice(-2),[3,4]);
});

test('취소가 진행 중인 전송을 기다리고 다음 조각을 보내지 않는다', async () => {
  const done = Promise.withResolvers();
  let calls = 0;
  const q = new ChunkQueue({ maxPart:2, send:async seq => {
    calls++;
    await done.promise;
    return { accepted:seq };
  } });
  q.add(new Blob(['abcdef']));
  const cancel = q.cancel();
  done.resolve();
  await cancel;
  assert.equal(calls,1);
  assert.equal(q.parts.length,0);
  await assert.rejects(q.flush(),/취소/);
});
