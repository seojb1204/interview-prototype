import { spawn } from 'node:child_process';
import { stat, unlink } from 'node:fs/promises';
import { Fault, requireThat } from './domain.mjs';

const unavailable = '영상을 확인하지 못했습니다. 카메라와 마이크를 확인한 뒤 다시 녹음하세요.';
const maxBytes = 200 * 1024 * 1024;
let processing = 0;

// MediaRecorder often produces a live WebM without duration/cues. Copy packets
// into a seekable container, limiting them to the same server window as audio.
// No pixel decoding, AI upload, shell, or external media protocols.
export async function prepareVideo(file, mime, allowedSeconds, ffmpeg) {
  requireThat(allowedSeconds > 0 && allowedSeconds <= 610, 409, '녹화 시간이 지났습니다.');
  requireThat(processing < 2, 503, '다른 영상을 준비 중입니다. 잠시 후 다시 시도하세요.');
  const webm = mime === 'video/webm', output = file + '.mux';
  const args = [
    // Some FFmpeg builds omit frame= during stream copy. Make the muxer
    // reject either empty output track, including a declared but empty stream.
    '-nostdin', '-hide_banner', '-nostats', '-xerror', '-abort_on', 'empty_output_stream', '-threads', '1',
    '-protocol_whitelist', 'file', '-f', webm ? 'matroska' : 'mov', '-i', file,
    '-t', String(allowedSeconds), '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1',
    '-c', 'copy', '-fs', String(maxBytes + 1), '-progress', 'pipe:1',
    ...(webm ? ['-f', 'webm'] : ['-movflags', '+faststart', '-f', 'mp4']), '-y', output
  ];
  processing++;
  try {
    const { seconds, declared } = await new Promise((resolve, reject) => {
      const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let progress = '', info = '', timeout = false;
      // Keep only bounded diagnostics in memory, never log uploaded metadata.
      child.stdout.on('data', data => { progress = (progress + data).slice(-4096); });
      child.stderr.on('data', data => { if (info.length < 4096) info += data.toString().slice(0, 4096); });
      const timer = setTimeout(() => { timeout = true; child.kill(); }, 30_000);
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Fault(503, '영상 처리 도구를 시작할 수 없습니다. 잠시 후 다시 시도하세요.'));
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (timeout) return reject(new Fault(503, '영상 처리 시간이 초과되었습니다. 다시 시도하세요.'));
        const frames = progress.match(/frame=\s*(\d+)/g)?.at(-1)?.split('=')[1];
        const seconds = Number(progress.match(/out_time_us=\d+/g)?.at(-1)?.split('=')[1]) / 1e6;
        if (code !== 0 || !/progress=end\s*$/.test(progress) || (frames !== undefined && !(Number(frames) > 0)) ||
            !(seconds > 0)) return reject(new Fault(422, unavailable));
        const clock = info.match(/^\s*Duration: (\d+):(\d+):([\d.]+),/m);
        const declared = clock ? +clock[1] * 3600 + +clock[2] * 60 + +clock[3] : null;
        resolve({ seconds, declared });
      });
    });
    const bytes = (await stat(output)).size;
    requireThat(bytes > 0 && bytes <= maxBytes, 413, '영상 파일 크기를 확인하세요.');
    // Preserve complete, already finalized inputs byte-for-byte. Never choose
    // the original near the deadline, even when container metadata is stale.
    const original = declared && Math.abs(declared - seconds) < .2 &&
      Math.max(declared, seconds) + .25 < allowedSeconds;
    return {
      file: original ? file : output,
      bytes: original ? (await stat(file)).size : bytes,
      duration: Math.min(allowedSeconds, original ? declared : seconds)
    };
  } catch (error) {
    await unlink(output).catch(() => {});
    throw error;
  } finally {
    processing--;
  }
}
