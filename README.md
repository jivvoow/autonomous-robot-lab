# Autonomous Robot Lab

**Interactive 3D Robotics Simulation & Navigation Benchmark Platform**

브라우저에서 격자 지도 위의 가상 로봇을 직접 조작하고, 경로 탐색 알고리즘을 시드 고정 실험으로 비교하고, A\*를 모방한 MLP 정책을 학습·평가한 프로젝트입니다. 모든 수치는 실제 실행 기록에서 나왔고, 같은 명령으로 다시 만들 수 있습니다.

**Live demo: <https://autonomous-robot-lab.vercel.app/>** (노트북·데스크톱 브라우저, 1280×720 이상, 설치 불필요)

![Simulation: MLP policy가 장애물을 돌아 목적지로 주행하는 장면](docs/images/simulation.png)

> **Scope:** 물리 기반 로봇 시뮬레이터가 아닙니다. 범위는 **격자 기반 경로 탐색 + 속도 제한이 있는 운동학적 로봇 이동 시각화**입니다. 동역학, 센서 노이즈, 충돌 물리는 시뮬레이션하지 않으며, Three.js는 렌더링에만 씁니다.

---

## Highlights

| 주제 | 결과 |
| --- | --- |
| **A\* vs Dijkstra** | 도달 가능한 지도 512개 모두에서 A\*가 최적 경로를 찾았고, 확장 노드는 Dijkstra의 **9.7%**, 계획 시간은 **23.5%**(지도별 비율의 중앙값) |
| **Weighted A\*** | w = 1.5 → 3에서 확장 노드는 A\* 대비 0.70 → 0.62로 줄고, 최적이 아닌 경로 비율은 42.4% → 55.3%로 증가 |
| **Imitation learning** | 주변 11×11칸만 보는 MLP 정책의 test 도착 성공률 **82.8%** [79.2, 85.9], 같은 관측의 greedy 기준선보다 **+16.0%p** |
| **Generalization (OOD)** | 학습하지 않은 100×100 지도 57.8%, 장애물 밀도 40% 지도 37.0% |
| **Browser = offline evaluation** | 브라우저 Simulation의 MLP·A\* 계획이 오프라인 평가와 val 504개 에피소드에서 완전히 일치 (테스트로 고정) |

괄호 안은 95% 신뢰구간입니다. 계산 시간은 한 PC에서 한 번 실행해 잰 상대 비교입니다.

## What It Does

화면은 세 가지이고, 상단 내비게이션으로 전환합니다.

| View | 내용 |
| --- | --- |
| **Simulation** | 칸을 클릭해 목적지·장애물을 지정하면 로봇이 선택한 `Planner`(A\* 또는 MLP policy)로 경로를 계획해 주행합니다. 장애물이 바뀌면 재탐색하고, 관제 패널에 상태·위치·주행 거리·재탐색 횟수·이벤트 로그가 표시됩니다. 모든 주행은 10 Hz telemetry로 기록되어 JSON/CSV로 내려받을 수 있습니다. |
| **Experiments** | 지도 크기·장애물 밀도·지도 수·알고리즘·seed를 골라 **Web Worker**에서 벤치마크를 실행합니다. `npm run bench`와 같은 실행기를 브라우저에서 돌리며, 결과 파일을 바로 받을 수 있습니다. |
| **Analytics** | 커밋된 Dataset v1 또는 방금 실행한 결과를 필터와 SVG 차트(신뢰구간·데이터 표 포함)로 탐색합니다. 브라우저 집계값은 Python 분석과 유효숫자 6자리까지 교차 검증했습니다. |

![Analytics: Dataset v1의 장애물 밀도별 도달 가능성](docs/images/analytics.png)

## Algorithms & Models

이 프로젝트에는 두 종류의 길찾기 방법이 있습니다. **경로 탐색 알고리즘**은 지도 전체를 보고 경로를 한 번에 계산합니다. **학습 정책**은 로봇 주변만 보고 한 칸씩 다음 방향을 고릅니다.

### Path planning: 지도 전체를 보고 경로 계산

세 알고리즘은 하나의 탐색 코드를 공유하고, 아래 공식에서 가중치 `w`만 다릅니다. `f`가 가장 작은 칸부터 먼저 탐색합니다.

> **f = g + w·h**
> - `g`: 출발점에서 지금 칸까지 실제로 온 거리
> - `h`: 지금 칸에서 목적지까지 남은 거리의 추정값(heuristic). 8방향 이동에 맞는 octile 거리를 씁니다.

