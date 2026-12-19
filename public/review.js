import { $, esc, btn, date, modeName, practiceName, dataId, shell, jump } from './ui.js';

import { cameraOverview, cameraReport } from './camera-review.js';

const dimension = ['질문 의도','구체적 근거','전달 구조','직무·상황 판단'];
const category = ['I','E','S','J'];
const positions = { leading:'시작', internal:'중간', trailing:'끝' };
const background = { original:'원본', blur:'흐림', office:'밝은 면접실', warm:'따뜻한 벽', blue:'파란 배경' };
const itemLabel = item => item.status === 'unanswered' ? '미답변' :
  item.status === 'unrelated' ? '질문과 무관' : '답변 완료';

function speechReport(a, hasPlayer) {
  if (!a) return '';
  let html;
  if (a.status !== 'estimate') {
    html = `<p>측정 불가 · ${esc(a.reason)}</p>`;
  } else {
    const repeats = a.repeats || [];
    const speedNote = a.duration < 3 ? '3초 미만 녹음은 분당 속도를 표시하지 않습니다.' : a.speedNote;
    const pauses = a.pauses || [];
    const pause = p => {
      const text = `${positions[p.kind] || ''} ${p.start.toFixed(1)}–${p.end.toFixed(1)}초`;
      return hasPlayer ? btn('▷ ' + text, 'media-seek', 'soft',
        `data-at="${Math.max(0,p.start - 1)}" aria-label="${text} 구간 1초 전부터 재생"`) : `<span>${text}</span>`;
    };
    html = `<div class="speech-data">
        <span>전체 <strong>${a.duration.toFixed(1)}초</strong></span>
        <span>발화 추정 <strong>${a.activeSeconds.toFixed(1)}초</strong></span>
        <span>낮은 음량 <strong>${a.quietSeconds.toFixed(1)}초</strong></span>
      </div>
      <p>${speedNote ? esc(speedNote) : a.syllablesPerMinute == null ? '속도 측정 불가' : '분당 약 ' + esc(a.syllablesPerMinute) + '음절'}
        · ‘어’, ‘음’ ${esc(a.fillers)}회 · 연속 반복 ${esc(a.repeatCount ?? repeats.length)}회</p>
      ${repeats.length ? `<p>반복된 표현 예시 · ${[...new Set(repeats)].slice(0,5).map(esc).join(', ')}</p>` : ''}
      ${pauses.length ? `<p>멈춤 후보 ${pauses.length}개</p>
        <div class="actions pause-list">${pauses.slice(0,5).map(pause).join('')}</div>
        ${pauses.length > 5 ? `<details><summary>나머지 ${pauses.length - 5}개 보기</summary>
          <div class="actions pause-list">${pauses.slice(5).map(pause).join('')}</div></details>` : ''}` : ''}
      ${hasPlayer && pauses.length ? `<p>${esc(a.advice)}</p>` : ''}`;
  }
  return `<section class="speech-analysis"><h5>음성 분석 · 인식 원문 기준 추정</h5>${html}</section>`;
}

