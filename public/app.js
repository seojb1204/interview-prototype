import { cameraOverview, watchCamera } from './camera-review.js';
import { PracticeUI } from './practice-ui.js';
import { $, esc, btn, stateName, modeName, shell, loginView, toast, providerNotice, sourceLabel, practiceName } from './ui.js';
import { initialFilter, showHome, showRecords, showStudents } from './records.js';
import { mediaDetails, bindMedia, showReview, jumpReview } from './review.js';
import { repeatSettings, showSetup, startOptions } from './setup.js';
import { DeviceCheck, stopTracks, deviceError, requestDevice } from './input-meter.js';
import { showAdmin, adminAction, hasAdminEdits } from './admin.js';
import { setHub } from './ui.js';
import { observeHistory, remember, forgetHistory, goBack, hubURL } from './navigation.js';

let status, me, records = [], current = null, repeat = null;
let recordFilter = initialFilter(), studentFilter = initialFilter();
let busy = false, draftTimer, saveQueue = Promise.resolve(), navigating = false;
let recorder, stream, recordBlob, recordingTurn;
const device = new DeviceCheck();
const sessions = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('myinterview-session') : null;
const nextTurn = () => current?.turns.find(t => !t.answer);
const owns = () => Boolean(me && current?.owner === me.user.id);
const path = (action = '') => '/api/interviews/' + encodeURIComponent(current.id) + action;

async function api(url, data, mime) {
  const csrf = me?.csrf;
  if (/\/(voice|video)-finish$/.test(url) && data) data={...data,waitForMedia:true};
  let response;
  try {
    response = await fetch(url, {
      method:data === undefined ? 'GET' : 'POST',
      signal:AbortSignal.timeout(mime ? 30000 : 90000),
      headers:data === undefined ? {} : {
        'Content-Type':mime || 'application/json', 'X-CSRF-Token':me?.csrf || ''
      },
      body:data === undefined ? undefined : mime ? data : JSON.stringify(data)
    });
  } catch (error) {
    throw Error(error.name === 'TimeoutError' ? '요청 시간이 초과되었습니다. 다시 시도하세요.' :
      '서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요.');
  }
  const value = await response.json().catch(() => null);
  if (csrf && me?.csrf !== csrf) throw Error('로그인 정보가 변경되었습니다. 화면을 다시 확인하세요.');
  if (response.status === 401 && me && url !== '/api/logout') endExpiredSession();
  if (!response.ok || value === null) {
    const message = response.status === 401 ? '로그인 시간이 만료되었습니다. 다시 로그인하세요.' :
      value?.error || (response.status === 413 ? '파일이 너무 큽니다.' : '요청을 완료하지 못했습니다. 잠시 후 다시 시도하세요.');
    throw Object.assign(Error(message), { status:response.status });
  }
  if (response.status===202 && value.mediaTicket) {
    // Poll only the ticket. Never resend the recording for recognition.
    return api(url, {mediaTicket:value.mediaTicket});
  }
  return value;
}

const practice = new PracticeUI({
  get:() => current, set:i => { current = i; }, render:() => interviewView(),
  api, upload:api, retain:retainText, save:() => saveDraft(), advance:() => advance(), toast,
  voiceAvailable:() => status.ai.voice !== 'disconnected',
  canAct:() => owns() && !navigating && !submitting, waitForSaves:() => saveQueue.catch(() => {})
});

