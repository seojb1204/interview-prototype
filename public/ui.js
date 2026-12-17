import { returnLabel, hubURL } from './navigation.js';

let useHub = false;
export const setHub = enabled => { useHub = enabled; };
export const $ = selector => document.querySelector(selector);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
export const btn = (text, action, cls = '', attrs = '') =>
  `<button type="button" class="${cls}" data-action="${action}" ${attrs}>${text}</button>`;
export const roleName = { student:'학생', professor:'교수자', admin:'관리자' };
export const stateName = {
  active:'진행 중', following:'추가 질문 생성 중', followup_failed:'추가 질문 대기',
  evaluating:'결과 생성 중', evaluation_failed:'평가 재시도 필요', complete:'완료'
};
const formatter = new Intl.DateTimeFormat('ko-KR', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false
});
export const date = value => formatter.format(new Date(value));
export const modeName = mode => mode === 'basic' ? '기본 면접' : '추가 질문형';
export const sourceLabel = value =>
  ['프로토타입 예시 · 실제 기출 아님','AI 생성 질문 · 실제 기출 아님'].includes(value) ? '' : value;
export const airline = (status, id) => status.airlines[id] || id || '직접 선택·공통';
export const practiceName = (status, item) => airline(status, item.airline) +
  (item.questionStyle === 'application' ? ' · 서류 기출' : '');
export const dataId = id => `data-id="${esc(id)}"`;

export function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(el.timer);
  el.timer = setTimeout(() => { el.hidden = true; }, 6000);
}

export function focusTop(element = $('main h1')) {
  if (element) {
    element.tabIndex = -1;
    element.focus({ preventScroll:true });
  }
  window.scrollTo(0, 0);
}

export function jump(element) {
  if (!element) return;
  if (!element.matches('button,input,select,textarea')) element.tabIndex = -1;
  element.focus({ preventScroll:true });
  element.scrollIntoView({ block:'start' });
}

export function providerNotice(status) {
  if (status.ai.evaluation === 'disconnected') {
    return '<div class="notice">평가 서비스에 연결할 수 없습니다. 답변은 저장되며 평가를 나중에 다시 요청할 수 있습니다.</div>';
  }
  return status.dev && status.ai.evaluation === 'mock'
    ? '<p class="test-label">개발용 모의 평가 · 실제 점수가 아닙니다.</p>' : '';
}

const brand = '<div class="brand"><span aria-hidden="true">↗</span>MyInterview</div>';
export function shell(html, user, page) {
  const student = user.role === 'student';
  const nav = (label, name) => {
    const selected = page === name || (name === 'records' && page === 'interview');
    return btn(label, name, selected ? 'selected' : '', selected ? 'aria-current="page"' : '');
  };
  const screen = page === 'interview' ? 'reviewing' : page;
  $('#app').innerHTML = `<a class="skip-link" href="#main-content">본문으로 건너뛰기</a>
    <div class="shell ${screen}">
    <aside class="sidebar">
      <div class="identity">${brand}<span>항공서비스 모의면접</span></div>
      <nav aria-label="주요 메뉴">
        ${nav(student ? '연습실 홈' : '대시보드', 'home')}
        ${student ? nav('면접 시작하기', 'setup') : ''}
        ${nav(student ? '나의 연습 기록' : '면접 기록', 'records')}
        ${student ? nav('교수자 열람 동의', 'consent') : nav('학생별 활동', 'students')}
        ${user.role === 'admin' ? nav('질문 · 계정 관리', 'admin') : ''}
      </nav>
      <div class="profile">
        <div><strong>${esc(user.name)}</strong><small>${roleName[user.role]}</small></div>
        ${btn('로그아웃', 'logout', 'quiet')}
      </div>
    </aside>
    <main class="main" id="main-content" tabindex="-1"><div class="content">
      <div class="way-back">
        ${btn('← '+returnLabel(),'way-back','quiet',returnLabel() ? '' : 'hidden')}
        ${useHub ? `<a href="${hubURL}" class="ds-link" data-action="hub">동설 홈 ↗</a>` : ''}
      </div>${html}</div></main>
  </div>`;
  document.title = ($('h1')?.textContent || '면접 연습실') + ' · MyInterview';
  focusTop();
}

export function loginView(status, message = '') {
  document.title = '로그인 · MyInterview';
  $('#app').innerHTML = `<main class="login">
    ${useHub ? `<a class="ds-link" href="${hubURL}">← 동설 홈</a>` : ''}
    ${brand}
    <div class="login-grid">
      <div>
        <div class="eyebrow">항공서비스 모의면접</div>
        <h1>나의 경험으로<br>면접을 준비해요.</h1>
        <p>항공사별 질문에 답하고, 피드백을 읽은 뒤<br>아쉬운 질문부터 다시 연습해 보세요.</p>
      </div>
      <section class="card">
        <h2>면접 연습실 로그인</h2>
        ${message ? `<p role="alert">${esc(message)}</p>` : ''}
        ${status.google === 'disconnected'
          ? '<p class="notice">Google 로그인을 현재 사용할 수 없습니다.</p>'
          : `<a class="primary login-button" href="/auth/google">Google로 로그인 →</a>
             ${status.dongseol ? '<p><a class="ds-link" href="/auth/google?remember=1">동설과 세 서비스 30일간 로그인 유지</a></p><p class="small">공용 기기에서는 기본 8시간을 선택하고 사용 후 전체 로그아웃하세요.</p>' : ''}
             <p class="small">처음 로그인하면 학생 계정이 생성됩니다.</p>`}
        ${status.dev ? `<details open><summary>로컬 개발용 계정</summary>
          <p class="small">테스트 계정입니다. 실제 개인정보는 입력하지 마세요.</p>
          <div class="grid">${[['student-a','학생 A'],['student-b','학생 B'],['professor','교수자'],['admin','관리자']]
            .map(([id,name]) => btn(name, 'dev', '', dataId('dev-' + id))).join('')}</div></details>` : ''}
      </section>
    </div></main>`;
  focusTop();
}
