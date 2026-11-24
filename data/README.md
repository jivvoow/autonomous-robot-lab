# Data

실험으로 생성한 데이터셋입니다. 모든 값은 **시뮬레이션 데이터**이며, 손으로 고친 값은 없습니다.

| 경로 | 내용 | 생성 방법 |
| --- | --- | --- |
| `benchmarks/bench-full-s20261124/` | 내비게이션 벤치마크 v1 (지도 600개 × 알고리즘 5종, 시간 원시값 30,000개, 헤드리스 주행 600회) | `npm run bench -- --preset full` (커밋 `b6b1a18`, 작업 트리 변경 없음) |

- 필드 정의: [docs/DATA_SCHEMA.md](../docs/DATA_SCHEMA.md)
- 실험 설계와 재현 방법: [docs/EXPERIMENT_DESIGN.md](../docs/EXPERIMENT_DESIGN.md)
- 실행 환경(Node 버전, OS, CPU, git 커밋)은 각 폴더의 `experiment.json`에 기록돼 있습니다.
- 같은 시드로 다시 실행하면 `maps.csv`, `drives.csv`와 `planning.csv`의 시간 외 열은 같게 나오고, 시간 측정값만 실행마다 달라집니다.
