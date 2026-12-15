// Notion §8 takes precedence. §9 defaults are provisional, not final policy.
export const POLICY = Object.freeze({
  version: 'prototype-9.2-v1', language: 'ko', questionCount: 5,
  followupsPerQuestion: 1, timeLimitSeconds: null,
  rubricVersion: 'draft-25-25-20-30-v1', rubric: [25, 25, 20, 30],
  consentScope: 'new-interviews-in-current-consent-epoch',
  hiddenVisibleToAuthorizedProfessor: true,
  disclaimer: '학생 연습용 참고 평가입니다. 합격 예측이나 공식 성적이 아닙니다. 평가 기준은 교수자 검토 전 임시 기준입니다.',
  retentionNotice: '내 목록에서 숨겨도 서버에는 보관됩니다. 관리자는 전체 자료에 접근하며, 권한이 유효한 담당 교수자의 열람·피드백·활동 집계도 유지됩니다. 보관기간·탈퇴·법적 삭제 요청 처리는 아직 확정되지 않았습니다.'
});
export const EXAMPLES = [
  ['자기소개', '본인의 강점이 항공서비스 업무에 어떻게 도움이 되는지 경험과 함께 소개해 주세요.'],
  ['고객 응대', '불만을 가진 고객을 응대한 경험과 그때의 행동을 설명해 주세요.'],
  ['협업', '팀원과 의견이 달랐던 상황을 어떻게 해결했나요?'],
  ['상황 판단', '여러 고객이 동시에 도움을 요청한다면 어떻게 우선순위를 정하겠습니까?'],
  ['성장', '실수했던 경험과 이후 달라진 행동을 이야기해 주세요.']
];
// Stored per interview. Old records retain POLICY and their original grading.
export const EVIDENCE_VERSION = 'type-aware-grouped-zero-v2';
export const BANK_POLICY=Object.freeze({...POLICY,version:'airline-bank-v1',followupsPerQuestion:3,
  rubricVersion:EVIDENCE_VERSION,evaluationUnit:'root-group',unansweredScore:0});
