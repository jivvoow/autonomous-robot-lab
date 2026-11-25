# CLAUDE.md

Claude Code 세션에서 이 저장소를 작업할 때 따르는 지침입니다.

## 프로젝트

**Autonomous Robot Lab** — Interactive 3D Robotics Simulation & Navigation Benchmark Platform. 취업 포트폴리오용 개인 프로젝트.

최종 목표는 세 시스템의 연결이다: (A) 3D 자율주행 시뮬레이션(구현됨), (B) 내비게이션 벤치마크 엔진, (C) 실제 실험 데이터 기반 분석 대시보드. B·C는 Phase 5 이후 단계적으로 구현한다.

- 사용자가 모든 중요한 의사결정을 내린다. Claude는 제안하고 구현을 돕는다.
- 요청하지 않은 기능을 임의로 추가하지 않는다. 현재 Phase 범위를 벗어나는 기능은 구현하지 않는다.
- Three.js를 물리 기반 로봇 시뮬레이터로 과장하지 않는다. 현재 범위는 "격자 기반 경로 탐색 + 가상 로봇 이동 시각화"다.
- 실제로 구현·학습하지 않은 AI/ML 기능을 있는 것처럼 설명하지 않는다.

### 데이터 신뢰성 원칙

- 모든 수치는 실제 실행 기록에서 나온다. 측정하지 않은 값, 가짜 통계, 예상치를 결과처럼 쓰지 않는다.
- 랜덤 시드·실행 환경(Node 버전, OS, 코드 버전)·스키마 버전을 기록해 재현 가능하게 한다.
- 정확성 검증(Vitest)과 실행 시간 벤치마크를 분리한다. 시간은 워밍업 후 반복 측정하고 원시값을 보존한다.
- 경로 계산 시간과 로봇 주행 시간을 구분한다. 경로 없음(정상 결과)과 프로그램 오류를 다른 값으로 기록한다.
- 수동 주행(브라우저 조작) 기록과 자동 실험(고정 시간 간격 결정론적 운동학) 기록을 구분한다.
- 충돌 판정은 구현돼 있지 않다(로봇은 구조적으로 장애물 칸에 들어가지 않음). `collision_count` 같은 필드를 만들지 않는다.
- 실패·경로 없음 사례를 지우지 않는다. 제외 기준이 있으면 문서화한다.

## 기술 스택

React 19 · TypeScript (strict) · Vite · Three.js · React Three Fiber · Tailwind CSS v4 · oxlint

- **Vitest**: Phase 2에서 격자 지도·좌표 변환 로직과 함께 도입한다.
- **@react-three/drei**: 사용자가 기술 스택으로 확정했다. 실제로 쓰는 시점(Phase 2 카메라 조작, `OrbitControls`)에 설치한다.
- **Zustand**: 여러 컴포넌트가 공유하는 시뮬레이션 상태가 실제로 생길 때만 도입한다. 그 전에는 React 기본 상태를 쓴다.
- 그 밖의 라이브러리: 직접 구현 대비 이점이 분명할 때만, 사용자와 합의 후 도입한다.
- **tsx**(승인됨): Phase 6에서 Node 기반 `npm run bench` 벤치마크 실행용으로 추가한다. 브라우저 실험은 Web Worker로 돌린다.
- **차트**: SVG로 직접 구현한다. 복잡한 시각화가 필요해지면 그때 라이브러리를 검토한다.
- **Python**(NumPy·Pandas·Matplotlib, 필요 시 SciPy): Phase 7 분석에서 `analysis/`에 로컬 환경으로 도입한다.
- FastAPI / ROS 2 / Webots는 필요성이 생겼을 때 검토한다. 지금은 설치하지 않는다.

### 비용 제약

유료 API, 유료 에셋, 유료 DB/서버, 클라우드 의존 서비스 사용 금지. 무료 오픈소스만 사용하며 로컬 실행 가능해야 한다.

## 명령어

```bash
npm run dev        # 개발 서버 (http://localhost:5173)
npm run typecheck  # tsc -b (app + vite config + scripts/)
npm run lint       # oxlint
npm run build      # tsc -b && vite build
npm test           # vitest run
npm run bench -- --preset quick|full [--seed n] [--save-layouts] [--force]   # Node 벤치마크 (tsx)
```

> Windows: 터미널 경로가 소문자 드라이브(`c:\...`)이면 Vitest가 두 번 로드되어 "failed to find the current suite" 오류가 난다. 대문자 `C:\...` 경로에서 실행한다.

