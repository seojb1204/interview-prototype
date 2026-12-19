// Read only known public, generated portraits pinned by digest. No user media.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { visualEngine } from '../visual-engine.mjs';

export const lab = 'test-results/vision';
const woman='This_AI-generated_woman_does_not_exist.png', man='Man_2.jpg';
export const assets=[
  [woman,'4e118a25ce23686e2fd36be8cfca7b4a050108327c7e7b6ffce6fac65cd05795'],
  [man,'b5903dc2cac8fc75b03894f3f4ace66037b2d146eaa7e6b3ea0b263aef153301']
];
export const engine=()=>visualEngine({ffmpeg:process.env.FFMPEG_PATH,python:process.env.MI_PYTHON,
  runtime:process.env.MI_LINUX_VISION,libraryPath:process.env.LD_LIBRARY_PATH});
export function makeClip(file,mode,seconds=12) {
  const raw=file.endsWith('.y4m');
  const mp4=file.endsWith('.mp4');
  const [name,hash]=assets[mode==='close'?1:0];
  const input=join(lab,name);
  assert.equal(createHash('sha256').update(readFileSync(input)).digest('hex'),hash);
  const edit={
    aligned:'crop=950:900:300:150',
    shifted:'crop=950:900:580:150',
    tilted:'crop=950:900:300:150,rotate=16*PI/180',
    change:"crop=950:900:'if(between(t,3,7),580,300)':150,rotate='if(gte(t,8),16*PI/180,0)'",
    multiple:'crop=950:900:300:150,split=2[a][b];[a][b]hstack=inputs=2',
    close:'null',empty:'drawbox=color=black:t=fill'
  }[mode];
  assert.ok(edit);
  const rate=raw?8:6;
  const filter='tpad=stop_duration='+seconds+':stop_mode=clone,'+edit+
    ',scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p';
  // Synthetic video fixture only. The browser provides its own fake microphone.
  execFileSync(process.env.FFMPEG_PATH,['-nostdin','-v','error','-threads','1','-framerate',String(rate),'-i',input,
    '-filter_complex_threads','1','-filter_complex',filter,'-t',String(seconds),'-threads','1',
    ...(raw?['-f','yuv4mpegpipe']:mp4?['-c:v','libx264','-preset','ultrafast']:['-c:v','libvpx','-b:v','950k','-deadline','realtime']),
    '-n',file],{windowsHide:true});
}
