import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createProvider} from '../provider.mjs';
import {Store} from '../domain.mjs';
import {prepareTurn,beginVoice} from '../practice.mjs';
import {VoiceSessions} from '../voice.mjs';
import {normalizeAudio,analyzeNormalized} from '../audio-processing.mjs';
import assert from 'node:assert/strict';
if(!process.argv.includes('--live')||!process.env.FFMPEG_PATH)throw Error('--live and FFMPEG_PATH required');
const provider=createProvider(process.env),store=new Store(':memory:'),report={syntheticSpeech:true,provider:provider.status.voiceProvider,model:provider.status.voiceModel,samples:[]};
try{
 for(const name of ['clean','noise12db','speed125']){const audio=await normalizeAudio(await readFile(new URL(`../../../work/asr-benchmark/${name}.wav`,import.meta.url)),30,process.env.FFMPEG_PATH);report.samples.push({name,...analyzeNormalized(audio,'팀원과 협력하고 요청을 확인하겠습니다.')});}
 const a=store.addUser('test','test@example.test','테스트'),i=store.start(a,{requestId:'live',mode:'basic',saveAudio:false,airline:'KE',questionStyle:'mixed',practice:{prepareSeconds:0,answerSeconds:90}}),turn=i.turns[0].id;prepareTurn(store,a,i.id,turn);const started=beginVoice(store,a,i.id,{turnId:turn}),attempt=started.turns[0].voice.id,voice=new VoiceSessions(store,provider,process.env.FFMPEG_PATH),bytes=await readFile(new URL('../../../work/asr-benchmark/clean.wav',import.meta.url));voice.receive(a,i.id,turn,attempt,0,'audio/wav',bytes);const before=Date.now(),result=await voice.finish(a,i.id,{turnId:turn,attemptId:attempt,parts:1});assert.ok(result.turns[0].answer.text);assert.equal(result.turns[0].speechAnalysis.source,'server-pcm-energy-estimate');assert.equal(store.db.prepare('SELECT count(*) AS n FROM audio').get().n,0);assert.equal((await voice.finish(a,i.id,{turnId:turn,attemptId:attempt,parts:1})).revision,1);report.live={passed:true,elapsedMs:Date.now()-before,transcript:result.turns[0].answer.text,analysis:result.turns[0].speechAnalysis};await mkdir('test-results/practice',{recursive:true});await writeFile('test-results/practice/live.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{store.db.close();}
