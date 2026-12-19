import { randomUUID, createHash } from 'node:crypto';
import { mkdir, appendFile, unlink, stat, readdir, truncate } from 'node:fs/promises';
import path from 'node:path';
import { requireThat } from './domain.mjs';
import { currentTurn, pendingVoice } from './practice.mjs';
import { MediaQueue } from './media-queue.mjs';
import { prepareVideo } from './video-processing.mjs';

const MiB = 1024 * 1024;
const hour = 3600_000;
const removeFile = file => unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
const active = (t, attempt) => attempt && t?.voice?.id === attempt && pendingVoice(t) && !t.answer;

export class VideoUploads {
  constructor(store, objects, temp, ffmpeg, queue = new MediaQueue(), capacity = 20) {
    this.queue = queue;
    this.capacity = capacity;
    this.leases = new Map();
    this.store = store;
    this.objects = objects;
    this.temp = path.resolve(temp);
    this.ffmpeg = ffmpeg;
    this.uploads = new Map();
    this.clearing = new Set();
  }

  // A lease is per question (including retakes), never per browser request.
  // No clock has been started when a full room declines this reservation.
  reserve(i,t,now=Date.now()) {
    if (!i.settings.practice?.video || t.omitVideo || this.leases.has(t.id)) return;
    const busy = new Set([...this.uploads.values()].map(u=>u.turn));
    for (const [key,lease] of this.leases) {
      if (busy.has(key)) continue;
      const saved = this.store.get(lease.interview);
      if (lease.until <= now || saved.status!=='active' ||
          !saved.turns.some(turn=>turn.id===key && !turn.answer)) this.leases.delete(key);
    }
    const occupied = new Map([...this.leases].map(([key,l])=>[key,l.owner]));
    for (const u of this.uploads.values()) occupied.set(u.turn,u.owner);
    const own = [...occupied.values()].filter(id=>id===i.owner).length;
    requireThat(own < 2,429,'진행 중인 다른 녹화가 있습니다. 다른 창의 면접을 마치거나 영상 없이 진행하세요.');
    requireThat(occupied.size < this.capacity,429,'녹화 자리가 나면 자동으로 시작합니다. 준비·답변 시간은 아직 시작되지 않았어요.');
    const practice=i.settings.practice;
    const deadline=t.clock?.deadline ?? now+(practice.prepareSeconds+practice.answerSeconds)*1000;
    this.leases.set(t.id,{interview:i.id,owner:i.owner,until:deadline+120000});
  }

  sweep() {
    this.cleaning ??= this.cleanStaging().finally(() => { this.cleaning = null; });
    return this.cleaning;
  }

  async cleanStaging() {
    await mkdir(this.temp, { recursive: true, mode: 0o700 });
    const stale = Date.now() - hour;
    for (const [key, u] of this.uploads) {
      if (u.at < stale && !u.saving && !u.writing) {
        this.uploads.delete(key);
        await this.cleanup(u);
      }
    }
    for (const name of await readdir(this.temp)) {
      if (!/^[a-f0-9-]{36}(?:\.mux)?$/.test(name) || this.uploads.has(name.slice(0, 36))) continue;
      const file = path.join(this.temp, name);
      requireThat(path.dirname(file) === this.temp, 500, '임시 경로 오류');
      const info = await stat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (info && info.mtimeMs < stale) await removeFile(file);
    }
  }

  async cleanup(u) {
    requireThat(path.dirname(u.file) === this.temp, 500, '임시 경로 오류');
    await Promise.all([removeFile(u.file), removeFile(u.file + '.mux')]);
  }

