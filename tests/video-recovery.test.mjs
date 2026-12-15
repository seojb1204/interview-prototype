import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../domain.mjs';
import { beginVoice, discardVoice, prepareTurn } from '../practice.mjs';
import { LocalObjects } from '../object-store.mjs';
import { VideoUploads } from '../video.mjs';
import { VoiceSessions } from '../voice.mjs';

async function setup(t, ffmpeg) {
  const root = await mkdtemp(path.join(tmpdir(), 'myinterview-recovery-'));
  const store = new Store(':memory:');
  t.after(async () => {
    store.db.close();
    assert.equal(path.dirname(root), tmpdir());
    assert.ok(path.basename(root).startsWith('myinterview-recovery-'));
    await rm(root, { recursive: true, force: true });
  });
  const user = store.addUser('student', 'a@example.test', '가상 학생');
  const { id, turns } = store.start(user, {
    requestId: 'video', mode: 'basic', saveAudio: false,
    practice: { prepareSeconds: 0, answerSeconds: 30, video: true }
  });
  const turnId = turns[0].id;
  prepareTurn(store, user, id, turnId);
  const attemptId = beginVoice(store, user, id, { turnId }).turns[0].voice.id;
  const body = { turnId, attemptId, mime: 'video/webm', background: 'original' };
  const objects = new LocalObjects(path.join(root, 'objects'));
  const videos = new VideoUploads(store, objects, path.join(root, 'staging'), ffmpeg);
  const begin = (params = body) => videos.begin(user, id, params);
  const finish = (uploadId, parts = 1) => videos.finish(user, id, { uploadId, duration: 2, parts });
  const chunk = (uploadId, data = 'video', seq = 0) => videos.chunk(user, id, uploadId, seq, Buffer.from(data));
  return { store, root, user, id, turnId, videos, objects, begin, chunk, finish, body };
}

test('동시 시작·완료와 응답 유실은 영상 객체 하나만 만든다', async t => {
  const { begin, chunk, finish, body, objects, root, videos } = await setup(t);
  const [a, b] = await Promise.all([begin(), begin()]);
  assert.equal(a.uploadId, b.uploadId);
  await assert.rejects(begin({ ...body, background: 'blur' }), { status: 409 });
  await chunk(a.uploadId);
  let puts = 0;
  const put = objects.put.bind(objects);
  objects.put = async (...args) => { puts++; return put(...args); };
  await Promise.all([finish(a.uploadId), finish(a.uploadId)]);
  await finish(a.uploadId);
  await assert.rejects(begin(), { status: 409 });
  assert.equal(puts, 1);
  assert.equal(videos.uploads.size, 0);
  assert.equal((await readdir(path.join(root, 'objects'))).length, 1);
  assert.deepEqual(await readdir(path.join(root, 'staging')), []);
});

test('업로드 저장 실패 후 같은 조각 재시도, 순서·크기 검증, 삭제 응답 유실 복구', async t => {
  const { begin, chunk, finish, objects, videos, user, id, turnId, root } = await setup(t);
  await assert.rejects(finish(undefined), { status: 400 });
  const { uploadId } = await begin();
  await assert.rejects(chunk(uploadId, 'second', 1), { status: 400 });
  await chunk(uploadId);
  await chunk(uploadId);
  await assert.rejects(chunk(uploadId, 'changed'), { status: 409 });
  await chunk(uploadId, 'second', 1);
  const put = objects.put.bind(objects);
  objects.put = async () => { throw Error('temporary outage'); };
  await assert.rejects(finish(uploadId, 2));
  objects.put = put;
  await finish(uploadId, 2);
  assert.equal(await readFile(path.join(root, 'objects', uploadId), 'utf8'), 'videosecond');
  await videos.remove(user, id, turnId);
  const i = await videos.remove(user, id, turnId);
  assert.equal(i.turns[0].video.deleted, true);
  assert.deepEqual(await readdir(path.join(root, 'objects')), []);
});