## 폴더 구조

```
src/
├── App.tsx        # 레이아웃: 전체 화면 3D 캔버스 + UI 오버레이
├── index.css      # Tailwind + 디자인 토큰 (@theme)
├── map/           # 순수 TS: coordinates.ts(격자↔월드 좌표, GRID 20×20·0.5m), gridMap.ts(불변 장애물 지도)
├── pathfinding/   # 순수 TS: search.ts(공통 코어 A*/Dijkstra/WA*, 노드 수 계측), aStar.ts(findPath 래퍼), types.ts(인터페이스, Orchestrator 소유)
├── benchmark/     # 순수 TS(Node·브라우저 공용): schema.ts·analytics.ts(계약, Orchestrator 소유), prng, mapGenerator, runner, stats, export, records, validate, aggregate, datasetLoader, benchmark.worker + workerClient
├── telemetry/     # 순수 TS: schema.ts(데이터 스키마, Orchestrator 소유), recorder.ts, driveSim.ts(헤드리스 주행), export.ts, validate.ts, mapSnapshot.ts
├── simulation/    # motion.ts(운동학 스텝·followPath·ROBOT_LIMITS), route.ts(재탐색 규칙), useSimulation.ts(공유 상태 훅 + 수동 주행 기록), types.ts
├── scene/         # Canvas, 카메라(CameraRig), 그리드·피킹(FloorGrid), 장애물, 경로선(PathLine), 목적지 마커, palette.ts
├── robot/         # 로봇 모델(RobotPlaceholder), 이동 제어(RobotController)
└── ui/            # TopBar(뷰 내비게이션), EditToolbar, TelemetryPanel, download.ts, controls.tsx(공용 컨트롤), algorithms.ts(알고리즘 색·라벨 단일 출처), experiments/, analytics/(charts.tsx: SVG 차트)

docs/
├── DATA_SCHEMA.md        # 주행·벤치마크 데이터 스키마
├── EXPERIMENT_DESIGN.md  # 벤치마크 실험 설계·재현 방법
├── BENCHMARK_RESULTS.md  # 분석 보고서 (analysis/ 출력 기반)
└── DEVELOPMENT_LOG.md    # 단계별 작업·결정·해결한 문제

analysis/   # Python 분석: analyze_benchmark.py, results/, figures/, requirements*.txt (.venv는 git 제외)
data/       # 커밋된 데이터셋 (수정 금지, 다시 생성만)
```

시뮬레이션 상태(지도, 목적지, 경로, 진행 인덱스, 주행 상태, 이벤트)는 `useSimulation` 훅에 있다. 매 프레임 바뀌는 값(`poseRef`, `tripRef`)은 ref에 두고, 패널이 10Hz로 샘플링한다.
현재 소비자가 App 한 곳에서 props로 충분해 Zustand는 도입하지 않았다. 컴포넌트 트리가 깊어져 props 전달이 번거로워지면 재검토한다.

## 코딩 컨벤션

- 폴더는 **도메인 기준**으로 나눈다 (components/hooks 같은 종류별 분류 지양).
- `map/`, `pathfinding/`은 **React·Three.js를 import하지 않는 순수 TS**로 작성한다.
- 컴포넌트는 named export (`export function RobotPlaceholder`), `App`만 default export.
- 파일을 불필요하게 잘게 쪼개지 않는다. 빈 폴더·미래용 추상화를 만들지 않는다.
- 3D 좌표 단위는 미터. 로봇 로컬 좌표계에서 **+Z가 전진 방향**, 원점은 바닥면의 차축 중심.
- 격자: 월드 원점 중심, `col`→+X, `row`→+Z, 셀 (0,0)은 -X/-Z 모서리. 변환은 항상 `src/map/coordinates.ts`를 쓴다.
- 로봇 heading은 Y축 회전(rad), Three.js `rotation.y`와 같다 (0 = +Z, π/2 = +X).
- 매직 넘버는 파일 상단의 이름 있는 상수로 둔다.
- 주석은 "왜"를 설명할 때만 쓴다.

## 디자인 시스템

- 다크 테마, 절제된 관제 소프트웨어 톤. **3D 씬이 화면의 주인공**이다.
- 색상·폰트 토큰은 `src/index.css`의 `@theme`이 단일 출처다
  (`base / surface / elevated / line / fg / muted / subtle / accent / warn / danger`).