  async begin(actor, id, b) {
    const mime = typeof b.mime === 'string' && b.mime.split(';')[0];
    requireThat(['video/webm', 'video/mp4'].includes(mime), 400, '지원하지 않는 영상 형식입니다.');
    requireThat(['original', 'blur', 'office', 'warm', 'blue'].includes(b.background), 400, '배경을 확인하세요.');
    this.store.own(actor, id);
    await this.sweep();
    // Read again after I/O. Check and reserve synchronously so double clicks
    // cannot create two temporary files for one recording attempt.
    const i = this.store.own(actor, id), t = currentTurn(i, b.turnId);
    requireThat(!this.clearing.has(b.attemptId) &&
      i.settings.practice?.video && !t.omitVideo && active(t, b.attemptId) && !t.voice.processing &&
      t.video?.attemptId !== b.attemptId, 409, '현재 녹화 시도를 확인하세요.');
    const existing = [...this.uploads.values()].find(u => u.interview === id && u.attempt === b.attemptId);
    if (existing) {
      requireThat(existing.mime === mime && existing.background === b.background, 409, '녹화 설정이 변경되었습니다.');
      return { uploadId: existing.id };
    }
    this.reserve(i,t);
    requireThat(this.uploads.size < this.capacity,429,'다른 영상을 저장 중입니다. 잠시 후 다시 시도하세요.');
    const key = randomUUID();
    this.uploads.set(key, {
      id: key, owner: actor.id, interview: id, turn: b.turnId, attempt: b.attemptId,
      mime, background: b.background, parts: [], size: 0, file: path.join(this.temp, key),
      at: Date.now(), createdAt: Date.now()
    });
    return { uploadId: key };
  }

  own(actor, id, key) {
    this.store.own(actor, id);
    const u = this.uploads.get(key);
    requireThat(u && u.interview === id && u.owner === actor.id, 404, '업로드를 찾을 수 없습니다.');
    return u;
  }

  async chunk(actor, id, key, seq, bytes) {
    const u = this.own(actor, id, key);
    const t = this.store.own(actor, id).turns.find(t => t.id === u.turn);
    requireThat(active(t, u.attempt), 409, '폐기된 녹화입니다.');
    requireThat(!u.saving && !u.writing && !u.cancelled, 409, '영상 저장 중입니다.');
    requireThat(Number.isInteger(seq) && seq >= 0 && seq < 3600, 400, '영상 조각 번호를 확인하세요.');
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (u.parts[seq]) {
      requireThat(u.parts[seq] === hash, 409, '영상 조각이 변경되었습니다.');
      return { accepted: seq };
    }
    requireThat(!u.sealed && seq === u.parts.length && bytes.length > 0 &&
      bytes.length <= 4 * MiB && u.size + bytes.length <= 200 * MiB, 400, '영상 조각 순서·크기를 확인하세요.');
    u.writing = appendFile(u.file, bytes, { mode: 0o600 });
    try {
      await u.writing;
      u.parts.push(hash);
      u.size += bytes.length;
      u.at = Date.now();
      return { accepted: seq };
    } catch (error) {
      // A partial filesystem write must not be appended twice on retry.
      await truncate(u.file, u.size).catch(() => { u.sealed = true; });
      throw error;
    } finally {
      u.writing = null;
    }
  }

  async finish(actor, id, b) {
    requireThat(typeof b.uploadId === 'string' && b.uploadId, 400, '영상 업로드 번호를 확인하세요.');
    const i = this.store.own(actor, id);
    if (i.turns.some(t => t.video?.key === b.uploadId)) return i;
    const u = this.own(actor, id, b.uploadId);
    requireThat(!u.writing && !u.cancelled, 409, '영상 저장 중입니다.');
    requireThat(u.parts.length === b.parts && u.size > 0 && Number.isFinite(b.duration) &&
      b.duration > 0 && b.duration <= 610, 400, '영상 전송 상태를 확인하세요.');
    const t = i.turns.find(x => x.id === u.turn);
    requireThat(!this.clearing.has(u.attempt) && active(t, u.attempt) && !t.voice.processing, 409, '폐기된 녹화입니다.');
    if (u.saving) return u.saving;
    u.sealed = true;
    u.at = Date.now();
    u.saving = this.queue.run(() => {
      requireThat(!u.cancelled && !this.clearing.has(u.attempt),409,'폐기된 녹화입니다.');
      return this.save(actor, id, u, t, b.duration);
    });
    try { return await u.saving; } finally { u.saving = null; }
  }

