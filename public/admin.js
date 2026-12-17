import { $, esc, btn, roleName, shell, sourceLabel, toast, dataId, airline } from './ui.js';

let approved = null;

const questionFields = ['#question-text','#question-category','#question-source','#question-example'];
function questionState() {
  return questionFields.map(selector => {
    const input = $(selector);
    return input.type === 'checkbox' ? input.checked : input.value;
  });
}
function questionDirty() {
  return Boolean($('#question-id')) && JSON.stringify(questionState()) !== $('#question-id').dataset.saved;
}
export function hasAdminEdits() {
  return questionDirty() || Boolean($('#csv-text')?.value.trim());
}

// Load independently so a slow documentation host never blocks account tools.
async function modelStatus(panel,api) {
  try {
    const info = await api('/api/admin/evaluation');
    if (!panel.isConnected) return;
    if (info.state === 'unconfigured' || info.state === 'offline') {
      panel.textContent = info.state === 'offline' ? '모의 환경에서는 외부 종료 일정을 조회하지 않습니다.' :
        '실제 평가 모델이 연결되지 않았습니다.';
      return;
    }
    const today = new Date().toISOString().slice(0,10);
    const items = info.models.map(({name,shutdown}) => {
      const state = info.unavailable.includes(name) ? '사용 불가' : info.current === name ? '사용 설정' : '예비';
      const date = shutdown ? ' · ' + esc(shutdown) + (shutdown <= today ? ' 종료일 도래' : ' 종료 예정') :
        info.state === 'checked' ? ' · 종료 공지 없음' : '';
      return `<li><strong>${esc(name)}</strong> · ${state}${date}</li>`;
    }).join('');
    const warning = !info.current ? '채점과 꼬리질문이 중지되었습니다. 기존 답변은 보존됩니다.' :
      info.unavailable.length ? '모델 사용 불가 응답을 받아 예비 모델로 전환했습니다.' :
      info.models.some(m => m.shutdown) ? '종료 공지가 있습니다. 대체 모델을 미리 검증해 주세요.' : '';
    panel.innerHTML = `${warning ? '<p class="notice">'+warning+'</p>' : ''}
      <ul>${items}</ul>
      <p class="small">${info.state === 'checked' ? '공식 종료 공지 확인 · '+esc(new Date(info.at).toLocaleString('ko-KR')) :
        '종료 일정을 조회하지 못했습니다. 아래 공식 공지를 확인해 주세요.'} · 실제 호출 여부와 별개입니다.</p>
      <details><summary>모델 종료에 대비하려면</summary>
        <p>${info.models.length === 1 ? '현재 등록한 예비 모델이 없습니다. ' : ''}
        운영 담당자가 비용과 답변 처리 조건을 확인한 뒤 합성 답변으로 채점 근거·점수 차이와 꼬리질문을 확인합니다.
        승인한 모델만 MyInterview의 AI_FALLBACK_MODELS에 순서대로 설정합니다.</p>
        <p>사용 불가가 확인된 모델은 재시작 전까지 건너뜁니다. 모든 모델을 사용할 수 없으면 운영 담당자가 설정과 권한을 확인한 뒤 MyInterview를 다시 시작해 주세요. 학생은 연습 기록에서 재시도할 수 있습니다.</p>
      </details>`;
  } catch {
    if (panel.isConnected) panel.textContent = '평가 모델 상태를 확인하지 못했습니다. 잠시 후 다시 확인하세요.';
  }
}

