// Strictly offline. Without a file, replay the synthetic annotations while
// varying response order. With a file, audit saved raw observations on the
// SAME synthetic prompts. There is intentionally no HTTP or --live branch.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileGrounded, groundedInput } from '../grounded-evaluation.mjs';
import { validateEvaluation } from '../provider.mjs';
import { cases, comparisons } from '../fixtures/evaluation-ko.mjs';
import { batches, mockObservations } from '../fixtures/evaluation-fixture.mjs';

export function evaluateCorpus(runs) {
  const groups = batches();
  const mock = !runs;
  if (mock) {
    runs = Array.from({ length: 5 }, (_, n) => groups.map(({ interview, rows }) => {
      const raw = mockObservations(interview, rows);
      if (n % 2) raw.items.reverse();
      if (n % 3) for (const item of raw.items) item.observations.reverse();
      return raw;
    }));
  }
  if (!Array.isArray(runs) || runs.length < 2 || runs.some(run => !Array.isArray(run) || run.length !== groups.length)) {
    throw Error('Each run must include one raw result per batch. Supply at least two runs.');
  }
  const stats = new Map(cases.map(row => [row.id, { id: row.id, scores: [], statuses: [], foci: [], anchors: [] }]));
  const failures = [];
  let quotes = 0, pairChecks = 0;
  // Exact occurrence alone cannot detect a genuine sentence attached to
  // the wrong criterion. Surface disagreements with the authored reference
  // for review. Alternate defensible readings are not automatic failures.
  const correspondence = { expected:0,observed:0,sameCheck:0,sameSourceAndSpan:0,review:[] };
  for (const [n, run] of runs.entries()) {
    for (const [index, { interview, rows }] of groups.entries()) {
      let result;
      try {
        result = validateEvaluation(compileGrounded(run[index], interview), interview);
      } catch (e) {
        failures.push({ run: n + 1, batch: index + 1, error: e.message });
        continue;
      }
      for (const [k, row] of rows.entries()) {
        const item = result.items[k], statsFor = stats.get(row.id);
        const reasons = [];
        statsFor.scores[n] = item.score;
        statsFor.statuses[n] = item.status;
        statsFor.foci[n] = item.focus;
        statsFor.anchors[n] = item.criteria.map(c => c.code).join(',');
        if (item.status !== row.status) reasons.push('status');
        if (item.score < row.range[0] || item.score > row.range[1]) reasons.push('score band');
        if (Boolean(item.conflicts.length) !== Boolean(row.conflicts)) reasons.push('conflict');
        if (!item.improvement || !item.example) reasons.push('action or frame missing');
        const allowed = interview.turns.filter(t => t.id === item.turnId || t.parent === item.turnId);
        const expected = new Map(row.annotations.flatMap(([index,quote,codes]) =>
          codes.split(' ').map(code => [code,{ turn:allowed[index-1].id,quote }])));
        correspondence.expected += expected.size;
        correspondence.observed += item.criteria.length;
        const notes = { run:n+1,id:row.id,missing:[],extra:[],differentEvidence:[] };
        for (const c of item.criteria) {
          const ref = expected.get(c.code);
          if (!ref) { notes.extra.push(c.code); continue; }
          correspondence.sameCheck++;
          if (ref.turn === c.sourceTurnId && (ref.quote.includes(c.quote) || c.quote.includes(ref.quote))) {
            correspondence.sameSourceAndSpan++;
          } else notes.differentEvidence.push(c.code);
          expected.delete(c.code);
        }
        notes.missing = [...expected.keys()];
        if (notes.missing.length || notes.extra.length || notes.differentEvidence.length) {
          correspondence.review.push(notes);
        }
        for (const anchor of [...item.criteria, ...item.conflicts]) {
          const source = allowed.find(t => t.id === anchor.sourceTurnId);
          if (!source?.answer.text.includes(anchor.quote)) reasons.push('incorrect quotation');
          quotes++;
        }
        if (reasons.length) failures.push({ run: n + 1, id: row.id, reasons });
      }
    }
    for (const [a, b, relation] of comparisons) {
      const diff = stats.get(a).scores[n] - stats.get(b).scores[n];
      if (relation === 'same' ? !(Math.abs(diff) <= (mock ? 0 : 5)) : !(diff > 0)) {
        failures.push({ run: n + 1, pair: [a, b], relation });
      }
      pairChecks++;
    }
  }
  const results = [...stats.values()].map(stat => {
    const values = stat.scores.filter(Number.isFinite);
    const range = values.length === runs.length ? Math.max(...values) - Math.min(...values) : null;
    if (range === null || range > (mock ? 0 : 5)) failures.push({ id: stat.id, reason: 'repeat range' });
    return { id: stat.id, range, scores: stat.scores, statuses: [...new Set(stat.statuses)],
      focusVariants: new Set(stat.foci).size, checkSetVariants: new Set(stat.anchors).size };
  });
  return { mode: mock ? 'synthetic-annotation-replay' : 'supplied-offline-responses',
    cases: cases.length, runs: runs.length, pairChecks, quotes, correspondence, failures, results };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , flag, path] = process.argv;
  if (flag === '--prompts') {
    console.log(JSON.stringify(batches().map(({ interview }) => groundedInput(interview)), null, 2));
  } else {
    if (flag && flag !== '--replay') throw Error('Offline options: --prompts or --replay FILE');
    const report = evaluateCorpus(flag ? JSON.parse(readFileSync(path, 'utf8')).runs : undefined);
    console.log(JSON.stringify(report, null, 2));
    if (report.failures.length) process.exitCode = 1;
  }
}
