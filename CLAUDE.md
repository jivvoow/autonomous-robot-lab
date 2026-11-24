# CLAUDE.md

Claude Code 세션에서 이 저장소를 작업할 때 따르는 지침입니다.

## 프로젝트

**Autonomous Robot Lab** — 브라우저 기반 3D 경로 탐색 시뮬레이션 & 관제 대시보드. 취업 포트폴리오용 개인 프로젝트.

- 사용자가 모든 중요한 의사결정을 내린다. Claude는 제안하고 구현을 돕는다.
- 요청하지 않은 기능을 임의로 추가하지 않는다. 현재 Phase 범위를 벗어나는 기능은 구현하지 않는다.
- Three.js를 물리 기반 로봇 시뮬레이터로 과장하지 않는다. 현재 범위는 "격자 기반 경로 탐색 + 가상 로봇 이동 시각화"다.
- 실제로 구현·학습하지 않은 AI/ML 기능을 있는 것처럼 설명하지 않는다.

## 기술 스택

React 19 · TypeScript (strict) · Vite · Three.js · React Three Fiber · Tailwind CSS v4 · oxlint

- **Vitest**: Phase 2에서 격자 지도·좌표 변환 로직과 함께 도입한다.
- **@react-three/drei**: 사용자가 기술 스택으로 확정했다. 실제로 쓰는 시점(Phase 2 카메라 조작, `OrbitControls`)에 설치한다.
- **Zustand**: 여러 컴포넌트가 공유하는 시뮬레이션 상태가 실제로 생길 때만 도입한다. 그 전에는 React 기본 상태를 쓴다.
- 그 밖의 라이브러리: 직접 구현 대비 이점이 분명할 때만, 사용자와 합의 후 도입한다.
- Python / FastAPI / ROS 2 / Webots는 후속 단계에서 필요성이 생겼을 때 검토한다. 지금은 설치하지 않는다.

### 비용 제약

유료 API, 유료 에셋, 유료 DB/서버, 클라우드 의존 서비스 사용 금지. 무료 오픈소스만 사용하며 로컬 실행 가능해야 한다.

## 명령어

```bash
npm run dev        # 개발 서버 (http://localhost:5173)
npm run typecheck  # tsc -b
npm run lint       # oxlint
npm run build      # tsc -b && vite build
npm test           # vitest run
```

> Windows: 터미널 경로가 소문자 드라이브(`c:\...`)이면 Vitest가 두 번 로드되어 "failed to find the current suite" 오류가 난다. 대문자 `C:\...` 경로에서 실행한다.

## 폴더 구조

```
src/
├── App.tsx        # 레이아웃: 전체 화면 3D 캔버스 + UI 오버레이
├── index.css      # Tailwind + 디자인 토큰 (@theme)
├── map/           # 순수 TS: coordinates.ts(격자↔월드 좌표, GRID 20×20·0.5m), gridMap.ts(불변 장애물 지도)
├── pathfinding/   # 순수 TS: aStar.ts(8방향, 모서리 가로지르기 금지, octile), minHeap.ts
├── simulation/    # motion.ts(운동학 스텝), route.ts(경로 추종·재탐색 규칙), useSimulation.ts(공유 상태 훅), types.ts
├── scene/         # Canvas, 카메라(CameraRig), 그리드·피킹(FloorGrid), 장애물, 경로선(PathLine), 목적지 마커, palette.ts
├── robot/         # 로봇 모델(RobotPlaceholder), 이동 제어(RobotController)
└── ui/            # 2D 오버레이: TopBar, EditToolbar(모드·일시정지·취소), TelemetryPanel(상태·텔레메트리·이벤트 로그)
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
- 강조색(accent, `#3ddbc3`)은 상태·인터랙션 신호에만 아껴 쓴다.
- 데이터·라벨은 `font-mono`, 작은 대문자 + 넓은 자간.
- UI 오버레이는 캔버스 조작을 막지 않도록 `pointer-events-none`을 기본으로 하고, 조작이 필요한 요소에만 다시 켠다.
- 카드·텍스트·장식을 늘리기보다 정리한다. 모바일(≥390px)과 데스크톱을 함께 확인한다.
- `prefers-reduced-motion`을 존중한다.
- 시각 효과를 위해 알고리즘 동작(경로, 위치, 상태 값)을 왜곡하지 않는다.
- **Humanize UI**: 사용자 승인 후 `.claude/skills/humanize-ui/`에 프로젝트 스킬로 설치했다 (`umitkaanusta/humanize-ui` @29f3eb9, MIT). UI 작업 시 읽고 따른다. 브리프는 **Operational console**: 기존 토큰 유지, 강조색은 상태 신호에만, 값은 mono + tabular-nums, 모션은 거의 없음(최대 120–240ms, `cubic-bezier(.2,.8,.2,1)`). 렌더 스크린샷으로 AI 티 점검(그라데이션·글로우·카드 남발·과한 라운드)을 통과해야 한다. 외부 컴포넌트 라이브러리는 추가하지 않는다.
- 브레이크포인트: 전체 텔레메트리 패널은 `xl`(≥1280px)에서만 고정 표시, 그 아래는 한 줄 요약 + Details 토글(태블릿 폭에서 패널이 격자를 가리기 때문).

