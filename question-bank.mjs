import { randomInt } from 'node:crypto';
import { APPLICATION_BANK, APPLICATION_VERSION } from './application-questions.mjs';

const INTERVIEW_VERSION='airlines-20261208-v1';
export const BANK_VERSION=APPLICATION_VERSION;
export const AIRLINES={KE:'대한항공',OZ:'아시아나항공','7C':'제주항공',LJ:'진에어',RS:'에어서울',BX:'에어부산',ZE:'이스타항공',YP:'에어프레미아',EK:'에미레이트',QR:'카타르항공'};
export const SOURCES={
 KE:{url:'https://community.linkareer.com/pass-review/4945382',year:'2025 상반기',kind:'지원자 후기',location:'영어 인터뷰·임원 면접'},
 OZ:{url:'https://m.jobkorea.co.kr/Start/Review/view?C_Idx=80&Ctgr_Code=3',year:'2015 하반기',kind:'지원자 후기',location:'캐빈승무원 인턴 및 남자 승무원 후기'},
 '7C':{url:'https://mint-career.com/15/?bmode=view&idx=92557326',year:'2024 하반기',kind:'교육기관 복원',location:'1차·2차 객실승무원 질문 목록'},
 LJ:{url:'https://www.jobkorea.co.kr/starter/review/view?C_Idx=3063&Ctgr_Code=3&Page=1',year:'2016 상반기',kind:'지원자 후기',location:'2차 객실 승무원 신입 후기'},
 EK:{url:'https://airmappr.com/cabin-crew/interview-questions/emirates',year:'원 출제연도 미확인',kind:'2차 복원 모음',location:'공개 reported 질문; 원 지원자 개별 글 미검증'},
 QR:{url:'https://airmappr.com/cabin-crew/interview-questions/qatar',year:'원 출제연도 미확인',kind:'2차 복원 모음',location:'공개 reported 질문; 원 지원자 개별 글 미검증'}
};
// Short topic paraphrases only; no source answers/frameworks are copied.
const rows={
 KE:[
 ['지원동기','본인을 간단히 소개하고 대한항공 객실승무원에 지원한 이유를 말해 주세요.','승무원 업무 중 본인에게 어려울 것으로 예상되는 점과 준비 방법을 말해 주세요.'],
 ['경험','본인의 강점은 무엇입니까?','본인의 강점 한 가지가 객실 업무에 어떻게 도움이 되는지 경험과 연결해 설명해 주세요.'],
 ['의견','좋아하는 영화나 책을 소개해 주세요.','책이나 영화 속 인물의 선택에 동의하지 않았던 이유를 설명해 주세요.'],
 ['경험','대한항공을 이용한 경험과 불편했던 점을 말해 주세요.','이용했던 서비스의 불편을 직접 개선한다면 무엇을 먼저 확인하겠습니까?'],
 ['상황','바퀴벌레가 나타난다면 어떻게 대응하겠습니까?','예상하지 못한 상황으로 승객이 불안해할 때 무엇을 확인하고 어떻게 안내하겠습니까?']
 ],
 OZ:[
 ['경험','본인의 단점 한 가지를 말해 주세요.','단점 때문에 팀 활동에 어려움이 생긴 경험과 이후 바꾼 행동을 말해 주세요.'],
 ['의견','서비스란 무엇이라고 생각합니까?','고객이 원하는 것과 제공 가능한 서비스가 다를 때 좋은 서비스는 무엇이라고 생각합니까?'],
 ['경험','서비스 직무와 관련된 경험을 소개해 주세요.','고객의 필요를 먼저 알아차리고 행동했던 경험을 말해 주세요.'],
 ['지원동기','아시아나항공에 지원한 이유를 말해 주세요.','본인의 준비 경험을 아시아나항공에서 맡고 싶은 객실 업무와 연결해 주세요.'],
 ['경험','주변 친구들은 본인을 어떻게 평가합니까?','동료에게 받은 개선 의견을 실제 행동으로 옮긴 경험을 말해 주세요.']
 ],
 '7C':[
 ['지원동기','제주항공에 지원한 이유를 말해 주세요.','제주항공 승무원이 된다면 어떤 정보를 확인해 지인에게 회사를 소개하겠습니까?'],
 ['의견','안전과 서비스 중 무엇이 더 중요하다고 생각합니까?','서비스 요청과 안전상 주의가 충돌하는 상황에서 어떤 기준으로 판단하겠습니까?'],
 ['의견','최근 읽은 다른 항공사 관련 기사를 소개해 주세요.','항공 관련 기사에서 사실과 본인의 의견을 어떻게 구분하고 서비스 개선에 활용하겠습니까?'],
 ['의견','제주항공과 다른 항공사의 차이를 설명해 주세요.','항공사를 선택하는 기준이 다른 두 고객에게 어떤 정보를 각각 확인해 안내하겠습니까?'],
 ['지원동기','면접을 마치기 전에 하고 싶은 말을 해 주세요.','앞선 답변에서 충분히 설명하지 못한 준비 경험 한 가지를 직무와 연결해 주세요.']
 ],
 LJ:[
 ['상황','다른 승무원도 있는데 승객이 본인에게만 계속 도움을 요청한다면 어떻게 대응하겠습니까?','한 승객의 반복 요청을 처리하는 동안 다른 승객도 도움을 요청하면 어떻게 하겠습니까?'],
 ['지원동기','본인의 전공과 다른 승무원 직무를 선택한 이유는 무엇입니까?','전공에서 배운 방법을 승무원 업무에 적용한다면 어떤 점을 활용하겠습니까?'],
 ['의견','외국인에게 한국의 관광지를 추천한다면 어디를 소개하겠습니까?','시간과 관심사가 다른 두 여행객에게 관광 정보를 어떻게 다르게 안내하겠습니까?'],
 ['경험','서비스직에서 일해 본 경험을 말해 주세요.','서비스 경험 중 동료에게 업무를 인계하고 해결 여부를 확인한 경험을 말해 주세요.'],
 ['경험','본인만의 강점을 말해 주세요.','팀이 바쁜 상황에서 본인의 강점으로 도움을 준 경험을 말해 주세요.']
 ],
 EK:[
 ['경험','직장에서 어려운 상황을 해결한 경험을 말해 주세요.','사람이 부족한 상황에서 팀의 업무 순서를 조정했던 경험을 말해 주세요.'],
 ['경험','고객을 위해 기대 이상으로 노력한 경험을 말해 주세요.','시간이나 자원이 제한된 상황에서 고객에게 현실적인 대안을 제공한 경험을 말해 주세요.'],
 ['경험','고객 서비스 경력을 소개해 주세요.','서비스 경험에서 배운 행동 중 새로운 팀에서도 활용할 수 있는 것을 말해 주세요.'],
 ['경험','동료와 갈등을 해결한 경험을 말해 주세요.','평소와 다른 방식으로 일하는 동료와 협력해 문제를 해결한 경험을 말해 주세요.'],
 ['경험','여러 일을 동시에 처리했던 경험을 말해 주세요.','동시에 들어온 요청의 순서를 바꾸었던 경험과 판단 근거를 설명해 주세요.']
 ],
 QR:[
 ['지원동기','카타르항공에서 일하고 싶은 이유를 말해 주세요.','해외 근무를 준비하며 확인한 점과 아직 보완해야 할 점을 말해 주세요.'],
 ['지원동기','승무원이 되고 싶은 이유를 말해 주세요.','새로운 문화와 업무 방식에 적응하기 위해 어떤 준비를 하고 있습니까?'],
 ['의견','사람·사물·아이디어 중 하나를 선택한다면 무엇이며 그 이유는 무엇입니까?','팀의 새로운 아이디어와 고객의 현재 요구가 다르면 무엇을 먼저 검토하겠습니까?'],
 ['경험','지금까지의 업무 경험을 설명해 주세요.','업무 경험 중 처음 맡은 일을 배우기 위해 질문하고 확인했던 사례를 말해 주세요.'],
 ['지원동기','본인을 소개해 주세요.','자신을 설명하는 강점 하나와 그 강점을 보여 주는 행동을 소개해 주세요.']
 ]
};
export const FOLLOWUP_CANDIDATES={
 KE:['그 강점을 보여준 본인의 행동은 무엇이었습니까?','그 행동이 객실 업무에 도움이 된다고 보는 이유는 무엇입니까?','예상한 어려움이 계속된다면 준비 방법을 어떻게 바꾸겠습니까?'],
 OZ:['그 상황에서 본인이 실제로 한 행동은 무엇입니까?','개선 방법을 선택한 이유는 무엇입니까?','행동이 나아졌는지 무엇으로 확인했습니까?'],
 '7C':['고객에게 안내하기 전에 어떤 정보를 확인하겠습니까?','고객이 다른 기준을 중요하게 생각하면 설명을 어떻게 바꾸겠습니까?','제공할 수 없는 요구가 이어지면 어떤 대안을 제시하겠습니까?'],
 LJ:['승객에게 처음 어떤 말로 요청을 확인하겠습니까?','다른 요청과 우선순위를 어떻게 판단하겠습니까?','동료에게 인계한 뒤 해결 여부를 어떻게 확인하겠습니까?'],
 EK:['팀 전체 행동 중 본인이 직접 한 일은 무엇입니까?','다른 선택지 대신 그 방법을 택한 이유는 무엇입니까?','결과와 다음에 바꾸고 싶은 점을 말해 주세요.'],
 QR:['준비 과정에서 실제로 확인하거나 실행한 일은 무엇입니까?','기대와 실제 근무 환경이 다르면 어떻게 적응하겠습니까?','적응이 어려울 때 어떤 도움을 요청하겠습니까?']
};
const interviewBank=Object.entries(rows).flatMap(([airline,rs])=>rs.flatMap(([category,original,variant],index)=>{
 const family=`${airline}-${index+1}`;
 return [original,variant].map((text,n)=>({id:`bank-v1-${family}-${n}`,text,category,source:SOURCES[airline].url,example:n,
 metadata:{airline,family,kind:n?'variant':'reported',sourceId:airline,sourceYear:SOURCES[airline].year,sourceKind:SOURCES[airline].kind,sourceLocation:SOURCES[airline].location,verifiedAt:'2026-12-08',verification:'public-text-confirmed-not-official',version:INTERVIEW_VERSION}}));
}));
const jejuSource='https://community.linkareer.com/pass-review/3222402';
for(const [id,text,category,airline,family,kind] of [
 ['bank-v1-7C-6-0','제주항공 승무원이 된다면 어떤 장점을 들어 지인에게 회사를 소개하겠습니까?','의견','7C','7C-6','reported'],
 ['bank-v1-7C-6-1','고객이 기대한 서비스와 실제 제공 범위가 다를 때 어떻게 설명하겠습니까?','상황','7C','7C-6','variant'],
 ['bank-v1-LJ-1-2','동료에게 업무를 인계했지만 승객이 다시 본인을 찾으면 어떻게 설명하고 협력하겠습니까?','상황','LJ','LJ-1','variant']
])interviewBank.push({id,text,category,source:airline==='7C'?jejuSource:SOURCES.LJ.url,example:kind==='variant'?1:0,metadata:{airline,family,kind,sourceId:airline==='7C'?'7C-review':airline,sourceYear:airline==='7C'?'2024 상반기':'2016 상반기',sourceKind:'지원자 후기',sourceLocation:airline==='7C'?'실무면접 실제 질문':'객실승무원 역할극',verifiedAt:'2026-12-08',verification:'public-text-confirmed-not-official',version:INTERVIEW_VERSION}});