- 3D 씬 색상은 `src/scene/palette.ts`에 두고, UI 토큰과 겹치는 값은 동기화한다.
- 강조색(accent, 파란색 `#5c8dff`)은 상태·인터랙션 신호에만 아껴 쓴다. 차트의 WA\* 계열은 보라색 `series` 토큰.
- **정체성 구분:** 사용자의 이전 프로젝트(BREACH60: 네온 초록, JetBrains Mono, 대문자+넓은 자간 터미널 스타일)와 겹치지 않게 한다. 초록/청록 강조색, 전면 고정폭 글꼴, 대문자+넓은 자간 라벨을 다시 도입하지 않는다.
- **UI 언어:** Simulation 화면(관제 패널·툴바·로그·상태)은 **전부 영어**(사용자 결정). Experiments·Analytics는 영어/한국어 혼합: 이름·지표명·기술 용어는 영어(Status, A\*, MLP, OOD, seed, 파일명·단위), 설명·안내·버튼 동작·메시지는 자연스러운 한국어. 한글은 IBM Plex Sans KR로 표시되며 고정폭(Plex Mono) 요소에는 한글을 넣지 않는다.
- 글꼴: IBM Plex Sans(기본: 제목·내비게이션·버튼·라벨·캡션, 문장형/Title Case)와 IBM Plex Mono(숫자·좌표·셀 ID·시간·파일명 등 데이터 값만, `tabular-nums`). `@fontsource`로 로컬 번들(OFL-1.1, latin 서브셋).
- UI 오버레이는 캔버스 조작을 막지 않도록 `pointer-events-none`을 기본으로 하고, 조작이 필요한 요소에만 다시 켠다.
- 카드·텍스트·장식을 늘리기보다 정리한다.
- **지원 화면:** 노트북·데스크톱(1920×1080, 1440×900, 1366×768, 1280×720). 모바일 전용 UI와 실기기 테스트는 범위 밖이다(사용자 결정, Phase 9).
- **레이아웃 영역 계약:** 상단 바 56px, 하단 툴바+안내 96px, 오른쪽 텔레메트리 패널 312px(≥1280px). `CameraRig.tsx` 상단 상수와 UI가 이 값을 공유하므로 한쪽을 바꾸면 다른 쪽도 맞춘다.
- `prefers-reduced-motion`을 존중한다.
- 시각 효과를 위해 알고리즘 동작(경로, 위치, 상태 값)을 왜곡하지 않는다.
- **Humanize UI**: 사용자 승인 후 `.claude/skills/humanize-ui/`에 프로젝트 스킬로 설치했다 (`umitkaanusta/humanize-ui` @29f3eb9, MIT). UI 작업 시 읽고 따른다. 브리프는 **Operational console**: 기존 토큰 유지, 강조색은 상태 신호에만, 값은 mono + tabular-nums, 모션은 거의 없음(최대 120–240ms, `cubic-bezier(.2,.8,.2,1)`). 렌더 스크린샷으로 AI 티 점검(그라데이션·글로우·카드 남발·과한 라운드)을 통과해야 한다. 외부 컴포넌트 라이브러리는 추가하지 않는다.
- 차트 색: 알고리즘 색·마커는 `src/ui/algorithms.ts` 한 곳에서 정의한다. Weighted A\*는 차트 전용 `series` 토큰을 쓴다(warn/danger는 상태 색이므로 데이터 계열에 쓰지 않는다).
- 브레이크포인트: 전체 텔레메트리 패널은 `xl`(≥1280px)에서만 고정 표시, 그 아래는 한 줄 요약 + Details 토글(태블릿 폭에서 패널이 격자를 가리기 때문).

## 테스트 원칙

- 핵심 로직(경로 탐색, 격자 지도, 경로 추종 계산)은 Vitest 단위 테스트를 작성한다.
- 테스트 파일은 대상 옆에 둔다: `aStar.ts` ↔ `aStar.test.ts`.
- 경계 케이스(경로 없음, 시작=목적지, 장애물로 막힌 목적지, 맵 경계)를 포함한다.
- 실행하지 않은 테스트를 통과했다고 보고하지 않는다.
- 3D 렌더링 결과는 개발 서버에서 직접(또는 헤드리스 브라우저 스크린샷으로) 확인한다.

## 개발 단계

