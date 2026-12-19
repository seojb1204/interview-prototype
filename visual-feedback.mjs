// A practice aid for camera setup, never fed to answer scoring or ASR.
// Samples that cannot be measured are never turned into zeroes.
export const VISUAL_VERSION = 'camera-1';
const pct = (n,d) => Math.round(100*n/d);
const reliable = (n,d) => n >= 4 && n/d >= .6;

function longestRun(frames, step, duration, check) {
  let run=0, best=0, index;
  for (const [i,frame] of frames.entries()) {
    run = check(frame) ? run + 1 : 0;
    if (run > best) { best=run; index=i; }
  }
  if (best*step < 2 || best < 2) return;
  const start = (index+1-best)*step, end = Math.min(duration,(index+1)*step);
  if (start >= end) return;
  return {start,end:Math.round(end*10)/10};
}

const measures = [
  {
    id:'framing',ok:([cx,height,margin]) => Math.abs(cx-.5)<=.17 && height>=.18 && height<=.72 && margin>=.025,
    tip(frames) {
      const counts = [0,0,0];
      for (const [cx,height,margin] of frames) {
        if (Math.abs(cx-.5)>.17) counts[0]++;
        if (height<.18) counts[1]++;
        if (height>.72 || margin<.025) counts[2]++;
      }
      return [
        '화면 가운데에 얼굴이 오도록 카메라를 옆으로 조금 옮겨 보세요.',
        '얼굴이 작게 보여요. 카메라와의 거리를 조금 줄여 보세요.',
        '머리와 턱 주위에 여백이 생기도록 카메라를 조금 뒤로 옮겨 보세요.'
      ][counts.indexOf(Math.max(...counts))];
    }
  },
  {
    id:'head',ok:p=>p[3]<=10,
    tip:()=>'카메라가 수평인지 먼저 확인하고, 편안하게 고개를 세운 모습과 비교해 보세요.'
  },
  {
    id:'shoulders',ok:p=>p[4]<=9,
    tip:()=>'화면에서 양쪽 어깨 높이가 달라 보인 구간이에요. 카메라와 의자 각도를 확인해 보세요.'
  }
];

export function summarizeVisual(frames,step,duration) {
  if (!Array.isArray(frames) || frames.length>310 || !Number.isFinite(duration) ||
      duration<=0 || duration>610 || !Number.isInteger(step) || step<1 || step>4) throw Error('Invalid sampling');
  for (const p of frames) {
    if (['multi','small','missing'].includes(p)) continue;
    if (!Array.isArray(p) || p.length!==5 || p.some((n,i)=>!(i===4&&n===null)&&!Number.isFinite(n)) ||
        p[0]<0 || p[0]>1 || p[1]<0 || p[1]>2 || p[3]<0 || p[3]>90 || p[4]<0 || p[4]>90)
      throw Error('Invalid measurement');
  }
  const total=frames.length, valid=frames.filter(Array.isArray);
  const base={version:VISUAL_VERSION,step,total,valid:valid.length};
  const skip = reason=>({...base,status:'unavailable',reason});
  if (duration<4) return skip('short');
  if (!total || total*step<duration*.8) return skip('incomplete');
  if (frames.filter(p=>p==='multi').length/total>=.1) return skip('multiple');
  if (!reliable(valid.length,total)) return skip('visibility');
  const metrics=[];
  for (const m of measures) {
    const present=p=>Array.isArray(p) && (m.id!=='shoulders' || p[4]!==null);
    const usable=frames.filter(present);
    if (!reliable(usable.length,total)) continue;
    const passed=usable.filter(m.ok).length;
    const row={id:m.id,passed,count:usable.length,score:pct(passed,usable.length)};
    const span=longestRun(frames,step,duration,p=>present(p)&&!m.ok(p));
    if (span || row.score<85) {
      row.tip=m.tip(usable);
      if (span) row.span=span;
    }
    metrics.push(row);
  }
  const score=Math.round(100*metrics.reduce((sum,m)=>sum+m.passed/m.count,0)/metrics.length);
  return {...base,status:'ready',score,metrics};
}