export function mediaDetails(i, t, user) {
  const video = t.video?.available || t.video?.key;
  const audio = t.audioId;
  const hasPlayer = Boolean(video || audio);
  if (!hasPlayer && !t.video?.deleted && !t.speechAnalysis) return '';
  const canRemove = user.id === i.owner || user.role === 'admin';
  const id = encodeURIComponent(t.id);
  return `<div class="media" data-media="${esc(t.id)}">
    ${video ? `<div class="row">
        <small>보관 영상 · ${esc(background[t.video.background] || '선택한 배경')}</small>
        ${canRemove ? btn('영상 삭제','video-delete','quiet danger',`data-turn="${esc(t.id)}"`) : ''}
      </div>
      <video class="recorded-video" controls controlsList="nodownload" playsinline preload="none"
        aria-label="저장된 면접 영상" src="/api/interviews/${encodeURIComponent(i.id)}/video/${id}"></video>`
    : t.video?.deleted ? '<p class="small">삭제된 영상입니다.</p>' : ''}
    ${audio ? `<audio controls controlsList="nodownload" preload="none" aria-label="저장된 답변 음성"
      src="/api/audio/${encodeURIComponent(audio)}"></audio>` : ''}
    ${hasPlayer ? `<div class="actions play-tools">
      ${btn('5초 전','media-seek','','data-by="-5"')}
      ${btn('5초 후','media-seek','','data-by="5"')}
      <select aria-label="재생 속도" class="play-rate">${[.75,1,1.25,1.5,2].map(n =>
        `<option value="${n}" ${n===1?'selected':''}>${n}배속</option>`).join('')}</select>
      <span class="media-error error" role="status"></span>
    </div>` : ''}
    ${video && i.camera?.[t.id] ? `<section class="camera-report" id="camera-${esc(t.id)}" aria-live="polite">${cameraReport(i.camera[t.id])}</section>` : ''}
    ${speechReport(t.speechAnalysis, hasPlayer)}
  </div>`;
}

// Only one answer plays at a time. Keep the last selected player for seek
// controls when both a video and a separately retained audio file are present.
export function bindMedia() {
  for (const panel of document.querySelectorAll('.media')) {
    const players = panel.querySelectorAll('audio,video');
    const speed = panel.querySelector('.play-rate');
    if (!speed) continue;
    let current = players[0];
    speed.onchange = () => {
      for (const player of players) player.playbackRate = Number(speed.value);
    };
    for (const player of players) {
      player.onplay = () => {
        current = player;
        for (const other of document.querySelectorAll('.media audio,.media video')) {
          if (player !== other && !other.paused) other.pause();
        }
        speed.value = String(player.playbackRate);
        panel.querySelector('.media-error').textContent = '';
      };
      player.onratechange = () => { if (current === player) speed.value = String(player.playbackRate); };
      player.onerror = () => {
        panel.querySelector('.media-error').textContent = '재생할 수 없습니다. 연결과 열람 권한을 확인해 주세요.';
      };
    }
    panel.onclick = async event => {
      const target = event.target.closest('[data-action="media-seek"]');
      if (!target) return;
      event.stopPropagation();
      if (target.dataset.video) {
        current = panel.querySelector('video');
        current.scrollIntoView({block:'center'});
      }
      const at = target.dataset.at !== undefined ? Number(target.dataset.at) :
        Math.max(0, current.currentTime + Number(target.dataset.by));
      try {
        if (current.error) current.load();
        current.currentTime = at;
        await current.play();
      } catch {
        panel.querySelector('.media-error').textContent = '재생 버튼으로 다시 시도해 주세요.';
      }
    };
  }
}

function feedbackSection(i, user) {
  const staff = user.role !== 'student';
  const own = i.feedback.find(f => f.author === user.id);
  return `<section class="card comments" id="comments">
    <div class="row"><h2>교수자 피드백</h2><small>${i.feedback.length}개</small></div>
    ${i.feedback.length ? i.feedback.map(f =>
      `<div class="comment"><strong>${esc(f.name)}</strong><small> · ${date(f.at)}</small>
        <p class="preserve">${esc(f.text)}</p></div>`).join('') :
      staff ? '' : '<p class="small">아직 작성된 피드백이 없습니다.</p>'}
    ${staff ? `<label for="feedback">${own ? '내 피드백 수정' : '학생에게 남길 피드백'}</label>
      <textarea id="feedback" maxlength="10000" rows="4"
        placeholder="답변에서 인상 깊었던 부분과, 다음 시도에서 바꿔 볼 한 가지를 적어 주세요.">${esc(own?.text)}</textarea>
      <div id="feedback-conflict" class="notice" role="alert" tabindex="-1" hidden></div>
      <div class="row"><small>저장하면 학생과 이 기록의 열람자가 볼 수 있습니다.</small>
        ${btn('피드백 저장','feedback','primary')}</div>` : ''}
    </section>`;
}

