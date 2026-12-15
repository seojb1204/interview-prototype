// Pulses are 1 second apart. A missing frame must not pair a sound with
// the next pulse. Report incomplete pairs separately, never as low jitter.
export function pulsePairs(beeps,lights,duration) {
  const pulses = beeps.filter(t => t>.1 && t<duration-.2);
  const delta = [], missing = [];
  let cursor = 0;
  for (const time of pulses) {
    while (cursor < lights.length && lights[cursor] <= time-.5) cursor++;
    if (cursor >= lights.length || lights[cursor] >= time+.5) {
      missing.push(time);
    } else {
      delta.push((lights[cursor++]-time)*1000);
    }
  }
  return { delta,missing };
}
