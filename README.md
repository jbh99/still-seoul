# 아직서울 (Still Seoul)

밤 9시 이후, 지금 열려 있고 청년이 모이는 곳만 남은 시간과 함께 보여 주는 서울 야간 지도.
2026 서울 야간경제 활성화 해커톤(주제 03 청년라이프&홍보) 팀 "고른 빛 청년"의 초안입니다.

## 실행

Node 18 이상이 필요합니다.

```
npm install
node server.mjs
```

`npm install` 은 추천 기능이 쓰는 Claude SDK를 받습니다. 건너뛰어도 추천을 뺀 나머지 화면은 동작합니다.

브라우저에서 http://127.0.0.1:8797 을 엽니다. 배포본은 https://still-seoul.netlify.app 입니다.

## 인증키

키 없이도 서울 열린데이터광장의 샘플 키로 동작합니다. 다만 항목마다 5건, 동네는 광화문·덕수궁만 나옵니다.
전체를 보려면 `.env.example` 을 복사해 `.env` 로 이름을 바꾸고 값을 채웁니다. `.env` 는 저장소에 올라가지 않습니다.

| 값 | 어디서 받나 | 없을 때 |
|---|---|---|
| `SEOUL_API_KEY` | data.seoul.go.kr 인증키 신청 > 일반 인증키 | 샘플 키로 동작 |
| `SEOUL_METRO_KEY` | data.seoul.go.kr 인증키 신청 > 실시간 지하철 인증키 (일반 인증키와 다름) | "지금 들어오는 열차"만 빠짐 |
| `KAKAO_JS_KEY` | developers.kakao.com 앱의 JavaScript 키. 그 키의 JS SDK 도메인에 `http://127.0.0.1:8797` 등록, 제품 설정에서 카카오맵 사용 ON | 평면 지도가 OpenStreetMap으로 표시 |
| `ANTHROPIC_API_KEY` | platform.claude.com 의 API Keys | 추천 받기 버튼이 꺼짐 |

Windows에서는 `dev\set_keys.ps1` 을 실행하면 키를 가린 채 붙여넣는 창이 뜨고, 확인한 뒤 `.env` 에 저장합니다.

```
powershell -ExecutionPolicy Bypass -File dev\set_keys.ps1
```

키를 바꾼 뒤에는 서버를 다시 켜야 반영됩니다.

## 지금 되는 것

| 화면 | 쓰는 자료 | 내용 |
|---|---|---|
| 열려 있는 곳 | 서울시 야경명소 정보 (OA-22579), 첫차·막차 정보 (OA-15492), 지하철 실시간 도착정보 (OA-12764) | 운영시간 문장에서 시작·종료 시각을 읽어 "몇 분 남음"으로 정렬. 끝난 곳은 아래로 내림. 곳마다 가까운 역의 방향별 막차와 남은 시간, 첫차를 붙이고, 고른 곳은 그 역에 지금 들어오는 열차까지 보여 줌 |
| 청년이 모인 동네 | 서울시 실시간 도시데이터 (OA-21285) | 20·30대 비율, 혼잡도, 22시 예측 인구, 음식·음료 가맹점 수 |
| 오늘 행사 | 서울시 문화행사 정보 (OA-15486) | 오늘 날짜 행사와 진행 여부 |
| 막차 | 서울교통공사 호선별 첫차·막차 정보 (OA-15492) | 역별 막차 시각과 남은 시간. "내 막차"로 지정하면 위에 계속 표시 |
| 추천 | 위 자료 + Claude API | 지금 열린 곳·행사·동네와 내 막차를 Claude에게 보내 오늘 밤 동선을 최대 3곳 추천받음 |

### 추천에서 고를 수 있는 모델

| 선택 | 모델 | 추론 강도 |
|---|---|---|
| Opus 5.5 high (기본) | `claude-opus-5-5` | high |
| Opus 5.5 medium | `claude-opus-5-5` | medium |
| Opus 5.5 low | `claude-opus-5-5` | low |
| Sonnet 5.5 medium | `claude-sonnet-5-5` | medium |
| Sonnet 5.5 low | `claude-sonnet-5-5` | low |

Claude는 화면이 보낸 후보 목록 안에서만 고르고, 답은 JSON 스키마로 받아 목록과 지도에 연결합니다.
요청마다 Claude API 요금이 듭니다. 안전 분류기가 요청을 거절하면 Anthropic이 권장하는 대체 모델로 다시 시도하도록 켜 두었습니다(`fallbacks: "default"`).

기준 시각은 항상 한국 시각이며, 위쪽 "다른 시각으로 보기"로 밤 시간대를 낮에도 확인할 수 있습니다.
주소 끝에 `?t=22:00` 을 붙이면 그 시각의 모습으로 바로 열립니다.
지도의 "카카오맵 길찾기" 링크는 키 없이도 열립니다.

### 지도 두 가지

