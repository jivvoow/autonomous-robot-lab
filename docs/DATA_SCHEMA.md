# Data Schema

Autonomous Robot Lab의 주행 데이터 형식입니다. 타입 정의의 단일 출처는 [`src/telemetry/schema.ts`](../src/telemetry/schema.ts)이며, 이 문서는 필드의 의미와 측정 방법을 설명합니다.

- **스키마 버전:** `1.0.0` (`TELEMETRY_SCHEMA_VERSION`). 필드를 추가하면 minor, 이름 변경·삭제는 major를 올립니다.
- **범위:** Phase 5의 주행 기록만 다룹니다. 경로 탐색 벤치마크(`planning_time_ms`, `nodes_expanded` 등) 스키마는 Phase 6에서 이 문서에 추가합니다.
- **성격:** 모든 값은 **시뮬레이션 데이터**입니다. 로봇 이동은 속도·회전 속도 제한이 있는 운동학 모델이며 물리 시뮬레이션이 아닙니다.

## 데이터 출처

| `source` | 생성 방식 | 시간 진행 | 재현성 |
| --- | --- | --- | --- |
| `manual` | 브라우저 3D 화면에서 사람이 목적지·장애물을 조작 | 렌더링 프레임마다 실제 경과 시간(최대 0.1 s로 제한) | 재현 불가 (사람 입력·프레임 타이밍에 의존) |
| `auto` | 3D 렌더링 없이 순수 TypeScript로 실행 | 고정 간격 `1/60 s` (`AUTO_DRIVE_DT_S`) | 같은 입력이면 같은 결과 (결정론적) |

두 출처 모두 **같은 운동학 코드**(`src/simulation/motion.ts`의 `followPath`, `ROBOT_LIMITS` = 최대 1.2 m/s, 3.5 rad/s)와 같은 기록기를 사용합니다.

## 샘플링

- **주기:** 시뮬레이션 시간 기준 100 ms(10 Hz, `SAMPLE_INTERVAL_MS`). 분석에 필요한 해상도(최대 속도 1.2 m/s에서 샘플 간 이동 ≤ 0.12 m, 셀 크기 0.5 m의 1/4 이하)를 확보하면서 데이터 양을 제한하기 위한 값입니다.
- **시점:** 런 시작 시점(0 ms)에 1개, 이후 시뮬레이션 시계가 다음 100 ms 경계를 넘은 첫 스텝에서 1개, 런 종료 시점에 1개를 기록합니다.
  - `auto`는 고정 스텝이라 샘플 시각이 거의 일정합니다(1/60 s 스텝이 100 ms 경계를 넘는 시점).
  - `manual`은 프레임 간격이 가변이라 `elapsed_time_ms`가 정확히 100의 배수가 아닙니다. 실제 기록 시각을 그대로 저장합니다.
- **상한:** 브라우저 세션당 50,000개(`MAX_SESSION_SAMPLES`, 10 Hz로 약 83분). 넘으면 이후 샘플은 기록하지 않고 해당 런의 `samples_truncated`를 `true`로 둡니다. 런 요약은 계속 기록합니다.

## 런 (`DriveRun`) — `runs.csv`

