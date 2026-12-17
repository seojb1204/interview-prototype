import { $, esc, btn, practiceName, shell, sourceLabel, providerNotice } from './ui.js';

const styles = {
  mixed:'섞어서 · 기출 3개와 변형 2개', past:'기출 중심', variant:'변형 중심', application:'서류 기출 기반'
};
function updateStyles(airline, options) {
  const select = $('#question-style');
  if (select.dataset.airline !== airline) {
    const previous = select.value;
    select.replaceChildren(...Object.entries(options).map(([style,count]) =>
      new Option(styles[style] + (style === 'application' ? ' · ' + count + '문항' : ''),style)));
    if (Object.hasOwn(options,previous)) select.value = previous;
    select.dataset.airline = airline;
  }
  const hint = $('#style-hint');
  hint.textContent = select.value === 'application' ? '자기소개서 문항을 면접 질문으로 바꿨어요.' :
    ['EK','QR'].includes(airline) ? '외항사도 한국어로 연습합니다.' : '';
  hint.hidden = !hint.textContent;
  return options[select.value];
}

function questionSettings(status, questions, repeat) {
  if (repeat) return `<div class="repeat-preview">
    <strong>${esc(practiceName(status, repeat))} · 같은 원질문 ${repeat.count}개</strong>
    <p>첫 질문</p><blockquote>${esc(repeat.first)}</blockquote>
    <p class="small">선택한 질문을 먼저 연습합니다. 이전 답변은 그대로 남고, 추가 질문은 새 답변에 따라 달라질 수 있어요.</p>
    ${btn('새 질문으로 변경', 'setup','quiet')}</div>`;
  return `<label for="airline">연습할 항공사</label>
    <select id="airline" name="airline">${Object.entries(status.airlines).map(([id,name]) =>
      `<option value="${esc(id)}">${esc(name)}</option>`).join('')}
      <option value="legacy">기존 질문 직접 선택</option></select>
    <div id="bank-options">
      <label for="question-style">출제 방식</label>
      <select id="question-style" name="questionStyle" aria-describedby="style-hint"></select>
      <small id="style-hint" hidden></small>
    </div>
    <div id="legacy-options" hidden>
      <label for="selection">질문 선택</label>
      <select id="selection"><option value="system">시스템이 선택</option><option value="manual">직접 선택</option></select>
      <div id="question-choices" hidden>${questions.map(q =>
        `<label class="choice"><input type="checkbox" name="question" value="${esc(q.id)}">
          <span>${esc(q.text)}<small>${esc(q.category)}${sourceLabel(q.source) ? ' · ' + esc(sourceLabel(q.source)) : ''}</small></span>
        </label>`).join('')}</div>
    </div>`;
}

export function repeatSettings(interview, firstTurnId) {
  const roots = interview.turns.filter(t => !t.parent);
  const first = roots.find(t => t.id === firstTurnId);
  if (!first) throw Error('다시 연습할 질문을 선택해 주세요.');
  const { airline, questionStyle, practice } = interview.settings;
  return { airline, questionStyle, first:first.question, count:roots.length, mode:interview.mode,
    prepareSeconds:practice?.prepareSeconds, answerSeconds:practice?.answerSeconds,
    source:{ interviewId:interview.id, firstTurnId } };
}