function displayAnswer(i, t, f, user) {
  const text = t.answer.text;
  const quote = f.status === 'answered' && !f.conflicts?.length && t.id === f.evidenceTurnId && f.evidence;
  const index = quote ? text.indexOf(quote) : -1;
  const highlighted = index < 0 ? esc(text) :
    esc(text.slice(0,index)) + '<mark>' + esc(quote) + '</mark>' + esc(text.slice(index + quote.length));
  const transcript = t.answer.originalTranscript;
  return `<div class="answer${!text ? ' unanswered' : ''}">${highlighted || '제출한 답변이 없습니다.'}</div>
    ${transcript && transcript !== text ? `<details><summary>수정 전 음성 인식문</summary>
      <p class="preserve">${esc(transcript)}</p></details>` : ''}
    ${mediaDetails(i,t,user)}`;
}

export function coachingFor(f, rubric) {
  if (f.status === 'unanswered') return {issue:'제출된 답변이 없습니다.', action:'질문에 대한 내 결론을 한 문장으로 먼저 말해 보세요.'};
  if (f.status === 'unrelated') return {issue:'답변에서 질문에 대한 직접적인 답을 찾기 어렵습니다.',
    action:f.improvement || '첫 문장에 질문의 핵심어와 내 답을 함께 넣어 보세요.'};
  const checks = f.criteria || [];
  if (f.reviewRequired) {
    return {review:true,issue:'같은 인용문이 네 영역에 반복돼 점수를 보류했습니다.',
      action:'영역별 근거를 펼쳐, 이 문장이 각 항목을 실제로 설명하는지 확인하세요.'};
  }
  if (f.conflicts?.length) return {issue:'아래 두 문장에서 판단 기준이 달라집니다. 어떤 조건에서 선택이 달라지는지 불분명합니다.',
    action:'같은 상황이라면 한 가지 기준을 선택하세요. 상황이 다르다면 각각의 조건을 먼저 밝혀 주세요.'};
  if (!f.criteria && !f.nextCheck && f.score < 100 && rubric && f.scores && f.improvement) {
    const weakest = rubric.map((max,n)=>({n,ratio:max>0 ? f.scores[n]/max : 1}))
      .filter(x=>x.ratio<1).sort((a,b)=>a.ratio-b.ratio)[0];
    if (weakest) return {issue:dimension[weakest.n]+' 영역의 득점률이 가장 낮습니다.',action:f.improvement};
  }
  const gap = f.nextCheck;
  const anchored = checks.some(c=>c.code.startsWith('E') && c.quote===f.evidence && c.sourceTurnId===f.evidenceTurnId);
  const strength = anchored ? f.strength : '';
  if (f.profile === '지원동기' && gap?.code === 'E1') {
    return {strength, issue:(checks.some(c=>c.code==='E2') ? '준비한 일은 나왔지만 ' : '') +
      '승무원이라는 직업에 관심을 갖게 된 계기가 드러나지 않습니다.',
      action:'실제로 관심이 생긴 순간을 한 가지 떠올려 보세요. 그때 본 일이나 직접 한 일이 승무원의 어떤 업무와 연결되는지 지원 이유 앞에 덧붙여 보세요.'};
  }
  if (f.profile === '상황' && ['I2','E2'].includes(gap?.code)) {
    return {strength,issue:'무엇을 먼저 처리할지 정하는 기준이 분명하지 않습니다.',
      action:'첫 조치 앞에 판단 기준을 넣어 보세요. 예를 들어 “두 요청 중 더 급한 일이 있는지 확인하고, 그 일부터 처리하겠습니다.”'};
  }
  return {strength, issue:gap ? '답변에서 ‘'+gap.label+'’에 해당하는 근거를 확인하기 어렵습니다.' : '',
    action:f.improvement || '핵심 내용을 한 문장으로 정리해 보세요.'};
}

