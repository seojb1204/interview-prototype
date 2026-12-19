# MyInterview 운영 기준

현재 버전의 검증 내역과 변경 이력은 [품질 검토](../QUALITY_REVIEW.md)를 기준으로 한다. 이전 버전의 환경 파일이나 프록시 설정을 공용 서버에 덮어쓰지 않는다.

## 저장 영상 분석

1. 배포 전 [의존성 목록](../THIRD_PARTY.md)에서 운영체제에 맞는 MediaPipe 0.10.32 wheel과 두 모델을 받는다. Python 3.12 x86-64에서 `python scripts/prepare-vision.py <캐시경로>`를 실행한다. Windows에서 Linux 번들을 준비할 때는 `--platform linux --target <릴리스>/vision-runtime`을 추가한다. 모델과 라이브러리는 공개 정적 경로 밖에 두고 앱 계정에 읽기만 허용한다.
2. 앱 소스에는 루트의 모든 `.mjs`, `vision-worker.py`, `public/`, package 파일, `scripts/backup.mjs`, `THIRD_PARTY.md`를 포함한다. 잠금 파일과 브라우저 런타임을 대조한다. 서비스 계정으로 FFmpeg와 Python이 실행되고 라이브러리를 읽을 수 있어야 한다. 서버의 환경 변수와 저장소 인증 정보는 분석 프로세스로 전달하지 않는다.
3. 승인된 릴리스에서만 `VIDEO_ANALYSIS_ENABLED=true`를 설정하거나 운영 릴리스의 `vision-runtime/ENABLED` 파일을 포함한다. 명시적인 `false`가 우선한다. `MEDIA_ENABLED=true`, `FFMPEG_PATH`, 기존 비공개 저장소 설정을 사용한다. Python 경로는 기본 `/usr/bin/python3`이며 `VIDEO_PYTHON_PATH`로 지정할 수 있다. 개발 서버는 파일만으로 자동 활성화되지 않는다.
4. 로컬은 실제 자격 증명 없이 `FFMPEG_PATH`, `MI_PYTHON`, Playwright 및 [합성 시험 자료](../THIRD_PARTY.md)를 준비해 `node scripts/offline-qa.mjs --vision --media`를 실행한다. Ubuntu 사용자 systemd에서 `node scripts/classroom-check.mjs --linux-limit --vision --seconds=90` 또는 `--seconds=600`으로 부하 생성기와 임시 SQLite 앱을 분리한다. `--two-rounds`로 첫 회차 분석 도중 두 번째 15명 제출을 겹쳐 검사한다. `MI_LINUX_VISION`은 별도 Linux 번들 경로를 쓸 때만 설정한다. `node scripts/upgrade-camera-check.mjs`는 5f3af88의 합성 기록으로 이전 권한과 재전환을 검사한다.
5. 중지 전 진행 중인 면접·미디어·분석 작업 및 연결을 확인하고 전용 SQLite 백업의 권한, 무결성, 외래키, 표별 건수를 대조한다. 전용 릴리스 링크만 교체한다. 기존 설정과 이전 릴리스는 보존한다. 재시작 후 작업 경로, 파일 해시, `/api/status`의 `videoAnalysis`, 85문항 구성, 인증 진입 및 백업 타이머를 검증한다. 공개 파일은 `node scripts/release-check.mjs --public <전체커밋ID>`로 확인한다.
6. 한 프로세스가 SQLite `visual_jobs`와 임시 디렉터리를 전담한다. 새 영상의 확정된 답변만 등록한다. 저장소 조회 전 시도 횟수를 기록하고, 실패 시 15초와 60초 간격으로 최대 두 번 더 시도한다. 중단 시 이미 소비한 시도 횟수를 유지한다. 네트워크나 모델 장애를 점검할 때는 상태별 건수만 확인하고 재등록·횟수 초기화·과거 영상 일괄 처리를 하지 않는다. 임시 파일은 처리 후와 재시작 시 정리한다.
7. 이상 시 먼저 새 요청과 쓰기를 확인하고 MyInterview만 이전 릴리스로 전환한다. 이전 코드는 새 테이블을 사용하지 않는다. 새 서류 면접이나 보류된 평가의 표시가 구버전에서 제한될 수 있으므로 새 쓰기를 이전 스냅샷으로 덮지 않는다. 롤백 후 새 버전으로 복귀할 때 작업 상태와 접근 범위를 다시 확인한다.