1. **Phase 1 — 기반 구축** ✅ (Vite/TS/Tailwind/R3F 설정, 기본 씬, 로봇 플레이스홀더, README, CLAUDE.md)
2. **Phase 2 — 3D 시뮬레이션 환경** ✅: 바닥 그리드, 격자 지도·좌표 변환, 장애물 편집, 목적지 지정, 카메라 조작, 기본 이동, Vitest 도입
3. **Phase 3 — 자율주행 알고리즘** ✅: A\*(8방향, 모서리 가로지르기 금지), 경로 시각화, 경로 추종, 재탐색, 경로 없음 처리, 단위 테스트
4. **Phase 4 — 관제 대시보드** ✅: 상태·위치·목적지·주행 거리·시간·남은 거리·**재탐색 횟수**, 이벤트 로그, 일시정지/재개/취소, 반응형, Humanize UI
5. **Phase 5 — 주행 데이터 수집** ✅: 데이터 스키마, 주행 이벤트·위치 기록(샘플링 주기 문서화), 수동/자동 주행 구분, 결정론적 헤드리스 주행, CSV/JSON 내보내기, 데이터 유효성 테스트
6. **Phase 6 — 자동 실험 플랫폼** ✅: 시드 고정 지도 생성기(20×20·50×50·100×100, 장애물 밀도 5~40%), Dijkstra·Weighted A\*, 공통 탐색 인터페이스, `nodes_expanded`/`nodes_generated` 계측, `npm run bench`(Node, tsx), 워밍업·반복 측정, 데이터셋 생성
7. **Phase 7 — 데이터 분석** ✅: Python(Pandas) EDA, 알고리즘·밀도·지도 크기별 비교, 분포·분위수·신뢰구간, 차트, 실제 결과 기반 보고서
8. **Phase 8 — 인터랙티브 분석 대시보드** ✅: Simulation / Experiments / Analytics 화면 분리, 실험 설정·실행(Web Worker), SVG 차트, 필터, CSV 다운로드
9. **Phase 9 — 시각 완성도·성능** ✅: UI 정리, 3D 렌더링 성능, 번들 분할, 애니메이션 품질, 테스트 강화, 포트폴리오 공개 준비
10. **Phase 10 — AI·ML 확장 검토**: 강화학습 정책 vs 규칙 기반 비교 (실제 학습 전에는 AI 기능이라 주장하지 않는다)

기능 구현과 UI 개발은 명확히 구분해서 작업한다.

## 현재 상태 · 다음 작업

- **현재:** Phase 10-5 완료 — 사전 고정(ML_DESIGN §11) 후 test·test_ood 최종 평가 1회 실행(`ml/eval/test`, `ml/eval/test_ood`), 분석·보고서 `analysis/analyze_ml_results.py`·[docs/ML_RESULTS.md](docs/ML_RESULTS.md). **최종 평가가 끝났으므로 ml-v1 test 결과를 보고 모델을 고치지 않는다.** 개선 실험은 새 데이터셋·새 test 분할로만.
  - Phase 10-6 완료: Simulation의 `Planner`(A\* / MLP policy). 정책 모드는 `src/ml/browserPolicy.ts`가 오프라인 평가와 같은 롤아웃 규칙으로 경로를 만들고, 목표 미도달 시 상태 `stuck`. 주행 기록 스키마 1.1.0(`algorithm: mlp_policy`). 한글 글꼴은 Experiments/Analytics 청크에서만 로드(`src/ui/koreanFont.ts`).
  - 3D 장면(three.js·R3F)은 `scene/SimulationScene.tsx` 경계로 별도 청크이며 index.html에서 modulepreload한다. React.lazy/Suspense를 쓰지 않는다(React의 Suspense reveal throttling이 첫 3D 프레임을 ~170ms 늦췄음).
  - 렌더링된 로봇은 `robot/displaySmoothing.ts`의 표시용 자세를 따른다. 텔레메트리·데이터는 항상 `poseRef`(운동학 자세)를 쓴다. 운동학(`simulation/motion.ts`)을 바꾸면 커밋된 데이터셋 재현성이 깨진다.
  - `robot-lab:scene-ready` User Timing 마크로 3D 준비 시점을 측정한다.
- **다음:** 사용자 결정 대기. 후속 연구 후보: 롤아웃 트레이스, DAgger, 반복 회피/기억, 15×15 창 또는 CNN, 고밀도 학습 데이터 — 새 데이터셋·새 test 분할로만.
- **알려진 사항:** 3D 청크는 972 kB(gzip 259 kB)이며 대부분 three.js(565 kB)·React Three Fiber(163 kB)다. 첫 화면에 필요하므로 크기 자체는 줄이지 않았다. 운동학상 45° 꺾임에서의 짧은 제자리 회전은 그대로이고(데이터 일관성), 화면에서만 부드럽게 보간한다. R3F가 `THREE.Clock` deprecation 경고를 콘솔에 출력함(라이브러리 내부, 기능 영향 없음).

