// Browser history is limited to a route and scroll position. Do not put
// identity, CSRF values, comments, filters or draft answers in history.state.
const flow = crypto.randomUUID();
let visit, restoring, undoing = false;
history.scrollRestoration = 'manual';
const allowed = value => typeof value === 'string' &&
  /^(?:home|setup|records|students|admin|consent|interview\/[\w-]+)$/.test(value);

export const hubURL = 'https://dongseol.whimsicalhake16.chatgpt.site/';
export function returnLabel() {
  const parent = visit?.parent;
  if (parent === 'records') return '면접 기록으로';
  if (parent === 'students') return '학생별 활동으로';
  if (parent === 'home') return '홈으로';
  if (parent) return '이전 화면으로';
  return visit?.route.startsWith('interview/') ? '면접 기록으로' : '';
}

export function remember(route, replace = false) {
  if (!allowed(route)) return;
  const destination = restoring;
  if (destination) {
    visit = { ...destination,route };
    history.replaceState(visit,'','#' + route);
  } else if (!visit || visit.route !== route) {
    const prior = replace ? null : visit;
    if (prior) history.replaceState({ ...prior,y:scrollY },'');
    visit = {flow,route,index:(prior?.index ?? -1)+1,parent:prior?.route || '',y:0};
    const url = route === 'home' && !prior ? '/' : '#' + route;
    history[prior ? 'pushState' : 'replaceState'](visit,'',url);
  }
  const back = document.querySelector('[data-action="way-back"]');
  if (back) {
    const label = returnLabel();
    back.hidden = !label;
    back.textContent = '← ' + label;
  }
}

export function forgetHistory() {
  visit = restoring = null;
  undoing = false;
  history.replaceState(null,'','/');
}

export function goBack(openRecords) {
  if (visit?.parent) history.back();
  else return openRecords();
}

export function observeHistory({ready,locked,openPage,report}) {
  window.addEventListener('popstate',async event => {
    if (undoing) { undoing = false; return; }
    if (!ready() || !visit) return;
    const before = visit, dest = event.state;
    const valid = dest?.flow === flow && Number.isInteger(dest.index) && allowed(dest.route);
    const undo = () => {
      if (!ready()) return;
      if (valid && dest.index !== before.index) {
        undoing = true;
        history.go(before.index-dest.index);
      } else history.replaceState(before,'','#'+before.route);
    };
    if (!valid || restoring || locked()) return undo();
    restoring = dest;
    try {
      await openPage(dest.route);
      if (visit === before) return undo();
      if (visit && dest.y > 0) window.scrollTo(0,dest.y);
    } catch (error) {
      undo();
      report(error.message);
    } finally { restoring = null; }
  });
}
