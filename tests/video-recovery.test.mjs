import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../domain.mjs';
import { beginVoice, discardVoice, prepareTurn } from '../practice.mjs';
import { LocalObjects } from '../object-store.mjs';
import { VideoUploads } from '../video.mjs';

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