## 테스트 원칙

- 핵심 로직(경로 탐색, 격자 지도, 경로 추종 계산)은 Vitest 단위 테스트를 작성한다.
- 테스트 파일은 대상 옆에 둔다: `aStar.ts` ↔ `aStar.test.ts`.
- 경계 케이스(경로 없음, 시작=목적지, 장애물로 막힌 목적지, 맵 경계)를 포함한다.
- 실행하지 않은 테스트를 통과했다고 보고하지 않는다.
- 3D 렌더링 결과는 개발 서버에서 직접(또는 헤드리스 브라우저 스크린샷으로) 확인한다.

## 개발 단계

1. **Phase 1 — 기반 구축** ✅ (Vite/TS/Tailwind/R3F 설정, 기본 씬, 로봇 플레이스홀더, README, CLAUDE.md)
2. **Phase 2 — 3D 시뮬레이션 환경** ✅: 바닥 그리드, 격자 지도, 좌표계 정의, 격자↔월드 좌표 변환, 장애물 추가·제거, 목적지 지정, 카메라 회전·확대, 기본 로봇 이동(직선), Vitest 도입 + 격자·좌표 변환 테스트
   - Orchestrator: 공통 타입·좌표계, 설정, 기본 로봇 이동, 통합, Git
   - Navigation: 격자 지도 자료구조, 좌표 변환, 장애물 관리, 테스트
   - 3D Simulation: 바닥 그리드, 장애물 렌더링, 목적지 마커, 카메라 조작
3. **Phase 3 — 자율주행 알고리즘** ✅: A\*, 장애물 회피 경로, 경로 시각화, 경로 추종 이동, 장애물 변경 시 재탐색, 도착 판단, 경로 없음 처리, 단위 테스트
4. **Phase 4 — 관제 대시보드** ✅: 현재 위치, 목적지, 주행 상태, 이동 거리·시간, 주행 시작/정지, 목적지 재설정, 반응형, Humanize UI 기반 디자인 개선
5. **Phase 5 — 시각적 완성도·최적화**: 환경·로봇 디테일, 이동 애니메이션, 카메라 동작, UI 정리, 렌더링 성능, 번들 분할, 리팩터링, README 보강
6. **Phase 6 — AI·ML 확장 검토**: 강화학습 회피, 규칙 기반 vs 학습 정책 비교, 성공률·충돌·거리 분석 (실제 학습 전에는 AI 기능이라 주장하지 않는다)

기능 구현과 UI 개발은 명확히 구분해서 작업한다.

## 현재 상태 · 다음 작업

- **현재:** Phase 4 완료, Phase 5 시작 전 (사용자 확인 대기).
  - 텔레메트리 패널: 상태, 위치(m·셀·heading), 목적지, 주행 거리·시간(일시정지 제외), 남은 거리, 이벤트 로그(최근 8개).
  - 툴바: 목적지/장애물 모드, 일시정지/재개(Space), 취소(Esc). 일시정지는 경로·목적지를 유지하며, 일시정지 중 재탐색해도 일시정지 상태를 유지한다.
  - Phase 3 기능(A\*, 재탐색, 경로 없음 처리)은 그대로.
- **다음:** Phase 5 — 시각 완성도·최적화: 장애물 대비, 로봇 디테일, 웨이포인트 회전 부드럽게, 카메라 동작, 번들 분할(현재 단일 청크 약 1.2MB), 리팩터링, README 보강(스크린샷).
- **알려진 사항:** 프로덕션 번들이 단일 청크 약 1.2MB(gzip 약 320KB) — Phase 5 번들 분할 대상. 장애물 색 대비, 모바일 세로 화면의 평평한 카메라 각도, 로봇 크기, 웨이포인트마다 45° 꺾일 때의 짧은 제자리 회전은 Phase 5 시각 개선 때 재검토. R3F가 `THREE.Clock` deprecation 경고를 콘솔에 출력함(라이브러리 내부, 기능 영향 없음).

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