// Append new editions without changing existing interview snapshots or re-seeding old rows.
export const BANK_EDITIONS=[
  {version:INTERVIEW_VERSION, questions:interviewBank, candidates:FOLLOWUP_CANDIDATES},
  {version:APPLICATION_VERSION, questions:APPLICATION_BANK}
];
export const BANK=BANK_EDITIONS.flatMap(edition=>edition.questions);
export const BANK_OPTIONS=Object.fromEntries(Object.keys(AIRLINES).map(airline=>{
  const count=APPLICATION_BANK.filter(q=>q.metadata.airline===airline).length;
  return [airline,{
    ...(Object.hasOwn(SOURCES,airline) ? {mixed:5,past:5,variant:5} : {}),
    ...(count ? {application:count} : {})
  }];
}));
export function shuffled(xs){const a=[...xs];for(let j=a.length-1;j>0;j--){const k=randomInt(j+1);[a[j],a[k]]=[a[k],a[j]];}return a;}
export function selectBank(questions,airline,style,count=5){
 if(style==='application')return questions.filter(q=>q.metadata?.airline===airline &&
   q.metadata.kind==='application' && q.metadata.verification==='course-material-not-official');
 const pool=questions.filter(q=>q.metadata?.airline===airline && q.metadata.verification==='public-text-confirmed-not-official');
 const families=shuffled([...new Set(pool.map(q=>q.metadata.family))]);
 const kinds=style==='mixed'?shuffled(['reported','reported','reported','variant','variant']):Array(count).fill(style==='past'?'reported':'variant');
 return families.slice(0,count).map((f,n)=>shuffled(pool.filter(q=>q.metadata.family===f && q.metadata.kind===kinds[n]))[0]).filter(Boolean);
}
