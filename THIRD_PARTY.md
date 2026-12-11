# 배경 처리 의존성과 에셋

- `@mediapipe/tasks-vision` **1.3.0**, Apache-2.0. 사용자 승인 후 고정 버전 설치. package-lock.json으로 무결성 고정. npm 패키지 LICENSE/NOTICE를 보존한다.
- Selfie Segmenter float16 모델: Google 공식 `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`에서 다운로드한 파일을 저장소에 고정했다. SHA256: `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b`.
- 모델 라이선스: [Google 모델 카드](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Selfie%20Segmentation.pdf), Apache-2.0. 라이선스 사본 `public/models/LICENSE-Apache-2.0.txt`.
- 사용 API: [Google Image Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter?tab=Web). 브라우저 내 모델 실행, 모델·WASM은 동일 서비스에서 제공. 외부 분석 서버에 영상 전송하지 않는다.
- 1.3.0 SDK가 외부 사용 통계 endpoint를 호출하려는 동작을 브라우저 검사에서 관찰했다. `connect-src 'self'` CSP로 차단됨을 확인했고 외부 통신 허용 목록을 확장하지 않았다. SDK 업그레이드 시 재검사한다.
- 기본 배경 3종은 코드로 그리는 색·기하 도형이다. 외부 이미지·폰트·유료 에셋을 복제하지 않았다. 인물 분리 품질과 실제 휴대폰 성능은 별도 검수 대상이다.
- FFmpeg: 사용자가 로컬 의존성 도입 승인. PC에 이미 설치된 실행 파일을 `FFMPEG_PATH`로 사용한다. 바이너리는 이 저장소에 복제·배포하지 않는다. 운영 설치 시 해당 배포본의 라이선스·빌드·보안 업데이트를 확인한다.
