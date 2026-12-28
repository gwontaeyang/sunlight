# Sunlight

[English](README.md) · [빠른 시작](#빠른-시작) · [AI로 설치하기](#ai로-설치하기) · [Windows 샘플 서재](#windows-샘플-서재) · [AI 설정](#ai-설정) · [MIT 라이선스](LICENSE)

Sunlight는 내 컴퓨터에서 쓰는 논문 리더입니다. 읽다가 막히는 문단을 선택해 Claude에게 물어보세요. 답에 원문과 대조한 인용이 있으면, 눌러서 PDF의 해당 문장을 확인하고 읽던 곳으로 돌아갈 수 있습니다.

| 밝은 테마 | 어두운 테마 |
| --- | --- |
| [![합성 논문과 표기 카드를 연 밝은 화면](docs/screenshots/reader-light.png)](docs/screenshots/reader-light.png) | [![같은 논문과 카드의 어두운 화면](docs/screenshots/reader-dark.png)](docs/screenshots/reader-dark.png) |

## 빠른 시작

Node.js 22(22.13 이상) 또는 24와 npm 10 이상이 필요합니다. 권장 버전은 [.nvmrc](.nvmrc)에 적혀 있습니다.

앱을 시작하면 표시되는 `http://127.0.0.1:…` 주소(기본값 [127.0.0.1:4310](http://127.0.0.1:4310/))를 여세요. 터미널에서 직접 실행했다면 그 창에서 **Ctrl+C**로 종료하세요. AI가 백그라운드에서 실행했다면 AI가 안내한 방법으로 종료하세요.

- [AI로 설치하기](#ai로-설치하기): 터미널을 쓸 수 있는 AI 도구에 요청문 하나를 붙여 넣으면 샘플 서재까지 준비해 줍니다.
- [Linux](#linux), [Windows](#windows), [macOS](#macos-아직-테스트-전)(아직 테스트 전): 직접 설치합니다.

### AI로 설치하기

**내 컴퓨터에서 터미널을 실행할 수 있는 AI 도구**에 아래 요청문을 붙여 넣으세요. 저장소를 미리 내려받을 필요 없이 샘플 논문 4편으로 시작할 수 있습니다.

```text
내 컴퓨터에 Sunlight를 설치하고 샘플 서재를 실행해 줘.
https://github.com/gwontaeyang/sunlight.git

1. 열어 둔 Sunlight 폴더가 있으면 사용하고, 없으면 새 폴더에 복제해 줘.
   내 파일과 개인 서재는 보존하고 소스 코드는 수정하지 마.
2. 운영체제와 Node.js, npm 버전을 확인하고 README와 .nvmrc에 맞춰
   npm ci와 npm run build를 실행해 줘. Windows에서는 npm.cmd를 써 줘.
3. README의 샘플 서재 예시를 내 셸에 맞게 적용해 줘. 데이터, 설정, 키는
   .sunlight-dev/demo 아래에 분리하고 SP_LLM=mock, SP_NETWORK=off로 설정해 줘.
   샘플 DB가 없을 때만 npm run seed:fixture -- all로 논문 4편을 넣어 줘.
4. 127.0.0.1의 빈 포트에서 node --import tsx apps/server/src/index.ts로
   실행해 줘. 샘플 PDF가 열리는지 확인하고 서버는 켜 둬.
   클릭할 수 있는 서재 주소와 종료 방법, 다음에 다시 실행하는 방법을 알려 줘.
```

**내 논문으로 시작하려면** 샘플 서버를 종료하고 Sunlight 폴더에서 새 터미널을 여세요. Windows에서는 `.\start.cmd`, Linux·macOS·WSL에서는 `./start.sh`를 실행하세요. 서재에서 **PDF 올리기**를 누르면 바로 읽을 수 있습니다. 실제 Claude 답변이 필요할 때만 앱에서 [AI 설정](#ai-설정)을 진행하세요. API 키는 설치를 맡긴 AI의 채팅창에 붙여 넣지 마세요.

### Linux

Linux x64(glibc)에서는 Node.js 22(22.13 이상) 또는 24 — 짝수 LTS — 와 npm 10 이상을 사용하세요. [.nvmrc](.nvmrc)에 권장 버전이 적혀 있어, nvm을 쓴다면 Sunlight 폴더에서 `nvm install && nvm use`를 실행하면 됩니다. 준비되면 같은 폴더에서 앱을 시작합니다.

```sh
./start.sh
```

설치·빌드·실행을 한 번에 합니다.

Node는 [nodejs.org](https://nodejs.org)나 nvm으로 설치하세요(배포판 `npm` 패키지는 깨져 있는 경우가 많습니다). 직접 단계별로 하려면:

```sh
npm ci
npm run build
npm run start:user -- --user-data
```

### Windows

**Windows 11 Home x64에서 테스트했습니다.** Node.js 22.23.5와 한국어 Chrome 159 환경에서 배포용 빌드와 브라우저 테스트 8개가 모두 통과했습니다. PDF 글자 선택과 인용 링크를 확인했고, 테스트 키와 모의 서버로 API 키 저장·삭제를 검증했습니다. PNG 캡처가 있는 Windows DB 백업은 새 버전과 구버전 모두 복원했습니다.

[Windows 설치 파일](https://nodejs.org/en/download/)(`.msi`)로 Node.js 22(22.13 이상) 또는 24를 설치하세요. 저장소는 [Git for Windows](https://git-scm.com/download/win)로 clone하거나 ZIP으로 받아 풀면 됩니다. Sunlight 폴더의 **`start.cmd`**를 더블클릭하거나, PowerShell이나 명령 프롬프트에서 실행하세요.

```powershell
.\start.cmd
```

설치·빌드·실행을 한 번에 합니다. PowerShell 기본 정책이 스크립트를 막아도 `start.ps1`을 실행하며, 그 정책은 바꾸지 않습니다.

직접 단계별로 하려면 `npm` 대신 `npm.cmd`를 입력하세요. 기본 정책은 PowerShell의 `npm` 스크립트도 막습니다.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run start:user -- --user-data
```

#### Windows 샘플 서재

**Claude 로그인이나 API 키 없이** 샘플 논문 4편으로 리더를 써볼 수 있습니다. AI는 미리 준비한 예시 답변을 보여주고, arXiv 등 외부 서비스에는 접속하지 않습니다.

Sunlight 폴더에서 **새 PowerShell 창**을 여세요. 처음 설치한다면 [Windows](#windows) 안내에 따라 `npm.cmd ci`와 `npm.cmd run build`를 먼저 실행하세요. 설치와 빌드를 마쳤다면 아래 블록만 실행하면 됩니다.

```powershell
$demo = Join-Path $PWD '.sunlight-dev\demo'
$env:SP_DATA_DIR = Join-Path $demo 'data'
$env:SP_CONFIG_PATH = Join-Path $demo 'config\config.json'
$env:SP_SECRETS_DIR = Join-Path $demo 'secrets'
$env:SP_LLM = 'mock'
$env:SP_NETWORK = 'off'
$env:SP_PORT = '4467'

if (-not (Test-Path -LiteralPath "$env:SP_DATA_DIR\db\study_paper.sqlite")) {
    npm.cmd run seed:fixture -- all
    if ($LASTEXITCODE -ne 0) { throw 'Sample setup failed' }
}
node --import tsx apps/server/src/index.ts
```

1. `listening on`이 뜨면 [서재 열기](http://127.0.0.1:4467/)를 누르거나 [샘플 PDF](http://127.0.0.1:4467/paper/00000000-0000-4000-8000-000000000004)를 바로 여세요. 포트가 사용 중이면 `SP_PORT` 값을 바꾸고 화면에 출력된 주소로 접속하세요.
2. 문장을 드래그한 뒤 **E**로 설명을 보거나 **N**으로 노트를 남기세요. **Ctrl**을 누른 채 그림을 드래그한 뒤 **영역 하이라이트**를 선택하면 해당 영역을 저장할 수 있습니다.
3. 종료하려면 PowerShell에서 **Ctrl+C**를 누르세요. 같은 블록을 다시 실행하면 `.sunlight-dev\demo`에 저장한 노트와 표시가 유지됩니다. 평소 서재로 돌아가려면 이 창을 닫고 `start.cmd`를 더블클릭하세요.

#### Windows에서 알아 둘 점

- 논문·노트·설정은 `%APPDATA%\Sunlight`에 쌓입니다(그 옆에 `study_paper-config\`, `study_paper-secrets\`).
- 마이그레이션에 실패하면 화면에 나온 복원 명령을 **PowerShell**에 붙여 넣으세요. 명령 프롬프트에서 앱을 시작했더라도 복원 경로의 작은따옴표는 PowerShell 문법을 따릅니다.
- Claude Code 구독을 선택하면 Sunlight가 PATH에서 `claude.exe`를 찾습니다. 다른 위치에 설치했다면 실행 전에 PowerShell에서 `$env:SP_CLAUDE_BIN`에 실행 파일의 전체 경로를 지정하세요. 여러 줄 프롬프트를 전달할 때는 `claude.exe`를 권장합니다. `.cmd`와 `.bat` 실행기는 Windows 명령 셸을 거칩니다.
- 전체 스냅샷 도구는 Node로 직접 실행하세요. `npm run data:snapshot`이 사용하는 POSIX 셸의 `exec`를 Windows에서 실행할 수 없기 때문입니다. 예를 들어 `node --import tsx scripts/data-snapshot.ts verify --snapshot "스냅샷 폴더 경로"`로 검증할 수 있습니다. 캡처 경로에 역슬래시가 남아 있는 구버전 전체 스냅샷은 여전히 검증에 실패합니다.
- SQLite 모듈을 불러오지 못하면 `node -p "process.arch"`로 Node.js가 `x64` 또는 `arm64`인지 확인하세요. 두 아키텍처용 모듈은 미리 빌드되어 있습니다. 필요하면 [.nvmrc](.nvmrc)의 권장 버전으로 바꾸고, Sunlight 폴더에서 `npm.cmd ci`와 `npm.cmd run doctor`를 차례로 실행하세요. `better-sqlite3` 항목에서 모듈 로드와 백업 결과를 확인할 수 있습니다.
- Linux 방식으로 쓰려면 **WSL** 배포판 안에서 위의 [Linux](#linux) 절차를 따른 뒤, 출력된 주소를 Windows 브라우저에서 여세요.

### macOS (아직 테스트 전)

아직 Mac에서 Sunlight를 실행해 본 적이 없습니다. Linux와 같은 코드 경로를 쓰고, DB 엔진(better-sqlite3)은 Apple Silicon과 Intel Mac용 미리 빌드된 바이너리를 함께 배포하므로 동작할 것으로 예상하지만 검증하지는 않았습니다. 직접 실행해 보신다면 [Mac에서 확인하기](#mac에서-확인하기)를 따라 결과를 알려 주세요.

[nodejs.org](https://nodejs.org/en/download/)의 macOS 설치 파일(`.pkg`)이나 nvm으로 Node.js 22(22.13 이상) 또는 24를 설치하세요. 그다음 터미널에서 저장소를 clone하고 앱을 시작합니다. Apple Command Line Tools가 없으면 처음 `git`을 실행할 때 설치 창이 뜹니다.

```sh
git clone https://github.com/gwontaeyang/sunlight.git
cd sunlight
./start.sh
```

끌 때는 터미널에서 **Control+C**를 누르세요. 서재는 Linux와 같은 위치에 저장됩니다([데이터와 개인정보](#데이터와-개인정보) 참고). Finder에서는 `~/.local`이 숨겨져 있으니 **Shift+Command+G**를 누르고 `~/.local/share/study_paper`를 붙여 넣어 여세요. Claude Code 구독을 선택하면 Sunlight가 PATH에서 `claude`를 찾습니다. 다른 위치에 설치했다면 시작 전에 `SP_CLAUDE_BIN`에 실행 파일의 전체 경로를 지정하세요.

### 포트가 사용 중일 때

기본 포트(4310)가 사용 중이면 Sunlight가 다음 빈 포트를 찾아 주소를 표시합니다. 포트를 직접 지정하려면 앱을 시작할 터미널에서 아래 명령 중 하나를 먼저 실행하세요. 지정한 포트가 이미 사용 중이면 앱이 오류를 알리고 멈춥니다.

- PowerShell에서 `$env:SP_PORT = '4468'`
- 명령 프롬프트에서 `set "SP_PORT=4468"`
- Bash나 Zsh에서 `export SP_PORT=4468`

## 논문 한 편 읽기

### 논문 가져오기

서재에 arXiv ID를 붙여 넣거나 **PDF 올리기**에서 파일을 고르세요. 여러 PDF를 함께 고르거나 끌어다 놓으면 한 편씩 저장합니다. 한도는 파일당 50 MiB이고, 각 파일 옆에서 저장·중복·실패 여부를 확인할 수 있습니다. 논문을 가져오면 AI를 설정하기 전에도 읽고, 문장에 표시하고, 노트를 남길 수 있습니다.

파일로 올린 논문은 PDF에 기록된 제목이나 파일명으로 표시됩니다(서재에서 고칠 수 있습니다). PDF에 내장된 책갈피가 있으면 목차로 쓰고, 없으면 배치에서 절 제목을 찾습니다. 스캔본은 목차나 선택할 글자가 없을 수 있습니다. 업로드한 PDF는 인용을 각 페이지에서 추출한 본문과 대조하지만(스캔본은 대조할 글자가 없을 수 있음) 수식 깊이 읽기는 제공하지 않으며, 큰 문서의 AI 설명에는 본문 일부를 발췌해 씁니다.

서재의 **서지 가져오기**에서 UTF-8 `.ris` 또는 `.bib`(BibTeX, 예: Zotero 내보내기) 파일을 고르면 각 항목의 저장·중복·실패 여부를 볼 수 있습니다. 중간에 취소해도 이미 저장한 항목은 남습니다. 서지 파일로는 서지정보만 저장합니다. arXiv 원문도 읽으려면 해당 ID를 따로 가져오세요.

### 쪽 북마크

다시 볼 쪽은 목차의 **내 페이지 북마크**에서 이름을 붙여 저장하세요. 나중에 논문을 다시 열고 그 이름을 누르면 해당 쪽으로 돌아갑니다.

### 문장 선택해서 묻기

| Light | Dark |
| --- | --- |
| [![선택한 문장과 근거가 표시된 설명 — 각 문장이 어디서 왔는지 라벨이 붙고, 검증된 인용이 PDF의 해당 줄로 이어짐](docs/screenshots/ai-grounded.png)](docs/screenshots/ai-grounded.png) | [![선택한 문장과 근거가 표시된 설명 — 각 문장이 어디서 왔는지 라벨이 붙고, 검증된 인용이 PDF의 해당 줄로 이어짐 (다크)](docs/screenshots/ai-grounded-dark.png)](docs/screenshots/ai-grounded-dark.png) |

문장을 드래그하고 **E**(설명), **T**(번역), **C**(직접 질문)를 누르세요. 그림의 일부만 묻고 싶으면 **Ctrl**을 누른 채 그 부분을 드래그합니다(Dark 테마에서도 원래 색으로 돌려볼 수 있습니다). 답변의 각 문장에는 출처 라벨(논문 근거 / 일반 지식)이 붙고, **원문에서 찾음** 인용을 누르면 PDF의 그 줄로 이동합니다. PDF 옆에서 낯선 기호는 표기 카드로, 다음 식의 전제는 가정 카드로 찾고, 식 번호로 이동하거나, 용어를 용어집에 저장하거나, 문장을 하이라이트하고 **N**으로 노트를 남길 수 있습니다.

### 논문 한눈에 요약

| Light | Dark |
| --- | --- |
| [![한 화면 논문 요약: 문제·동기, 핵심 방법, 주요 결과, 한계, 기여에 각각 출처 라벨](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![한 화면 논문 요약: 문제·동기, 핵심 방법, 주요 결과, 한계, 기여에 각각 출처 라벨 (다크)](docs/screenshots/overview-dark.png)](docs/screenshots/overview-dark.png) |

AI 패널에서 **논문 한눈에 요약 → 요약 만들기**를 누르면 한 화면 요약이 나옵니다. 문제·동기, 핵심 방법, 주요 결과(논문이 보고한 수치 포함), 한계, 기여를 각각 한 단락으로 읽습니다. 각 항목에는 출처 라벨이 붙고, 논문에 없는 내용은 지어내지 않고 표시합니다. 페이지를 떠나도 계속 생성되고, **다시 만들기**로 교체합니다.

논문에 초록이 있으면 **저자 초록**을 펼쳐 AI 요약과 비교하세요. 그림 해설에서는 **저자 그림 캡션과 비교**를 열고 캡처와 함께 볼 그림을 직접 고를 수 있습니다. 두 곳 모두 서재에 저장된 원문을 보여줍니다.

### 선택에서 복습문제로

| Light | Dark |
| --- | --- |
| [![복습문제 미리보기: 선택한 글에서 만든 질문들, 각 질문에 선택한 글이 근거로 표시됨](docs/screenshots/review-questions.png)](docs/screenshots/review-questions.png) | [![복습문제 미리보기: 선택한 글에서 만든 질문들, 각 질문에 선택한 글이 근거로 표시됨 (다크)](docs/screenshots/review-questions-dark.png)](docs/screenshots/review-questions-dark.png) |

문장을 선택하고 **Q**(또는 **문제 만들기**)를 누르면 그 글에서 복습문제를 만듭니다. 각 문제에는 만들어진 **선택 근거**가 그대로 표시됩니다 — 문구는 반드시 선택한 글에서 나와야 합니다. 원하는 문제만 골라 복습 큐에 넣고, 서재의 **복습**에서 나중에 풉니다. **원문 보기**로 하이라이트된 원문으로 돌아갑니다.

### 직접 구현해 보기

| Light | Dark |
| --- | --- |
| [![기존 방법에서 논문의 변경·식으로 이어지는 단계별 공부 자료](docs/screenshots/study-path.png)](docs/screenshots/study-path.png) | [![기존 방법에서 논문의 변경·식으로 이어지는 단계별 공부 자료 (다크)](docs/screenshots/study-path-dark.png)](docs/screenshots/study-path-dark.png) |
| [![단계별 공부가 생성한 C++17·Eigen 예시 코드](docs/screenshots/study-implementation.png)](docs/screenshots/study-implementation.png) | [![단계별 공부가 생성한 C++17·Eigen 예시 코드 (다크)](docs/screenshots/study-implementation-dark.png)](docs/screenshots/study-implementation-dark.png) |

리더에서 **공부 → 공부 자료 만들기**를 누르세요. 기존 방법과 그 한계에서 논문이 바꾼 부분, 식, 작은 실행 예제까지 이어 줍니다. 직접 해 본 항목에 체크하면 다시 열 때도 그 자리에 남습니다. 설정에서 다음 자료의 예시 언어를 C++17·Eigen 또는 Python으로 고를 수 있습니다.

### 참고문헌 찾아보기

| Light | Dark |
| --- | --- |
| [![ID 없는 참고문헌을 arXiv·Crossref에서 찾는 참고문헌 패널](docs/screenshots/references.png)](docs/screenshots/references.png) | [![ID 없는 참고문헌을 arXiv·Crossref에서 찾는 참고문헌 패널 (다크)](docs/screenshots/references-dark.png)](docs/screenshots/references-dark.png) |

**참고문헌** 패널에서 ID가 없는 참고문헌에는 **찾아보기** 버튼이 생깁니다. 제목으로 arXiv와 Crossref를 검색해, arXiv 논문은 서재로 바로 가져오고, DOI를 열거나, 공개된 PDF를 받을 수 있습니다. DOI만 있을 때는 그 사실을 솔직히 알려 줍니다.

같은 패널에서 **내 논문 관계 메모**를 열고 서재의 다른 논문을 고르세요. 첫 논문이 둘째 논문을 지지하거나 반박한다고 읽은 이유를 내 해석으로 적을 수 있습니다. 양쪽 논문에서 같은 방향의 메모를 볼 수 있고, 근거 쪽을 적어 두면 그 페이지로 돌아갈 수 있습니다.

## AI 설정

서재나 리더에서 **설정**을 열어 Sunlight가 Claude에 연결하는 방식을 고르세요. 이 컴퓨터의 `claude` CLI에 이미 로그인했다면 **Claude Code 구독**을 고르면 됩니다. 자기 키로 쓰려면 아래 세 단계를 따르세요.

| Light | Dark |
| --- | --- |
| [![AI 설정 화면에 표시된 세 단계: API key 방식 선택, 키 저장, 월 상한 설정](docs/screenshots/ai-settings-steps.png)](docs/screenshots/ai-settings-steps.png) | [![AI 설정 화면에 표시된 세 단계: API key 방식 선택, 키 저장, 월 상한 설정 (다크)](docs/screenshots/ai-settings-steps-dark.png)](docs/screenshots/ai-settings-steps-dark.png) |

1. **방식 선택.** **AI 사용 방식**에서 **내 Anthropic API key**를 고릅니다.
2. **키 저장.** `sk-ant-api03-…` 키를 칸에 붙여 넣고 **키 저장**을 누릅니다. 키는 이 컴퓨터에만 저장되고, 화면에 **등록됨 · ••••••••**로 표시됩니다. **키 확인**은 답변을 생성하지 않고 모델 접근만 확인하며, **키 삭제**로 지울 수 있습니다.
3. **월 상한 설정.** **API 월 상한**에 USD 금액을 넣고 **상한 저장**을 누릅니다(20달러가 제안값). 첫 API 질문 전에 상한을 저장해야 합니다.

**이번 달 사용량**에서 구독 토큰, API 정산액, 처리 중인 요청에 잡아 둔 금액을 볼 수 있습니다. 최종 사용량이 오기 전에 연결이 끊기면 예약액이 남습니다. 응답이 Sunlight가 요청한 표준·글로벌 요금과 다른 요금 등급이나 지역을 보고하면 그 응답을 거부하고, 해당 필드가 빠져 있을 뿐이면 표준·글로벌 요금으로 정산합니다. 상한과 추정 금액은 이 설치본에만 적용되니 실제 청구액은 Anthropic 계정에서 확인하세요. SDK는 모의 응답으로 시험했고 실제 키 인증과 청구 금액은 미검증입니다.

## 데이터와 개인정보

**Sunlight는 OS 사용자 한 명이 쓰는 컴퓨터에서 실행하세요.** 서버는 `127.0.0.1`에서 실행되고, 로컬 페이지를 연 브라우저에 이번 실행의 토큰을 전달합니다. 공용 PC에서는 같은 포트에 접속할 수 있는 다른 OS 계정도 내 서재를 읽거나 바꾸고 내 계정으로 유료 AI 기능을 사용할 수 있습니다. 개인 PC나 나만 로컬 포트에 접속할 수 있는 가상 머신에서 사용하세요.

DB 마이그레이션에 실패하면 Sunlight를 종료하고 저장소 폴더에서 실행기가 출력한 복원 명령을 실행하세요. 평소 사용하는 서재의 명령 형식은 `npm run db:restore -- --user-data "백업 파일 경로.sqlite"`입니다(Windows에서는 `npm.cmd`). `SP_DATA_DIR`, `SP_CONFIG_PATH`, `SP_SECRETS_DIR`을 직접 지정했다면 시작할 때와 같은 값을 사용하세요. 개발용 서재는 개발용 경로를 설정한 뒤 `npm run db:restore -- "백업 파일 경로.sqlite"`로 복원할 수 있습니다. 복원이 끝나면 이전 DB와 논문 파일을 보관한 경로가 표시됩니다.

서버는 이 컴퓨터에서만 접속할 수 있습니다. PDF와 노트, SQLite DB는 `${XDG_DATA_HOME:-~/.local/share}/study_paper/`(Windows에서는 `%APPDATA%\Sunlight`)에 쌓입니다. 바로 옆의 `study_paper-config/`에는 실행 설정이, `study_paper-secrets/`에는 키가 들어갑니다. Linux와 macOS에서는 키 파일을 내 OS 계정만 읽을 수 있게 0600, 폴더는 0700으로 저장합니다. Windows에서는 이 POSIX 권한이 적용되지 않습니다. 데이터는 사용자별 `%APPDATA%` 프로필 아래에 있고, 앱은 데이터 폴더의 권한을 추가로 제한합니다. API 키를 읽거나 저장하기 전에는 키 폴더와 파일에 현재 계정·SYSTEM·로컬 관리자 외의 접근 권한이 없는지 확인합니다. 권한을 확인할 수 없어도 논문은 계속 읽을 수 있습니다. 논문 백업에는 키가 들어가지 않습니다.

ID로 가져올 때는 arXiv에 접속합니다. 로컬 PDF를 서재에 넣는 작업은 이 컴퓨터에서 끝납니다. AI에 질문하면 선택한 공급자에게 요청에 필요한 내용을 보냅니다. 질문에 따라 논문 PDF, 본문, 선택한 그림도 함께 보낼 수 있습니다.

## 개발

지원하는 Node.js 버전을 변경할 때는 [.nvmrc](.nvmrc)를 수정하고 `npm run sync:node-engine`을 실행해 npm의 패키지 설정과 잠금 파일에 반영하세요.

개발용 데이터·설정·키를 형제 폴더로 지정하세요. 브라우저 시험에는 로컬 Google Chrome이 필요합니다.

```sh
export SP_DATA_DIR="$PWD/.sunlight-dev/data"
export SP_CONFIG_PATH="$PWD/.sunlight-dev/config/config.json"
export SP_SECRETS_DIR="$PWD/.sunlight-dev/secrets"
export SP_LLM=mock SP_NETWORK=off
npm run typecheck
npm test
npm run build
npm run check:licenses
npm run test:e2e
```

PDF 표시에는 [PDF.js](https://github.com/mozilla/pdf.js), 수식에는 [KaTeX](https://github.com/KaTeX/KaTeX), 저장에는 SQLite, API 연결에는 [Anthropic 공식 SDK](https://github.com/anthropics/anthropic-sdk-typescript)를 사용합니다. Sunlight는 [MIT 라이선스](LICENSE)로 배포합니다. [외부 구성요소 라이선스](THIRD_PARTY_NOTICES.md)

## Mac에서 확인하기

Sunlight는 아직 [macOS](#macos-아직-테스트-전)에서 테스트하지 않았습니다. Mac이 있다면 `./start.sh`로 설치와 빌드를 마친 뒤 Sunlight 폴더에서 아래 순서대로 진행해 주세요.

1. Mac의 칩(Apple 메뉴 → **이 Mac에 관하여**), macOS 버전, `node --version`과 `npm --version`의 출력을 적어 두세요.
2. 자동 검사를 실행하세요. Sunlight 폴더 안의 임시 서재와 모의 AI를 쓰므로 내 서재를 건드리거나 Claude를 호출하지 않습니다. 브라우저 테스트에는 [Google Chrome](https://www.google.com/chrome/)이 필요합니다. 실패한 명령이 있으면 그 출력을 저장해 두세요.

   ```sh
   export SP_DATA_DIR="$PWD/.sunlight-dev/data"
   export SP_CONFIG_PATH="$PWD/.sunlight-dev/config/config.json"
   export SP_SECRETS_DIR="$PWD/.sunlight-dev/secrets"
   export SP_LLM=mock SP_NETWORK=off
   npm run doctor
   npm run typecheck
   npm test
   npm run test:e2e
   ```

3. 앱을 직접 써 보세요. 위 변수가 적용되지 않도록 새 터미널 창을 열고 `./start.sh`를 실행합니다.
   - arXiv ID로 논문을 가져오고, 로컬 PDF도 서재에 끌어다 놓으세요.
   - PDF 글자 몇 줄을 드래그하세요. 선택 영역이 포인터 아래 단어와 정확히 겹쳐야 합니다. 한국어 Windows에서는 수정 전까지 어긋났습니다.
   - **Control**을 누른 채 그림 주변을 드래그하세요. 이 기능은 Control 키만 확인하는데, Mac에서는 Control+클릭이 우클릭 메뉴를 띄워서 가장 실패하기 쉬운 단계입니다. 어떻게 되는지 적어 주세요.
   - 한 줄을 하이라이트하고 **N**을 눌러 노트를 남기세요. Control+C로 끄고 다시 시작한 뒤 논문·하이라이트·노트가 그대로 있는지 확인하세요.
   - Claude Code를 쓴다면 **설정**에서 **Claude Code 구독**을 고르고 선택한 문장에 대해 물어보세요.
   - 가능하면 Safari에서도 읽기 단계를 반복해 주세요.
4. [github.com/gwontaeyang/sunlight/issues](https://github.com/gwontaeyang/sunlight/issues)에 이슈를 열어 주세요. 1번에서 적은 정보, 통과하거나 실패한 검사(출력 포함), 3번에서 이상했던 점을 적어 주시면 됩니다. 스크린샷이 있으면 더 좋습니다.