function rubricDetails(f, members, rubric) {
  const feedback = coachingFor(f,rubric);
  const source = id => {
    const n = members.findIndex(t => t.id === id);
    return n < 0 ? '답변' : n === 0 ? '원답변' : '꼬리답변 ' + n;
  };
  const evidence = item => `<blockquote>${esc(item.quote)}<small>${source(item.sourceTurnId)}</small></blockquote>`;
  return `${feedback.issue ? `<h5>${feedback.review ? '평가 근거 확인' : '보완할 점'}</h5><p>${esc(feedback.issue)}</p>` : ''}
    ${f.conflicts?.length ? `<div class="notice">${f.conflicts.map(evidence).join('')}</div>` : ''}
    <div class="coaching">
      <h5>${feedback.review ? '확인 방법' : feedback.issue ? '이렇게 고쳐 보세요' : '다음 연습'}</h5>
      <p class="preserve">${esc(feedback.action)}</p>
      ${f.example ? `<details><summary>${f.criteria ? '문장 틀 보기' : '참고 예시 보기'}</summary>
      <p class="preserve">${esc(f.example)}</p></details>` : ''}
    </div>
    ${feedback.strength ? `<h5>잘한 점</h5><p class="preserve">${esc(feedback.strength)}</p>` : ''}
    <details class="rubric">
      <summary>${feedback.review ? '영역별 근거 확인' : f.criteria ? '영역별 점수와 근거 보기' : '영역별 점수 보기'}</summary>

      ${dimension.map((name,n) => {
        const items = f.criteria?.filter(c => c.code.startsWith(category[n])) || [];
        const excerpts = new Map();
        for (const item of items) {
          const key = JSON.stringify([item.sourceTurnId,item.quote]);
          if (!excerpts.has(key)) excerpts.set(key,{...item,labels:[]});
          excerpts.get(key).labels.push(item.label);
        }
        return `<div class="criterion"><div class="row"><strong>${name}</strong>
          ${feedback.review ? '' : `<span>${esc(f.scores[n])} / ${esc(rubric[n])}</span>`}</div>
          ${[...excerpts.values()].map(c => `<div><span>${esc(c.labels.join(' · '))}</span>${evidence(c)}</div>`).join('')}</div>`;
      }).join('')}
    </details>`;
}