async function loadData() {
  const next = await api('/api/me');
  const items = await api('/api/interviews');
  if (me && (me.csrf !== next.csrf || me.user.id !== next.user.id || me.user.role !== next.user.role)) {
    endExpiredSession();
    throw Error('다른 창에서 계정이 변경되었습니다. 다시 로그인하세요.');
  }
  me = next;
  records = items.sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

function clearSession() {
  recordFilter = initialFilter();
  studentFilter = initialFilter();
  records = [];
  me = current = repeat = null;
  clearTimeout(draftTimer);
  device.stop();
  practice.reset();
  globalThis.speechSynthesis?.cancel();
  if (recorder) {
    recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
    if (recorder.state === 'recording') recorder.stop();
  }
  stopTracks(stream);
  recordBlob = recordingTurn = recorder = stream = null;
  sessionStorage.removeItem('recording');
  retained.clear();
  forgetHistory();
  if (status?.dongseol) history.replaceState(null,'','/?ds=expired');
}

function endExpiredSession() {
  clearSession();
  loginView(status,'로그인이 만료되었거나 다른 창에서 계정이 변경되었습니다. 다시 로그인하세요.');
}

let checking = false;
async function verifySession() {
  if (!me || checking || navigating || document.hidden) return;
  checking = true;
  const active = me, started = performance.now();
  try {
    const latest = await api('/api/me');
    if (me !== active) return;
    if (latest.csrf !== active.csrf || latest.user.id !== active.user.id || latest.user.role !== active.user.role) endExpiredSession();
    else {
      me = latest;
      practice.correctClock(latest.serverNow,started);
    }
  } catch {
    // The API closes an expired session. A transient network failure must
    // leave unsent recordings and drafts in this tab.
  } finally { checking = false; }
}
window.addEventListener('focus',verifySession);
setInterval(verifySession,15000);
if (sessions) sessions.onmessage = verifySession;

function consentView() {
  const granted = Boolean(me.link?.consent);
  const allNew = status.professorScope === 'all-new';
  shell(`<div class="eyebrow">나의 기록</div>
    <h1>교수자 열람 ${allNew ? '범위' : '동의'}</h1>
    ${allNew ? `<section class="card"><h2>새로 시작하는 면접</h2>
      <p>모든 교수자와 관리자가 답변과 평가, 보관한 음성·영상을 열람할 수 있어요. 다른 학생에게는 공개되지 않습니다.</p>
      <p>과거 기록에는 기존 담당 교수자 배정과 동의 범위가 유지됩니다.</p></section>` : ''}
    <section class="card">
      <h2>${allNew ? '기존 ' : ''}담당 교수자 동의</h2>
      <p>담당 교수자 · <strong>${esc(me.professor || '아직 지정되지 않음')}</strong></p>
      ${allNew ? `<div class="notice">아래 변경은 기존 공개 범위에만 적용됩니다. 새 면접의 전체 교수자 열람 범위에는 영향을 주지 않습니다.</div>` :
        `<div class="notice neutral">동의하지 않아도 불이익 없이 개인 연습이 가능합니다.</div>
        <p>동의 후 시작한 면접의 질문·답변·보관 음성 및 영상·평가·피드백과 같은 범위의 연습 횟수·마지막 연습일을 공유합니다. 과거 기록은 자동 공개하지 않습니다.</p>`}
      <p>철회하면 서버가 해당 범위의 이후 조회를 즉시 거부합니다. 이미 본 내용이나 내려받은 자료까지 회수할 수는 없습니다. 재동의해도 이전 기록은 다시 공개되지 않습니다.</p>
      <div class="actions"><span class="badge">현재 ${granted ? '동의함' : '동의하지 않음'}</span>
        ${me.link ? btn(granted ? '동의 철회' : allNew ? '기존 담당 교수자 동의' : '새 면접 공개에 동의','toggle-consent','primary') : ''}
      </div>
    </section>`, me.user, 'consent');
}

function feedbackDirty() {
  const field = $('#feedback');
  return field && field.value !== field.defaultValue;
}

function unsaved() {
  const field = $('#answer-text');
  return feedbackDirty() || (field && field.value.trim() !== nextTurn()?.draft);
}

const recordingWarning = '녹음을 제출하거나 버린 뒤 이동하세요.';
function allowLeave() {
  if (practice.locked || recorder?.state === 'recording' || recordBlob) {
    throw Error(recordingWarning);
  }
  if (hasAdminEdits() && !confirm('저장하지 않은 질문이나 CSV 입력을 버리고 이동할까요?')) return false;
  return !feedbackDirty() || confirm('저장하지 않은 피드백이 있습니다. 작성을 중단하고 이동할까요?');
}

async function leave() {
  await saveDraft();
  clearTimeout(draftTimer);
  device.stop();
  globalThis.speechSynthesis?.cancel();
  practice.unmount();
}

async function navigate(name, el = null, again = null) {
  if (!allowLeave()) return;
  navigating = true;
  const editors = [...document.querySelectorAll('#answer-text,#feedback')];
  for (const field of editors) field.readOnly = true;
  try {
    await leave();
    if (name === 'hub') {
      if (status.dongseol) location.assign(hubURL);
      return;
    }
    if (name === 'logout') {
      await api('/api/logout',{}).catch(error => { if (error.status !== 401) throw error; });
      clearSession();
      sessions?.postMessage('changed');
      return loginView(status);
    }
    await loadData();
    if (name === 'open') return await open(el.dataset.id, el.dataset.section);
    if (name === 'refresh') return await open(current.id);
    const student = me.user.role === 'student';
    if ((student && ['admin','students'].includes(name)) || (!student && ['setup','consent'].includes(name)) ||
        (name === 'admin' && me.user.role !== 'admin')) name = 'home';
    if (name === 'records' && el?.dataset.category) {
      recordFilter = initialFilter(el.dataset.category, el.dataset.id);
    }
    if (name === 'home') showHome(records,me.user,status);
    if (name === 'records') showRecords(records,me.user,status,recordFilter);
    if (name === 'students') showStudents(await api('/api/professor/students'),records,me.user,studentFilter);
    if (name === 'setup') showSetup(status,me,await api('/api/questions'),again,() => device.stop());
    if (name === 'consent') consentView();
    if (name === 'admin') await showAdmin(me,api,status);
    repeat = again;
    current = null;
    remember(name);
  } finally {
    navigating = false;
    for (const field of editors) if (field.isConnected) field.readOnly = false;
    if (!practice.mounted && current?.status === 'active' && owns() && $('#answer-text')) practice.mount();
  }
}

async function open(id, section) {
  const interview = await api('/api/interviews/' + encodeURIComponent(id));
  remember('interview/' + interview.id);
  current = interview;
  interviewView();
  if (section) jumpReview(section);
}

function showConflict(turn) {
  const panel = $('#draft-conflict');
  if (!turn || !panel || turn.id !== nextTurn()?.id) return;
  const recording = turn.voice?.processing || ['recording','uploaded','failed'].includes(turn.voice?.status);
  const label = turn.answer ? '다른 창에서 이미 제출했습니다.' :
    recording ? '다른 창에서 녹음을 처리 중입니다.' : '다른 창에서 초안이 바뀌었습니다.';
  const stored = turn.answer ? turn.answer.text || '건너뜀' : turn.draft || '빈 초안';
  const editable = !turn.answer && !recording && turn.draftVersion !== nextTurn().draftVersion;
  panel.snapshot = editable ? turn : null;
  panel.innerHTML = `<strong>${label}</strong>
    <p>서버에 저장된 내용</p><div class="answer">${esc(stored)}</div>
    <p>이 창의 글은 위 입력란에 남아 있습니다. 필요한 내용은 미리 복사해 두세요.</p>
    <div class="actions">${btn('저장된 내용 불러오기','draft-load','soft')}
      ${editable ? btn('이 창의 글로 저장','draft-keep') : ''}</div>`;
  panel.hidden = false;
  $('#toast').hidden = true;
  $('#save-state').textContent = '아래에서 서버에 저장된 내용과 비교하세요.';
}

async function resolveConflict(keepLocal) {
  const panel = $('#draft-conflict'), field = $('#answer-text');
  if (!panel || panel.hidden || !field) return;
  if (!keepLocal) {
    if (!confirm('이 창의 글을 버리고 서버에 저장된 진행 상황을 불러올까요?')) return;
    field.readOnly = true;
    clearTimeout(draftTimer);
    try {
      await saveQueue.catch(() => {});
      if (field.isConnected) await open(current.id);
    } finally { field.readOnly = false; }
    return;
  }
  const snapshot = panel.snapshot;
  if (!snapshot || snapshot.id !== nextTurn()?.id || field.disabled) return;
  if (!confirm('서버에 저장된 초안을 이 창의 글로 바꿀까요?')) return;
  clearTimeout(draftTimer);
  await saveQueue.catch(() => {});
  if (!panel.isConnected || panel.hidden || snapshot !== panel.snapshot) return;
  // Compare-and-swap the exact version that was shown. Any subsequent
  // write from another tab needs a new, explicit choice.
  const local = nextTurn();
  local.draft = snapshot.draft;
  local.draftVersion = snapshot.draftVersion;
  await saveDraft();
}

function saveDraft() {
  clearTimeout(draftTimer);
  const field = $('#answer-text'), turn = nextTurn();
  if (!field || !turn || !owns()) return saveQueue.catch(() => {});
  const id = current.id, text = field.value.trim();
  const live = () => current?.id === id && nextTurn()?.id === turn.id && field.isConnected;
  const task = async () => {
    if (!live()) return;
    const state = $('#save-state'), panel = $('#draft-conflict');
    if (nextTurn().draft === text && panel.hidden) {
      if (field.value.trim() === text) state.textContent = '서버에 저장된 내용과 같습니다.';
      return;
    }
    const version = nextTurn().draftVersion;
    let saved;
    try {
      saved = await api(path('/draft'),{ turnId:turn.id, text, version });
    } catch (error) {
      // A lost success response can be reconciled without overwriting edits
      // from another tab or sending a second answer.
      const latest = await api('/api/interviews/' + encodeURIComponent(id)).catch(() => null);
      const same = latest?.turns.find(t => t.id === turn.id);
      if (!same || same.answer || same.draft !== text || same.draftVersion <= version) {
        if (live() && error.status === 409 && same &&
            (same.answer || same.draftVersion !== version || same.voice?.id !== turn.voice?.id)) showConflict(same);
        throw error;
      }
      saved = latest;
    }
    if (!live()) return;
    const savedTurn = saved.turns.find(t => t.id === turn.id);
    // Only merge the acknowledged draft. A slow response must not undo a
    // newer recorder, timer, feedback or media state.
    nextTurn().draftVersion = savedTurn.draftVersion;
    nextTurn().draft = savedTurn.draft;
    panel.hidden = true;
    panel.snapshot = null;
    if (field.value.trim() === text) state.textContent = '서버에 저장됨 · ' + new Date().toLocaleTimeString('ko-KR');
  };
  saveQueue = saveQueue.catch(() => {}).then(task);
  return saveQueue;
}

function bindDraft() {
  const field = $('#answer-text');
  if (!field) return;
  field.oninput = () => {
    const state = $('#save-state');
    state.textContent = '저장 대기 중…';
    clearTimeout(draftTimer);
    const delay = practice.remaining() < 1500 ? 60 : 350;
    draftTimer = setTimeout(() => saveDraft().catch(error => {
      if (state.isConnected && $('#draft-conflict').hidden) state.textContent = '저장 실패 · ' + error.message;
    }),delay);
  };
}

function activeQuestion(i, turn) {
  const timed = Boolean(i.settings.practice);
  const root = turn.parent || turn.id;
  const roots = i.turns.filter(t => !t.parent);
  const number = roots.findIndex(t => t.id === root) + 1;
  const extra = i.turns.filter(t => t.parent === root).findIndex(t => t.id === turn.id) + 1;
  const source = turn.materialLabel || sourceLabel(turn.source);
  const header = `<div class="question-head" ${owns() && timed && i.settings.practice.video && !turn.clock ? 'hidden' : ''}>
    <div class="row">
      <span class="badge">원질문 ${number} / ${roots.length}${extra ? ' · 추가 질문 ' + extra : ''}</span>
      ${btn('질문 듣기 ▷','speak','quiet')}
    </div>
    ${source ? `<small>${esc(source)}</small>` : ''}
    <h2 class="question">${esc(turn.question)}</h2></div>`;
  if (!owns()) return header + '<p>학생이 답변 중입니다.</p>';
  const editor = `<label for="answer-text">나의 답변</label>
    <textarea id="answer-text" maxlength="12000" rows="5" ${timed ? 'disabled' : ''}
      placeholder="질문에 대한 답과 그 이유를 자신의 말로 적어 보세요.">${esc(turn.draft)}</textarea>
    <div id="save-state" class="status-line" role="status">${turn.draft ? '서버에 저장된 초안을 불러왔습니다.' : '입력하면 자동으로 저장됩니다.'}</div>
    <div id="draft-conflict" class="notice" role="alert" hidden></div>
    ${turn.originalTranscript ? `<details><summary>수정 전 음성 인식문</summary>
      <div class="answer">${esc(turn.originalTranscript)}</div></details>` : ''}
    <div class="actions">
      ${btn('초안 저장','save') + btn('답변 완료 →','answer','primary')}
    </div>`;
  if (timed) return header + practice.editor(editor);
  return header + editor + `<div class="actions space">
    ${btn('마이크로 답변','record') + btn('녹음 종료','stop','','hidden') +
      btn('녹음 전송·음성 인식','transcribe','','hidden')}
    ${btn('건너뛰기','skip')}</div>
    <p class="small space">확정한 답변은 변경할 수 없습니다.</p>`;
}

const retained = new Map();
function retainText(interview,turn,text) {
  if (!owns() || current.id !== interview || !text?.trim()) return;
  retained.set(interview+'/'+turn,text);
}
function showRecovery() {
  if (!owns() || !retained.size) return;
  const main = $('.content');
  if (!main) return;
  for (const [key,text] of retained) {
    if (!key.startsWith(current.id+'/')) continue;
    const row = document.createElement('section');
    row.className = 'card recovery';
    row.innerHTML = '<h2>제출되지 않은 원고</h2><p>이 창에만 남아 있습니다. 필요하면 복사해 주세요. 평가에는 포함되지 않습니다.</p>' +
      '<textarea aria-label="제출되지 않은 원고" readonly rows="3"></textarea><button type="button">원고 닫기</button>';
    row.querySelector('textarea').value = text;
    row.querySelector('button').onclick = () => {
      if (confirm('이 창의 미제출 원고를 지울까요?')) { retained.delete(key); row.remove(); }
    };
    main.append(row);
    toast('제출되지 않은 원고를 화면 아래에 보관했습니다.');
  }
}

function interviewView() {
  renderInterview();
  showRecovery();
}

function renderInterview() {
  // A blocked Back action must not leave a recording warning on the next question or results.
  const message = $('#toast');
  if (message.textContent === recordingWarning) message.hidden = true;
  const i = current;
  practice.unmount();
  clearTimeout(draftTimer);
  globalThis.speechSynthesis?.cancel();
  if (i.status === 'complete') {
    showReview(i,me.user,status);
    return watchCamera(i,()=>api('/api/interviews/'+encodeURIComponent(i.id)+'/camera'));
  }
  const complete = i.turns.filter(t => t.answer), turn = nextTurn();
  const failed = i.status === 'followup_failed' || i.status === 'evaluation_failed';
  let body;
  if (failed) {
    const tail = i.status === 'followup_failed';
    body = `<h2>저장한 답변으로 ${tail ? '추가 질문을 만들 수 있습니다.' : '평가를 다시 받을 수 있습니다.'}</h2>
      ${i.error ? `<p class="error" role="alert">${esc(i.error)}</p>` : ''}
      ${owns() ? tail ? btn('추가 질문 생성 / 재시도','followup','primary') : btn('평가 재시도','evaluate','primary') : ''}`;
  } else if (i.status !== 'active') {
    body = `<h2 role="status">${stateName[i.status]}</h2>
      <p>저장된 답변은 유지됩니다. 잠시 후 상태를 새로고침하세요.</p>${btn('상태 새로고침','refresh')}`;
  } else if (turn) {
    body = activeQuestion(i,turn);
  } else {
    const missed = complete.filter(t => !t.answer.text).length;
    body = `<h2>모든 질문을 마쳤어요.</h2>
      <p>${complete.length}문항 중 ${complete.length - missed}개 답변 · ${missed}개 미답변</p>
      ${owns() ? btn('면접 종료하고 평가 받기','evaluate','primary') : ''}`;
  }
  shell(`<div class="interview-heading row">
      <h1>${!owns() ? esc(i.studentName) + ' · ' : ''}${esc(practiceName(status, i.settings))} ${modeName(i.mode)}</h1>
      <small>${complete.length} / ${i.turns.length}문항 진행</small></div>
    <progress aria-label="면접 진행 상황" value="${complete.length}" max="${i.turns.length}"></progress>
    ${!i.settings.practice && sessionStorage.getItem('recording') === i.id ?
      '<div class="notice">중단된 녹음은 복구할 수 없습니다. 저장된 초안을 확인하세요.</div>' : ''}
    ${owns() && status.ai.evaluation === 'disconnected' ? providerNotice(status) : ''}
    <section class="card answering">${body}</section>
    ${complete.length ? `<details class="card stored"><summary>저장된 답변 ${complete.length}개 확인</summary>
      ${complete.map(t => `<h3 class="space">${esc(t.question)}</h3>
        <div class="answer">${esc(t.answer.text || '건너뜀')}</div>${mediaDetails(i,t,me.user)}`).join('')}
    </details>` : ''}`, me.user, 'interview');
  bindMedia();
  bindDraft();
  if (owns() && i.settings.practice && $('#answer-text') && !navigating) {
    practice.mount();
  }
}

let submitting = false;
async function advance() {
  if (current.status === 'followup_failed') return runJob('followup');
  interviewView();
}

async function runJob(action) {
  const id = current.id;
  const previous = current;
  current = { ...current, status:action === 'followup' ? 'following' : 'evaluating' };
  interviewView();
  try {
    const result = await api(path('/' + action),{});
    if (current?.id === id) {
      current = result;
      interviewView();
    }
  } catch (error) {
    if (current?.id === id) {
      const latest = await api(path()).catch(() => null);
      if (current?.id !== id) return;
      current = latest || previous;
      interviewView();
      if (current.status === 'complete' || (action === 'followup' && current.status === 'active')) return;
    }
    throw error;
  }
}

async function submitText(skip) {
  if (recorder?.state === 'recording') throw Error('녹음을 먼저 종료하세요.');
  const field = $('#answer-text'), turn = nextTurn();
  if (!field || !turn || field.disabled) return;
  const text = field.value.trim();
  if (!skip && !text) { field.focus(); throw Error('답변을 입력하거나 건너뛰기를 선택하세요.'); }
  if (skip && text && !confirm('작성한 글은 제출되지 않고 미답변으로 처리됩니다. 이 질문을 건너뛸까요?')) return;
  field.disabled = submitting = true;
  globalThis.speechSynthesis?.cancel();
  clearTimeout(draftTimer);
  try {
    await practice.video.close();
    await saveQueue.catch(() => {});
    if (turn.id !== nextTurn()?.id) return;
    let saved;
    try {
      saved = await api(path('/answer'),{ turnId:turn.id, text, version:nextTurn().draftVersion, skipped:skip });
    } catch (error) {
      const latest = await api(path()).catch(() => null);
      const remote = latest?.turns.find(t => t.id === turn.id);
      if (!remote?.answer) {
        if (remote && error.status === 409 && remote.draftVersion !== turn.draftVersion) showConflict(remote);
        throw error;
      }
      saved = latest;
    }
    const accepted = saved.turns.find(t => t.id === turn.id);
    if (accepted?.answer?.skipped !== skip || accepted?.answer?.text !== (skip ? '' : text)) {
      showConflict(accepted);
      return;
    }
    current = saved;
    recordBlob = null;
    submitting = false;
    await advance();
  } finally {
    submitting = false;
    if (field.isConnected) {
      field.disabled = false;
      if (unsaved() && $('#draft-conflict').hidden) field.oninput();
      practice.tick();
    }
  }
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('이 브라우저에서는 글로 답변하세요.');
  if (status.ai.voice === 'disconnected') throw Error('음성 인식이 연결되지 않았습니다. 글로 답변하세요.');
  await saveDraft();
  globalThis.speechSynthesis?.cancel();
  try {
    stream = await requestDevice({ audio:true },'record');
    const mime = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream,mime ? { mimeType:mime } : {});
    const chunks = [];
    recordingTurn = nextTurn().id;
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      recordBlob = new Blob(chunks,{ type:recorder.mimeType });
      stopTracks(stream);
      sessionStorage.removeItem('recording');
      if (recordingTurn !== nextTurn()?.id) return;
      $('[data-action="stop"]').hidden = true;
      $('[data-action="transcribe"]').hidden = false;
      $('#answer-text').disabled = false;
      $('[data-action="transcribe"]').insertAdjacentHTML('afterend',btn('녹음 버리고 텍스트로 답변','discard-recording'));
      toast('녹음 전송·음성 인식을 눌러 전송하세요.');
    };
    recorder.onerror = () => { stopTracks(stream); toast('녹음 오류가 발생했습니다. 다시 녹음하세요.'); };
    recorder.start();
    sessionStorage.setItem('recording',current.id);
    $('[data-action="stop"]').hidden = false;
    $('[data-action="record"]').hidden = true;
    $('#answer-text').disabled = true;
    toast('녹음 중입니다. 끝나면 녹음 종료를 누르세요.');
  } catch (error) {
    stopTracks(stream);
    throw Error(deviceError(error));
  }
}

