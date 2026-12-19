// Applied after citation validation. Reused evidence can legitimately support
// several checks. Withhold a number only for an extreme cross-dimension match.
export function repeatedEvidence(item) {
  if (item?.status !== 'answered' || !Array.isArray(item.criteria) || item.criteria.length < 12) return false;
  const quotes = new Map();
  for (const {quote,code} of item.criteria) {
    const key = quote?.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
    if (!key || !/^[IESJ][1-4]$/.test(code)) continue;
    const codes = quotes.get(key) || new Set();
    codes.add(code);
    quotes.set(key,codes);
    if (codes.size >= 12 && new Set(Array.from(codes, c => c[0])).size === 4) return true;
  }
  return false;
}

// Also project historical results on read. Do not change old grades in SQLite,
// substitute zero, or silently average only the remaining items.
export function reviewScores(result) {
  if (!Array.isArray(result?.items) || result.reviewRequired) return result;
  const suspect = result.items.filter(repeatedEvidence);
  if (!suspect.length) return result;
  return {
    ...result, score:null, reviewRequired:true, practiceTurnId:suspect[0].turnId,
    summary:'서로 다른 평가 항목에 같은 인용문이 반복됐습니다. 답변과 평가 근거를 함께 확인해 주세요.',
    items:result.items.map(f => !suspect.includes(f) ? f : {
      ...f, score:null, scores:[null,null,null,null], strength:'', reviewRequired:true,
      improvement:'같은 인용문이 여러 기준을 실제로 뒷받침하는지 확인해 보세요.'
    })
  };
}
