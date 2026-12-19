import { $, esc, btn, dataId } from './ui.js';

const labels={framing:'화면 구도',head:'고개 수평',shoulders:'어깨 수평'};
const reasons={
  short:'영상이 짧아요. 다음에는 4초 이상 녹화해 보세요.',
  incomplete:'영상 전체를 확인하기 어려워요. 녹화 상태를 확인해 보세요.',
  multiple:'여러 얼굴이 보여요. 혼자 화면에 들어오도록 카메라를 조정해 보세요.',
  visibility:'얼굴을 확인할 수 있는 구간이 부족해요. 정면 조명과 카메라 거리를 확인해 보세요.'
};

export function cameraReport(report) {
  if (!report) return '';
  if (report.status==='pending') return '<strong>영상 분석 중</strong><p>완료되면 여기에 표시됩니다. 기록에서도 확인할 수 있어요.</p>';
  if (report.status!=='ready') return '<strong>영상 점수 보류</strong><p>'+
    esc(reasons[report.reason] || '분석을 완료하지 못했습니다. 저장한 영상을 직접 확인해 주세요.')+'</p>';
  const metrics=report.metrics;
  const tips=metrics.filter(x=>x.tip).sort((a,b)=>a.score-b.score);
  const head=tips.find(m=>m.id==='head'),shoulders=tips.find(m=>m.id==='shoulders');
  if (head?.span && head.span.start===shoulders?.span?.start && head.span.end===shoulders.span.end) {
    tips.splice(tips.indexOf(shoulders),1);
    tips[tips.indexOf(head)]={...head,tip:'고개와 어깨가 함께 기울어 보였어요. 카메라 수평을 먼저 맞춘 뒤 같은 답변을 녹화해 비교해 보세요.'};
  }
  const good=metrics.filter(x=>x.score>=85 && !x.tip);
  return `<div class="row"><h5>영상 연습 점수</h5><strong>${esc(report.score)} / 100</strong></div>
    <dl class="camera-metrics">${metrics.map(m=>`<div><dt>${labels[m.id]}</dt><dd>${esc(m.score)}%</dd></div>`).join('')}</dl>
    ${good.length ? `<p><strong>유지할 점</strong> · ${good.map(m=>labels[m.id]).join(' · ')} 기준을 대부분 충족했어요.</p>` : ''}
    ${tips.length ? '<strong>다음 녹화에서</strong>'+tips.map(m=>`<p>${esc(m.tip)}
      ${m.span ? btn('▷ '+m.span.start+'–'+m.span.end+'초 보기','media-seek','soft',
        `data-video="true" data-at="${esc(m.span.start)}"`) : ''}</p>`).join('') : ''}
    ${metrics.length<3 ? '<small>양쪽 어깨가 함께 보인 구간이 부족해 어깨 항목은 제외했어요.</small>' : ''}
    <details><summary>영상 점수 기준</summary>
      <p>${report.step}초 간격으로 확인한 ${report.total}개 장면 중 얼굴이 보인 ${report.valid}개를 사용했어요.
      항목별로 측정 가능한 장면에서 기준을 충족한 비율을 구하고, 그 평균을 반올림합니다.</p>
      <p>얼굴 중심은 화면 가운데에서 좌우 17% 이내, 얼굴 높이는 화면의 18~72%, 가장자리 여백은 2.5% 이상입니다.
      양쪽 눈을 이은 선은 수평에서 10° 이내, 어깨선은 9° 이내를 기준으로 삼습니다.</p>
      <p>카메라 각도에 따라 달라질 수 있는 촬영 연습용 기준입니다. 내용 점수에는 반영되지 않습니다.</p>
    </details>`;
}

export function cameraOverview(i) {
  const turns=i.turns.filter(t=>i.camera?.[t.id]);
  if (!turns.length) return '';
  const ready=turns.filter(t=>i.camera[t.id].status==='ready').sort((a,b)=>i.camera[a.id].score-i.camera[b.id].score);
  const pending=turns.filter(t=>i.camera[t.id].status==='pending').length;
  const held=turns.length-pending-ready.length;
  const average=ready.length ? Math.round(ready.reduce((s,t)=>s+i.camera[t.id].score,0)/ready.length) : null;
  const target=ready[0] || turns[0];
  return `<div><h2>영상 연습 ${average===null ? '' : '· '+average+'점'}</h2>
    <small>${[ready.length ? '채점한 영상 '+ready.length+'개 평균' : '',pending ? pending+'개 분석 중' : '',
      held ? held+'개 보류' : ''].filter(Boolean).join(' · ')}</small></div>
    ${btn('영상 피드백 보기','jump','soft',dataId('camera-'+target.id))}`;
}

// Replace only the completed analyses. Do not remount a playing video or
// destroy a teacher's unsaved feedback text when the worker finishes.
export function watchCamera(i,read) {
  const summary=$('#camera-overview');
  if (!summary) return;
  const pending=()=>Object.values(i.camera||{}).some(r=>r.status==='pending');
  let interval=3000;
  async function refresh() {
    if (!summary.isConnected || !pending()) return;
    try {
      if (document.visibilityState!=='hidden') {
        const previous=i.camera;
        const reports=await read();
        if (!summary.isConnected) return;
        if (i.camera!==previous) return watchCamera(i,read);
        for (const t of i.turns) {
          if (i.camera?.[t.id]?.status!=='pending') continue;
          const panel=document.getElementById('camera-'+t.id);
          if (!panel) continue;
          const result=reports[t.id];
          if (result?.status==='pending') continue;
          if (!result) {
            const media=panel.closest('.media');
            const video=media?.querySelector('video');
            video?.pause();
            video?.remove();
            media?.querySelector('[data-action="video-delete"]')?.closest('.row')?.remove();
            panel.textContent='영상이 삭제되었습니다.';
          } else panel.innerHTML=cameraReport(result);
        }
        i.camera=reports;
        summary.innerHTML=cameraOverview(i);
        summary.hidden=!summary.innerHTML;
        interval=Math.min(10000,interval+1000);
      }
    } catch (error) {
      if ([401,403,404].includes(error.status)) return;
      interval=15000;
    }
    if (summary.isConnected && pending()) setTimeout(refresh,interval);
  }
  if (pending()) setTimeout(refresh,interval);
}