test('영상 전송 중 녹음을 버리면 늦은 완료가 영상을 복원하지 않는다', async t => {
  const { begin, chunk, finish, user, id, store, objects, root, body, videos } = await setup(t);
  const { uploadId } = await begin();
  await chunk(uploadId);
  const put = objects.put.bind(objects);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  objects.put = async (...args) => { started.resolve(); await release.promise; return put(...args); };
  const saving = finish(uploadId);
  await started.promise;
  discardVoice(store, user, id, body);
  const cancellation = videos.discard(user, id, body.attemptId);
  release.resolve();
  await assert.rejects(saving, { status: 409 });
  await cancellation;
  await assert.rejects(begin(), { status: 409 });
  assert.equal(store.get(id).turns[0].video, undefined);
  assert.deepEqual(await readdir(path.join(root, 'objects')), []);
  assert.deepEqual(await readdir(path.join(root, 'staging')), []);
});

test('한 시간 동안 중단된 임시 파일만 정리하며 현재 작업·저장 영상과 일반 파일은 그대로 둔다',async t => {
  const { root,videos,begin,chunk } = await setup(t);
  const { uploadId } = await begin();
  await chunk(uploadId);
  const stale = Date.now() - 3660_000;
  const staging = path.join(root,'staging');
  const orphan = crypto.randomUUID();
  const recent = crypto.randomUUID();
  const expired = [orphan,orphan + '.mux'];
  for (const file of [...expired,'notice.txt',recent]) {
    const location = path.join(staging,file);
    await writeFile(location,'synthetic');
    if (file !== recent) await utimes(location,stale/1000,stale/1000);
  }
  const active = videos.uploads.get(uploadId);
  active.at = stale;
  active.saving = Promise.resolve();
  const a = videos.sweep();
  assert.equal(videos.sweep(),a);
  await a;
  assert.equal(videos.uploads.size,1);
  assert.deepEqual((await readdir(staging)).sort(),[uploadId,recent,'notice.txt'].sort());
  active.saving = null;
  await videos.sweep();
  assert.equal(videos.uploads.size,0);
  assert.deepEqual((await readdir(staging)).sort(),[recent,'notice.txt'].sort());
});

async function previousTake(t) {
  const h = await setup(t);
  const { store,user,id,turnId,begin,chunk,finish,body } = h;
  const i = store.get(id);
  i.settings.practice.reviewTranscript = true;
  store.save(i);
  let calls = 0;
  const voice = new VoiceSessions(store,{ transcribe:async () => '인식문 ' + ++calls });
  const { uploadId } = await begin();
  await chunk(uploadId);
  await finish(uploadId);
  const audio = attemptId => voice.receive(user,id,turnId,attemptId,0,'audio/webm',Buffer.from('audio'));
  audio(body.attemptId);
  const recognize = attemptId => voice.finish(user,id,{turnId,attemptId,parts:1});
  const reviewed = await recognize(body.attemptId);
  assert.equal(reviewed.turns[0].voice.status,'review');
  const { voice:{ id:attempt } } = beginVoice(store,user,id,{turnId,version:1}).turns[0];
  audio(attempt);
  return { ...h,recognize,attempt,initial:uploadId,count:() => calls };
}

test('재녹음에 이전 영상이 잘못 붙지 않고 음성만 재제출 시 같은 시도에서만 이전 영상을 삭제한다',async t => {
  const { videos,store,user,id,turnId,attempt,initial,body,objects,recognize,count } = await previousTake(t);
  await assert.rejects(recognize(attempt),/이전 녹화/);
  await assert.rejects(videos.removePrevious(user,id,turnId,body.attemptId),{status:409});
  assert.equal(count(),1);
  assert.equal(store.get(id).turns[0].video.key,initial);
  await videos.removePrevious(user,id,turnId,attempt);
  await videos.removePrevious(user,id,turnId,attempt);
  const reviewed = await recognize(attempt);
  assert.equal(reviewed.turns[0].draft,'인식문 2');
  assert.equal(reviewed.turns[0].video.deleted,true);
  await assert.rejects(objects.get(initial),{status:404});
});