async function action(name,el) {
  if (name === 'boot') return boot();
  if (name === 'way-back') return goBack(() => navigate('records'));
  if (name === 'hub') return navigate(name);
  if (['role','assign'].includes(name) && hasAdminEdits() &&
    !confirm('저장하지 않은 질문과 CSV 입력을 버리고 진행할까요?')) return;
  if (name === 'dev') {
    await api('/auth/dev',{ id:el.dataset.id });
    sessions?.postMessage('changed');
    await loadData();
    remember('home',true);
    return showHome(records,me.user,status);
  }
  if (name === 'jump') return jumpReview(el.dataset.id);
  if (name === 'test-device') { void device.start(); return; }
  if (name === 'test-stop') return device.stop('점검을 종료했습니다.');
  if (name.startsWith('camera-') || name.startsWith('voice-') || name.startsWith('timer-')) return practice.action(name);
  if (practice.locked) throw Error('녹음 처리를 먼저 완료하세요.');
  if (recordBlob && ['answer','skip','record'].includes(name)) throw Error('녹음을 전송하거나 버린 후 진행하세요.');
  if (['home','setup','records','consent','admin','students','logout','open','refresh'].includes(name)) {
    return navigate(name,el);
  }
  if (name === 'repeat') return navigate('setup',null,repeatSettings(current,el.dataset.id));
  if (name === 'records-clear') {
    recordFilter = initialFilter();
    return showRecords(records,me.user,status,recordFilter);
  }
  if (name === 'start') {
    const options = startOptions(repeat);
    if (!options) return;
    device.stop();
    current = await api('/api/interviews',options);
    remember('interview/' + current.id);
    repeat = null;
    return interviewView();
  }
  if (name === 'toggle-consent') {
    await api('/api/consent',{ granted:!me.link.consent });
    await loadData();
    return consentView();
  }
  if (name === 'hide') {
    if (!confirm('내 목록에서 이 기록을 숨길까요? 서버에 보관되며 열람 권한이 있는 교수자와 관리자는 계속 볼 수 있습니다.')) return;
    await api('/api/interviews/' + encodeURIComponent(el.dataset.id) + '/hide',{});
    return navigate('records');
  }
  if (name === 'draft-load' || name === 'draft-keep') return resolveConflict(name === 'draft-keep');
  if (name === 'save') { await saveDraft(); return toast('서버에 초안을 저장했습니다.'); }
  if (name === 'answer' || name === 'skip') return submitText(name === 'skip');
  if (name === 'followup' || name === 'evaluate') return runJob(name);
  if (name === 'video-delete') {
    if (unsaved()) throw Error('작성 중인 내용을 먼저 저장해 주세요.');
    const remove=current.camera?.[el.dataset.turn] ? '영상과 영상 분석 결과를' : '보관한 영상을';
    if (!confirm(remove+' 삭제할까요? 복구할 수 없습니다. 답변, 내용 평가, 별도 보관 음성은 유지됩니다.')) return;
    const oldId = current.id;
    const result = await api(path('/video-delete'), { turnId:el.dataset.turn });
    if (current?.id !== oldId) return;
    const turn = current.turns.find(t => t.id === el.dataset.turn);
    turn.video = result.turns.find(t => t.id === turn.id).video;
    current.camera = result.camera;
    const overview=$('#camera-overview');
    if (overview) {
      overview.innerHTML=cameraOverview(current);
      overview.hidden=!overview.innerHTML;
    }
    const media = el.closest('.media');
    media.querySelector('video')?.pause();
    media.outerHTML = mediaDetails(current,turn,me.user);
    bindMedia();
    return toast('영상을 삭제했습니다.');
  }
  if (name === 'feedback-load' || name === 'feedback-keep') {
    const field = $('#feedback'), latest = $('#feedback-conflict').snapshot;
    if (!latest || latest.id !== current.id) return;
    const keep = name === 'feedback-keep';
    if (!keep && !confirm('이 창의 입력을 버리고 저장된 피드백을 불러올까요?')) return;
    const text = field.value;
    current = latest;
    interviewView();
    if (keep) {
      $('#feedback').value = text;
      toast('이 창의 입력을 유지했습니다. 확인 후 저장하면 기존 피드백을 바꿉니다.');
    }
    jumpReview('comments');
    return;
  }
  if (name === 'feedback') {
    const field = $('#feedback');
    if (!field.value.trim()) { field.focus(); throw Error('피드백을 입력하세요.'); }
    field.readOnly = true;
    try {
      const own = current.feedback.find(f => f.author === me.user.id);
      current = await api(path('/feedback'),{ text:field.value, expected:own?.version ?? own?.at ?? null });
      interviewView();
      jumpReview('comments');
      toast('학생 결과에 피드백을 반영했습니다.');
    } catch (error) {
      if (error.status !== 409 || !field.isConnected) throw error;
      const latest = await api(path());
      if (!field.isConnected) return;
      const panel = $('#feedback-conflict');
      panel.snapshot = latest;
      const stored = latest.feedback.find(f => f.author === me.user.id);
      panel.innerHTML = `<strong>다른 창에서 피드백을 저장했습니다.</strong>
        <p>학생에게 보이는 내 피드백</p><div class="answer">${esc(stored?.text)}</div>
        <p>이 창의 입력은 위에 남아 있습니다. 두 내용을 비교해 주세요.</p>
        <div class="actions">${btn('저장된 피드백 불러오기','feedback-load','soft')}
          ${btn('내 입력으로 계속 편집','feedback-keep')}</div>`;
      panel.hidden = false;
      panel.focus();
    } finally { field.readOnly = false; }
    return;
  }
  if (name === 'speak') {
    if (!window.speechSynthesis) throw Error('질문 음성을 지원하지 않는 브라우저입니다.');
    globalThis.speechSynthesis.cancel();
    const voice = new SpeechSynthesisUtterance(nextTurn().question);
    voice.lang = 'ko-KR';
    voice.onerror = e => {
      if (!['interrupted','canceled'].includes(e.error)) toast('음성을 재생하지 못했습니다. 화면의 질문을 읽어 주세요.');
    };
    globalThis.speechSynthesis.speak(voice);
    return;
  }
  if (name === 'record') return startRecording();
  if (name === 'stop') return recorder.stop();
  if (name === 'discard-recording') {
    if (!confirm('아직 전송하지 않은 녹음을 버릴까요? 작성한 글은 유지됩니다.')) return;
    recordBlob = recordingTurn = null;
    $('[data-action="transcribe"]').hidden = true;
    $('[data-action="record"]').hidden = false;
    el.remove();
    return;
  }
  if (name === 'transcribe') {
    const field = $('#answer-text');
    field.disabled = true;
    try {
      await saveDraft();
      current = await api(path('/transcribe?turn=' + recordingTurn),recordBlob,recordBlob.type || 'audio/webm');
      recordBlob = null;
      interviewView();
      toast('인식 결과를 확인하고 답변 완료를 누르세요.');
    } finally { field.disabled = false; }
    return;
  }
  if (me.user.role === 'admin') return adminAction(me,api,name,el,status);
}

