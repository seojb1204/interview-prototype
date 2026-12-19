import { $, esc, btn, date, stateName, modeName, practiceName, dataId, shell, jump, providerNotice } from './ui.js';

const completed = r => r.status === 'complete';
const pending = r => completed(r) && !r.myFeedback;
const withFeedback = r => r.feedbackCount > 0;
const badge = (text, cls = '') => `<span class="badge ${cls}">${text}</span>`;
const filters = {
  all: () => true, completed, ongoing:r => !completed(r), pending, mine:r => r.myFeedback,
  feedback:withFeedback, review:r => r.reviewRequired, video:r => r.videoCount > 0
};
const normalize = value => value.toLocaleLowerCase('ko-KR').normalize('NFC').replace(/[\s·]+/g, '');
const pageSize = 12;

export function filterRecords(records, f, status) {
  const query = normalize(f.query);
  return records.filter(r => (!f.owner || r.owner === f.owner) && filters[f.category](r) &&
    (!query || normalize([r.studentName, practiceName(status, r), modeName(r.mode), date(r.createdAt),
      r.createdAt.slice(0, 10)].join(' ')).includes(query)));
}

export function initialFilter(category = 'all', owner = '') {
  return { category, owner, query:'', page:0 };
}

function list(rows, user, status, filtered = false) {
  const student = user.role === 'student';
  if (!rows.length) return `<div class="empty">
    ${filtered ? `<p>조건에 맞는 기록이 없습니다.</p>${btn('모든 기록 보기','records-clear')}` :
      student ? `<p>첫 면접을 마치면 이곳에서 답변과 피드백을 볼 수 있어요.</p>${btn('첫 면접 시작하기','setup')}`
        : '현재 열람할 수 있는 면접이 없습니다.'}</div>`;
  return rows.map(r => {
    const title = esc(practiceName(status, r));
    const done = completed(r);
    return `<article class="record">
      <div class="record-main">
        <h3>${student ? title : esc(r.studentName) + ' · ' + title} <span>${modeName(r.mode)}</span></h3>
        <div class="record-meta">
          <time datetime="${esc(r.createdAt)}">${date(r.createdAt)}</time>
          <span>원질문 ${r.rootCount}개 중 ${r.answeredCount}개 답변</span>
        </div>
        <div class="badges">
          ${!done ? badge(stateName[r.status], 'live') : ''}
          ${done && !student ? r.myFeedback ? badge('내 피드백 작성함') : badge('내 피드백 미작성','warn') : ''}
          ${r.feedbackCount ? badge('피드백 ' + r.feedbackCount + '개') : ''}
          ${r.videoCount ? badge('영상 ' + r.videoCount + '개','plain') : ''}
          ${r.hidden ? badge('학생 목록 숨김','plain') : ''}
          ${r.reviewRequired ? badge('AI 평가 검토 필요','warn') : ''}
          ${r.mock ? badge('모의 결과','warn') : ''}
        </div>
      </div>
      <div class="record-actions">
        ${Number.isFinite(r.score) ? `<strong class="row-score">${esc(r.score)}<small>점</small></strong>` : ''}
        ${btn(done ? '결과 보기' : student ? '이어하기' : '기록 열기', 'open', done ? '' : 'soft', dataId(r.id))}
        ${student ? btn('숨기기', 'hide', 'quiet', dataId(r.id)) : ''}
      </div></article>`;
  }).join('');
}

