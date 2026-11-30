# 트러블슈팅: 로봇 프로젝트 AWS Lightsail 배포 (2026-11-30)

- 프로젝트: [autonomous-robot-lab](https://github.com/jivvoow/autonomous-robot-lab) (Vite + React + Three.js, 정적 사이트)
- 서버: AWS Lightsail, Ubuntu 26.04, 2 vCPU, RAM 908MB, nginx
- 배포 주소: `https://<도메인>/apps/robot/`
- 배포 위치: `/var/www/html/apps/robot/`

## 배포 순서 요약
```bash
cd ~/projects
git clone https://github.com/jivvoow/autonomous-robot-lab.git
cd autonomous-robot-lab
npm ci                                       # lock 파일에 적힌 버전 그대로 설치
npm run build -- --base=/apps/robot/         # 하위 경로에 맞게 빌드
mkdir /var/www/html/apps/robot
rsync -rltv dist/ /var/www/html/apps/robot/  # dist/ 끝의 / 중요
curl -sI https://<도메인>/apps/robot/ | head -1
```

---

## 1. 비공개 저장소라 clone이 안 됨
- **증상**: `fatal: could not read Username for 'https://github.com'`
- **원인**: 저장소가 private여서 GitHub가 로그인을 요구함. 주소에 오타가 있어도 같은 메시지가 나옴.
- **해결**: 저장소를 public으로 바꿈.
- **다른 방법**: 그 저장소만 읽을 수 있는 **Deploy Key**(SSH 공개키)를 등록하는 방법도 있음. 공유 서버에서는 계정 전체에 접근할 수 있는 토큰보다 안전함.
- **배운 점**: GitHub에 등록하는 건 `.pub` 공개키. `authorized_keys`는 서버에 접속할 때 쓰는 파일이라 GitHub와 관계없음.

## 2. 명령어 경로 오타
- **증상**: `-bash: /user/bin/time: No such file or directory`
- **원인**: `/usr`를 `/user`로 잘못 입력함.
- **배운 점**: Tab 자동 완성을 쓰면 경로 오타를 줄일 수 있음.

## 3. 파이프로 시작하는 명령
- **증상**: `syntax error near unexpected token '|'`
- **원인**: 긴 명령의 중간 부분(`| tee ~/build.log`)만 입력됨.
- **배운 점**: `|`는 앞 명령의 출력을 뒤 명령으로 넘기는 기호라서, 앞에 명령이 꼭 있어야 함. 긴 명령은 한 줄 전체를 실행해야 함.

## 4. 저사양 서버에서 빌드
- 측정 명령: `/usr/bin/time -v npm run build 2>&1 | tee ~/build.log | tail -40`
- 결과: 성공. 최대 메모리 약 394MB, 27초 걸림
- CPU 35%, Major page faults 14,333 → swap을 읽느라 기다린 시간이 많아서 느려짐
- `chunks larger than 500 kB` 경고는 Three.js가 커서 나오는 것이고 오류가 아님
- **배운 점**: `Maximum resident set size`로 최대 메모리를 알 수 있음. `Exit status: 0`이면 성공

## 5. 하위 경로 배포와 `--base` 옵션
- **문제(미리 막음)**: Vite는 기본으로 `/assets/...` 경로를 만들어서, `/apps/robot/`에 올리면 JS/CSS를 찾지 못하고 화면이 하얗게 나옴
- **해결**: `npm run build -- --base=/apps/robot/`
- **확인**: `grep -o 'src="[^"]*"' dist/index.html`
- **배운 점**: `--` 뒤의 옵션은 npm이 아니라 스크립트(vite)에 전달됨

## 6. 403 Forbidden ⭐
- **증상**: `/apps/robot/` 접속 시 403
- **잘못 짐작하기 쉬운 원인**: 권한 문제
- **실제 원인**: `mkdir`만 실행되고 `rsync`가 실행되지 않아 폴더가 비어 있었음. 폴더에 `index.html`이 없고 `autoindex`가 꺼져 있으면 nginx는 403을 돌려줌
- **진단**
  - `find /var/www/html/apps/robot -type f | wc -l` → 0
  - `/apps/robot/index.html` → 404
- **해결**: 프로젝트 폴더로 `cd` 한 뒤 rsync 실행 → 파일 571개, 200 OK
- **배운 점**
  - 403(폴더가 비어 있음)과 404(파일 없음)는 다른 상황임
  - `dist/`는 상대 경로라서 지금 있는 폴더를 기준으로 찾음
  - 출력이 없는 것도 하나의 단서임

## 7. `rsync -a`로 그룹과 setgid가 바뀜
- **증상**: 배포한 폴더의 그룹이 `leesfam`이 아니라 `jiwoo`가 됨. 폴더의 setgid(`s`)도 빠짐
- **원인**: `-a`(= `-rlptgoD`)가 원본의 권한(p)과 그룹(g)을 그대로 복사함
- **영향**: ACL의 `group:leesfam` 권한이 남아 있어서 동작에는 영향 없음
- **해결**: `chgrp -R leesfam <폴더>`, `chmod g+s <폴더>`
- **예방**: 다음부터는 `rsync -rlt`로 배포 (권한과 그룹은 복사하지 않음)

## 8. 홈페이지 수정 후 소유자가 바뀜 ⭐
- **증상**: `/var/www/html/index.html` 소유자가 `root`에서 `jiwoo`로 바뀜
- **원인**: 편집 도구가 파일을 덮어쓰지 않고 새 파일로 교체함. 새 파일은 만든 사람이 소유함. 그룹은 상위 폴더의 setgid 덕분에 유지됨
- **해결**: SSH 터미널에서 `sudo chown root /var/www/html/index.html`
- **예방**: 수정 전 백업(`cp -p`), `stat`으로 소유자 확인, 덮어쓰기 방식으로 수정, 수정 후 소유자 다시 확인
- **배운 점**: 일반 사용자는 파일 소유자를 남에게 넘길 수 없음. 소유자를 바꾸려면 root 권한이 필요함

## 9. sudo 비밀번호 입력 실패
| 시도 | 오류 | 원인 |
|---|---|---|
| `sudo -n ...` | `interactive authentication is required` | 비밀번호가 필요한데 `-n` 옵션 때문에 묻지 않고 바로 실패함 |
| Claude Code에서 `! sudo ...` | `A terminal is required to authenticate` | 진짜 터미널(TTY)이 없어서 비밀번호를 입력받을 수 없음 |
| SSH 터미널에서 직접 실행 | ✅ 성공 | |

- **배운 점**: `sudo` 그룹에 속하면 관리자 권한을 쓸 수 있지만, 실행할 때마다 비밀번호를 확인받아야 함. 공유 서버에서는 실행하기 전에 미리 알리는 것이 좋음

## 10. 원본과 복사본
- **위험**: 서비스 폴더가 다른 원본 소스에서 배포된 복사본이라면, 다시 배포할 때 직접 수정한 내용이 사라질 수 있음
- **확인**: 이 서버의 홈페이지는 `/var/www/html`을 직접 고치는 방식이라 문제없음
- **배운 점**: 수정하기 전에 **어느 쪽이 원본인지** 먼저 확인해야 함

---

## 공통 진단 순서
1. **증상 확인**: HTTP 코드 (`curl -sI <주소>`)
2. **파일 확인**: 파일이 실제로 있는지 (`ls`, `find ... | wc -l`)
3. **권한 확인**: `ls -l`, `getfacl`, `stat`
4. **비교**: 정상인 다른 앱과 비교
5. **수정 후 확인**: 바꾼 뒤에 다시 확인하고, 기존 서비스도 함께 확인
