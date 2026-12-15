// Keep the sequence unchanged across a lost acknowledgement. A new recording
// owns a different queue and attempt ID, even if it answers the same question.
export class ChunkQueue {
  constructor({ send, maxPart, retain = false, onFailure, onPressure, maxBacklog = Infinity }) {
    this.send = send;
    this.maxPart = maxPart;
    this.retain = retain;
    this.maxBacklog = maxBacklog;
    this.onFailure = onFailure;
    this.onPressure = onPressure;
    this.parts = [];
    this.sent = 0;
    this.bytes = 0;
    this.backlog = 0;
  }

  add(blob) {
    if (this.cancelled || !blob.size) return;
    // Mobile browsers can coalesce several timeslices into one large blob.
    for (let offset = 0; offset < blob.size; offset += this.maxPart) {
      this.parts.push(blob.size <= this.maxPart ? blob : blob.slice(offset, offset + this.maxPart, blob.type));
    }
    this.bytes += blob.size;
    this.backlog += blob.size;
    this.drain();
    if (this.backlog > this.maxBacklog && !this.warned) {
      this.warned = true;
      this.onPressure?.();
    }
  }

  drain() {
    if (this.active || this.cancelled || this.error || this.sent === this.parts.length) return;
    this.active = (async () => {
      while (!this.cancelled && this.sent < this.parts.length) {
        const seq = this.sent, blob = this.parts[seq];
        const ack = await this.send(seq, blob);
        if (this.cancelled) return;
        if (ack?.accepted !== seq) throw Error('전송 확인 번호가 일치하지 않습니다.');
        this.backlog -= blob.size;
        if (!this.retain) this.parts[seq] = null;
        this.sent++;
      }
    })().catch(error => {
      if (!this.cancelled) {
        this.error = error;
        this.onFailure?.(error);
      }
    }).finally(() => {
      this.active = null;
      this.drain();
    });
  }

  async flush(retry = false) {
    if (retry) {
      this.error = null;
      this.drain();
    }
    while (this.active) await this.active;
    if (this.cancelled) throw Error('전송이 취소되었습니다.');
    if (this.error) throw this.error;
    if (!this.parts.length || this.sent !== this.parts.length) throw Error('저장할 녹음이 없습니다.');
    return this.sent;
  }

  // Audio is small enough to retain until recognition. After a server restart
  // recover it in this tab only, starting from the last acknowledged part.
  resume(accepted) {
    if (!this.retain || this.active || !Number.isInteger(accepted) || accepted < 0 || accepted > this.parts.length) {
      throw Error('녹음 전송 상태를 다시 확인해 주세요.');
    }
    this.sent = accepted;
    this.backlog = this.parts.slice(accepted).reduce((n, blob) => n + blob.size, 0);
  }

  async cancel() {
    this.cancelled = true;
    await this.active;
    this.parts = [];
    this.backlog = 0;
  }
}
