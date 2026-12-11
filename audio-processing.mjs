import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {requireThat} from './domain.mjs';
import {analyzePCM} from './public/speech-analysis.js';
export function pcmFromWav(bytes){
  requireThat(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE',422,'음성 파일을 해석하지 못했습니다.');let rate,channels,bits,format,data;
  for(let p=12;p+8<=bytes.length;){const type=bytes.toString('ascii',p,p+4),size=bytes.readUInt32LE(p+4),at=p+8;requireThat(at+size<=bytes.length,422,'잘린 음성 파일입니다.');if(type==='fmt '){format=bytes.readUInt16LE(at);channels=bytes.readUInt16LE(at+2);rate=bytes.readUInt32LE(at+4);bits=bytes.readUInt16LE(at+14);}if(type==='data')data=bytes.subarray(at,at+size);p=at+size+(size%2);}
  requireThat(format===1&&channels===1&&bits===16&&rate&&data,422,'지원하지 않는 PCM 형식입니다.');const samples=new Float32Array(data.length/2);for(let n=0;n<samples.length;n++)samples[n]=data.readInt16LE(n*2)/32768;return {samples,rate};
}
export async function normalizeAudio(bytes,maxSeconds,ffmpeg){
  requireThat(Number.isFinite(maxSeconds)&&maxSeconds>0&&maxSeconds<=610,400,'녹음 허용 시간을 확인하세요.');const dir=await mkdtemp(path.join(tmpdir(),'interview-audio-'));try{
    const source=path.join(dir,'input'),target=path.join(dir,'audio.wav');await writeFile(source,bytes,{mode:0o600});
    await new Promise((resolve,reject)=>{const child=spawn(ffmpeg,['-nostdin','-v','error','-threads','1','-i',source,'-t',String(maxSeconds),'-map','0:a:0','-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-y',target],{windowsHide:true,stdio:['ignore','ignore','ignore']});const timer=setTimeout(()=>{child.kill();reject(Error('음성 변환 시간이 초과되었습니다.'));},30000);child.once('error',()=>{clearTimeout(timer);reject(Error('FFmpeg 실행 경로를 확인하세요.'));});child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('녹음 파일을 해석하지 못했습니다. 다시 녹음하세요.'));});});
    const wav=await readFile(target),pcm=pcmFromWav(wav);requireThat(pcm.samples.length/pcm.rate<=maxSeconds+.001,422,'마감 구간 제한에 실패했습니다.');return {bytes:wav,mime:'audio/wav',...pcm};
  }finally{requireThat(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith('interview-audio-'),500,'임시 경로를 확인할 수 없습니다.');await rm(dir,{recursive:true,force:true});}
}
export function analyzeNormalized(audio,text){return {...analyzePCM(audio.samples,audio.rate,text),source:'server-pcm-energy-estimate',pronunciation:'unvalidated'};}