## 멀티에이전트 오케스트레이션

메인 세션이 **Orchestrator**를 맡고, 독립적인 작업이 있을 때만 전문 서브에이전트에게 위임한다.
목표는 에이전트 수를 늘리는 것이 아니라 중복을 줄이고 속도와 품질을 함께 높이는 것이다.

- **실행 방식:** Agent Teams는 실험 기능(`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`)이며 현재 환경에서는 꺼져 있다. 따라서 **Subagents**(Agent 도구 + `.claude/agents/`)를 사용한다. 작업 보고에는 어떤 방식을 썼는지, 어떤 에이전트를 실제로 실행했는지를 적는다. 실행하지 않은 에이전트를 실행했다고 보고하지 않는다.

### 역할과 파일 소유권

| 에이전트 | 정의 파일 | 수정 가능 범위 |
| --- | --- | --- |
| Orchestrator (메인) | — | `package.json`, lockfile, 설정 파일, `src/index.css`, `App.tsx`, `main.tsx`, 공통 타입, `src/simulation/`, 문서, Git |
| 3D Simulation | `.claude/agents/3d-simulation.md` | `src/scene/`, `src/robot/` |
| Navigation | `.claude/agents/navigation.md` | `src/map/`, `src/pathfinding/` (+ 테스트) |
| Dashboard | `.claude/agents/dashboard.md` | `src/ui/` |
| Data Engineering | `.claude/agents/data-engineering.md` | `src/telemetry/`, (Phase 6) `src/benchmark/`, `scripts/` (+ 테스트) |
| Data Analysis | `.claude/agents/data-analysis.md` | `analysis/`, `docs/BENCHMARK_RESULTS.md`, `docs/ML_DATASET.md`, `docs/ML_RESULTS.md` |
| ML | `.claude/agents/ml.md` | `ml/`, `models/` (test 분할 접근 금지) |

### 진행 순서

1. Orchestrator가 작업을 나누고 의존 관계를 분석한다.
2. **공통 타입과 인터페이스를 먼저 확정해 커밋한 뒤** 개별 구현을 위임한다.
3. 서로 독립적인 작업만 병렬로 실행하고, 의존 관계가 있는 작업은 순차 실행한다.
4. 병렬 작업에서 파일 충돌이 생길 수 있으면 `isolation: "worktree"`로 실행한다.
5. 위임할 때 범위, 소유 파일, 완료 조건(typecheck/lint/test 통과)을 명시한다.
6. Orchestrator가 결과를 리뷰·통합하고, 전체 typecheck·lint·test·build를 실행한 뒤 커밋·푸시한다.

### 규칙

- 같은 파일을 두 에이전트가 동시에 수정하지 않는다.
- 의존성 추가, 설정 변경, 공통 타입 변경은 Orchestrator만 한다. 서브에이전트는 필요하면 요청만 한다.
- 서브에이전트는 커밋·푸시하지 않는다.
- 파일 몇 개 수준의 작은 작업은 에이전트를 만들지 않고 Orchestrator가 직접 처리한다.
- 동시에 실행하는 전문 에이전트는 최대 3개. 추가 사용량이 예상 이득보다 크면 단일 에이전트로 처리한다.
- Dashboard 에이전트는 UI 작업이 실제로 있을 때만 투입한다.

## Git 작업 규칙

- 작업 시작 시 현재 브랜치, `git status`, 원격 연결(`git remote -v`)을 확인한다.
- 의미 있는 기능 단위로 커밋한다. 거대한 단일 커밋·빈 커밋·커밋 수 늘리기용 커밋 금지.
- **Conventional Commits** 형식: `feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`, `style:`, `perf:`
- 커밋 전 `npm run typecheck`, `npm run lint`, `npm run build` (테스트 도입 후 `npm test`)를 실행한다.
- 검증된 커밋은 자주 푸시한다. 푸시에 실패하면 성공했다고 보고하지 않고, 원인과 필요한 조치를 사용자에게 알린다.
- `.env`, API 키, 토큰 등 민감 정보는 절대 커밋하지 않는다.
- `git push --force`, `reset --hard` 등 파괴적 명령은 사용하지 않는다.
- 다른 사람이 작성한 변경 사항을 임의로 삭제하거나 덮어쓰지 않는다.
- 줄바꿈은 LF로 통일한다 (`.gitattributes`).