| 알고리즘 | w | 작동 방식 | 최단 경로 보장 | 이 프로젝트에서의 역할 |
| --- | --- | --- | --- | --- |
| **Dijkstra** | 0 | 목적지 방향을 고려하지 않고, 출발점에서 가까운 칸부터 사방으로 넓혀 가며 탐색 | ✅ | 다른 알고리즘의 경로가 최적인지 확인하는 정답 기준 |
| **A\*** | 1 | 남은 거리 추정값을 더해 목적지 쪽 칸을 먼저 탐색. 추정값이 실제 거리보다 크지 않아 최적성을 유지 | ✅ | Simulation의 기본 planner, MLP가 따라 배우는 전문가(expert) |
| **Weighted A\*** | 1.5·2·3 | 추정값에 가중치를 곱해 목적지 쪽으로 더 공격적으로 탐색 | ❌ (최대 w배 이내) | 탐색 속도와 경로 품질의 교환 관계 확인 |

- **이동 규칙(공통):** 8방향으로 움직이며 직선 비용은 1, 대각선 비용은 √2입니다. 대각선 이동은 양옆 두 칸이 모두 비어 있을 때만 허용해, 장애물 모서리를 가로지르지 않게 했습니다.
- **비교 조건:** 같은 지도·출발점·목적지에서 비교합니다. 동점일 때 고르는 규칙도 모두 같습니다.
- **실험 결과:** [Benchmark Results](#benchmark-results)에 있습니다. A\*는 Dijkstra와 같은 최단 경로를 찾으면서, 확장한 칸 수는 9.7%(지도별 중앙값)였습니다.

### Learned policies: 주변 11×11칸만 보고 한 칸씩 결정

실제 로봇이 센서로 주변만 보는 상황에 가깝게, 정책은 지도 전체 대신 **로봇 중심 11×11칸**과 **목적지 방향·거리**만 입력으로 받습니다. 출력은 8방향 중 하나입니다. 매 스텝 장애물·지도 밖·모서리 가로지르기 방향은 제외하고 고릅니다(action masking).

| 정책 | 종류 | 작동 방식 | 역할 |
| --- | --- | --- | --- |
| **Greedy baseline** | 규칙 (학습 없음) | 갈 수 있는 칸 중 목적지에 가장 가까워지는 칸 선택 | 학습 효과를 재는 같은 정보 조건의 기준선 |
| **Logistic Regression** | 선형 모델 | 입력 127개에 가중치를 곱해 더한 점수로 8방향 중 하나 선택 | 단순한 학습 모델의 기준선 |
| **MLP 128×64** | 신경망 (은닉층 2개) | 선형 모델보다 복잡한 공간 패턴을 학습 | 최종 선택 모델 (val 최적 행동 정확도 0.945) |

- **학습 방식(Imitation Learning / Behavioral Cloning):** 무작위 지도 수천 개에서 "이 상황에서 A\*는 이 방향으로 갔다"는 예시를 모아, 그대로 따라 하도록 지도학습했습니다. 시행착오로 배우는 강화학습이 아닙니다.
- **A\*와 비교하지 않는 이유:** A\*는 지도 전체를 알기 때문에 정보 조건이 다른 기준선입니다. 학습 효과는 같은 정보를 보는 **MLP와 Greedy의 차이**로 판단합니다.
- **브라우저 실행:** 학습한 가중치를 JSON으로 내보내고, 브라우저에서 TypeScript로 계산합니다. 별도 ML 라이브러리는 쓰지 않습니다.
- **알려진 약점:** 기억이 없어서, 11×11보다 큰 막다른 곳에서는 같은 자리를 맴돕니다(loop). Simulation에서는 이때 `Stuck`으로 멈춥니다.
- **학습·평가 과정과 결과:** [Imitation Learning Policy](#imitation-learning-policy)에 있습니다.

## Data Pipeline

모든 데이터는 seed로 다시 만들 수 있고, 실행 환경(Node 버전, OS, CPU, git commit)과 스키마 버전을 함께 기록합니다.

```
seeded map generator ──► benchmark runner ──► Dataset v1 (CSV/JSON) ──► Python analysis ──► report + figures
        │                                                                                     │
        └──► expert labels (A*, Dijkstra cost-to-go) ──► ml-v1 ──► training (scikit-learn) ──► policy JSON
                                                                                               │
                                     episode evaluation (TS) ◄─────────────────────────────────┘
                                     browser Simulation (same rollout rules)
```

| 데이터 | 만드는 방법 | 내용 |
| --- | --- | --- |
| **Drive telemetry** | 브라우저 수동 주행, 또는 고정 1/60 s 스텝의 결정론적 headless 주행 | 런 요약 + 10 Hz 샘플. `source = manual / auto`로 구분합니다. ([schema](docs/DATA_SCHEMA.md)) |
| **Benchmark Dataset v1** | `npm run bench -- --preset full` | 지도 600개(20·50·100칸 × 밀도 5~40% × 40개), 계획 기록 3,000건, 시간 원시값 30,000개, headless 주행 600회 ([design](docs/EXPERIMENT_DESIGN.md), [data](data/README.md)) |
| **ML dataset ml-v1** | `npm run ml:data` | train 지도 3,000개(샘플 445,440), val 504, test 504, test_ood 300. 지도 seed 단위로 나눕니다. ([dataset](docs/ML_DATASET.md)) |

데이터 품질 원칙은 다음과 같습니다.
- **분리 측정:** 정확성 지표(경로 비용, 확장·생성 노드 수)와 계산 시간을 별도 실행으로 잽니다. 시간은 warm-up 후 배치 반복 측정하고 원시값을 모두 보존합니다.
- **결과 구분:** 경로 없음(정상 결과)과 프로그램 오류를 다른 값으로 기록하고, 실패 사례를 지우지 않습니다.
- **충돌 필드 없음:** 충돌 판정은 구현하지 않았으므로(로봇은 구조적으로 장애물 칸에 들어가지 않음) 충돌 관련 필드를 만들지 않습니다.
- **누수 검사:** ml-v1의 분할 간, 그리고 Dataset v1과의 `map_id` 겹침은 0건입니다. 분할 간 최소 해밍 거리는 20×20에서 24(대칭 변환 포함)입니다. 세 번 생성한 데이터 파일 16개의 SHA-256이 모두 같았습니다.

## Benchmark Results

세 알고리즘은 하나의 탐색 코어(f = g + w·h)를 공유하고 가중치만 다릅니다: Dijkstra(w = 0), A\*(w = 1), Weighted A\*(w = 1.5·2·3). 같은 지도·출발점·목적지·이동 규칙(8방향, 모서리 가로지르기 금지)에서 비교했습니다.

- **A\* vs Dijkstra:** 확장 노드 9.7% [8.6, 11.1], 계획 시간 23.5% [21.4, 26.6]입니다. 이점은 100×100 지도에서 크고, 20×20·밀도 40%에서 작습니다.
- **경로가 없는 지도(88개):** 모든 알고리즘이 같은 수의 노드를 확장했고, A\*는 heuristic 계산 비용 때문에 Dijkstra보다 중앙값 12.0% 느렸습니다.
- **Weighted A\*:** 최대 비용 증가는 30.5%로 이론 상한(w − 1) 안이었고, 20×20에서는 탐색량 절감이 확인되지 않았습니다.
- **Planned vs driven:** 자동 주행 512회에서 실제 이동 거리는 계획 경로보다 중앙값 1.1%(최대 3.2%) 길었습니다.

전체 보고서는 [docs/BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md)에 있습니다(데이터 품질 점검 41개, bootstrap CI, 차트 7개).

## Imitation Learning Policy

A\*가 고른 다음 이동을 지도학습으로 따라 하는 **behavior cloning** 정책입니다. 강화학습이 아니며, 로봇은 지도 전체가 아니라 주변 11×11칸만 봅니다.

### Training
- **Input:** 11×11 local window(121칸, 장애물·지도 밖 = 1) + goal 특성 6개(방향 단위 벡터, 거리, 창 기준 상대 위치, 창 안에 있는지) = 127차원. 지도 전체·거리장·경로는 입력에 넣지 않습니다.
- **Label:** A\*의 다음 행동(8방향). 같은 비용의 최적 행동이 여럿이면 Dijkstra cost-to-go로 구한 **optimal action set**을 함께 기록합니다(상태의 약 24%).
- **Augmentation:** D4 대칭(회전·반사 8가지)
- **Model selection:** scikit-learn으로 학습하고 val로만 골랐습니다. val optimal-action accuracy는 greedy 0.833, logistic regression 0.921, **MLP 128×64 0.945(선택)**입니다.
- **Export:** 모델을 `robot-lab-policy@1` JSON으로 내보내고, TypeScript 순전파와 Python의 출력 차이를 parity fixture로 확인합니다(최대 1.7e-15).

### Evaluation protocol
- **Episode:** 정책을 실제로 한 걸음씩 굴려 목적지 도착 여부를 봅니다. step budget은 3 × 최적 이동 수 + 10입니다.
- **Loop rule:** 결정론적·무기억 정책이 정적 지도에서 같은 칸을 다시 방문하면 영원히 같은 고리를 돌므로, 첫 재방문을 loop 실패로 판정합니다.
- **Pre-registration:** 모델 파일·명령·주 지표·해석 원칙을 [ML_DESIGN §11](docs/ML_DESIGN.md)에 먼저 커밋한 뒤 test·test_ood를 **각 1회만** 실행했습니다. 이후 test 결과를 보고 모델을 고치지 않습니다.

### Results

| 도착 성공률 (도달 가능 에피소드, 95% CI) | test | OOD: 100×100 | OOD: density 40% |
| --- | --- | --- | --- |
| A\* (지도 전체를 앎, 정보 조건이 다른 기준선) | 100% | 100% | 100% |
| **MLP policy (주변 11×11만 봄)** | **82.8%** [79.2, 85.9] | 57.8% [49.7, 65.5] | 37.0% [25.4, 50.4] |
| Logistic Regression (같은 관측) | 71.1% [66.9, 75.0] | 40.1% [32.6, 48.2] | 31.5% [20.7, 44.7] |
| Greedy baseline (같은 관측, 학습 없음) | 66.8% [62.5, 70.8] | 29.3% [22.5, 37.1] | 31.5% [20.7, 44.7] |

- **같은 정보 조건의 비교:** MLP는 greedy보다 test +16.0%p [+12.7, +19.5], 100×100 +28.6%p 높았습니다(에피소드 짝 비교). 밀도 40%에서는 차이를 구분할 수 없습니다.
- **step accuracy와 성공률:** test step accuracy 94.6%가 도착 성공률 82.8%로 이어졌습니다.
- **실패 원인:** 실패는 모두 국소 관측으로 벗어날 수 없는 loop였고, 장애물 밀도 30%와 긴 경로에 몰립니다. 세 정책의 실패 집합이 거의 겹쳐, 무기억·국소 관측 정책의 구조적 한계로 해석했습니다.
- **브라우저에서 확인:** Simulation의 `Planner`에서 `MLP policy`를 고르면 정책이 보는 11×11 관측 창이 바닥에 표시되고, 막다른 곳에서는 `Stuck`으로 멈춥니다. 모델(gzip 약 126 KB)은 처음 선택할 때만 내려받습니다.

자세한 내용은 [ML design](docs/ML_DESIGN.md), [ML dataset](docs/ML_DATASET.md), [ML results](docs/ML_RESULTS.md)에 있습니다.

## Engineering Notes

개발 중 실제로 부딪히고 측정으로 원인을 확인한 문제들입니다. 전체 기록은 [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md)에 있습니다.

| 문제 | 원인 | 해결 |
| --- | --- | --- |
| 번들을 나눴더니 3D 준비가 324 → 494 ms로 **오히려 느려짐** | 3D 청크는 약 95 ms에 다 받았지만, React 19가 **Suspense** 내용 표시를 일부러 늦춤(최대 약 300 ms) | `React.lazy` 대신 일반 상태 갱신으로 모듈을 불러오고 `modulepreload`를 함께 사용. 진입 JS 1,216 → 252 kB, 3D 준비 250 ms |
| 브라우저 실험이 지도당 약 5초 | batch calibration이 탐색 1회 시간을 재는데, 브라우저 타이머(약 0.1 ms)에서 수 µs 탐색이 0으로 읽혀 모든 배치가 상한(10,000회)에 고정. Python 분석에서 발견한 "배치의 39.8%가 목표보다 짧음"도 같은 원인 | 배치를 두 배씩 늘려 목표 시간을 넘는 첫 크기를 쓰도록 변경. 지도당 약 0.14초 |
| 내보낸 telemetry에서 속도 위반(최대 2.15 m/s, 한도 1.2) | 데이터 **validator**가 발견. 도착 콜백이 그 프레임의 시간을 기록기에 반영하기 전에 호출됨 | 프레임 보고를 도착 콜백보다 먼저 하도록 순서 변경, 재수집 데이터 위반 0건 |
| 첫 화면 CSS가 28 → 263 kB | 한국어 글꼴(Plex Sans KR)의 `@font-face` 선언이 첫 화면 CSS에 포함됨 | 한글이 나오는 Experiments·Analytics 청크에서만 글꼴을 불러오도록 이동, 28.7 kB로 복구 |
| 테스트가 3회 중 1회 간헐 실패 | 전수 검사 테스트가 셀×행동마다 `expect`를 호출해 병렬 실행에서 5초 제한 초과 | 위반을 모아 한 번만 단언, 1.7 s → 106 ms |
| GitHub Pages 같은 하위 경로 배포에서 3D 미리 받기 실패 | 직접 만든 Vite 플러그인이 `modulepreload` 주소를 사이트 루트로 고정 | Vite `base` 설정을 따르도록 수정, 하위 경로 빌드에서 전체 흐름 검증 |
| 브라우저 정책이 평가한 정책과 같은지 보장 | 브라우저 계획 코드와 오프라인 평가기가 별도 경로 | val 504개 지도를 seed로 다시 만들어 결과·이동 수·경로 비용이 평가 CSV와 일치하는지 검사하는 테스트 추가 |

## Tech Stack

| 영역 | 기술 |
| --- | --- |
| App | React 19, TypeScript (strict), Vite |
| 3D | Three.js, React Three Fiber, @react-three/drei |
| UI | Tailwind CSS v4, 직접 구현한 SVG 차트, IBM Plex Sans / Mono (로컬 번들) |
| Benchmark | Node + tsx (CLI), Web Worker (browser) |
| Analysis | Python, NumPy, Pandas, Matplotlib, SciPy |
| ML | scikit-learn (CPU 학습), TypeScript 순전파 (추론) |
| Quality | Vitest (359 tests), oxlint |
| Deploy | Vercel (정적 호스팅) |

모든 의존성은 무료 오픈소스입니다. 외부 API·서버·DB 없이 로컬에서 실행되며, 배포된 사이트도 정적 파일만 제공합니다.

## Performance

노트북(Intel i7-1165G7, Iris Xe GPU, 헤드리스 Chrome + 실제 GPU)에서 프로덕션 빌드를 측정했습니다(5회 중앙값). 측정 방법은 [개발 기록](docs/DEVELOPMENT_LOG.md)에 있습니다.

| 항목 | Phase 9 이전 | Phase 9 이후 |
| --- | --- | --- |
| Entry JS | 1,216 kB (gzip 336 kB) | 252 kB (gzip 80 kB) + 3D 청크 972 kB (gzip 259 kB, preload) |
| First paint (로컬 / 10 Mbps) | 240 / 552 ms | 120 / 344 ms |
| 3D scene ready (로컬 / 10 Mbps) | 324 / 644 ms | 250 / 577 ms |
| Frame rate (대기 / 주행) | 60 / 60 fps | 60 / 60 fps (화면 주사율 상한) |
| Draw calls (대기 / 주행) | 21 / 25.7 | 16 / 20.9 |

Phase 10에서 정책 계획 코드와 라틴 글꼴이 추가된 뒤 재측정한 값은 로컬 140 / 290 ms, 10 Mbps 360 / 640 ms 수준입니다.

## Getting Started

**요구 사항:** Node.js 20.19 이상 (개발 환경: Node 24)

```bash
git clone https://github.com/jivvoow/autonomous-robot-lab.git
cd autonomous-robot-lab
npm install
npm run dev          # http://localhost:5173
```

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | 개발 서버 |
| `npm run typecheck` / `npm run lint` | TypeScript 타입 검사 / oxlint |
| `npm test` | Vitest 단위 테스트 |
| `npm run build` / `npm run preview` | 프로덕션 빌드(`dist/`) / 미리보기 |
| `npm run bench -- --preset full` | 벤치마크 실행 → `data/benchmarks/<id>/` (약 2분) |
| `npm run ml:data` | 학습 데이터셋 ml-v1 생성 (약 33초) |
| `npm run ml:eval` | 정책 에피소드 평가 (val. test는 `--final`이 있어야 실행) |

### Reproduce the analysis

Python 분석·학습은 로컬 venv를 씁니다(Windows 기준 경로).

```bash
python -m venv analysis/.venv
analysis/.venv/Scripts/python -m pip install -r analysis/requirements.lock.txt
analysis/.venv/Scripts/python analysis/analyze_benchmark.py     # 벤치마크 보고서 수치·차트
analysis/.venv/Scripts/python ml/train_policy.py               # 학습 → val 선택 → JSON 내보내기
analysis/.venv/Scripts/python analysis/analyze_ml_results.py    # 최종 평가 분석
```

## Controls (Simulation)

| 조작 | 동작 |
| --- | --- |
| **Goal** 모드에서 칸 클릭 | 목적지 설정 → 선택한 `Planner`로 경로 계산 후 주행 |
| **Obstacle** 모드에서 칸 클릭 | 장애물 추가·제거 (주행 중이면 필요할 때 재탐색) |
| 드래그 / 휠 / 우클릭 드래그 | 카메라 회전 / 확대·축소 / 이동 |
| `Planner`: `A*` / `MLP policy` | 경로 계획 방식 선택 (MLP는 처음 선택할 때 모델을 내려받음) |
| `Clear obstacles` | 장애물 한 번에 모두 지우기 |
| `Space` 또는 `Pause` / `Resume` | 일시정지 / 재개 |
| `Esc` 또는 `Cancel` | 목적지 취소 |
| Log 옆 `JSON` / `CSV` | 이번 세션의 주행 기록 다운로드 |

## Project Structure

```
src/
├── map/           # 격자 지도·좌표 변환 (순수 TS)
├── pathfinding/   # 공통 탐색 코어: A*, Dijkstra, Weighted A*, 노드 수 계측 (순수 TS)
├── simulation/    # 운동학 스텝·경로 추종, 재탐색 규칙, 시뮬레이션 상태 훅
├── telemetry/     # 주행 기록 스키마·기록기·headless 주행·내보내기·검증
├── benchmark/     # 지도 생성기, 실행기, 통계, 집계, Web Worker (Node·브라우저 공용)
├── ml/            # 특성·전문가 레이블·데이터 생성, MLP 순전파, 롤아웃·평가, 브라우저 정책
├── scene/, robot/ # 3D 렌더링 (React Three Fiber)
└── ui/            # 내비게이션, 관제 패널, Experiments, Analytics, SVG 차트
scripts/           # npm run bench / ml:data / ml:eval
ml/, models/       # Python 학습 코드·평가 결과, 학습된 정책 JSON + parity fixture
analysis/          # Python 분석 스크립트·결과 표·차트
data/              # Benchmark Dataset v1, ml-v1 명세
docs/              # 스키마, 실험 설계, 결과 보고서, ML 문서, 개발 기록
```

`map/`, `pathfinding/` 같은 로직은 React·Three.js를 import하지 않는 순수 TypeScript라 Node와 브라우저에서 같은 코드를 씁니다. 테스트 파일은 대상 옆에 둡니다(`aStar.ts` ↔ `aStar.test.ts`).

## Documentation

| 문서 | 내용 |
| --- | --- |
| [DATA_SCHEMA.md](docs/DATA_SCHEMA.md) | 주행·벤치마크 데이터 스키마 |
| [EXPERIMENT_DESIGN.md](docs/EXPERIMENT_DESIGN.md) | 벤치마크 실험 설계·재현 방법 |
| [BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md) | 벤치마크 분석 보고서 |
| [ML_DESIGN.md](docs/ML_DESIGN.md) | 모방학습 설계, 평가 사전 고정(§11) |
| [ML_DATASET.md](docs/ML_DATASET.md) | 학습 데이터셋 분석·누수 검사 |
| [ML_RESULTS.md](docs/ML_RESULTS.md) | 최종 평가 결과, 한계, 후속 연구 후보 |
| [DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) | 단계별 작업·결정·해결한 문제 |
| [PORTFOLIO_CASE_STUDY.md](docs/PORTFOLIO_CASE_STUDY.md) | 프로젝트 배경·문제 해결 사례·멀티에이전트 개발 경험 |
| [INTERVIEW_QA.md](docs/INTERVIEW_QA.md) | 기술 질문과 답변 |

## Status

계획한 Phase 1~10을 모두 완료했습니다: 3D 시뮬레이션, A\* 내비게이션, 관제 대시보드, 주행 데이터 수집, 자동 실험 플랫폼, Python 분석, 인터랙티브 분석 대시보드, 성능·완성도, 모방학습 정책. 후속 연구 후보(DAgger, loop 회피, 관측 창 확대 등)는 [ML_RESULTS §10](docs/ML_RESULTS.md)에 제안으로만 정리했습니다. 진행하게 되면 최종 평가에 쓴 test 분할이 아닌 새 데이터셋으로 평가합니다.
