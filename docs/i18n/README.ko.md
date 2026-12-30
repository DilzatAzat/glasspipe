<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/hero-light.svg">
  <img alt="Glasspipe — 코드베이스의 동작을 한눈에 파악하고, 지점을 짚어 AI에게 수정을 맡긴 뒤 diff로 검토" src="../../docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](../../README.md) &nbsp;|&nbsp; [简体中文](../../README_zh.md) &nbsp;|&nbsp; [繁體中文](README.zh-TW.md) &nbsp;|&nbsp; [日本語](README.ja.md) &nbsp;|&nbsp; **한국어** &nbsp;|&nbsp; [Español](README.es.md)

<br />

[![Version](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](../../docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](../../cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](../../docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="#스크린샷">스크린샷</a> ·
  <a href="#실행-환경">실행 환경</a> ·
  <a href="#설치">설치</a> ·
  <a href="#ai-클라이언트-연결">AI 연결</a> ·
  <a href="#주요-사용법">사용법</a> ·
  <a href="#레퍼런스">레퍼런스</a> ·
  <a href="#개발">개발</a>
</p>

</div>

---

Glasspipe는 실제 소스 코드 줄에 연결된 저장소 인터랙티브 맵을 유지합니다. 사용자의 진입점부터 각 오류 분기까지의 흐름, 모듈 간 연결 구조, 그리고 AI 코딩 에이전트가 지금 수정 중인 영역을 바로 확인할 수 있습니다.

Glasspipe는 이미 쓰고 있는 개발 도구에 바로 꽂아 쓰는 **확장 프로그램 · MCP 플러그인 · 터미널 클라이언트**입니다. VS Code / Cursor 사이드바 확장, Claude / Codex / Antigravity용 MCP 및 MCP Apps 플러그인, 그리고 터미널 `glasspipe tui`로 동작합니다. 별도의 브라우저 창이나 추가 LLM API 키가 필요 없으며, 대상 저장소는 읽기 전용으로만 접근하고 자체 데이터는 `~/.glasspipe/`에 보관해 프로젝트에 어떤 파일도 만들지 않습니다.

---

<h2 id="빠른-시작">빠른 시작: 3단계, 실시간 동기화 포함</h2>

```bash
# 1. CLI 설치 (Node.js 20.19+ 및 Git 필요)
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. AI 클라이언트에 MCP + Skill + 동기화 훅을 추가하고 클라이언트 재시작
glasspipe setup

# 3. 프로젝트에서 연결을 확인한 뒤 맵 열기
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

세 단계를 마치면 맵과 코드가 양방향으로 연결됩니다(훅 지원: Codex CLI, Claude Code, Antigravity. Cursor는 MCP + Skill만).
- **코드가 바뀌면 → 맵이 갱신됩니다.** AI 턴이 끝날 때 새로운 드리프트가 처음 발견되면, `Stop` 훅이 같은 AI에게 `check_drift`를 실행해 해당 카드를 고친 뒤 턴을 마치게 합니다. 코드 확인과 맵 갱신만 하고 애플리케이션 코드는 바꾸지 않습니다.
- **맵에서 요청하면 → AI가 봅니다.** 카드에 남긴 수정 요청(`REQ-01`)은 참고 정보로 다음 메시지에 첨부됩니다. AI는 여전히 사용자의 말대로 움직이며, 명확히 요청할 때(예: "处理 REQ-01")만 요청을 가져갑니다.

`glasspipe doctor`는 설정을 확인합니다. 동기화에는 서비스 실행, 프로젝트 맵, 클라이언트 연결도 필요하며, Codex는 처음 시작할 때 새 훅 승인을 요청합니다. 코드와 맞지 않는 카드는 모든 화면에 표시되고(`源码缺失` / `源码已变`) `glasspipe drift`로 나열됩니다. 이전 버전에서 업그레이드할 때는 먼저 `glasspipe setup --dry-run`을 실행하세요. 자세한 내용: **[Live Sync 가이드](../guides/live-sync.md)** ([中文](../guides/zh/live-sync.md)).

---

<h2 id="스크린샷">스크린샷</h2>

### 1. VS Code / Cursor 내부 (사이드바 `.vsix`)
코드 편집기 바로 옆 액티비티 바에 자리합니다. 노드를 열어 설명과 영향 줄 번호를 확인하고 **에디터에서 열기**를 누르면 오른쪽 편집기의 해당 줄로 바로 이동하며, 수정 요청 등록과 `git diff` 검토도 IDE 안에서 끝낼 수 있습니다.

<p align="center">
  <img src="../../docs/assets/preview-vscode.png" alt="VS Code와 Cursor 사이드바에서 코드 줄로 바로 이동하는 Glasspipe" width="100%" />
</p>

### 2. Claude / AI 채팅 창 내부 (MCP Apps `ui://`)
MCP Apps를 지원하는 클라이언트(Claude Desktop, Cursor, VS Code Chat)에서 `show_glasspipe`를 호출하면 대화 스레드 안에 `ui://glasspipe/viewer`가 인라인으로 열립니다. 다크/라이트 테마가 자동 동기화되며 각 노드에서 바로 대화로 보낼 수 있습니다.

<p align="center">
  <img src="../../docs/assets/preview-claude-chat.png" alt="AI 채팅 스레드 안에 MCP Apps로 삽입된 Glasspipe" width="100%" />
</p>

### 3. 터미널 내부 (`glasspipe tui`)
Ghostty나 tmux 창 안에서 2D 아키텍처 맵, 사용자 흐름, 실행 현황을 그대로 표시합니다. 마우스 클릭, 휠 스크롤, 방향키 이동을 지원하며 모달로 소스 코드(`v`), 통합 `git diff`(`g`), 수정 요청 등록(`r`), 검색(`/`)까지 터미널을 벗어나지 않고 처리할 수 있습니다.

<p align="center">
  <img src="../../docs/assets/preview-tui.png" alt="tmux에서 실행 중인 Glasspipe 2D TUI" width="100%" />
</p>

### 세 가지 연동 뷰 (전체 캔버스 상세)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>사용자 흐름 및 오류 분기</strong><br />
      <sub>실제 사용자 동작에서 출발해 성공 결과, 오류 메시지, 가드 분기, 해당 소스 코드 줄까지 단계별로 펼칩니다.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-journey.png" alt="사용자 흐름 분기 트리와 오류 케이스" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>시스템 아키텍처</strong><br />
      <sub>계층별로 모듈과 호출 관계를 좌에서 우로 배치합니다. <code>+N</code>으로 하위 흐름에 진입하고, 구현 전 계획 카드도 그릴 수 있습니다.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-arch.png" alt="시스템 아키텍처 직교 모듈 맵" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>에이전트 · 스크립트 실행 기록</strong><br />
      <sub>자잘한 CLI 명령과 도구 호출을 읽기 쉬운 단계(탐색 → 구현 → 검증)와 영향받은 모듈로 묶어 보여줍니다. 원시 로그는 기본적으로 접혀 있습니다.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-work.png" alt="작업 단계와 영향 모듈 보기" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="실행-환경">실행 환경</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/surfaces-light.svg">
  <img alt="Glasspipe 코어가 터미널 TUI, IDE 사이드바, MCP Apps로 연결되는 구조" src="../../docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| 인터페이스 | 추천 환경 | 지원 기능 | 여는 방법 |
|---|---|---|---|
| **터미널 TUI** | tmux, Ghostty, Claude Code, Codex CLI | 2D 아키텍처/흐름/실행 보기, 마우스·방향키 탐색, 소스(`v`) 및 `git diff`(`g`), 수정 요청(`r`), 승인/반려(`a`/`x`), 검색(`/`) | `glasspipe tui` |
| **IDE 사이드바** | VS Code(`^1.85`), Cursor | 워크스페이스 자동 추적 및 멀티 루트 선택, 에디터 해당 줄로 바로 이동, 요청 등록·diff 검토·재스캔 | `extensions/vscode/glasspipe-1.3.0.vsix` 설치 |
| **MCP Apps (`ui://`)** | Claude Desktop, Cursor, VS Code Chat 등 지원 클라이언트 | 채팅 창 안에 `ui://glasspipe/viewer`(`text/html;profile=mcp-app`)를 인라인 렌더링. 호스트 다크/라이트 테마 동기화 및 대화로 보내기(`ui/message`) 지원, 외부 네트워크 호출 없음 | MCP 도구 `show_glasspipe` 호출 |
| **브라우저** *(선택)* | 전체 화면 검토 또는 여러 저장소 나란히 비교 | 탭별 `/?project=<id>` 격리, `⌘K` 검색, 실행 리플레이 | `glasspipe` |

### 상세 가이드 (English / 简体中文)
- **[Live Sync: 3단계 설정](../guides/live-sync.md)** ([中文](../guides/zh/live-sync.md))
- **[터미널 2D TUI & tmux 4분할 가이드](../guides/terminal-tui.md)** ([中文](../guides/zh/terminal-tui.md))
- **[VS Code / Cursor 사이드바 가이드 (.vsix)](../guides/ide-sidebar.md)** ([中文](../guides/zh/ide-sidebar.md))
- **[MCP Apps 인라인 채팅 가이드 (`ui://`)](../guides/mcp-apps.md)** ([中文](../guides/zh/mcp-apps.md))
- **[AI 클라이언트 연결 (`glasspipe setup` & 플러그인)](../guides/ai-clients.md)** ([中文](../guides/zh/ai-clients.md))
- **[4가지 일상 워크플로](../guides/workflows.md)** ([中文](../guides/zh/workflows.md))

### 동작 원칙
- **저장소 무오염**: 맵, 수정 요청, 실행 기록은 모두 `~/.glasspipe/projects/<id>/`에 프로젝트별로 저장되며 대상 저장소에 `.pipeline/`을 만들지 않습니다.
- **읽기 전용 샌드박스**: 소스 미리보기와 `git diff`는 프로젝트 루트 내부로 제한되고 `..`, 루트를 벗어나는 심볼릭 링크, `.env*`, `.pem`, `.key` 파일을 차단합니다. 실행 로그의 비밀값은 저장 전 마스킹됩니다.
- **추가 API 키 불필요**: Glasspipe 자체는 외부 LLM을 호출하지 않습니다. 코드에서 진입점과 오류 문자열을 직접 추출하고 이미 사용 중인 AI 클라이언트와 MCP로 연결됩니다.

---

<h2 id="설치">설치</h2>

Node.js `20.19+`(또는 `22.12+`)와 Git이 필요합니다.

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

아무 저장소에서 바로 실행할 수 있습니다.

```bash
cd /path/to/your/project

glasspipe tui           # 현재 터미널에서 실시간 2D TUI 실행
glasspipe tui --once    # 한 프레임만 출력하고 종료 (스크립트/비-TTY용)
glasspipe               # 선택: 브라우저에서 열기
glasspipe doctor        # 서비스, 각 클라이언트, 이 프로젝트의 맵 점검
glasspipe drift         # 코드와 맞지 않는 카드 나열
glasspipe status        # 실행 상태 확인
glasspipe stop          # 공용 엔진 종료
```

tmux에서 여러 CLI 에이전트를 함께 쓸 때는 4분할 구성이 편합니다. 왼쪽 위(높이 65%)에 메인 에이전트, 왼쪽 아래(높이 35%)에 `glasspipe tui`, 오른쪽은 위아래 50%씩 Claude Code와 Codex에 배치하고, 큰 지도를 보고 싶을 때 TUI 창에서 `Ctrl-b z`로 전체 화면 확대/복원을 전환하면 됩니다.

---

<h2 id="ai-클라이언트-연결">AI 클라이언트 연결</h2>

### 방법 1: `glasspipe setup` (권장)
`glasspipe setup`은 설치된 클라이언트를 감지해 MCP 서버, Skill, 동기화 훅을 **사용자 수준 설정 파일**에만 추가합니다. JSONC / TOML 서식과 기존 훅을 유지하고, 같은 내용은 다시 쓰지 않으며, 충돌하는 설정은 덮어쓰지 않고 멈추고, `--undo`용 영수증 경로를 출력합니다. 설치 후 클라이언트를 재시작하고 `glasspipe doctor`를 실행하세요.

```bash
glasspipe setup --dry-run                       # 파일 수정 없이 변경 계획만 확인
# 둘 중 하나:
glasspipe setup                                 #   MCP + Skill + 동기화 훅(기본)
glasspipe setup --no-hooks                      #   MCP와 Skill만(설치된 훅은 지우지 않음)
# 선택:
glasspipe setup --client codex,claude,cursor,agy  # 일부 클라이언트만
glasspipe setup --undo /path/to/receipt.json    # 수정되지 않은 항목 안전 롤백
glasspipe doctor                                # 서비스, 각 클라이언트, 이 프로젝트의 맵 점검
```

| 클라이언트 | MCP 설정 파일 | Skill 디렉터리 | 동기화 훅 |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop 등** | stdio 명령 `glasspipe`, 인자 `["mcp"]` | `show_glasspipe` 및 `ui://glasspipe/viewer` 지원 | — |

### 방법 2: 플러그인 마켓플레이스
*(중복 등록을 피하려면 같은 클라이언트에서 `glasspipe setup`과 플러그인 중 하나만 선택하세요.)*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

**Antigravity**는 `plugins/antigravity/glasspipe/`에서 설치할 수 있습니다(`agy plugin validate --strict ./plugins/antigravity/glasspipe`로 검증).

### 방법 3: VS Code / Cursor 확장 (`.vsix`)
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor: cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="주요-사용법">주요 사용법</h2>

### 처음 보는 코드베이스의 흐름과 오류 파악하기
연결된 AI에게 이렇게 요청하세요.
> "Glasspipe로 이 프로젝트의 전체 아키텍처와 핵심 사용자 흐름을 그려줘."

에이전트는 `get_cold_start_context`로 진입점과 오류 문구를 한 번에 받아 **사용자 흐름**과 **시스템 아키텍처**를 작성하고, `check_drift`로 모든 카드가 실제 코드와 맞는지 검증합니다. MCP Apps 지원 호스트에서는 *"Glasspipe로 이 프로젝트 지도 보여줘"*라고 말하면 대화 창에 바로 열립니다.

### 코딩 전에 설계 먼저 그리기
> "코드 작성 전에 Glasspipe로 [기능 X]의 모듈 구조와 오류 분기부터 그려줘."

에이전트가 점선 `planned` 카드로 초안을 만듭니다. 지도 위에서 구조를 조정한 뒤 구현을 시작하면, 실제 코드가 연결된 카드부터 일반 카드로 전환됩니다.

### 특정 분기를 짚어 수정 맡기고 diff로 검토하기
1. TUI(`r`), IDE 사이드바, MCP Apps, 또는 브라우저에서 수정할 단계나 특정 오류를 고릅니다.
2. 변경 요구를 적어 대기열에 올립니다(MCP Apps에서는 대화로 바로 보낼 수도 있습니다).
3. 연결된 아무 AI에서 *"Glasspipe에 표시해 둔 수정 사항 처리해줘"*라고 하거나 `/glasspipe:glasspipe_next`를 실행합니다.
4. 에이전트가 요청(`REQ-01`)을 가져가 해당 범위만 수정하고 지도를 갱신합니다. 카드에서 통합 `git diff`를 확인한 뒤 승인(`a`)하거나 재수정(`x`)을 요청합니다.

### 에이전트 실행과 자체 테스트 스크립트 추적하기
**Claude Code**와 **Codex CLI** 세션은 별도 설정 없이 자동으로 수집되어 단계와 영향 모듈로 정리됩니다. 자체 E2E 테스트나 스크립트는 MCP(`start_run` / `record_span` / `finish_run`) 또는 HTTP로 전송할 수 있습니다.

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"Import Flow Regression"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"Check 404 handling","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="레퍼런스">레퍼런스</h2>

<details>
<summary><strong>MCP 리소스 · 프롬프트 · 도구</strong></summary>

<br />

| 종류 | 이름 | 설명 |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | 단일 파일 MCP Apps HTML 뷰어 (`text/html;profile=mcp-app`) |
| Prompt | `map_project` | 기존 저장소의 사용자 흐름과 아키텍처 작성 |
| Prompt | `design_blueprint` | 구현 전 `planned` 설계 보드 작성 |
| Prompt | `glasspipe_next` | 대기 중인 다음 수정 요청을 가져와 구현·동기화 후 보고 |
| Tool | `show_glasspipe` | 인라인 MCP App 열기(`_meta.ui.resourceUri`), 텍스트 전용 호스트에는 요약 반환 |
| Tool | `resolve_project` | 워크스페이스 절대 경로를 `project_id`와 루프백 URL로 해석 |
| Tool | `get_cold_start_context` | 패키지 구조, 진입점, 오류 문자열, 미커버 핫 파일 반환 |
| Tool | `sync_pipeline` / `upsert_nodes` | 보드·노드·엣지·내부 추적 단계 전체/부분 갱신 |
| Tool | `check_drift` / `get_pipeline_context` | 현재 소스와 카드의 일치 여부 검사 또는 상세 컨텍스트 조회 |
| Tool | `delete_board` | 더 이상 필요 없는 보드를 삭제하고 연결된 링크 정리 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 수정 요청 목록 조회, 원자적 선점, 완료 보고 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 구조화된 실행 기록 전송 및 조회 |
| Tool (앱 전용) | `glasspipe_app_read` / `glasspipe_app_mutate` | 샌드박스 뷰어가 호출하는 화이트리스트 읽기/쓰기 도구 (`visibility: ["app"]`) |

</details>

<details>
<summary><strong>환경 변수 및 로컬 HTTP / WebSocket API</strong></summary>

<br />

| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Web, REST, WebSocket, MCP가 공유하는 루프백 포트 |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 맵, 요청, 실행 기록, setup 영수증 저장 디렉터리 |
| `PIPELINE_WATCH` | `1` | `0`으로 설정하면 파일 및 로컬 세션 감시 비활성화 |
| `GLASSPIPE_DEV_ORIGINS` | *(비어 있음)* | 개발 시 명시적으로 허용할 origin (예: `http://localhost:5173`, 와일드카드 불가) |

프로젝트 API는 모두 `?project_id=<encoded>`를 받습니다(`GET /api/boards`, `GET /api/search`, `GET /api/file`, `GET /api/diff`, `POST /api/requests`, `WS /ws?project_id=<id>`). 전체 명세는 [docs/CONTRACT.md](../../docs/CONTRACT.md)를 참고하세요.

</details>

---

<h2 id="개발">개발</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # 로컬 개발 모드
npm run build:release              # server, web, cli, 단일 파일 MCP App 빌드
npm run test:mcp-app               # MCP Apps 서버/stdio (7) + 게스트 브리지 (31)
npm run test:tui-canvas            # 2D TUI 레이아웃·캔버스 엔진 (13)
npm run test:tui                   # TUI, PTY, SGR 마우스, 라이브 서버 테스트 (31)
npm run test:vscode                # VS Code / Cursor 확장 브리지 및 VSIX (83)
npm run test:plugins               # Codex, Claude Code, Antigravity 플러그인 검증
npm run test:v13                   # 데몬 격리, CLI, setup 전체 테스트 (284)
npm run test:live-sync             # 동기화 훅, setup, drift, doctor 테스트 (63)
```

```text
glasspipe/
├── server/              # 백그라운드 서버 (REST, WS, MCP, ui:// MCP Apps, 코드 스캐너)
├── cli/                 # CLI (`glasspipe`, `tui`, `setup`, `mcp` stdio 프록시, 2D TUI)
├── web/                 # React/XYFlow UI (브라우저, IDE 사이드바 브리지, MCP App 게스트)
├── extensions/vscode/   # VS Code / Cursor 사이드바 확장 (.vsix)
├── plugins/             # Codex, Claude Code, Antigravity용 플러그인 패키지
├── skills/glasspipe/    # 연결된 에이전트용 SKILL.md 안내
└── docs/                # PRODUCT_VISION.md, CONTRACT.md, README 이미지
```

### 추가 문서 및 라이선스
- [제품 비전](../../docs/PRODUCT_VISION.md)
- [인터페이스 계약](../../docs/CONTRACT.md)
- [Agent Skill](../../skills/glasspipe/SKILL.md)
- [Live Sync 가이드](../guides/live-sync.md)
- 라이선스: MIT