observeHistory({
  ready:() => Boolean(me),
  locked:() => busy || navigating,
  openPage:async route => {
    busy = true;
    try {
      if (route.startsWith('interview/')) return await navigate('open',{dataset:{id:route.slice(10)}});
      return await navigate(route);
    } finally { busy = false; }
  },
  report:toast
});

document.addEventListener('click',async event => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    $('main')?.focus();
    return;
  }
  const el = event.target.closest('[data-action]');
  if (!el) return;
  event.preventDefault();
  if (busy || el.disabled) return;
  busy = true;
  el.disabled = true;
  try {
    await action(el.dataset.action,el);
  } catch (error) {
    if (error.status === 409 && $('#draft-conflict')?.hidden === false) {
      $('#save-state').textContent = '진행 상황이 바뀌었습니다. 아래에서 내용을 비교해 주세요.';
    } else toast(error.message);
  } finally {
    busy = false;
    if (el.isConnected && el.dataset.action !== 'csv-import') el.disabled = false;
    else if (el.isConnected && $('#csv-text')?.value) el.disabled = false;
    practice.tick();
  }
});
window.addEventListener('beforeunload',event => {
  if (retained.size || hasAdminEdits() || practice.locked || recordBlob || recorder?.state === 'recording' || unsaved()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('pagehide',() => {
  device.stop();
  practice.shutdown();
  stopTracks(stream);
  globalThis.speechSynthesis?.cancel();
});
window.addEventListener('pageshow',e => { if (e.persisted) location.reload(); });
document.addEventListener('visibilitychange',() => {
  if (document.hidden) device.stop();
  else void verifySession();
  if (document.hidden && recorder?.state === 'recording') recorder.stop();
});
window.addEventListener('offline',() => toast('연결이 끊겼습니다. 저장이 끝날 때까지 이 화면을 유지하세요.'));
window.addEventListener('online',() => {
  void verifySession();
  if (unsaved() && $('#answer-text') && !$('#answer-text').disabled) $('#answer-text').oninput();
  toast('네트워크에 다시 연결되었습니다.');
});

async function boot() {
  try {
    status = await api('/api/status');
    setHub(Boolean(status.dongseol));
    try {
      await loadData();
    } catch (error) {
      if (error.status === 401) {
        if (status.dongseol && !location.search && !location.hash.startsWith('#login-') &&
            Date.now() - Number(sessionStorage.dsAttempt || 0) > 15000) {
          sessionStorage.dsAttempt = String(Date.now());
          location.replace('/auth/google?passive=1');
          return;
        }
        const reason = {
          '#login-cancelled':'Google 로그인을 취소했습니다. 원할 때 다시 시도해 주세요.',
          '#login-expired':'로그인 요청이 만료되었습니다. 다시 로그인해 주세요.',
          '#login-failed':'계정을 확인하지 못했습니다. 다시 시도하거나 관리자에게 문의해 주세요.',
          '#login-unavailable':'지금은 Google 로그인을 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.'
        }[location.hash];
        if (reason) history.replaceState(null,'','/');
        return loginView(status,reason);
      }
      throw error;
    }
    sessions?.postMessage('changed');
    const id = location.hash.match(/^#interview\/([\w-]+)$/)?.[1];
    if (id) {
      try { return await open(id); }
      catch (error) { toast(error.message); }
    }
    const page = location.hash.slice(1);
    if (['setup','records','consent','students','admin'].includes(page)) return await navigate(page);
    remember('home',true);
    showHome(records,me.user,status);
  } catch (error) {
    $('#app').innerHTML = `<main class="login"><h1>연습실을 불러오지 못했습니다.</h1>
      <p role="alert">${esc(error.message)}</p>${btn('다시 연결','boot','primary')}</main>`;
  }
}
boot();