export function showSetup(status, me, questions, repeat, stopCheck) {
  const followup = repeat?.mode === 'followup';
  shell(`<div class="eyebrow">${repeat ? '다시 연습하기' : '면접 준비'}</div>
    <h1>오늘은 어떻게 연습할까요?</h1>
    ${providerNotice(status)}
    <form id="setup-form">
      <div class="grid setup-grid">
        <section class="card">
          <h2>질문 구성</h2>
          ${questionSettings(status, questions, repeat)}
          <fieldset><legend>면접 방식</legend>
            <label class="choice"><input type="radio" name="mode" value="basic" ${followup ? '' : 'checked'}>
              <span><strong>기본 면접</strong><small>원질문에 차례로 답해요.</small></span></label>
            <label class="choice"><input type="radio" name="mode" value="followup" ${followup ? 'checked' : ''}>
              <span><strong>추가 질문형 면접</strong><small id="followup-help"></small></span></label>
          </fieldset>
        </section>
        <section class="card">
          <h2>문항별 시간</h2>
          <div class="grid time-fields">
            <div><label for="prepare-seconds">준비 시간(초)</label>
              <input required id="prepare-seconds" name="prepareSeconds" type="number" inputmode="numeric" min="0" max="120" value="${repeat?.prepareSeconds ?? 20}">
              <small>0~120초</small></div>
            <div><label for="answer-seconds">답변 시간(초)</label>
              <input required id="answer-seconds" name="answerSeconds" type="number" inputmode="numeric" min="10" max="600" value="${repeat?.answerSeconds ?? 90}">
              <small>10~600초</small></div>
          </div>
          <p class="time-total" id="time-total" role="status"></p>
          <h2>답변 제출</h2>
          <p class="small">녹음을 끝내면 인식문을 자동 제출해요. 글로도 답할 수 있어요.</p>
          <label class="choice"><input type="checkbox" name="reviewTranscript">
            <span>인식문 확인 후 직접 제출<small>답변 시간이 남아 있을 때 수정할 수 있어요.</small></span></label>
          <p class="small">시간이 끝나면 녹음을 멈추고, 글은 마감 전에 서버에 저장된 내용만 제출해요. 빈 답변은 0점입니다.</p>
        </section>
      </div>
      <section class="card">
        <h2>보관과 열람 범위</h2>
        <div class="grid recording-options">
          <label class="choice"><input type="checkbox" name="saveAudio">
            <span>음성 파일 별도 보관<small>선택하지 않아도 음성 답변은 인식 후 글로 저장해요.</small></span></label>
          ${status.mediaEnabled ? `<label class="choice"><input type="checkbox" name="recordVideo">
            <span>카메라 영상 녹화·보관<small>영상에 음성도 포함됩니다. 저장한 영상은 직접 재생·삭제할 수 있어요.</small></span></label>` : ''}
        </div>
        ${status.professorScope === 'all-new' ? `<label class="choice sharing"><input type="checkbox" name="sharingNotice" required>
          <span><strong>새 면접의 답변·평가·보관 음성·영상이 모든 교수자와 관리자에게 공개됨을 확인했습니다.</strong>
          <small>과거 기록은 기존 공개 범위를 유지합니다. 학생끼리는 공개되지 않습니다.</small></span></label>` :
          `<p class="small">${me.link?.consent ? '현재 담당 교수자에게 공유됩니다.' : '현재 담당 교수자에게 공유되지 않습니다.'}
            관리자는 전체 기록을 열람할 수 있습니다.</p>`}
        ${status.ai.voice === 'disconnected' ? '<p class="notice">음성 인식이 연결되지 않았습니다. 지금은 글로 답변할 수 있어요.</p>' : ''}
        <div class="row device">
          <div>${btn('시작 전 마이크 점검','test-device','soft')}
            ${btn('점검 종료','test-stop','','hidden')}</div>
          <small>점검 중에는 녹음·저장·전송하지 않습니다.</small>
        </div>
        <div class="device-check" hidden>
          <video id="test-preview" playsinline muted hidden></video>
          <div><label for="test-level">마이크 입력</label><meter id="test-level" min="0" max="1" value="0"></meter></div>
        </div>
        <div id="test-message" role="status"></div>
      </section>
      <div class="row start-bar"><span id="start-help"></span>${btn('면접 시작하기 →','start','primary')}</div>
    </form>`, me.user, 'setup');
  const form = $('#setup-form');
  const video = form.elements.recordVideo;
  const update = () => {
    const legacy = repeat ? !repeat.airline : $('#airline').value === 'legacy';
    const manual = legacy && !repeat && $('#selection').value === 'manual';
    if (!repeat) {
      $('#question-choices').hidden = !manual;
      $('#bank-options').hidden = legacy;
      $('#legacy-options').hidden = !legacy;
    }
    $('#followup-help').textContent = legacy ? '원질문마다 추가 질문 1개가 이어져요.' :
      '원질문마다 최대 3개까지 이어져요. 답변이 충분하거나 건너뛰면 멈춰요.';
    const airline = !repeat && $('#airline').value;
    const bankCount = !repeat && !legacy && updateStyles(airline,status.bankOptions[airline]);
    const data = new FormData(form);
    const count = repeat?.count ?? (manual ? data.getAll('question').length :
      legacy ? Math.min(questions.length,status.policy.questionCount) : bankCount);
    const seconds = (Number(data.get('prepareSeconds')) + Number(data.get('answerSeconds'))) * count;
    const duration = [Math.floor(seconds / 60) ? Math.floor(seconds / 60) + '분' : '',
      seconds % 60 ? (seconds % 60) + '초' : ''].filter(Boolean).join(' ');
    $('#time-total').textContent = !count ? '질문을 하나 이상 선택하세요.' :
      $('#prepare-seconds').validity.valid && $('#answer-seconds').validity.valid
        ? '원질문 ' + count + '개 · 최대 ' + duration + (data.get('mode') === 'followup' ? ' (추가 질문 제외)' : '')
        : '시간 범위를 확인하세요.';
    $('#start-help').textContent = Number(data.get('prepareSeconds')) ? '첫 질문이 뜨면 준비 시간이 시작됩니다.' :
      '첫 질문이 뜨면 바로 답변 시간이 시작됩니다.';
    $('[data-action="test-device"]').textContent = video?.checked ? '시작 전 카메라·마이크 점검' : '시작 전 마이크 점검';
  };
  form.oninput = update;
  form.onchange = event => {
    if (event.target === video) stopCheck();
    update();
  };
  form.onsubmit = e => { e.preventDefault(); $('[data-action="start"]').click(); };
  update();
}

export function startOptions(repeat) {
  const form = $('#setup-form');
  if (!form.reportValidity()) return;
  const f = new FormData(form);
  let selection;
  if (repeat) {
    selection = { repeat:repeat.source, airline:repeat.airline, questionStyle:repeat.questionStyle };
  } else if ($('#airline').value === 'legacy') {
    const manual = $('#selection').value === 'manual';
    if (manual && !f.has('question')) throw Error('질문을 하나 이상 선택하세요.');
    selection = { questionIds:manual ? f.getAll('question') : [] };
  } else {
    selection = { airline:f.get('airline'), questionStyle:f.get('questionStyle') };
  }
  form.dataset.requestId ||= crypto.randomUUID();
  return {
    ...selection, requestId:form.dataset.requestId, mode:f.get('mode'),
    saveAudio:f.has('saveAudio'), sharingNoticeAccepted:f.has('sharingNotice'),
    practice:{ prepareSeconds:Number(f.get('prepareSeconds')), answerSeconds:Number(f.get('answerSeconds')),
      reviewTranscript:f.has('reviewTranscript'), video:f.has('recordVideo') }
  };
}