한 런은 **목적지가 지정된 시점부터 끝날 때까지**입니다.

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `run_id` | string | 런 식별자 |
| `source` | `manual` \| `auto` | 데이터 출처 |
| `experiment_id` | string \| null | 자동 실험 식별자. 수동 주행은 null |
| `map_id` | string | 지도 스냅샷의 결정론적 해시 (아래 참고) |
| `algorithm` | `astar` | 경로 계획 알고리즘. Phase 5에서는 A\*만 사용 |
| `grid_width`, `grid_height` | int | 격자 칸 수 |
| `cell_size_m` | number | 칸 크기 (m) |
| `obstacle_count` | int | 런 시작 시 장애물 칸 수 |
| `start_col`, `start_row` | int | 첫 경로 계획의 출발 칸 |
| `start_x`, `start_z` | number | 런 시작 시 실제 로봇 위치 (m). 이동 중 새 목적지를 정하면 칸 중심이 아닐 수 있음 |
| `goal_col`, `goal_row` | int | 목적지 칸 |
| `planned_path_length_m` | number \| null | **첫 계획** 경로 길이 (m). 목적지 지정 시 경로가 없었으면 null |
| `last_planned_path_length_m` | number \| null | 종료 시점에 유효한 마지막 계획의 길이. 재탐색 계획은 **재탐색 출발 칸(로봇이 향하던 웨이포인트)부터 목적지까지**의 길이이며, 이미 주행한 거리는 포함하지 않습니다. 재탐색이 없으면 `planned_path_length_m`과 같고, 마지막 재탐색이 경로를 못 찾았으면 null |
| `total_distance_m` | number | **실제로 이동한 거리** (스텝별 위치 변화의 합) |
| `travel_time_s` | number | 주행 시간: 로봇이 실제로 이동하거나 회전한 스텝의 시뮬레이션 시간 합 |
| `paused_time_s` | number | 일시정지 상태로 흐른 시뮬레이션 시간. `auto`는 항상 0 |
| `elapsed_time_s` | number | 시작부터 종료까지 시뮬레이션 시간 (일시정지·경로 없음 대기 포함) |
| `replan_count` | int | 첫 계획 이후 경로를 다시 계산한 횟수 (경로를 못 찾은 재탐색 포함). 관제 패널의 Replans 값과 같은 기준 |
| `arrival_success` | bool | 목적지 도착 여부. `end_reason = arrived`일 때만 true |
| `final_status` | DriveStatus | 종료 시점 로봇 상태 (`idle`, `moving`, `paused`, `arrived`, `unreachable`) |
| `end_reason` | enum | 종료 이유 (아래 표) |
| `sample_count` | int | 이 런의 샘플 수 |
| `samples_truncated` | bool | 세션 샘플 상한에 걸렸는지 |
| `started_at` | string \| null | 수동 주행의 실제 시작 시각 (ISO 8601). `auto`는 재현성을 위해 null |
| `error_message` | string \| null | `end_reason = error`일 때 예외 메시지 |

### `end_reason`

| 값 | 출처 | 의미 |
| --- | --- | --- |
| `arrived` | 모두 | 목적지 칸 중심에 도착 |
| `cancelled` | manual | 사용자가 목적지를 취소 |
| `superseded` | manual | 런 도중 새 목적지가 지정됨 |
| `in_progress` | manual | 내보내기 시점에 아직 진행 중 (런은 계속됨) |
| `no_path` | auto | 시작 시점에 경로가 없음. **정상적인 실험 결과**이며 프로그램 오류가 아님 |
| `timeout` | auto | 시뮬레이션 시간 예산 초과 |
| `error` | auto | 실행 중 예외 발생. **프로그램 오류**이며 `error_message`에 내용 기록 |

수동 주행에서 경로가 없는 목적지는 런을 끝내지 않습니다. 사용자가 장애물을 치우면 다시 출발할 수 있기 때문입니다. 이 경우 `final_status = unreachable`로 남습니다.

### 충돌

충돌 판정은 구현돼 있지 않습니다. 로봇은 A\* 경로(장애물 칸 제외, 모서리 가로지르기 금지)만 따라가고, 몸체가 걸칠 수 있는 칸에는 장애물을 놓을 수 없게 막혀 있어 구조적으로 장애물에 들어가지 않습니다. 따라서 `collision_count` 필드는 두지 않습니다.

## 샘플 (`DriveSample`) — `samples.csv`

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `run_id` | string | 소속 런 |
| `elapsed_time_ms` | number | 런 시작부터의 시뮬레이션 시간 (일시정지 포함) |
| `position_x`, `position_z` | number | 로봇 위치 (m, 격자 중심이 원점) |
| `heading_rad` | number | Y축 회전각 (rad, 0 = +Z, π/2 = +X, 범위 (-π, π]) |
| `linear_speed_mps` | number | 직전 샘플 이후 평균 속도 = Δ`cumulative_distance_m` / Δ시간. 첫 샘플은 0 |
| `cumulative_distance_m` | number | 런 시작부터 이동한 거리 |
| `current_waypoint` | int \| null | 현재 계획 경로에서 향하고 있는 웨이포인트 인덱스. 계획이 없거나(경로 없음) 경로를 끝까지 간 뒤에는 null |
| `replan_count` | int | 이 시점까지의 재탐색 횟수 |
| `robot_status` | DriveStatus | 이 시점의 로봇 상태 |

