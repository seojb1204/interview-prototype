// Only operators may populate this list. A public announcement, arbitrary
// provider response, or a student prompt must never choose a billable model.
export function evaluationModels(env) {
  if (!env.AI_MODEL) return [];
  const names = [env.AI_MODEL, ...(env.AI_FALLBACK_MODELS || '').split(',').map(s => s.trim()).filter(Boolean)];
  if (names.some(n => !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(n))) {
    throw Error('평가 모델 설정을 확인하세요.');
  }
  return [...new Set(names)];
}

// Keep transport errors, limits, denied credentials and malformed requests
// out of the failover path. No retry after a potentially successful request.
export async function modelUnavailable(response) {
  if (![404,410].includes(response.status)) return false;
  try {
    const code = (await response.json())?.error?.code;
    return ['model_not_found','model_deprecated','model_retired'].includes(code);
  } catch { return false; }
}

const schedule = 'https://developers.openai.com/api/docs/deprecations.md';
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
export function shutdownDates(markdown, names) {
  const dates = new Map();
  let recognized = 0, models = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('#')) models = false;
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1).map(s => s.replaceAll('**','').trim());
    if (/^Shutdown date$/i.test(cells[0])) {
      models = /^Affected models?(?: or feature)?$/i.test(cells[1]);
      continue;
    }
    if (!models) continue;
    const match = cells[0].match(/^([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)$/);
    if (!match || !months.includes(match[1])) continue;
    const day = new Date(Date.UTC(+match[3],months.indexOf(match[1]),+match[2]));
    if (day.getUTCDate() !== +match[2]) continue;
    const ids = [...cells[1].matchAll(/`([^`]+)`/g)].map(m => m[1]);
    if (ids.length) recognized++;
    for (const name of names) {
      if (!ids.includes(name)) continue;
      const date = day.toISOString().slice(0,10);
      if (!dates.has(name) || dates.get(name) > date) dates.set(name,date);
    }
  }
  if (!recognized) throw Error('종료 일정 형식을 확인하세요.');
  return names.map(name => ({name, shutdown:dates.get(name) || null}));
}

// Read the public schedule only when an administrator opens the panel.
// One shared, bounded request. No credentials, account details or answers.
export function modelSchedule(transport = fetch, now = Date.now) {
  let snapshot, pending;
  async function load(names) {
    const response = await transport(schedule, { redirect:'error', signal:AbortSignal.timeout(5000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('일정을 조회할 수 없습니다.');
    }
    let size = 0;
    const chunks = [];
    for await (const bytes of response.body) {
      size += bytes.length;
      if (size > 1024 * 1024) throw Error('일정 크기를 확인하세요.');
      chunks.push(bytes);
    }
    return shutdownDates(Buffer.concat(chunks).toString('utf8'), names);
  }
  return async names => {
    if (!names.length) return {state:'unconfigured',models:[]};
    if (!transport) return {state:'offline',models:names.map(name => ({name}))};
    const age = snapshot?.state === 'checked' ? 24 * 3600000 : 15 * 60000;
    if (!snapshot || now() - snapshot.at >= age) {
      pending ??= load(names)
        .then(models => ({state:'checked',at:now(),models}))
        .catch(() => ({state:'unavailable',at:now(),models:names.map(name => ({name}))}))
        .finally(() => { pending = null; });
      snapshot = await pending;
    }
    return snapshot;
  };
}
