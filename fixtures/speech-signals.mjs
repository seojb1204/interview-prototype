// Timings in seconds are ground truth for signal activity, not human VAD.
export const rate = 16_000;
const pauses = [[0, .8], [2, 3], [4, 4.8]];
const common = { seconds: 4.8, spans: [[.8, 2], [3, 4]], pauses, text: '음 음 요청 요청 확인 확인', spm: 125 };
export const signals = [
  { ...common, id: 'normal' },
  { ...common, id: 'low-level', gain: .007 },
  { ...common, id: 'high-level', gain: .88 },
  { ...common, id: 'light-noise', noise: .009 },
  { ...common, id: 'louder-room', noise: .024 },
  { ...common, id: 'overload', gain: 1.8, unavailable: true },
  { ...common, id: 'very-faint', gain: .0003, unavailable: true },
  { ...common, id: 'poor-contrast', gain: .012, noise: .025, unavailable: true },
  { id: 'short', seconds: .65, spans: [[.1,.6]], text: '확인', unavailable: true },
  { id: 'silence', seconds: 4, spans: [], unavailable: true },
  { id: 'steady-noise', seconds: 4, noise: .04, spans: [], unavailable: true },
  { id: 'sparse', seconds: 15, spans: [[1,2]], pauses: [[0,1],[2,15]], text: '확인하겠습니다', spm: 28 },
  { id: 'near-threshold', seconds: 4, spans: [[0,1],[1.58,2.4],[3,4]], pauses: [[2.4,3]], text: '두 분께 묻겠습니다', spm: 120 },
  { id: 'long', seconds: 90, spans: [[0,23],[25,34],[36,52],[53,80]], pauses: [[23,25],[34,36],[52,53],[80,90]], text: '승객 요청 '.repeat(60), spm: 160 },
  { id: 'max-window', seconds: 600, spans: [[10,200],[250,400],[470,589]], pauses: [[0,10],[200,250],[400,470],[589,600]], text: '승객 요청 '.repeat(420), spm: 168 },
  { id: 'no-transcript', seconds: 2, spans: [[0,1]], pauses: [[1,2]], spm: null }
];

export function syntheticSignal({ seconds, spans, gain = .16, noise = 0 }) {
  const samples = new Float32Array(Math.round(rate * seconds));
  let seed = 829;
  if (noise) for (let n = 0; n < samples.length; n++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    samples[n] = (seed / 0x80000000 - 1) * noise;
  }
  for (const [from, to] of spans) {
    for (let n = Math.round(from * rate); n < Math.round(to * rate); n++) {
      samples[n] = Math.min(1, Math.max(-1, samples[n] + gain * Math.sin(2 * Math.PI * 220 * n / rate)));
    }
  }
  return samples;
}
