// Regression: FFmpeg 6.1 omits frame= when remuxing with -c copy.
// A stream header alone is insufficient proof that media was recorded.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepareVideo } from '../video-processing.mjs';

const exe = process.env.FFMPEG_PATH || 'ffmpeg';
const dir = mkdtempSync(join(tmpdir(),'myinterview-mux-'));
const options = {cwd:dir,windowsHide:true};
try {
  const checks = [
    ['webm',[]],['mp4',[]],['no-video-packets',['-vf','select=0']],['no-audio-packets',['-af','aselect=0']],
    ['no-video-track',['-vn']],['no-audio-track',['-an']]
  ];
  for (const [key,extra] of checks) {
    const mp4 = key === 'mp4';
    const name = join(dir,key+(mp4?'.mp4':'.webm'));
    const mime = mp4?'video/mp4':'video/webm';
    execFileSync(exe,['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=96x64:rate=8:duration=2',
      '-f','lavfi','-i','sine=f=330:r=16000:duration=2',...extra,
      '-c:v',mp4?'mpeg4':'libvpx','-c:a',mp4?'aac':'libopus','-threads','1',name],options);
    if (!extra.length) {
      const full = await prepareVideo(name,mime,10,exe);
      assert.ok(full.bytes>0 && Math.abs(full.duration-2)<.2);
      const clipped = await prepareVideo(name,mime,1,exe);
      assert.ok(clipped.bytes>0 && clipped.bytes<full.bytes && clipped.duration<=1);
      assert.equal(clipped.file,name+'.mux');
    } else {
      await assert.rejects(prepareVideo(name,mime,10,exe),error=>error.status===422);
      assert.equal(existsSync(name+'.mux'),false);
    }
  }
  const broken = join(dir,'broken.webm');
  writeFileSync(broken,'not a recording');
  await assert.rejects(prepareVideo(broken,'video/webm',10,exe),error=>error.status===422);
  console.log(JSON.stringify({passed:true,version:execFileSync(exe,['-version'],options).toString().split(' ')[2],
    accepted:['webm','mp4'],deadlineClips:2,emptyOrAbsentTracksRejected:4,corruptRejected:1}));
} finally {
  assert.equal(dirname(dir),tmpdir());
  rmSync(dir,{recursive:true,force:true});
}