export async function showAdmin(me, api, status) {
  const [users,questions] = await Promise.all([api('/api/admin/users'), api('/api/questions')]);
  const questionTitle = q => q.metadata?.kind === 'application'
    ? [airline(status,q.metadata.airline),q.metadata.sourceYear,q.metadata.sourceKind,q.text].join(' · ') : q.text;
  approved = null;
  const byId = new Map(users.map(u => [u.id, u.name]));
  shell(`<div class="eyebrow">관리자 도구</div><h1>질문과 참여자 관리</h1><p>역할·배정 변경은 서버에서 검사하며 주요 변경 이력을 기록합니다.</p>
  <section class="card"><h2>채점과 꼬리질문 모델</h2>
    <div id="model-status" role="status">모델 상태를 확인하고 있습니다.</div>
    <a href="https://developers.openai.com/api/docs/deprecations" target="_blank" rel="noopener noreferrer">OpenAI 종료 공지 확인 ↗</a>
  </section>
  <section class="card"><h2>계정과 역할</h2>
    <label for="user-search">이름·이메일로 계정 찾기</label>
    <input id="user-search" type="search">
    <p class="small" id="user-count" role="status"></p>
    <div class="table-wrap"><table class="accounts">
      <thead><tr><th>이름</th><th>역할</th><th>역할 변경</th><th>담당 교수자·동의</th></tr></thead>
      <tbody>${users.map(u => `<tr>
        <td><strong>${esc(u.name)}</strong><br><small>${esc(u.email)}</small></td>
        <td>${roleName[u.role]}</td>
        <td><div class="actions"><select aria-label="${esc(u.name)} 역할" id="role-${esc(u.id)}" data-role="${u.role}"
          ${u.id === me.user.id ? 'disabled' : ''}>${Object.entries(roleName).map(([k,v]) =>
            `<option value="${k}" ${k === u.role ? 'selected' : ''}>${v}</option>`).join('')}</select>
          ${btn('적용','role','',dataId(u.id) + ' disabled')}</div></td>
        <td>${u.role === 'student' ? esc(byId.get(u.link?.professor) || '미지정') +
          (u.link?.professor ? u.link.consent ? ' · 동의' : ' · 미동의' : '') : '해당 없음'}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    <h3 class="space">담당 교수자 지정</h3><p class="small">배정을 변경하면 기존 동의가 해제되고 학생이 새로 동의해야 합니다.</p>
    <div class="grid"><div><label for="assign-student">학생</label>
    <select id="assign-student">${users.filter(u=>u.role==='student').map(u=>`<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select></div><div><label for="assign-professor">교수자</label>
    <select id="assign-professor">${users.filter(u=>u.role==='professor').map(u=>`<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select></div></div>
    <div class="space">${btn('교수자 지정','assign','primary')}</div>
  </section>
  <section class="card"><h2>질문 등록 · 편집</h2>
    <label for="question-id">편집할 질문</label>
    <select id="question-id"><option value="">새 질문 등록</option>${questions.map(q=>`<option value="${esc(q.id)}">${esc(questionTitle(q))}</option>`).join('')}</select><label for="question-text">질문</label>
    <textarea id="question-text"></textarea>
    <div class="grid"><div><label for="question-category">분류</label>
    <input id="question-category" value="공통"></div><div><label for="question-source">출처</label>
    <input id="question-source" value="예시"></div></div><label class="choice"><input type="checkbox" id="question-example" checked>예시 질문</label>
    ${btn('질문 저장','question-save','primary')}</section>
  <section class="card"><h2>CSV 대량 가져오기</h2>
    <p class="small">첫 줄에 text,category,source,example 을 입력하세요.<br>따옴표 안의 쉼표·줄바꿈을 지원합니다. 같은 질문·출처의 재가져오기는 중복 등록하지 않습니다.</p><label for="csv-file">CSV 파일</label>
    <input id="csv-file" type="file" accept=".csv,text/csv"><label for="csv-text">CSV 내용</label>
    <textarea id="csv-text" placeholder="text,category,source,example"></textarea><div class="actions space">${btn('오류 미리보기','csv-preview')}${btn('검증 후 가져오기','csv-import','primary','disabled')}</div><div id="csv-preview" class="space"></div>
  </section>`, me.user, 'admin');
  const rows = [...document.querySelectorAll('.accounts tbody tr')];
  void modelStatus($('#model-status'),api);
  $('#user-search').oninput = () => {
    const query = $('#user-search').value.trim().toLowerCase();
    let matched = 0;
    for (const row of rows) {
      row.hidden = !row.cells[0].textContent.toLowerCase().includes(query);
      if (!row.hidden) matched++;
    }
    $('#user-count').textContent = matched + '명';
  };
  $('#user-search').oninput();
  for (const select of document.querySelectorAll('.accounts select')) {
    select.onchange = () => { select.nextElementSibling.disabled = select.value === select.dataset.role; };
  }
  let selection = '';
  $('#question-id').dataset.saved = JSON.stringify(questionState());
  $('#question-id').onchange = e => {
    if (questionDirty() && !confirm('작성 중인 질문을 버리고 다른 질문으로 이동할까요?')) {
      e.target.value = selection;
      return;
    }
    selection = e.target.value;
    const q = questions.find(q => q.id === e.target.value);
    $('#question-text').value = q?.text || '';
    $('#question-category').value = q?.category || '공통';
    $('#question-source').value = sourceLabel(q?.source) || '예시';
    $('#question-example').checked = q ? Boolean(q.example) : true;
    for (const selector of ['#question-text','#question-category','#question-source','#question-example','[data-action="question-save"]']) {
      $(selector).disabled = Boolean(q?.metadata);
    }
    e.target.dataset.saved = JSON.stringify(questionState());
    if (q?.metadata) toast('질문은행 원본은 출처 보존을 위해 읽기 전용입니다. 새 질문으로 등록할 수 있습니다.');
  };
  $('#question-id').reload = async id => {
    const latest = await api('/api/questions');
    const picker = $('#question-id');
    if (!picker) return;
    const options = new Map(Array.from(picker.options,o => [o.value,o]));
    questions.splice(0,questions.length,...latest);
    for (const q of latest) {
      const option = options.get(q.id);
      if (option) option.textContent = questionTitle(q);
      else picker.add(new Option(questionTitle(q),q.id));
    }
    if (id) {
      selection = picker.value = id;
      picker.dataset.saved = JSON.stringify(questionState());
    }
  };
  $('#csv-text').oninput = () => {
    approved = null;
    $('[data-action="csv-import"]').disabled = true;
    $('#csv-preview').textContent = '내용이 변경되었습니다. 다시 미리보기를 실행하세요.';
  };
  $('#csv-file').onchange = async e => {
    const field = $('#csv-text'), file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (!field.isConnected || file !== e.target.files[0]) return;
      field.value = text;
      field.oninput();
    } catch { toast('파일을 읽을 수 없습니다.'); }
  };
}

export async function adminAction(me, api, name, el, status) {
  if (name === 'assign') {
    const student = $('#assign-student');
    const professor = $('#assign-professor');
    if (!student.value || !professor.value) throw Error('학생과 교수자를 선택하세요.');
    if (!confirm('담당 교수를 지정하면 기존 동의가 해제됩니다. 계속할까요?')) return;
    await api('/api/admin/assign',{ student:student.value, professor:professor.value });
    toast('배정했습니다. 학생의 새 동의가 필요합니다.');
  } else if (name === 'role') {
    const role = document.getElementById('role-' + el.dataset.id).value;
    if (!confirm('역할을 변경하면 이 계정은 로그아웃되며 관련 담당 교수자 동의가 해제됩니다. 계속할까요?')) return;
    await api('/api/admin/role', { id:el.dataset.id, role });
  } else if (name === 'question-save') {
    const picker = $('#question-id');
    const fields = [picker,...questionFields.map(selector => $(selector))];
    for (const field of fields) field.disabled = true;
    try {
      const saved = await api('/api/admin/questions',{ id:picker.value, text:$('#question-text').value,
        category:$('#question-category').value, source:$('#question-source').value, example:$('#question-example').checked });
      await picker.reload(saved.id);
      toast('질문을 저장했습니다.');
    } finally { for (const field of fields) field.disabled = false; }
    return;
  } else if (name === 'csv-preview') {
    const csv = $('#csv-text').value;
    const submit = $('[data-action="csv-import"]');
    submit.disabled = true;
    approved = null;
    const rows = await api('/api/admin/csv-preview',{ csv });
    if (csv !== $('#csv-text').value) return;
    $('#csv-preview').innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>행</th><th>질문</th><th>검사</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${r.row}</td><td>${esc(r.text)}</td>
      <td class="${r.errors.length ? 'error' : ''}">${esc(r.errors.join(' / ') || '정상')}</td></tr>`).join('')}</tbody>
      </table></div>`;
    if (rows.length && rows.every(r => !r.errors.length)) {
      approved = csv;
      submit.disabled = false;
    }
    return;
  } else if (name === 'csv-import') {
    if (approved !== $('#csv-text').value) throw Error('변경된 내용을 먼저 검사해 주세요.');
    const csv = approved;
    const result = await api('/api/admin/csv-import', { csv });
    if (!$('#csv-text')) return;
    if ($('#csv-text').value === csv) {
      $('#csv-text').value = '';
      $('#csv-file').value = '';
      $('#csv-text').oninput();
      $('#csv-preview').textContent = result.added + '개 질문을 등록했습니다.';
    }
    await $('#question-id').reload();
    toast(result.added + '개 질문을 등록했습니다.');
    return;
  } else return;
  return showAdmin(me, api, status);
}
