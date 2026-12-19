import { randomUUID } from 'node:crypto';
import { requireThat } from './domain.mjs';

// One service process owns the media spool. Reserve capacity for expensive
// work, not for the network upload. Long recordings use both decoder slots.
export class MediaQueue {
  constructor(limit = 2, maxWaiting = 48) {
    this.limit = limit;
    this.maxWaiting = maxWaiting;
    this.used = 0;
    this.waiting = [];
  }
  get busy() { return this.used > 0 || this.waiting.length > 0; }
  async idle() {
    if (!this.busy) return;
    await new Promise(resolve=>(this.waitIdle ??= []).push(resolve));
  }
  assertAvailable() {
    requireThat(this.waiting.length < this.maxWaiting,503,'처리 대기가 많습니다. 같은 녹음으로 잠시 후 다시 시도하세요.');
  }
  run(work, weight = 1) {
    this.assertAvailable();
    return new Promise((resolve,reject) => {
      this.waiting.push({work,weight:Math.min(this.limit,weight),resolve,reject});
      this.drain();
    });
  }
  drain() {
    while (this.waiting.length && this.used + this.waiting[0].weight <= this.limit) {
      const {work,weight,resolve,reject} = this.waiting.shift();
      this.used += weight;
      (async () => {
        try { resolve(await work()); } catch (e) { reject(e); }
        finally {
          this.used -= weight;
          this.drain();
          if (!this.busy) for (const done of this.waitIdle?.splice(0) || []) done();
        }
      })();
    }
  }
}

// Nginx/client timeouts must not re-submit an active transcription. An opaque
// ticket only polls the original promise. It never starts a second operation.
export class MediaReplies {
  constructor(waitMs = 6000) {
    this.waitMs = waitMs;
    this.pending = new Map();
  }
  async wait(owner, id, action, body, start) {
    let token = body.mediaTicket;
    let job;
    if (token !== undefined) {
      job = this.pending.get(token);
      requireThat(job && job.owner===owner && job.id===id && job.action===action,
        409,'처리 상태를 다시 확인해 주세요. 연습 기록에서 이어갈 수 있어요.');
    } else {
      token = randomUUID();
      job = {owner,id,action};
      job.done = start().then(() => ({done:true}),error => ({error})).finally(() => {
        if (this.pending.has(token)) setTimeout(() => this.pending.delete(token),120_000).unref();
      });
    }
    let timer;
    try {
      const state = await Promise.race([job.done,new Promise(resolve => {timer=setTimeout(resolve,this.waitMs);})]);
      if (!state) {
        this.pending.set(token,job);
        return {mediaTicket:token};
      }
      this.pending.delete(token);
      if (state.error) throw state.error;
      return null;
    } finally { clearTimeout(timer); }
  }
}
