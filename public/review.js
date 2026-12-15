import { $, esc, btn, date, modeName, airline, dataId, shell, jump } from './ui.js';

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
      ${pauses.length ? `<p>멈춤 후보 ${pauses.length}개${hasPlayer ? ' · 선택하면 직전부터 재생합니다.' : ''}</p>
        <div class="actions pause-list">${pauses.slice(0,5).map(pause).join('')}</div>
        ${pauses.length > 5 ? `<details><summary>나머지 ${pauses.length - 5}개 보기</summary>
          <div class="actions pause-list">${pauses.slice(5).map(pause).join('')}</div></details>` : ''}` : ''}
      <p>${hasPlayer ? esc(a.advice) : '다음 연습에서는 문장 사이에 의미를 나누는 쉼을 넣어 보세요.'}</p>
      <small>${esc(a.note)} 반복과 속도는 수정 전 인식문을 기준으로 하며 실제 발화와 다를 수 있습니다.</small>`;
  }
  return `<section class="speech-analysis"><h5>음성 분석 · 내용 점수와 별도</h5>${html}</section>`;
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
  const quote = t.id === f.evidenceTurnId && f.evidence;
  const index = quote ? text.indexOf(quote) : -1;
  const highlighted = index < 0 ? esc(text) :
    esc(text.slice(0,index)) + '<mark>' + esc(quote) + '</mark>' + esc(text.slice(index + quote.length));
  const transcript = t.answer.originalTranscript;
  return `<div class="answer${!text ? ' unanswered' : ''}">${highlighted || '제출한 답변이 없습니다.'}</div>
    ${transcript ? `<details><summary>수정 전 음성 인식문${transcript === text ? ' · 제출본과 동일' : ''}</summary>
      <p class="preserve">${esc(transcript)}</p></details>` : ''}
    ${mediaDetails(i,t,user)}`;
}

function rubricDetails(f, members, rubric) {
  const source = id => {
    const n = members.findIndex(t => t.id === id);
    return n < 0 ? '답변' : n === 0 ? '원답변' : '꼬리답변 ' + n;
  };
  const evidence = item => `<blockquote>${esc(item.quote)}<small>${source(item.sourceTurnId)}</small></blockquote>`;
  return `${f.evidence ? `<p class="quote"><strong>${f.evidenceTurnId ? source(f.evidenceTurnId) : '제출한 답변'}에서 찾은 표현</strong>
      <span>${esc(f.evidence)}</span></p>` : ''}
    ${f.strength ? `<h5>잘한 점</h5><p class="preserve">${esc(f.strength)}</p>` : ''}
    ${f.conflicts?.length ? `<div class="notice">서로 다른 판단이 담겼을 수 있어요.
      ${f.conflicts.map(evidence).join('')}</div>` : ''}
    <div class="coaching">
      <h5>다음 연습${f.nextCheck ? ' · ' + esc(f.nextCheck.label) : ''}</h5>
      <p class="preserve">${esc(f.improvement || '질문에 직접 답하는 한 문장부터 시작하세요.')}</p>
      ${f.example ? `<details><summary>${f.criteria ? '문장 틀 보기 · 자신의 말로 채워 보세요' : '참고 예시 보기'}</summary>
      <p class="preserve">${esc(f.example)}</p></details>` : ''}
    </div>
    <details class="rubric">
      <summary>영역별 점수${f.criteria ? '와 근거' : ''} 보기</summary>
      ${f.criteria && f.status === 'answered' ? '<p class="small">영역마다 확인된 항목 1개당 배점의 ¼을 반영합니다. 같은 문장이 여러 항목을 뒷받침할 수 있습니다.</p>' : ''}
      ${dimension.map((name,n) => {
        const items = f.criteria?.filter(c => c.code.startsWith(category[n])) || [];
        const excerpts = new Map();
        for (const item of items) {
          const key = JSON.stringify([item.sourceTurnId,item.quote]);
          if (!excerpts.has(key)) excerpts.set(key,{...item,labels:[]});
          excerpts.get(key).labels.push(item.label);
        }
        return `<div class="criterion"><div class="row"><strong>${name}</strong>
          <span>${esc(f.scores[n])} / ${esc(rubric[n])}</span></div>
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
  const newRubric = rows.every(row => row.f.criteria);
  const heading = newRubric ? '다음 연습 제안' : rows.length + '문항 중 ' + answered + '개 답변';
  shell(`<div class="row trail">${btn('← 기록 목록으로','records','quiet')}
    <span>${date(i.createdAt)} · ${esc(airline(status, i.settings.airline))} · ${modeName(i.mode)}</span></div>
    <h1>${staff ? esc(i.studentName) + ' · 면접 결과' : '오늘의 연습을 돌아보세요.'}</h1>
    ${r.mock ? '<div class="notice">모의 결과 · 실제 AI 평가가 아닙니다. 이 점수로 답변의 수준을 판단하지 마세요.</div>' : ''}
    <section class="card overview">
      <div><h2>내용 점수</h2><div class="score">${esc(r.score)}<small> / 100</small></div>
        <small>${grouped ? '꼬리답변을 합친 원질문별 평균' : '추가 질문을 포함한 문항별 평균'} · 미답변 0점</small></div>
      <div><h2>${heading}</h2><p class="preserve">${esc(r.summary)}</p>
        <div class="actions">${retry(focus, (focus.n + 1) + '번부터 다시 연습')}
          ${staff || i.feedback.length ? btn(staff ? '피드백 작성·수정' : '교수자 피드백 ' + i.feedback.length + '개',
            'jump','','data-id="comments"') : ''}</div>
      </div>
    </section>
    <details class="score-help"><summary>점수를 읽는 방법</summary>
      <p>${esc(i.settings.disclaimer)} 음성과 영상은 내용 점수에 포함되지 않습니다.</p>
      <p>${grouped ? '건너뛰거나 질문과 무관한 답변도 0점으로 평균에 포함합니다.' :
        '원질문과 추가 질문을 각각 평가합니다.'} 문항별 점수의 평균을 반올림합니다.</p>
      ${newRubric ? '<p>확인된 문장과 평가 항목을 함께 살펴보세요. 짧은 답변도 구체적이면 점수를 받을 수 있습니다. 해석이 다르면 교수자와 상의하세요.</p>' : ''}
      <small>평가 기준 ${esc(r.rubricVersion || i.settings.rubricVersion)}</small>
    </details>
    <section class="question-index"><h2>질문별 피드백</h2>
      <div class="actions">${rows.map(({ f,n }) => btn(`${n+1}번 <strong>${f.status === 'answered' ? esc(f.score) + '점' : itemLabel(f)}</strong>`,
        'jump',f.status === 'answered' ? '' : 'inactive',dataId('question-' + n))).join('')}</div>
    </section>
    ${rows.map(({ t,n,f,tails }) => `<article class="card review-question" id="question-${n}">
      <div class="row"><span class="badge">${n+1}. ${t.parent ? '추가 질문' : '원질문'} · ${itemLabel(f)}</span>
        <strong>${esc(f.score)}<small> / 100</small></strong></div>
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