export function showReview(i, user, status) {
  const r = i.result;
  const grouped = r.unit === 'root-group';
  const staff = user.role !== 'student';
  const repeat = !staff && i.owner === user.id && (!i.settings.airline || status.airlines[i.settings.airline]);
  const rows = i.turns.filter(t => !grouped || !t.parent).map((t, n) => ({
    t, n, f:r.items.find(item => item.turnId === t.id),
    tails:grouped ? i.turns.filter(x => x.parent === t.id) : []
  }));
  const focus = rows.find(row => !row.t.parent && row.t.id === r.practiceTurnId) ||
    rows.filter(row => !row.t.parent && row.f.status !== 'unanswered')
    .sort((a,b) => a.f.score - b.f.score)[0] || rows[0];
  const retry = (row, label) => repeat ? btn(label,'repeat','soft',dataId(row.t.id)) : '';
  const answered = rows.filter(row => row.f.status !== 'unanswered').length;
  const flagged = rows.filter(row=>coachingFor(row.f).review).map(row=>row.n+1);
  const newRubric = rows.every(row => row.f.criteria);
  const heading = newRubric ? '다음 연습 제안' : rows.length + '문항 중 ' + answered + '개 답변';
  shell(`<div class="row trail">${btn('← 기록 목록으로','records','quiet')}
    <span>${date(i.createdAt)} · ${esc(practiceName(status, i.settings))} · ${modeName(i.mode)}</span></div>
    <h1>${staff ? esc(i.studentName) + ' · 면접 결과' : '오늘의 연습을 돌아보세요.'}</h1>
    ${r.mock ? '<div class="notice">모의 결과 · 실제 AI 평가가 아닙니다. 이 점수로 답변의 수준을 판단하지 마세요.</div>' : ''}
    ${flagged.length ? `<div class="notice">${flagged.join(', ')}번 문항의 AI 평가와 전체 내용 점수를 보류했습니다. 영역별 근거를 확인하세요.</div>` : ''}
    <section class="card overview">
      <div><h2>내용 점수</h2>${flagged.length ? '<h2 class="review-pending">검토 필요</h2>' : `<div class="score">${esc(r.score)}<small> / 100</small></div>`}
        <small>${grouped ? '꼬리답변을 합친 원질문별 평균' : '추가 질문을 포함한 문항별 평균'} · 미답변 0점</small></div>
      <div><h2>${heading}</h2><p class="preserve">${esc(r.summary)}</p>
        <div class="actions">${retry(focus, (focus.n + 1) + '번부터 다시 연습')}
          ${staff || i.feedback.length ? btn(staff ? '피드백 작성·수정' : '교수자 피드백 ' + i.feedback.length + '개',
            'jump','','data-id="comments"') : ''}</div>
      </div>
    </section>
    ${i.camera ? `<section class="card row camera-overview" id="camera-overview">${cameraOverview(i)}</section>` : ''}
    <details class="score-help"><summary>점수를 읽는 방법</summary>
      <p>${esc(i.settings.disclaimer)} 음성과 영상은 내용 점수에 포함되지 않습니다.</p>
      <p>${grouped ? '건너뛰거나 질문과 무관한 답변도 0점으로 평균에 포함합니다.' :
        '원질문과 추가 질문을 각각 평가합니다.'} 문항별 점수의 평균을 반올림합니다.</p>
      ${i.turns.some(t=>t.speechAnalysis) ? '<p>속도와 반복은 수정 전 인식문 기준입니다. 멈춤은 0.6초 이상 낮은 음량이 이어진 구간으로 추정합니다.</p>' : ''}
      ${newRubric ? '<p>영역별로 확인된 항목 하나당 배점의 ¼을 반영합니다.</p>' : ''}
    </details>
    <section class="question-index"><h2>질문별 피드백</h2>
      <div class="actions">${rows.map(({ f,n }) => btn(`${n+1}번 <strong>${f.reviewRequired ? '검토 필요' : f.status === 'answered' ? esc(f.score) + '점' : itemLabel(f)}</strong>`,
        'jump',f.status === 'answered' ? '' : 'inactive',dataId('question-' + n))).join('')}</div>
    </section>
    ${rows.map(({ t,n,f,tails }) => `<article class="card review-question" id="question-${n}">
      <div class="row"><span class="badge">${n+1}. ${t.parent ? '추가 질문' : '원질문'} · ${itemLabel(f)}</span>
        <strong>${f.reviewRequired ? '검토 필요' : `${esc(f.score)}<small> / 100</small>`}</strong></div>
      ${t.materialLabel ? `<small>${esc(t.materialLabel)}</small>` : ''}
      <h3>${esc(t.question)}</h3>
      ${f.intent ? `<p class="small"><strong>질문의 핵심</strong> · ${esc(f.intent)}</p>` : ''}
      ${displayAnswer(i,t,f,user)}
      ${tails.map((x,j) => `<h4>꼬리질문 ${j+1} · ${esc(x.question)}</h4>${displayAnswer(i,x,f,user)}`).join('')}
      ${rubricDetails(f,[t,...tails],i.settings.rubric)}
      <div class="actions">
        ${!t.parent ? retry({ t },'이 질문부터 다시 연습') : ''}
        ${staff ? btn('피드백 쓰기','jump','soft',dataId('comments')) : ''}
        ${btn('문항 목록 ↑','jump','quiet',dataId('index'))}
      </div>
    </article>`).join('')}
    ${feedbackSection(i,user)}
    ${btn('기록 목록으로','records')}`, user, 'interview');
  bindMedia();
}

export function jumpReview(id) {
  if (id === 'comments') jump($('#feedback') || $('#comments'));
  else jump(id === 'index' ? $('.question-index') : document.getElementById(id));
}