| 보기 | 내용 |
|---|---|
| 입체 (기본) | three.js로 그린 서울 모형. 열려 있는 곳마다 기둥이 서고, 기둥 높이가 닫을 때까지 남은 시간입니다(6시간 남으면 가장 높음). 한 시간 안에 끝나는 곳은 빨간 기둥, 끝난 곳은 고리만 남습니다. 청년 동네 탭에서는 높이가 20·30대 비율입니다 |
| 카카오맵 | 카카오맵 JavaScript 지도에 같은 곳을 마커로 표시. 키가 없으면 OpenStreetMap |

입체 지도의 구 경계와 한강은 OpenStreetMap 자료를 `dev/build_geo.mjs` 로 받아 줄인 것(`public/data/seoul.json`)이고, 산과 건물 높이는 2.4배로 과장했습니다. 바닥의 작은 점은 꾸밈이며 자료가 아닙니다.

## 화면

지하철 "나가는 곳" 안내판(노랑 바탕, 검정 글씨)과 역 시간표를 기준으로 잡았습니다.
각 줄은 남은 시간이 먼저 오고 이름이 뒤에 옵니다. 한 시간 안에 끝나는 곳만 빨강으로 표시합니다.
줄 왼쪽의 막대는 입체 지도의 기둥과 같은 값(남은 시간)입니다.
글꼴은 서울시 서체인 서울남산체이며, 받지 못하면 기기 기본 글꼴로 보입니다.

로고는 시계의 밤 9시부터 새벽 1시까지를 노랗게 남긴 원입니다(`public/brand/mark.svg`).
안내판 옆 서울 야경 사진(`public/brand/seoul-night.jpg`)은 실제 촬영본이 아니라 fal의 Seedream 5.5로 만든 이미지이며, 화면 아래에도 그렇게 적어 두었습니다.

## 배포 (Netlify)

화면은 `public/` 그대로, `/api/*` 는 `netlify/functions/api.mjs` 가 받습니다(하는 일은 `server.mjs` 와 같음). 인증키는 Netlify 사이트의 환경 변수에 둡니다.

```
netlify env:import .env
netlify deploy --prod --dir public --functions netlify/functions
```

- 배포 주소를 바꾸면 카카오 디벨로퍼스의 JavaScript 키 > JS SDK 도메인에 새 주소를 추가해야 카카오맵이 뜹니다. 서울 열린데이터와 Claude 키는 주소와 상관없습니다.
- 추천은 요금이 드는 호출이라 한 시간에 30번(`REC_PER_HOUR`)까지만 받습니다. 서버리스에서는 인스턴스마다 따로 세므로 느슨한 제한입니다.
- 상위 폴더에 다른 사이트로 연결된 `.netlify/state.json` 이 있으면 그 사이트로 올라갑니다. `netlify status` 로 연결 대상을 확인하고 `--site` 를 붙이세요.

## 아직 안 된 것

- 가까운 역은 야경명소 자료의 지하철 안내 문장에서 읽습니다(51곳 중 43곳). 행사는 역 정보가 없어 막차가 붙지 않습니다.
- 첫차·막차 원본이 가끔 한 호선을 "자료 없음"으로 돌려줍니다. 그때는 그 호선의 막차가 잠시 빠졌다가 1분 뒤 다시 받습니다.

- 입체 지도는 WebGL이 필요합니다. 그리지 못하는 기기에서는 평면 지도만 나옵니다.
- 방문 인증, "밤 카드" 공유, 영문판은 없습니다.
- 추천은 장소 사이 이동 시간을 계산하지 않습니다(이동 경로 자료를 아직 붙이지 않음).
- 공휴일은 평일로 계산합니다.
- 운영시간은 자유 문장에서 읽어 낸 값이라 틀릴 수 있어, 읽지 못한 곳은 원문을 그대로 보여 줍니다.

## 구조

```
server.mjs        서울 API를 대신 불러 주는 서버 (인증키는 서버에만 둠)
lib/hours.mjs     운영시간 문장 → 시작·종료 시각
lib/recommend.mjs Claude API 추천 (모델·추론 강도 목록, 프롬프트, 답 형식)
dev/set_keys.ps1  인증키 입력 창 (Windows)
dev/build_geo.mjs 입체 지도용 서울 지형 만들기 (OpenStreetMap → public/data/seoul.json)
public/           화면 (index.html, app.js, style.css)
public/night3d.js 입체 지도 (three.js)
netlify.toml, netlify/functions/api.mjs   Netlify 배포용 설정과 함수
public/brand/     로고, 안내판 사진
public/vendor/    leaflet, three
test/             운영시간 읽기 테스트 (node --test)
```

## 자료 출처

서울 열린데이터광장(서울특별시). 평면 지도는 카카오맵 또는 OpenStreetMap 타일, 입체 지도의 구 경계와 한강은 © OpenStreetMap 기여자(ODbL) 자료입니다.
라이브러리는 three.js(MIT)와 Leaflet(BSD-2-Clause), 글꼴은 서울남산체(서울특별시)입니다.
