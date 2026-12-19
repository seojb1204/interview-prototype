import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Fault, requireThat } from './domain.mjs';
import { analyzePCM } from './public/speech-analysis.js';

const rate = 16000;

export function pcmFromWav(bytes) {
  requireThat(bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WAVE',
    422, '음성 파일을 해석하지 못했습니다.');
  let rate, channels, bits, format, data;
  for (let p = 12; p + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', p, p+4), size = bytes.readUInt32LE(p+4), at = p + 8;
    requireThat(at + size <= bytes.length, 422, '잘린 음성 파일입니다.');
    if (type === 'fmt ') {
      requireThat(size >= 16, 422, '잘린 음성 파일입니다.');
      format = bytes.readUInt16LE(at);
      channels = bytes.readUInt16LE(at + 2);
      rate = bytes.readUInt32LE(at + 4);
      bits = bytes.readUInt16LE(at + 14);
    }
    if (type === 'data') data = bytes.subarray(at, at + size);
    p = at + size + (size % 2);
  }
  requireThat(format === 1 && channels === 1 && bits === 16 && rate && data?.length && data.length % 2 === 0,
    422, '지원하지 않는 PCM 형식입니다.');
  const samples = new Float32Array(data.length / 2);
  for (let n = 0; n < samples.length; n++) samples[n] = data.readInt16LE(n*2)/32768;
  return { samples, rate };
}

function wavHeader(bytes, length) {
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + length, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(length, 40);
}

// Stream browser chunks straight to FFmpeg. The normalized Int16 view shares
// storage with the WAV sent for transcription, even at the 600 s limit.
export async function normalizeAudio(input, maxSeconds, ffmpeg) {
  requireThat(Number.isFinite(maxSeconds) && maxSeconds > 0 && maxSeconds <= 610, 400, '녹음 허용 시간을 확인하세요.');
  const parts = Array.isArray(input) ? input : [input];
  const staged = typeof input?.file === 'string' && Buffer.isBuffer(input.header);
  const header = staged ? input.header : Buffer.concat(parts.slice(0,12), 12);
  const format = header.readUInt32BE(0) === 0x1a45dfa3 ? 'matroska'
    : header.toString('ascii',0,4) === 'OggS' ? 'ogg'
    : header.toString('ascii',0,4) === 'RIFF' ? 'wav'
    : header.toString('ascii',4,8) === 'ftyp' ? 'mov' : null;
  requireThat(format, 422, '음성 파일을 해석하지 못했습니다. 다시 녹음하세요.');
  const maxSamples = Math.floor(rate * maxSeconds);
  requireThat(maxSamples > 0, 422, '분석할 녹음이 없습니다.');
  const output = Buffer.allocUnsafe(44 + maxSamples * 2);
  let dir, file = staged ? input.file : null, written = 0;
  try {
    if (!file && format === 'mov') {
      const mp4 = parts.length === 1 ? parts[0] : Buffer.concat(parts);
      // Older non-fragmented MP4 may put its index after media, requiring
      // backward seeks. Keep the fallback isolated and remove it on all exits.
      if (mp4.indexOf('mdat') >= 0 && mp4.indexOf('moov') > mp4.indexOf('mdat')) {
        dir = await mkdtemp(path.join(tmpdir(), 'interview-audio-'));
        file = path.join(dir, 'input.mp4');
        await writeFile(file, mp4, {mode: 0o600});
      }
    }
    const child = spawn(ffmpeg, [
      '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
      '-protocol_whitelist', file ? 'file' : 'pipe', '-f', format, '-i', file || 'pipe:0',
      '-t', String(maxSeconds), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(rate),
      '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'
    ], { windowsHide: true, stdio: [file ? 'ignore' : 'pipe','pipe','ignore'] });
    const ended = new Promise((resolve, reject) => {
      let timeout = false;
      const timer = setTimeout(() => { timeout = true; child.kill(); }, 30_000);
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Fault(503, '음성 처리 도구를 시작할 수 없습니다. 잠시 후 다시 시도하세요.'));
      });
      child.stdout.on('data', chunk => {
        // Never send samples beyond the allowed window, including rounding.
        if (written < maxSamples * 2) written += chunk.copy(output, 44 + written);
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (timeout) reject(new Fault(503, '음성 변환 시간이 초과되었습니다. 잠시 후 다시 시도하세요.'));
        else if (code !== 0 || !written || written % 2) reject(new Fault(422, '음성 파일을 해석하지 못했습니다. 다시 녹음하세요.'));
        else resolve();
      });
    });
    // The decoder can close its input as soon as it reaches -t. A broken
    // pipe is expected then, but the process must still exit successfully.
    const feeding = file ? null : pipeline(Readable.from(parts), child.stdin).catch(error => {
      if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET'].includes(error.code)) {
        child.kill();
        throw new Fault(503, '음성 처리가 중단되었습니다. 다시 시도하세요.');
      }
    });
    await Promise.all([ended, feeding]);
    wavHeader(output, written);
    const bytes = output.subarray(0, 44 + written);
    return { bytes, mime: 'audio/wav', samples: new Int16Array(bytes.buffer, bytes.byteOffset + 44, written / 2), rate };
  } finally {
    if (dir) {
      requireThat(path.dirname(path.resolve(dir)) === path.resolve(tmpdir()) &&
        path.basename(dir).startsWith('interview-audio-'), 500, '임시 경로를 확인할 수 없습니다.');
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export function analyzeNormalized(audio, text) {
  return { ...analyzePCM(audio.samples, audio.rate, text), source: 'server-pcm-energy-estimate', pronunciation: 'unvalidated' };
}
