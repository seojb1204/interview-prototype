import { appendFileSync, mkdtempSync, rmdirSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaQueue } from './media-queue.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { requireThat } from './domain.mjs';
import { currentTurn, pendingVoice } from './practice.mjs';
import { normalizeAudio, analyzeNormalized } from './audio-processing.mjs';
import { transcriptMeasures } from './public/speech-analysis.js';

const MiB = 1024 * 1024;
const formats = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'];

// Small takes stay in memory. Larger takes spill to a private, short-lived
// file; the service has PrivateTmp and FFmpeg reads it without concatenation.
function append(v, bytes) {
  if (v.file) {
    try { appendFileSync(v.file,bytes); }
    catch (error) { truncateSync(v.file,v.size); throw error; }
  } else {
    const dir = mkdtempSync(join(tmpdir(),'myinterview-take-'));
    const file = join(dir,'voice');
    const data = Buffer.concat([...v.parts.map(p=>p.bytes),bytes]);
    try { writeFileSync(file,data,{flag:'wx',mode:0o600}); }
    catch (error) { try { unlinkSync(file); } catch {} rmdirSync(dir); throw error; }
    v.dir=dir; v.file=file; v.header=Buffer.from(data.subarray(0,12));
    for (const p of v.parts) delete p.bytes;
  }
}
export class VoiceSessions {
  constructor(store, provider, ffmpeg, queue = new MediaQueue()) {
    this.queue = queue;
    this.store = store;
    this.provider = provider;
    this.ffmpeg = ffmpeg;
    this.buffers = new Map();
    this.jobs = new Map();
  }
  release(key) {
    const take = this.buffers.get(key);
    if (take?.file) {
      try { unlinkSync(take.file); }
      catch (e) { if (e.code !== 'ENOENT') return; }
      try { rmdirSync(take.dir); } catch { /* Never remove unrelated files. */ }
    }
    this.buffers.delete(key);
  }
  close() { for (const key of this.buffers.keys()) this.release(key); }
  sweep(time = Date.now()) {
    for (const [key, value] of this.buffers) {
      if (value.at < time - 30 * 60_000 && !this.jobs.has(key)) this.release(key);
    }
  }
  check(actor, id, turnId, attempt) {
    const i = this.store.own(actor, id), t = currentTurn(i, turnId);
    requireThat(attempt && t.voice?.id === attempt && pendingVoice(t), 409, '녹음 시도가 변경되었습니다.');
    return { i, t };
  }
  progress(actor, id, { turnId, attemptId }) {
    const t = this.store.own(actor, id).turns.find(t => t.id === turnId);
    requireThat(attemptId && t?.voice?.id === attemptId, 409, '녹음 시도가 변경되었습니다.');
    const buffer = this.buffers.get(attemptId);
    return {
      status:t.voice.status, processing:Boolean(t.voice.processing),
      accepted:buffer?.parts.length || 0,
      // A partially uploaded microphone stream must never be submitted after
      // reload. Only the server-sealed, previously submitted set is complete.
      retryable:Boolean(buffer?.sealed && !t.answer && pendingVoice(t) && !t.voice.processing)
    };
  }
  receive(actor, id, turnId, attempt, seq, mime, bytes, receivedAt = Date.now()) {
    const { i, t } = this.check(actor, id, turnId, attempt);
    requireThat(!t.voice.processing, 409, '인식이 시작되어 녹음을 추가할 수 없습니다.');
    requireThat(Number.isInteger(seq) && seq >= 0 && seq < 3600, 400, '녹음 조각 번호가 잘못되었습니다.');
    requireThat(typeof mime === 'string' && formats.includes(mime.split(';')[0]), 400, '지원하지 않는 음성 형식입니다.');
    const v = this.buffers.get(attempt) || { parts: [], size: 0, mime };
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (v.parts[seq]) {
      requireThat(v.parts[seq].hash === hash && v.mime === mime, 409, '같은 번호의 녹음이 변경되었습니다.');
      return { accepted: seq };
    }
    requireThat(!t.clock || receivedAt < t.clock.deadline + (this.ffmpeg ? 120_000 : 0),
      409, '녹음 전송 허용 시간이 지났습니다. 마감 후 녹음은 추가할 수 없습니다.');
    requireThat(seq === v.parts.length && mime === v.mime && bytes.length > 0 &&
      bytes.length <= 2 * MiB && v.size + bytes.length <= 20 * MiB, 400, '녹음 순서·크기·형식을 확인하세요.');
    requireThat(!v.sealed, 409, '인식 요청을 보낸 녹음은 이어서 쓸 수 없습니다.');
    const used = [...this.buffers.values()].reduce((sum, x) => sum + x.size, 0);
    requireThat(used + bytes.length <= (this.ffmpeg ? 384 : 64) * MiB, 503, '동시 녹음 처리 용량을 초과했습니다. 잠시 후 다시 시도하세요.');
    // No per-250ms rewrite of the entire interview. Only persist the transition.
    if (t.voice.status !== 'uploaded') {
      t.voice.status = 'uploaded';
      this.store.save(i);
    }
    if (this.ffmpeg && v.size + bytes.length > MiB / 4) append(v,bytes);
    v.parts.push(v.file ? {hash} : {bytes,hash});
    v.size += bytes.length;
    v.at = Date.now();
    this.buffers.set(attempt, v);
    return { accepted: seq };
  }
  async finish(actor, id, b) {
    const i = this.store.own(actor, id), t = i.turns.find(t => t.id === b.turnId);
    requireThat(t, 404, '질문이 없습니다.');
    requireThat(b.attemptId && t.voice?.id === b.attemptId, 409, '녹음 시도가 변경되었습니다.');
    if (t.answer || t.voice.status === 'review') return i;
    const key = b.attemptId;
    if (this.jobs.has(key)) return this.jobs.get(key);
    requireThat(pendingVoice(currentTurn(i,b.turnId)),409,'녹음 시도가 변경되었습니다.');
    const v = this.buffers.get(key);
    requireThat(v&&v.parts.length===b.parts&&v.size>0,409,'녹음 전송이 완료되지 않았습니다. 같은 녹음으로 다시 시도하세요.');
    // Only the video corresponding to this exact attempt may accompany its
    // transcript. In review mode an earlier take can already have a video.
    requireThat(!t.video?.key || t.video.attemptId === b.attemptId,409,
      '이전 녹화 영상이 남아 있습니다. 영상을 교체하거나 삭제한 뒤 다시 시도하세요.');
    const baseVersion = t.voice.baseVersion;
    requireThat(t.draftVersion === baseVersion, 409, '다른 창에서 답변이 변경되었습니다. 저장된 답변을 확인하세요.');
    v.sealed = true;
    v.at = Date.now();
    // Even if all decoder slots are occupied, a fully submitted take is safe
    // to resume after a refresh. Partial streams never reach this point.
    requireThat(this.jobs.size < 32,503,'인식 대기가 많습니다. 같은 녹음으로 잠시 후 다시 시도하세요.');
    this.queue.assertAvailable();
    t.voice.processing = true;
    this.store.save(i);
    const weight = t.clock && t.clock.deadline - t.voice.startedAt > 180000 ? 2 : 1;
    const job = this.queue.run(() => this.execute(actor,id,b,{v,baseVersion}),weight);
    this.jobs.set(key,job);
    try { return await job; } finally { this.jobs.delete(key); }
  }
  async execute(actor,id,b,{v,baseVersion}){
    let i,t;
    try{
      ({i,t}=this.check(actor,id,b.turnId,b.attemptId));
      const chunks = v.file ? {file:v.file,header:v.header} : v.parts.map(p => p.bytes);
      const max = t.clock ? Math.min(610, (t.clock.deadline - t.voice.startedAt) / 1000) : 610;
      const normalized = this.ffmpeg ? await normalizeAudio(chunks, max, this.ffmpeg) : null;
      const bytes = normalized?.bytes || Buffer.concat(chunks);
      const mime = normalized?.mime || v.mime;
      const preliminary = normalized ? analyzeNormalized(normalized, '') : null;
      requireThat(preliminary?.code !== 'quiet', 422, '음성 입력이 너무 작거나 없습니다. 다시 녹음하세요.');
      const transcript = await this.provider.transcribe(bytes, mime);
      requireThat(typeof transcript==='string'&&transcript.trim()&&transcript.length<=12000,502,'음성을 인식하지 못했습니다. 다시 시도하거나 재녹음하세요.');
      ({i,t}=this.check(actor,id,b.turnId,b.attemptId));requireThat(t.draftVersion===baseVersion,409,'다른 창에서 답변이 변경되었습니다. 저장된 답변을 확인하세요.');
      t.transcriptionVersion=(t.transcriptionVersion||0)+1;t.transcripts||=[];t.transcripts.push({version:t.transcriptionVersion,text:transcript,at:new Date().toISOString()});
      t.originalTranscript=transcript;t.draft=transcript;t.draftVersion++;t.voice.processing=false;
      t.speechAnalysis = preliminary
        ? { ...preliminary, ...transcriptMeasures(transcript, preliminary.status === 'estimate' ? preliminary.duration : 0) }
        : { version: 2, status: 'unavailable', reason: '서버 음성 분석기가 아직 설정되지 않았습니다.', pronunciation: 'unvalidated' };
      const review=i.settings.practice?.reviewTranscript&&(!t.clock||Date.now()<t.clock.deadline);
      t.voice.status=review?'review':'complete';
      this.store.transaction(()=>{
        if(i.saveAudio){t.audioId||=randomUUID();this.store.db.prepare('INSERT INTO audio VALUES(?,?,?,?,?) ON CONFLICT(interview,turn) DO UPDATE SET mime=excluded.mime,bytes=excluded.bytes').run(t.audioId,id,t.id,mime.split(';')[0],bytes);}
        this.store.save(i);if(!review)i=this.store.answer(actor,id,{turnId:t.id,text:transcript,version:t.draftVersion,skipped:false},true);
      });this.release(b.attemptId);return i;
    }catch(e){const latest=this.store.own(actor,id),turn=latest.turns.find(x=>x.id===b.turnId);if(turn.voice?.id===b.attemptId){turn.voice.processing=false;turn.voice.status='failed';this.store.save(latest);}throw e;}
  }
}
