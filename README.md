# Autonomous Robot Lab

격자 지도 위의 3D 로봇을 브라우저에서 조작하고, 경로 탐색 알고리즘을 실험으로 비교하고, A\*를 따라 하는 MLP 주행 정책을 학습·평가한 프로젝트입니다.

**Live Demo:** <https://autonomous-robot-lab.vercel.app/> (노트북·데스크톱 브라우저)

![Simulation: MLP policy가 장애물을 돌아 목적지로 주행하는 장면](docs/images/simulation.png)

> 물리 시뮬레이터가 아니라 **격자 기반 경로 탐색 + 운동학적 로봇 이동 시각화**입니다.

## Highlights

| | 결과 |
| --- | --- |
| **A\* vs Dijkstra** | 지도 512개 모두에서 최단 경로, 탐색 노드는 Dijkstra의 **9.7%** |
| **Imitation Learning** | 주변 11×11칸만 보는 MLP의 test 도착 성공률 **82.8%**, 같은 정보의 Greedy보다 **+16.0%p** |
| **Reproducibility** | seed 하나로 데이터 재생성, 평가 방법을 먼저 고정하고 test는 1회만 실행 |
| **Performance** | 진입 JS 1,216 → **252 kB**, 첫 화면 240 → **120 ms** |

## What It Does

- **Simulation:** 칸을 클릭해 목적지·장애물을 놓으면 로봇이 `A*` 또는 `MLP policy`로 길을 찾아 주행합니다. 주행 기록은 JSON/CSV로 받을 수 있습니다.
- **Experiments:** 지도 크기·장애물 밀도·알고리즘·seed를 골라 브라우저에서 벤치마크를 실행합니다.
- **Analytics:** 실험 결과를 차트로 비교하고 원본 데이터를 내려받습니다.

![Analytics: 장애물 밀도별 도달 가능성](docs/images/analytics.png)

## How It Works

**경로 탐색** — 세 알고리즘이 하나의 탐색 코드(`f = g + w·h`)를 공유하고 가중치만 다릅니다. 8방향 이동, 대각선 √2, 모서리 가로지르기 금지.

| 알고리즘 | w | 특징 |
| --- | --- | --- |
| Dijkstra | 0 | 항상 최단 경로, 탐색량이 많음 (정답 기준) |
| A\* | 1 | 최단 경로를 유지하며 목적지 쪽부터 탐색 (기본 planner) |
| Weighted A\* | 1.5·2·3 | 탐색은 줄지만 최단이 아닌 경로가 42~55% |

**학습 정책** — 지도 전체 대신 로봇 주변 11×11칸과 목적지 방향만 보고 다음 방향을 고릅니다. 무작위 지도 3,000개에서 A\*의 선택을 따라 하도록 학습했습니다(Behavioral Cloning, scikit-learn). 학습한 가중치는 JSON으로 내보내 브라우저에서 TypeScript로 실행합니다.

## Results

| 도착 성공률 (95% CI) | test | 더 큰 지도 (100×100) | 더 빽빽한 지도 (밀도 40%) |
| --- | --- | --- | --- |
| A\* (지도 전체를 앎) | 100% | 100% | 100% |
| **MLP (주변 11×11)** | **82.8%** [79.2, 85.9] | 57.8% | 37.0% |
| Greedy (같은 정보, 학습 없음) | 66.8% | 29.3% | 31.5% |

- A\*는 보는 정보가 달라 우열 비교 대상이 아니며, 학습 효과는 Greedy와의 차이로 판단했습니다.
- 한 칸 단위 정확도는 94.6%였지만 도착률은 82.8%였습니다. 실패는 모두 큰 막다른 곳에서 같은 자리를 맴도는 반복(loop)이었습니다.
- 학습에 없던 밀도 40%에서는 Greedy와 차이를 구분할 수 없었습니다.

자세한 분석: [Benchmark](docs/BENCHMARK_RESULTS.md) · [ML Results](docs/ML_RESULTS.md)

## Engineering Notes

- **번들을 나눴더니 3D가 더 늦게 뜸 (324 → 494 ms):** React 19의 Suspense 표시 지연이 원인이었습니다. 일반 상태로 모듈을 불러오고 `modulepreload`를 써서 250 ms로 줄였습니다.
- **브라우저 벤치마크가 지도당 5초:** 타이머 해상도 때문에 측정 배치가 최대치로 고정됐습니다. 배치를 두 배씩 늘리는 방식으로 바꿔 0.14초가 됐습니다.
- **AI 에이전트 결과 검증:** Claude Code 멀티에이전트로 개발하면서, 수치는 에이전트 보고가 아니라 결과 파일에서 다시 계산해 확인했습니다.

전체 기록: [DEVELOPMENT_LOG](docs/DEVELOPMENT_LOG.md)

## Tech Stack

React 19 · TypeScript · Vite · Three.js · React Three Fiber · Tailwind CSS · Vitest · Python (Pandas, SciPy) · scikit-learn · Vercel

## Getting Started

```bash
git clone https://github.com/jivvoow/autonomous-robot-lab.git
cd autonomous-robot-lab
npm install
npm run dev     # http://localhost:5173
```

`npm test`(테스트), `npm run bench -- --preset full`(벤치마크 데이터 생성), `npm run ml:data`(학습 데이터 생성). Node.js 20.19 이상이 필요합니다.

## Documentation

[Data Schema](docs/DATA_SCHEMA.md) · [Experiment Design](docs/EXPERIMENT_DESIGN.md) · [ML Design](docs/ML_DESIGN.md) · [ML Dataset](docs/ML_DATASET.md) · [Development Log](docs/DEVELOPMENT_LOG.md)

## License

[MIT](LICENSE)
