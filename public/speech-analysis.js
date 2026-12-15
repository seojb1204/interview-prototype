// Energy and transcript observations are separate, never a grade. The text
// is the original transcription, not the subsequently edited content answer.
export function transcriptMeasures(text = '', duration) {
  const clean = text.normalize('NFC');
  const syllables = (clean.match(/[가-힣]/gu) || []).length;
  const words = clean.match(/[\p{L}\p{N}]+/gu) || [];
  const fillers = words.filter(word => word === '어' || word === '음').length;
  const repeats = [];
  const same = (start, length) => {
    if (start + 2 * length > words.length) return false;
    for (let n = 0; n < length; n++) if (words[start + n] !== words[start + length + n]) return false;
    return true;
  };
  for (let start = 0; start < words.length;) {
    let length = 1;
    while (length <= 5 && !same(start, length)) length++;
    if (length > 5) { start++; continue; }
    const phrase = words.slice(start, start + length).join(' ');
    do {
      if (/[가-힣]/u.test(phrase)) repeats.push(phrase);
      start += length;
    } while (same(start, length));
    start += length;
  }
  return {
    // Extremely short samples produce misleading per-minute extrapolations.
    // Three seconds is a conservative UI threshold, not a speaking norm.
    syllables, syllablesPerMinute: syllables && duration >= 3 ? Math.round(syllables / duration * 60) : null,
    speedNote: !syllables ? '한글 인식문이 없어 속도를 표시하지 않습니다.' :
      duration > 0 && duration < 3 ? '3초 미만 녹음은 분당 속도를 표시하지 않습니다.' : '',
    fillers, repeats: repeats.slice(0, 30), repeatCount: repeats.length
  };
}

function unavailable(reason, duration, code) {
  return { version: 2, status: 'unavailable', reason, code, duration, pronunciation: 'unvalidated' };
}

export function analyzePCM(samples, sampleRate, text = '') {
  const duration = samples.length / sampleRate;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 610 || !(sampleRate > 0)) {
    return unavailable('분석 가능한 녹음 길이가 아닙니다.', null, 'duration');
  }
  const size = Math.max(1, Math.round(sampleRate * .02));
  const frames = new Float32Array(Math.ceil(samples.length / size));
  const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
  let clipped = 0;
  for (let n = 0, k = 0; n < samples.length; n += size, k++) {
    let sum = 0;
    const end = Math.min(n + size, samples.length);
    for (let j = n; j < end; j++) {
      const value = samples[j] * scale;
      sum += value * value;
      if (Math.abs(value) > .99) clipped++;
    }
    frames[k] = Math.sqrt(sum / (end - n));
  }
  const sorted = frames.slice().sort();
  const floor = sorted[Math.floor(sorted.length * .1)];
  // Reserve at least a few real frames even when the answer occupies <10%
  // of the recording. An isolated click is not a usable speech sample.
  const high = sorted[sorted.length - Math.min(6, Math.ceil(sorted.length * .1))];
  if (high < .0025) return unavailable('음성 입력이 너무 작거나 없습니다.', duration, 'quiet');
  if (duration < 1) return unavailable('1초보다 짧아 발화 구간을 나누기 어렵습니다.', duration, 'duration');
  if (!Number.isFinite(high) || floor > .06 || high / Math.max(floor, .0001) < 2.6 || clipped / samples.length > .02) {
    return unavailable('지속 소음 또는 음량 왜곡으로 발화와 침묵을 구분하기 어렵습니다.', duration, 'contrast');
  }
  const threshold = Math.max(.0015, floor * 1.8, Math.min(.005, high * .04));
  const pauses = [];
  let quietAt = null, activeSamples = 0;
  for (let k = 0; k <= frames.length; k++) {
    const at = Math.min(k * size, samples.length);
    if (k < frames.length && frames[k] < threshold) {
      quietAt ??= at;
      continue;
    }
    if (quietAt !== null && at - quietAt >= .6 * sampleRate) {
      const kind = quietAt === 0 ? 'leading' : at === samples.length ? 'trailing' : 'internal';
      pauses.push({ start: quietAt / sampleRate, end: at / sampleRate, kind });
    }
    quietAt = null;
    activeSamples += Math.min(size, samples.length - at);
  }
  if (!activeSamples) return unavailable('발화 구간을 확인하기 어렵습니다.', duration, 'contrast');
  return {
    version: 2, status: 'estimate', duration, activeSeconds: activeSamples / sampleRate,
    quietSeconds: (samples.length - activeSamples) / sampleRate, pauses,
    ...transcriptMeasures(text, duration), pronunciation: 'unvalidated',
    note: '소리가 작은 0.6초 이상의 구간을 표시합니다. 소음도 발화로 잡힐 수 있습니다. 속도는 전체 녹음 시간과 인식된 한글 음절 기준입니다.',
    advice: pauses.some(p => p.kind === 'internal')
      ? '답변 중간의 조용한 구간을 들어 보고, 의미를 나누기 위한 쉼인지 확인해 보세요.'
      : '한 문장 안에서 중요한 단어가 또렷하게 들리는지 원속도로 확인해 보세요.'
  };
}

export async function analyzeBlob(blob,text=''){
  const Context=globalThis.AudioContext||globalThis.webkitAudioContext;if(!Context)return {version:1,status:'unavailable',reason:'이 브라우저에서 음성 분석을 지원하지 않습니다.'};
  const ctx=new Context();try{const b=await ctx.decodeAudioData(await blob.arrayBuffer());return analyzePCM(b.getChannelData(0),b.sampleRate,text);}catch{return {version:1,status:'unavailable',reason:'녹음 파일을 분석할 수 없습니다.'};}finally{await ctx.close();}
}
