// Energy activity is an estimate, not validated speech recognition or pronunciation.
export function analyzePCM(samples,sampleRate,text=''){
  const duration=samples.length/sampleRate;
  if(!Number.isFinite(duration)||duration<1||duration>610)return {version:1,status:'unavailable',reason:'분석 가능한 녹음 길이가 아닙니다.'};
  const size=Math.max(1,Math.round(sampleRate*.02)),frames=[];let clipped=0;
  for(let n=0;n<samples.length;n+=size){let sum=0,count=Math.min(size,samples.length-n);for(let j=n;j<n+count;j++){sum+=samples[j]**2;if(Math.abs(samples[j])>.99)clipped++;}frames.push(Math.sqrt(sum/count));}
  const sorted=[...frames].sort((a,b)=>a-b),floor=sorted[Math.floor(sorted.length*.1)],high=sorted[Math.floor(sorted.length*.9)];
  if(high<.003)return {version:1,status:'unavailable',duration,reason:'음성 입력이 너무 작거나 없습니다.'};
  if(floor>.01||high/Math.max(floor,.0001)<2.5||clipped/samples.length>.02)return {version:1,status:'unavailable',duration,reason:'지속 소음 또는 음량 왜곡으로 발화와 침묵을 구분하기 어렵습니다.'};
  const threshold=Math.max(.006,floor*3),activity=frames.map(x=>x>=threshold),pauses=[];let run=-1,active=0;
  for(let n=0;n<=activity.length;n++){if(activity[n]){active++;if(run>=0&&(n-run)*.02>=.6)pauses.push({start:run*.02,end:Math.min(n*.02,duration)});run=-1;}else if(run<0)run=n;}
  if(run>=0&&(activity.length-run)*.02>=.6)pauses.push({start:run*.02,end:duration});
  const activeSeconds=Math.min(duration,active*.02),syllables=(text.match(/[가-힣]/g)||[]).length;
  const words=text.match(/[가-힣]+/g)||[],fillers=words.filter(w=>['어','음'].includes(w)).length,repeats=[];
  for(let n=1;n<words.length;n++)if(words[n]===words[n-1])repeats.push(words[n]);
  return {version:1,status:'estimate',duration,activeSeconds,quietSeconds:Math.max(0,duration-activeSeconds),pauses,syllablesPerMinute:syllables?Math.round(syllables/duration*60):null,fillers,repeats:repeats.slice(0,30),pronunciation:'unvalidated',note:'음량 기반 활동 시간 추정입니다. 소음도 포함될 수 있습니다. 반복·군더더기는 인식문에 남은 표현만 셉니다. 발음 점수는 제공하지 않습니다.',advice:pauses.length?'표시된 멈춤 구간을 원음과 대조하고, 문장 사이의 의도한 쉼인지 확인해 보세요.':'답변을 원속도로 들어 보고 의미 단위로 쉬는지 확인해 보세요.'};
}
export async function analyzeBlob(blob,text=''){
  const Context=globalThis.AudioContext||globalThis.webkitAudioContext;if(!Context)return {version:1,status:'unavailable',reason:'이 브라우저에서 음성 분석을 지원하지 않습니다.'};
  const ctx=new Context();try{const b=await ctx.decodeAudioData(await blob.arrayBuffer());return analyzePCM(b.getChannelData(0),b.sampleRate,text);}catch{return {version:1,status:'unavailable',reason:'녹음 파일을 분석할 수 없습니다.'};}finally{await ctx.close();}
}