  async save(actor, id, u, turn, duration) {
    const limit = Math.min(610, (turn.clock.deadline - turn.voice.startedAt) / 1000);
    const media = this.ffmpeg
      ? await prepareVideo(u.file, u.mime, limit, this.ffmpeg)
      : { file: u.file, bytes: u.size, duration };
    try {
      requireThat(!u.cancelled, 409, '폐기된 녹화입니다.');
      requireThat((await stat(u.file)).size === u.size, 409, '영상이 완전히 전송되지 않았습니다.');
      await this.objects.put(u.id, media.file);
      let i;
      try {
        i = this.store.own(actor, id);
        let latest = i.turns.find(t => t.id === u.turn);
        requireThat(!u.cancelled && active(latest, u.attempt) && !latest.voice.processing, 409, '폐기된 녹화입니다.');
        // Replace a reviewed take only once the new object exists. On a
        // storage error the old object must remain referenced for retry.
        if (latest.video?.key && latest.video.key !== u.id) {
          await this.remove(actor, id, u.turn);
          i = this.store.own(actor, id);
          latest = i.turns.find(t => t.id === u.turn);
          requireThat(!u.cancelled && active(latest,u.attempt) && !latest.voice.processing && !latest.video?.key,
            409,'녹화 상태가 변경되었습니다.');
        }
        latest.video = {
          key: u.id, attemptId: u.attempt, mime: u.mime, bytes: media.bytes, duration: media.duration,
          background: u.background, recordedAt: new Date(u.createdAt).toISOString(), turnId: u.turn
        };
        this.store.save(i);
      } catch (error) {
        await this.objects.delete(u.id);
        throw error;
      }
      this.uploads.delete(u.id);
      await removeFile(u.file);
      return i;
    } finally {
      if (this.ffmpeg) await removeFile(u.file + '.mux');
    }
  }

  async cancel(actor, id, key) {
    const u = this.own(actor, id, key);
    u.cancelled = true;
    await Promise.allSettled([u.writing, u.saving]);
    await this.cleanup(u);
    this.uploads.delete(key);
  }

  assertSettled(id,attempt) {
    requireThat(!this.clearing.has(attempt) &&
      ![...this.uploads.values()].some(u => u.interview === id && u.attempt === attempt),
      409,'진행 중인 영상 저장을 마치거나 영상을 제외한 뒤 다시 시도하세요.');
  }

  async discard(actor, id, attempt) {
    this.store.own(actor, id);
    requireThat(!this.clearing.has(attempt),409,'영상을 정리하고 있습니다.');
    this.clearing.add(attempt);
    try { await this.clearAttempt(actor,id,attempt); }
    finally { this.clearing.delete(attempt); }
  }

  async clearAttempt(actor,id,attempt) {
    for (const [key, u] of this.uploads) {
      if (u.interview === id && u.attempt === attempt) await this.cancel(actor, id, key);
    }
    const i = this.store.own(actor, id), t = i.turns.find(t => t.video?.attemptId === attempt);
    if (t?.video?.key && !t.answer) {
      await this.objects.delete(t.video.key);
      const fresh = this.store.own(actor, id), turn = fresh.turns.find(x => x.id === t.id);
      if (turn.video?.attemptId === attempt) {
        delete turn.video;
        this.store.save(fresh);
      }
    }
  }

  async removePrevious(actor,id,turnId,attempt) {
    // A delayed audio-only retry must never delete a later take.
    const t = currentTurn(this.store.own(actor,id),turnId);
    requireThat(active(t,attempt) && !t.voice.processing &&
      t.video?.attemptId !== attempt,409,'현재 녹화 시도를 확인하세요.');
    this.assertSettled(id,attempt);
    this.clearing.add(attempt);
    try {
      if (t.video?.key) await this.remove(actor,id,turnId);
    } finally { this.clearing.delete(attempt); }
  }

  async remove(actor, id, turnId) {
    const i = this.store.read(actor, id);
    requireThat(actor.id === i.owner || actor.role === 'admin', 403, '본인 또는 관리자만 영상을 삭제할 수 있습니다.');
    const t = i.turns.find(t => t.id === turnId);
    if (t?.video?.deleted) return i;
    requireThat(t?.video?.key, 404, '영상이 없습니다.');
    await this.objects.delete(t.video.key);
    const latest = this.store.get(id), turn = latest.turns.find(t => t.id === turnId);
    if (turn.video?.key !== t.video.key) return latest;
    return this.store.transaction(()=>{
      turn.video = { deleted: true, deletedAt: new Date().toISOString() };
      this.store.visuals?.forget(t.video.key);
      return this.store.save(latest);
    });
  }
}