export function showHome(records, user, status) {
  const student = user.role === 'student';
  const next = records.find(r => !completed(r));
  const waiting = records.filter(pending);
  const latestFeedback = records.find(withFeedback);
  const block = (text, value, action, category) =>
    btn(`<span>${text}</span><strong>${value}</strong><span aria-hidden="true">↗</span>`, action, 'metric',
      category ? `data-category="${category}"` : '');
  const studentWelcome = next ? `<div><span class="hero-label">${stateName[next.status]} · ${date(next.createdAt)}</span>
      <h2>${esc(practiceName(status, next))} ${modeName(next.mode)}</h2>
      <p>원질문 ${next.rootCount}개 중 ${next.answeredCount}개에 답했어요.</p></div>
      <div class="actions">${btn('이어서 연습하기 →', 'open', 'primary', dataId(next.id))}
      ${btn('새 면접 시작하기', 'setup', 'outline')}</div>` :
    `<div><span class="hero-label">${records.length ? '다음 연습' : '첫 연습'}</span>
      <h2>${records.length ? '한 번 더 답해 볼까요?' : '어느 항공사에 지원하나요?'}</h2>
      <p>${records.length ? '이전 결과에서 질문을 고르면 그 질문부터 다시 연습할 수 있어요.' :
        '시간과 질문을 고르고, 목소리나 글로 답해 보세요.'}</p></div>
      <div class="actions">${btn('새 면접 시작하기 ↗','setup','primary')}
      ${records.length ? btn('이전 결과 보기','open','outline',dataId(records[0].id)) : ''}</div>`;
  const teaching = `<div><span class="hero-label">완료한 면접 기준</span>
    <h2>내 피드백 미작성 ${waiting.length}건</h2>
    <p>${waiting.length ? '학생의 질문과 답변을 확인하고 다음 연습에 도움이 될 조언을 남겨 주세요.' :
      '현재 열람 가능한 기록을 학생별로 살펴보세요.'}</p></div>
    <div class="actions">${waiting.length ? btn('미작성 기록 보기 →','records','primary','data-category="pending"') : ''}
    ${btn('학생별로 보기','students',waiting.length ? 'outline' : 'primary')}</div>`;
  shell(`<div class="eyebrow">${student ? '나의 연습실' : '면접 기록 관리'}</div>
    <h1>${student ? esc(user.name) + '님, 반가워요.' : '학생 면접 현황'}</h1>
    ${student ? providerNotice(status) : ''}
    <section class="hero">${student ? studentWelcome : teaching}</section>
    <div class="metrics">
      ${student ? block('연습 기록', records.length, 'records','all') :
        block('열람 가능한 학생', new Set(records.map(r => r.owner)).size, 'students')}
      ${block('완료한 면접', records.filter(completed).length, 'records', 'completed')}
      ${student ? block('피드백 받은 면접', records.filter(withFeedback).length, 'records', 'feedback') :
        block('내 피드백 작성함', records.filter(r => r.myFeedback).length, 'records', 'mine')}
    </div>
    ${student && latestFeedback ? `<div class="row attention">
      <span>${esc(practiceName(status, latestFeedback))} 연습에 교수자 피드백이 있어요.</span>
      ${btn('피드백 읽기 →','open','quiet',dataId(latestFeedback.id) + ' data-section="comments"')}</div>` : ''}
    <section class="card record-card"><div class="row section-header"><h2>최근 연습 기록</h2>
      ${btn('전체 보기 →','records','quiet','data-category="all"')}</div>
      ${student && !records.length ? '<p class="empty">첫 연습을 시작하면 이곳에서 답변과 피드백을 다시 볼 수 있어요.</p>' :
        list(records.slice(0,4), user, status)}
    </section>`, user, 'home');
}

function pagination(f, count) {
  const pages = Math.ceil(count / pageSize);
  return pages <= 1 ? '' : `<div class="pagination">
    ${btn('이전', 'page', '', 'data-step="-1"' + (!f.page ? ' disabled' : ''))}
    <span>${f.page + 1} / ${pages}</span>
    ${btn('다음', 'page', '', 'data-step="1"' + (f.page + 1 >= pages ? ' disabled' : ''))}
  </div>`;
}