## 2026-12-15 전환 이력

[배포 근거와 제한](../QUALITY_REVIEW.md) · [배포 검사 기록](../docs/quality/deployment-20261215.json)

12월 15일 운영 후보의 Git 기준은 `release/myinterview-20261215`, 커밋은 `f173c91a863578143ffb5f650769fc375f7b9d7b`이다. 운영에서 동설 연동용 설정과 MyInterview 전용 설정을 함께 사용한다. GitHub에 남아 있는 이전 서비스 파일이나 아래 과거 기록으로 공용 설정·프록시·운영 환경 파일을 덮어쓰지 않는다.

## 다음 평가 모델 종료에 대비하기

1. **공지 확인**. 관리자 계정으로 **질문 · 계정 관리 → 채점과 꼬리질문 모델**을 연다. 서버가 [OpenAI 공개 일정](https://developers.openai.com/api/docs/deprecations)을 조회한다. 성공 시 24시간, 오류 시 15분 동안 결과를 재사용한다. 외부로 계정이나 답변을 보내지 않는다. 화면을 열 때 갱신하며 별도 알림은 발송하지 않는다. 미공지는 사용 가능 여부를 보장하지 않는다. 접속·파싱 오류가 있으면 공식 공지를 직접 확인한다.
2. **예비 모델 선정**. 운영 모델은 `gpt-6-luna`다. 현재 등록한 예비 모델은 없다. 단가와 접근 권한, 데이터 처리 조건, Responses API와 구조화 출력 지원을 확인한다. 사용자의 과금·전환 승인을 받은 뒤 합성 자료에서 문항별 점수 편차, 인용, 모순 처리와 실제 꼬리질문 동작을 비교한다. 배포 후 추가 과금 호출 권한은 남아 있지 않다.
3. **목록 등록**. 검증을 통과한 모델 ID만 MyInterview 전용 `AI_FALLBACK_MODELS`에 우선순위 순으로 쉼표로 구분해 넣는다. 빈 값이면 대체 호출을 하지 않는다. 승인된 운영 변경 창에 기존 설정과 DB를 백업하고 진행 중인 면접이 없는 시점에 이 서비스만 재시작한다. 종료가 예고되면 미리 검증한 모델을 `AI_MODEL`로 승격하고 예비 목록에서 이미 종료된 모델을 뺀다. 다음 후보에도 동일한 절차를 적용한다.
4. **오류 대응**. HTTP 404 또는 410과 함께 `model_not_found`, `model_deprecated` 또는 `model_retired`가 확인될 때만 다음 후보로 넘어간다. 예비 모델도 같은 오류가 나면 그다음 후보를 사용한다. 해당 모델은 현재 프로세스에서 제외하며 재시작 시 설정 순서부터 확인한다. 접근 권한 부족도 찾을 수 없음으로 보일 수 있어 관리자에게는 사용 불가로 표시한다. 통신 불안, 응답 시간 초과, 인증·한도·일반 서버 오류에서는 다른 모델로 재과금하지 않는다.
5. **후보 소진**. 채점과 꼬리질문 요청은 멈추며 제출문과 기존 결과는 DB에 남는다. 관리자가 설정과 사용 권한을 복구한 후 학생이 연습 기록에서 재시도한다. 녹음 전사, 음성 분석, 영상 저장은 별도 경로다. 기존 학생 기록을 자동으로 재평가하지 않는다.

## 전환과 복구

- 배포한 앱 파일 38개와 MediaPipe 실행 의존성 7개의 SHA-256은 위 검사 기록에 있다. 운영 프로세스의 실제 경로, 서비스 설정과 권한, 활성 모델을 함께 확인한다. 공개 자산은 `node scripts/release-check.mjs --public f173c91a863578143ffb5f650769fc375f7b9d7b gpt-6-luna`로 검사한다. 이후에는 적용한 커밋과 승인된 모델 ID를 넣는다.
- 전환 전 이전 릴리스 `qa10-20261214-r1`을 유지하고 전용 설정과 코드 사본을 별도로 보존했다. `mock-interview-backup.service`로 2026-12-15 09시 46분 UTC에 새 SQLite 스냅샷을 생성하고 권한·무결성·외래키·11개 테이블 건수를 확인했다. 백업 및 설정은 서버의 전용 비공개 위치에만 둔다. SQLite 백업에 S3 영상 자체는 포함되지 않는다.
- 되돌릴 때는 진행 중인 답변·채점·미디어 전송과 새 쓰기를 먼저 확인하고 현재 상태를 별도로 백업한다. 승인된 작업 창에 MyInterview만 중지하고 검증한 이전 릴리스 링크와 호환 설정을 복구한다. **이전 설정의 `gpt-5-mini`는 종료됐다.** 그대로 복구하면 평가가 작동하지 않는다. v2 기록 열람은 합성 자료로 확인했으며 구버전에서 새 기록을 채점·수정하는 동작은 보장하지 않는다. 새 데이터가 있는 DB를 이전 스냅샷으로 자동 교체하지 않는다.
- 재기동 후 프로세스의 실제 경로, `/healthz` 200, 비로그인 기록 401, `dev=false`, 동설 진입, 전사·평가 설정, `all-new` 범위, DB 무결성, 백업 타이머를 재확인한다. 운영 계정 생성이나 과금 호출을 일반 배포 검사에 넣지 않는다.

아래 내용은 이전 시점의 작업 이력이다.

## 2026-12-12 영상 저장소·교수자 열람 배포 완료

사용자가 다운로드한 전용 S3 연결 JSON을 확인해 SSH 표준입력으로 전달했다. 비밀값은 로그·Git에 저장하지 않았다. 서버 `/etc/mock-interview.env`는 root:root 0600이며 MEDIA_ENABLED=true, PROFESSOR_SCOPE=all-new, FFMPEG_PATH=/usr/bin/ffmpeg, VIDEO_STAGING_PATH=/var/lib/mock-interview/video-staging을 적용했다. 다운로드 원본은 사용자 PC에 남아 있다.

- 활성 릴리스: `/opt/mock-interview/releases/20261212-media1`; 이전 `/opt/mock-interview/releases/20261208-bank1`. S3 실제 검증 후 `media-s3-passed.json`의 파일 해시를 다시 대조하고 활성화했다.
- 신규 안내 확인 면접은 전체 교수자 열람. 과거 면접 6건의 권한·내용·평가와 사용자 역할은 유지. 관리자 1명/교수자 1명/학생 4명의 역할을 변경하지 않았다.
- DB 백업: `/var/lib/mock-interview/backups/before-media-20261212.sqlite` (0600), 설정 백업: `/etc/mock-interview.before-media-20261212.env` (0600). 새 SQLite 테이블 마이그레이션 없음.
- 실제 S3 업로드·동일 바이트 다운로드·교수자 Range·비로그인/타 학생 차단·공개 URL 차단·삭제 검증 통과. 공개 HTTPS/정적파일 해시/카메라 정책/모델/WASM 확인 통과. 상세 재현은 VALIDATION.md.
- 자동 영상 만료·새 서버·유료 요금제 증설은 설정하지 않았다. 영상 저장료는 누적되며 전용 키는 자동 만료되지 않는다. 외부 DB 백업·S3 객체 버전 복구 기능을 추가한 것은 아니다.

복구: 신규 기록이 없다면 서비스를 중단하고 이전 코드 링크와 설정 백업을 복구한 뒤 시작한다. 신규 practice 기록이 생겼다면 DB를 과거 백업으로 덮어쓰지 않는다. 새 코드 유지 상태에서 MEDIA_ENABLED=false/PROFESSOR_SCOPE=assigned로 영상과 권한 확대를 비활성화하고 데이터를 보존한 수정 배포를 한다. 영상 비활성화 시 기존 영상 면접 진행도 영향을 받을 수 있어 안내/복구가 필요하다. 현재 자동 복구는 실행하지 않았고 새 버전이 정상 응답한다.

아래 준비·보류 문구는 배포 전 이력이다.

---

## 2026-12-12 운영 전환 요청 후 준비 상태

사용자가 AWS 영상 저장소 연결·전체 교수자 열람 활성화·배포를 요청했다. 신규 안내 확인 기록 대상 all-new 적용이며 기존 기록은 이전 권한을 유지한다.

- 서버 `/opt/mock-interview/releases/20261212-media1`에 검증본을 준비하고 FFmpeg 설치, npm ci, 문법 검사, 자동 테스트 58개, 운영 DB의 격리 복사본 호환성 검사(기존 면접 6건 보존)를 완료했다. `media-preflight-passed.json`에 파일 해시를 저장했다.
- 현재 링크는 `/opt/mock-interview/releases/20261208-bank1` 그대로다. 운영 DB·환경변수·교수자 권한은 아직 변경하지 않았다.
- 로컬 기본 AWS 프로필/환경변수 및 서버 표준 AWS 프로필에서 사용할 관리 자격증명을 찾지 못했다. SSH 권한은 S3/IAM 생성 권한이 아니다.
- 사용자 본인 AWS 로그인이 필요한 초기 연결은 `setup-video-storage.sh`로 준비했다. AWS CloudShell에서 기존 career-note-prod의 IP를 먼저 확인하고 전용 서울 S3 버킷(모든 공개 접근 차단, AES256, HTTPS 강제)과 해당 버킷 interviews/*에만 Get/Put/Delete 가능한 IAM 사용자를 생성한다. 기존 버킷·서비스 권한은 수정하지 않는다. 계정 권한 부족 시에는 실패하고 상태 파일을 남기므로 반복 실행하지 않는다.
- 키는 CloudShell의 0600 `mock-interview-video.json`에만 기록한다. 다운로드 폴더에 저장 후 서버 0600 환경파일로 연결하며 Git/채팅에 값을 넣지 않는다. 연결 후 임시 사본 정리는 사용자와 확인한다. 최소 권한 키는 자동 만료되지 않으므로 향후 교체 대상으로 관리한다.
- 설정 스크립트는 Linux bash 구문 검사와 모의 AWS로 성공·재실행 차단·잘못된 계정 차단·키 비출력·권한 범위 검사를 통과했다. 실제 S3 생성/접근 검사는 아직 실행하지 못했다.

비용 추정: 서울 S3 Standard 공식 가격 API 기준 첫 50TB는 $0.025/GB·월. 현재 약 2.596Mbps 설정으로 5명×15분×7일이면 약 10GB, 한 달 보관료 약 $0.25. 같은 사용을 한 달 지속하면 누적 약 44GB, 그 전체를 다음 달 보관할 때 약 $1.10/월. 요청·세금·AI 사용료 별도, Lightsail 전송 포함량 초과 시 서울 $0.13/GB 별도. 기존 실제 청구서/남은 전송 포함량은 AWS API 인증 부재로 미확인. 자동 영상 만료/새 서버/요금제 상향은 설정하지 않는다.

---

# 2026-12-12 개선 브랜치 운영 반영 전 조건

현재 로컬 구현·검증만 진행했다. AWS 서버, 운영 DB, 운영 환경변수는 변경하지 않았다.

1. 비공개 S3 버킷·최소 권한 IAM·비용·보관/삭제/백업 범위를 승인받고 실제 업로드/Range 재생/삭제를 시험한다. 공개 버킷과 공개 파일 URL을 사용하지 않는다.
2. 전체 교수자 열람의 적용 시점과 기존 기록 처리 정책을 승인받는다. 구현은 신규 안내 확인 기록만 대상이고 과거 기록은 유지한다.
3. 서버 FFmpeg 설치, `npm ci`, `FFMPEG_PATH`, 영속 경로의 `VIDEO_STAGING_PATH`, `VIDEO_*` 비밀설정, `MEDIA_ENABLED=true`, 필요 시 `PROFESSOR_SCOPE=all-new`를 승인된 배포에서 적용한다. 키는 Git에 저장하지 않는다.
4. SQLite 일관 백업과 별도 테스트 환경 검증 후 배포한다. 실제 사용자 로그인·마이크·실기기·저장소 권한·핵심 흐름을 확인한다. 발음 분석 정확도는 별도 검수한다.

복구: 우선 `MEDIA_ENABLED=false`, `PROFESSOR_SCOPE=assigned`로 신규 기능/권한 확대를 중단한다. 이미 저장한 파일/JSON은 삭제하지 않는다. 음성·타이머 이상은 알려진 이전 릴리스 복구 전에 신규 진행 기록 호환성을 점검한다. 신규 데이터가 생긴 뒤 과거 DB 백업을 덮어쓰면 기록이 유실되므로 자동 DB 롤백은 하지 않는다. 저장소 객체와 DB 참조가 함께 보존되도록 복구한다.

---

# AWS 시험 배포

## 2026-12-08 질문은행 릴리스

배포 완료: `20261208-bank1` 활성화, 운영 질문은행 63개·꼬리 후보 18개 등록. 기존 면접 5건의 답변·결과 보존과 DB 무결성 확인. 공개 HTTPS health 200, 학생 기록 비로그인 401, 개발 로그인·환경파일 404, 공개 app.js SHA256 로컬 검증본 일치. 신규 실제 AI 흐름은 동일 서버의 격리 DB에서 검증했으며 운영 Google 사용자로 새 면접을 생성하지는 않았다.

대상 `/opt/mock-interview/releases/20261208-bank1`, 이전 `/opt/mock-interview/releases/20261207-groq1`. 승인 범위는 질문은행 추가 테이블·문항 등록, 새 항공사 면접의 꼬리질문/묶음 채점, UI와 테스트 및 배포. 계정·교수자 권한·Google·음성 제공자·기존 저장 결과는 유지한다.

배포 전 47개 자동 검사, 비표시 브라우저 흐름, 실제 AI 반복/회귀 호출, 운영 DB 복사본의 마이그레이션과 멱등성 확인. 최종 파일 SHA256을 stage marker에 기록하고 활성화 때 일치 여부를 검사한다. 모의면접 서비스만 중단 후 SQLite 일관 백업, 링크 교체·재시작, 허용 Host 헤더로 상태 검사한다.

배포 직전 백업: `/var/lib/mock-interview/backups/before-bank-20261208.sqlite` (0600). 운영 DB는 별도 `/var/lib/mock-interview/interview.sqlite`를 유지한다. 새로운 표·질문은 추가되며 기존 질문과 면접 본문·결과를 덮어쓰지 않는다.

복구: 새 방식 면접이 아직 없으면 이전 코드로 링크를 되돌릴 수 있다. 새 방식 기록이 생긴 뒤에는 이전 UI가 묶음 결과를 해석하지 못하므로 **DB를 백업으로 덮어쓰지 않는다**. 새 버전을 유지하고 `/etc/mock-interview.env`에 `BANK_ENABLED=false`를 설정한 뒤 모의면접만 재시작하여 새 항공사 면접을 차단한다. 이미 생성된 새 면접의 조회·완료 처리는 유지하고 수정 배포한다. 추가 테이블을 자동 삭제하지 않는다. 완전한 DB 복원은 그 사이 신규 기록 대조 후 별도 운영 판단이 필요하다.

## 현재 상태

- 주소: https://mock-interview.43-200-27-67.sslip.io
- 기존 Lightsail에 별도 계정 `mock-interview`, 포트 `127.0.0.1:4174`, systemd 서비스로 설치.
- HTTPS 정상. 인증서 자동 갱신 모의 시험(`certbot renew --dry-run --no-random-sleep-on-renew`) 성공. 기존 커리어노트·클래스브릿지 외부 health 모두 200.
- 실제 OpenAI 질문·평가·WAV/WebM/MP4 음성 인식 성공. 합성 음성/가상 답변만 사용. `AWS-LIVE-VALIDATION.json` 참고.
- 로컬 및 AWS 자동 검사 37개 통과. Google의 외부 응답은 자동 검사에서 모의 처리하며 실제 Google 로그인 완료를 뜻하지 않음.
- 이메일 허용 목록 없음. Google 인증 성공 사용자는 학생으로 생성하며, `ADMIN_EMAIL` 일치 계정만 최초 관리자 지정.
- **Google 전용 OAuth 연결 완료.** 프로젝트 mock-interview-516908의 사용자 제공 JSON을 검증해 root 전용 환경파일에 저장. Google 로그인 페이지까지 실제 연결 확인. 실제 사용자 계정 선택·동의·성공 콜백은 아직 미검증.

## 2026-12-07 음성인식 Groq 배포

- 현재 release: `/opt/mock-interview/releases/20261207-groq1`. 음성 `TRANSCRIPTION_PROVIDER=groq`, `TRANSCRIPTION_MODEL=whisper-large-v3-turbo`. `GROQ_API_KEY`는 root 전용 환경파일에만 저장.
- 추가 질문·평가는 기존 OpenAI `gpt-5-mini` 유지. 질문·채점 정책, 운영 DB 및 Google 로그인 설정 변경 없음.
- 서버 자동 검사 41개와 분리된 메모리 DB에서 실제 음성 3형식·추가 질문·평가 통합 검사 통과 후 배포. 외부 HTTPS 상태 확인 완료. 상세 결과는 `../VALIDATION.md` 참조.
- 복구: `/etc/mock-interview.before-groq-20261207.env`를 `/etc/mock-interview.env`에 복원(0600 유지), current 링크를 `/opt/mock-interview/releases/20261206-2`로 교체 후 `sudo systemctl restart mock-interview`. DB는 복구·삭제하지 않음.

## Google 설정 — 사용자 생성 및 서버 연결 완료

1. 모의면접 전용 Google Cloud 프로젝트 → Google Auth Platform. 앱 이름 `온보드 모의면접`, 외부 사용자로 설정. 로그인 범위는 openid/email/profile만 사용.
2. Clients → 웹 애플리케이션 → `mock-interview`. 승인된 리디렉션 URI는 아래와 정확히 일치해야 함. JavaScript 원본은 서버 OAuth 방식에서 필요하지 않음.

   `https://mock-interview.43-200-27-67.sslip.io/auth/google/callback`

3. 이메일 사전 등록 없이 로그인할 수 있도록 대상/게시 설정 확인. JSON을 PC 다운로드 폴더에 저장. 비밀값은 채팅·GitHub에 입력하지 않음.

서버 환경파일에 두 Google 변수를 추가하고 **모의면접만** 재시작 완료. 실제 Google에서 발급된 응답의 서명/audience/nonce를 검사해야 세션 발급됨. 검증용 가짜 Google 계정이나 우회 로그인은 운영에 추가하지 않음.

## 서버 파일

- 소스: `/opt/mock-interview/releases/20261206-1`, 현재 링크 `/opt/mock-interview/current`
- Node: `/opt/mock-interview/node/bin/node` (24.22.1, 공식 다운로드 체크섬 검증)
- 비밀 환경파일: `/etc/mock-interview.env`, root:root 0600. Git/공개 배포 파일에서 제외.
- DB: `/var/lib/mock-interview/interview.sqlite`, 전용 사용자 디렉터리 0700. 배포 디렉터리와 분리.
- 원본 음성 보관 미선택 시 Nginx 업로드 임시파일을 쓰지 않도록 `proxy_request_buffering off`. 앱은 메모리에서 처리하며 선택된 원본만 DB에 저장.
- systemd MemoryMax=256M. 프로세스 격리·자동 재시작. 서버 전체 장애를 격리하는 별도 VM은 아님.
- HTTPS는 sslip.io 시험 DNS와 Let's Encrypt 사용. 무료 DNS 제공자에 의존하며 장기 주소 보장은 아님.

## 검증 범위

- HTTPS / 및 /healthz 200, 비로그인 기록 조회 401, 개발 로그인 404, /.env 404.
- 상태에서 dev=false, OpenAI·Google 설정 확인. /auth/google → Google 인증 서버 302 → Google 계정 로그인 페이지 200. 콜백 주소·PKCE S256·nonce·Secure/HttpOnly/SameSite 쿠키 확인. 잘못된 state/code 콜백 400. GOOGLE-VALIDATION.json 참고.
- 동시에 health 5건 모두 200. 이는 5명 실제 녹음/평가 동시 부하 검증이 아님.
- AWS 임시 DB에서 실제 추가 질문·평가·세 가지 음성 형식 인식, 원본 미보관, 평가 재요청 중복 호출 방지 확인.
- 운영 서비스 재시작 후 health 200. 실제 답변 재시작 보존은 자동 SQLite 회귀 검사로 검증.
- 실제 Google 사용자 로그인, 스마트폰 마이크/권한, 가청 질문 재생은 아직 미검증. 브라우저 화면 조작 없음. 이메일 허용 목록은 앱에 없지만 Google 대상/게시 설정이 다른 계정 로그인을 허용하는지는 실제 계정으로 확인해야 함.

## 백업·복구

- `mock-interview-backup.timer` 매일 실행. WAL을 포함하는 SQLite backup API로 일관된 사본 생성 후 무결성 검사.
- 서버의 `/var/lib/mock-interview/backups`에 0600 저장. 실제 운영 DB의 최초 백업/무결성 확인 성공.
- 가상 데이터의 WAL 백업 → 원본 수정 → 별도 DB 복구 → 백업 당시 답변 유지 검사 통과.
- 이것은 동일 서버 내 백업. 서버 전체 손실에 대비한 외부 암호화 백업과 다름. 자동 삭제/일주일 후 데이터 삭제는 설정하지 않음.
- 코드 되돌리기: 이전 검증 release로 current 링크 교체 후 모의면접 서비스만 재시작. DB는 삭제하지 않음.
- 시험 공개 중단: `sudo systemctl stop mock-interview`. 필요 시 전용 Nginx 사이트만 비활성화하고 `nginx -t` 성공 후 reload. 기존 두 서비스 설정은 유지.

## 공식 참고

- [Google 서버 OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)
- [sslip.io 시험 DNS 및 HTTPS](https://sslip.io/)
- [AWS Lightsail Nginx](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-quick-start-guide-nginx.html)

## AI 자동 전송 정책 변경

사용자 요청으로 별도 외부 AI 동의 체크 없이 추가 질문·평가·음성 인식 요청 시 자동 전송합니다. 화면에는 OpenAI 전송 안내를 유지합니다. 기존 externalConsent=false 기록도 사용자가 재시도할 수 있으며 과거 동의 이력은 변경하지 않습니다. 교수자 열람 동의와 음성 원본 보관 선택은 그대로 유지합니다. 자동 검사 38개 통과.

## 화면 안내 정리

사용자 지정 범위: 평가 참고/임시 기준 안내, 결과 기준·입력 버전, 보관 안내, 개발·시험 안내, 저장·AI 전송·공개 범위 안내, 지정한 답변 복구/유실 안내 및 종료 평가 설명 삭제. 안내의 화면 표시만 정리하며 서버 평가·기준 기록·권한·음성 보관 선택은 유지. 숨기기 안내 확인창은 제거해 버튼으로 바로 숨김 처리. 주요 6개 화면 HTML 생성 검사, 문법 검사, 자동 테스트 38개 통과. 공개 JS가 로컬 검증본과 일치함을 확인. 실제 화면 조작은 하지 않음. 정적 파일 원자적 교체로 무재시작 배포. 이전 화면 파일은 /opt/mock-interview/app-before-notice-cleanup.js에 보관.