test('이전 영상 삭제 장애 시 연결을 보존하고 같은 재녹화 요청으로 교체한다',async t => {
  const { videos,store,user,id,turnId,attempt,initial,body,objects,begin,chunk,finish,root,recognize } = await previousTake(t);
  const { uploadId } = await begin({...body,attemptId:attempt});
  await chunk(uploadId,'new');
  assert.throws(() => videos.assertSettled(id,attempt),{status:409});
  const remove = objects.delete.bind(objects);
  objects.delete = async key => {
    if (key === initial) throw Error('could not delete previous');
    return remove(key);
  };
  await assert.rejects(finish(uploadId),/previous/);
  assert.equal(store.get(id).turns[0].video.key,initial);
  assert.deepEqual(await readdir(path.join(root,'objects')),[initial]);
  objects.delete = remove;
  await finish(uploadId);
  await assert.rejects(videos.removePrevious(user,id,turnId,attempt),{status:409});
  videos.assertSettled(id,attempt);
  await recognize(attempt);
  assert.equal(store.get(id).turns[0].video.key,uploadId);
  assert.deepEqual(await readdir(path.join(root,'objects')),[uploadId]);
  await videos.sweep();
  assert.deepEqual(await readdir(path.join(root,'objects')),[uploadId]);
});

test('음성과 영상을 버리는 도중 제출·새 영상 시작을 막고 정리 실패를 재시도한다',async t => {
  const { videos,begin,chunk,finish,objects,id,body,user,store } = await setup(t);
  const { uploadId } = await begin();
  await chunk(uploadId);
  await finish(uploadId);
  const remove = objects.delete.bind(objects);
  const wait = Promise.withResolvers();
  objects.delete = async () => wait.promise;
  const clearing = videos.discard(user,id,body.attemptId);
  assert.throws(() => videos.assertSettled(id,body.attemptId),{status:409});
  await assert.rejects(begin(),{status:409});
  wait.reject(Error('temporary'));
  await assert.rejects(clearing,/temporary/);
  assert.equal(store.get(id).turns[0].video.key,uploadId);
  objects.delete = remove;
  await videos.discard(user,id,body.attemptId);
  videos.assertSettled(id,body.attemptId);
  assert.equal(store.get(id).turns[0].video,undefined);
});

const ffmpeg = process.env.FFMPEG_PATH;
const generate = (...args) => execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error', ...args], { windowsHide: true });
test('실제 FFmpeg로 오디오 없는 영상·잘린 파일 거부, 늦은 WebM은 서버 제한 구간만 저장',
  { skip: !ffmpeg }, async t => {
    const { begin, chunk, finish, root, store, id, videos, user } = await setup(t, ffmpeg);
    const source = ['-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=20'];
    const output = ['-t', '2', '-threads', '1', '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'];
    for (const data of [Buffer.from('bad'), generate(...source, ...output)]) {
      const { uploadId } = await begin();
      await chunk(uploadId, data);
      await assert.rejects(finish(uploadId), { status: 422 });
      await videos.cancel(user, id, uploadId);
    }
    const { uploadId } = await begin();
    await chunk(uploadId, generate(...source, '-f', 'lavfi', '-i', 'sine=f=600:r=48000', ...output));
    const active = store.get(id);
    active.turns[0].clock.deadline = active.turns[0].voice.startedAt + 900;
    store.save(active);
    const { turns } = await finish(uploadId);
    const file = path.join(root, 'objects', uploadId);
    const pcm = generate('-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1');
    assert.ok(Math.abs(pcm.length / 32000 - .9) < .04);
    assert.ok(Math.abs(turns[0].video.duration - .9) < .05);
    assert.equal(turns[0].video.bytes, (await readFile(file)).length);
  });

for (const format of ['webm', 'mp4']) {
  test('트랙과 길이가 정상인 ' + format + ' 영상의 바이트·배경을 보존한다', { skip: !ffmpeg }, async t => {
    const { begin, chunk, finish, root, body } = await setup(t, ffmpeg);
    const source = path.join(root, 'source.' + format);
    generate('-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=20',
      '-f', 'lavfi', '-i', 'sine=f=600:r=48000', '-t', '2', '-threads', '1',
      '-c:v', format === 'webm' ? 'libvpx' : 'libx264',
      '-c:a', format === 'webm' ? 'libopus' : 'aac', source);
    const bytes = await readFile(source);
    const { uploadId } = await begin({ ...body, mime: 'video/' + format, background: 'blue' });
    await chunk(uploadId, bytes);
    const { turns } = await finish(uploadId);
    const video = turns[0].video;
    assert.equal(video.background, 'blue');
    assert.equal(video.bytes, bytes.length);
    assert.ok(Math.abs(video.duration - 2) < .05);
    assert.deepEqual(await readFile(path.join(root, 'objects', uploadId)), bytes);
  });
}