export function showRecords(records, user, status, f) {
  const student = user.role === 'student';
  const categories = [
    ['all','전체'], ['completed','완료'], ['ongoing','진행·대기 중'],
    ...(student ? [['feedback','피드백 받음']] : [['pending','내 피드백 미작성'],['mine','내 피드백 작성함']]),
    ['review','AI 평가 검토 필요'], ['video','영상 있음']
  ];
  if (!categories.some(([key]) => key === f.category)) f.category = 'all';
  const name = records.find(r => r.owner === f.owner)?.studentName;
  shell(`<div class="eyebrow">${student ? '답변과 피드백' : '학생 답변 검토'}</div>
    <h1>${student ? '나의 연습 기록' : '열람 가능한 면접 기록'}</h1>
    ${f.owner ? `<p>${esc(name || '선택한 학생')}의 기록만 표시합니다. ${btn('학생 선택 해제','records-clear','quiet')}</p>` : ''}
    <div class="filters" role="search">
      <div><label for="record-query">${student ? '항공사·날짜 검색' : '학생 이름·항공사·날짜 검색'}</label>
        <input type="search" id="record-query" placeholder="${student ? '예시  진에어' : '예시  김하늘'}" value="${esc(f.query)}"></div>
      <div><label for="record-category">기록 구분</label>
        <select id="record-category">${categories.map(([key,label]) =>
          `<option value="${key}" ${key === f.category ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    </div>
    <section class="card record-card">
      <div class="row section-header"><h2 id="record-count" aria-live="polite"></h2>${btn('필터 초기화','records-clear','quiet')}</div>
      <div id="record-list"></div>
    </section>`, user, 'records');
  function draw() {
    const filtered = filterRecords(records, f, status);
    f.page = Math.max(0, Math.min(f.page, Math.ceil(filtered.length / pageSize) - 1));
    const start = f.page * pageSize;
    $('#record-count').textContent = filtered.length + '건 · 최신순';
    $('#record-list').innerHTML = list(filtered.slice(start, start + pageSize), user, status,
      Boolean(f.query || f.owner || f.category !== 'all')) + pagination(f, filtered.length);
  }
  $('#record-query').oninput = e => { f.query = e.target.value; f.page = 0; draw(); };
  $('#record-category').onchange = e => { f.category = e.target.value; f.page = 0; draw(); };
  bindPagination($('#record-list'), f, draw);
  draw();
}

function bindPagination(container, f, draw) {
  container.onclick = event => {
    const button = event.target.closest('[data-step]');
    if (!button) return;
    event.stopPropagation();
    f.page += Number(button.dataset.step);
    draw();
    jump($('#record-count'));
  };
}

export function showStudents(students, records, user, f) {
  const totals = new Map();
  for (const record of records) {
    const row = totals.get(record.owner) || { completed:0, pending:0 };
    if (completed(record)) row.completed++;
    if (pending(record)) row.pending++;
    totals.set(record.owner, row);
  }
  students.sort((a,b) => b.last.localeCompare(a.last));
  shell(`<div class="eyebrow">면접 기록 관리</div><h1>학생별 활동</h1>
    <p>현재 열람 가능한 면접만 집계합니다. 학생이 목록에서 숨긴 기록도 포함합니다.</p>
    <div class="filters" role="search">
      <div><label for="student-query">학생 이름 검색</label><input type="search" id="student-query" value="${esc(f.query)}"></div>
      <label class="check"><input id="needs-feedback" type="checkbox" ${f.category === 'pending' ? 'checked' : ''}>내 피드백 미작성 건 있음</label>
    </div>
    <section class="card record-card">
      <h2 class="section-header" id="record-count" aria-live="polite"></h2>
      <div id="student-list"></div>
    </section>`, user, 'students');
  function draw() {
    const filtered = students.filter(s => normalize(s.name || '').includes(normalize(f.query)) &&
      (f.category !== 'pending' || totals.get(s.id)?.pending));
    f.page = Math.max(0, Math.min(f.page, Math.ceil(filtered.length / pageSize) - 1));
    $('#record-count').textContent = filtered.length + '명 · 최근 연습순';
    $('#student-list').innerHTML = (filtered.slice(f.page * pageSize, (f.page + 1) * pageSize).map(s => {
      const row = totals.get(s.id);
      return `<article class="record"><div class="record-main">
        <h3>${esc(s.name)}</h3><div class="record-meta">
          <span>연습 ${s.count}회 · 완료 ${row?.completed || 0}회</span>
          <time datetime="${esc(s.last)}">최근 ${date(s.last)}</time>
        </div></div>
        <div class="record-actions">
          ${row?.pending ? btn('미작성 ' + row.pending + '건', 'records','soft',dataId(s.id) + ' data-category="pending"') : ''}
          ${btn('기록 보기','records','',dataId(s.id) + ' data-category="all"')}
        </div></article>`;
    }).join('') || '<div class="empty">표시할 학생이 없습니다.</div>') + pagination(f, filtered.length);
  }
  $('#student-query').oninput = e => { f.query = e.target.value; f.page = 0; draw(); };
  $('#needs-feedback').onchange = e => { f.category = e.target.checked ? 'pending' : 'all'; f.page = 0; draw(); };
  bindPagination($('#student-list'), f, draw);
  draw();
}