## 데이터셋 (`DriveDataset`) — JSON

```jsonc
{
  "schema_version": "1.0.0",
  "generated_at": "2026-11-24T08:00:00.000Z",
  "environment": { "app_version": "0.4.0", "git_commit": null, "node_version": null, "os": null, "user_agent": "..." },
  "sample_interval_ms": 100,
  "runs": [ { /* DriveRun 필드 */, "map": { "grid_width": 20, "grid_height": 20, "cell_size_m": 0.5, "obstacles": [[12, 5], [12, 6]] } } ],
  "samples": [ /* DriveSample */ ]
}
```

- `environment`는 데이터를 만든 환경입니다. 브라우저 내보내기는 `user_agent`를, Node 실행기(Phase 6)는 `node_version`·`os`·`git_commit`을 채웁니다. 해당 없는 값은 null입니다.
- CSV 내보내기는 `runs.csv`와 `samples.csv` 두 파일이며, 열 순서는 `DRIVE_RUN_COLUMNS` / `DRIVE_SAMPLE_COLUMNS`를 따릅니다. null은 빈 칸, 불리언은 `true`/`false`입니다. 지도 장애물 목록은 JSON에만 있습니다.

## 기록·검증 규칙

- **마지막 샘플:** 런 종료 시점이 직전 샘플과 같은 시각이면 새로 추가하지 않고 그 샘플을 최종 상태로 교체합니다. 따라서 마지막 샘플의 `cumulative_distance_m`은 항상 런의 `total_distance_m`과 같습니다.
- **시각:** `elapsed_time_ms`는 누적된 실제 시뮬레이션 시계 값을 그대로 저장합니다(예: 1/60 s 6스텝 = `99.99999999999999`). 샘플 경계 비교에는 1e-6 ms 허용 오차를 씁니다.
- **잘못된 입력:** 유한하지 않은 위치·거리·시간, 음수 `dt`는 기록하지 않고 예외를 던집니다. CSV/JSON 내보내기도 유한하지 않은 숫자를 만나면 예외를 던집니다(조용히 null로 바꾸지 않음).
- **자동 주행의 입력 오류:** 격자 밖 출발점·목적지, 양수가 아닌 `dt`·시간 예산은 `end_reason = error`로 기록합니다. 격자 안에서 경로가 없는 경우만 `no_path`입니다.
- **유효성 검사(`validateDataset`):** 스키마 버전, `run_id` 중복, 샘플–런 연결, 샘플 수, 시간·누적 거리·재탐색 횟수의 단조 증가, 격자 범위, 속도 ≤ 1.2 m/s, 첫 샘플(0 ms·0 m), 도착 ⇔ `arrived`, 도착 런의 최종 위치 = 목적지 칸 중심, 마지막 샘플 거리 = `total_distance_m`, `travel_time_s + paused_time_s ≤ elapsed_time_s`, 자동 주행 규칙(일시정지 0, `started_at` null), `error_message` ⇔ `error`, `map_id`·장애물 수 일치를 검사합니다. 샘플 상한에 걸린 런은 최종 상태 관련 검사를 건너뜁니다.
- `sample_interval_ms`는 항상 `SAMPLE_INTERVAL_MS`(100)로 기록됩니다. 앱 안에서 다른 주기를 쓰는 기록기는 없습니다.

## `map_id`

지도 스냅샷을 정규화한 문자열 `"{grid_width}x{grid_height}@{cell_size_m}:" + "col,row;"`(장애물을 row → col 순으로 정렬)에 32-bit FNV-1a 해시를 적용한 8자리 16진수입니다. 같은 지도는 언제나 같은 `map_id`를 가지므로 수동 주행과 자동 실험의 지도를 비교할 수 있습니다. 해시 충돌 가능성이 있으므로 정확한 비교가 필요하면 JSON의 `map`을 사용합니다.
