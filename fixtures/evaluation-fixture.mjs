import { BANK } from '../question-bank.mjs';
import { BANK_POLICY } from '../policy.mjs';
import { cases } from './evaluation-ko.mjs';

// Five roots per interview, opaque IDs instead of labels like "weak" or "excellent".
export function fixture(rows, offset = 0) {
  const turns = [];
  for (const [n, row] of rows.entries()) {
    const question = BANK.find(q => q.id === 'bank-v1-' + row.bank);
    if (!question) throw Error('Unknown bank question ' + row.bank);
    const id = 'turn-' + (offset + n);
    const answers = [[question.text, row.text], ...(row.followups || [])];
    for (const [part, [text, answer]] of answers.entries()) {
      turns.push({
        id: part ? id + '-' + part : id, parent: part ? id : null,
        question: text, category: question.category, questionId: question.id,
        draft: '반영되지 않을 임시 내용', speechAnalysis: { syllablesPerMinute: 340 },
        answer: { text: answer, skipped: !answer, originalTranscript: row.originalTranscript || null }
      });
    }
  }
  return { settings: BANK_POLICY, revision: turns.length, turns };
}

export function batches() {
  const groups = [];
  for (let start = 0; start < cases.length; start += 5) {
    const rows = cases.slice(start, start + 5);
    groups.push({ rows, interview: fixture(rows, start) });
  }
  return groups;
}

export function mockObservations(interview, rows) {
  const roots = interview.turns.filter(t => !t.parent);
  return { items: rows.flatMap((row, n) => row.status === 'unanswered' ? [] : [{
    turnId: roots[n].id, status: row.status,
    observations: row.annotations.map(([answerIndex, quote, codes]) =>
      ({ answerIndex, quote, checks: codes.split(' ') })),
    conflicts: (row.conflicts || []).map(([answerIndex, quote]) => ({ answerIndex, quote }))
  }]) };
}
