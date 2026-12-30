<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/hero-light.svg">
  <img alt="Glasspipe — 看懂專案怎麼運作，指著圖讓 AI 修改，對照 diff 驗收" src="../../docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](../../README.md) &nbsp;|&nbsp; [简体中文](../../README_zh.md) &nbsp;|&nbsp; **繁體中文** &nbsp;|&nbsp; [日本語](README.ja.md) &nbsp;|&nbsp; [한국어](README.ko.md) &nbsp;|&nbsp; [Español](README.es.md)

<br />

[![版本](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](../../docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](../../cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](../../docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#快速開始">快速開始</a> ·
  <a href="#實機截圖">實機截圖</a> ·
  <a href="#執行方式">執行方式</a> ·
  <a href="#安裝">安裝</a> ·
  <a href="#連接-ai-用戶端">連接 AI</a> ·
  <a href="#常見用法">常見用法</a> ·
  <a href="#介面參考">介面參考</a> ·
  <a href="#本機開發">本機開發</a>
</p>

</div>

---

Glasspipe 為程式碼庫維護一張跟著原始碼同步的互動地圖：使用者從入口到每一種錯誤怎麼走、各模組之間怎麼呼叫、AI 正在修改哪一塊程式碼，每張卡片都對應到真實程式碼行。

Glasspipe 以**擴充套件與用戶端**的形式直接裝進你正在使用的開發環境：VS Code / Cursor 側邊欄擴充套件、Claude / Codex / Antigravity 的 MCP 外掛，以及終端機裡的 `glasspipe tui`。不需要另開瀏覽器，也不用額外設定大型語言模型 API Key；它對目標專案目錄只讀，資料隔離存放在 `~/.glasspipe/`，不會寫入任何檔案到你的專案裡。

---

<h2 id="快速開始">快速開始：三步裝好，內建即時同步</h2>

```bash
# 1. 安裝 CLI（需要 Node.js 20.19+ 與 Git）
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. 為 AI 用戶端裝好 MCP + Skill + 即時同步鉤子，然後重新啟動用戶端
glasspipe setup

# 3. 在專案裡確認全部接通，再打開看板
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

三步完成後，看板與程式碼就雙向連上了（鉤子支援 Codex CLI、Claude Code 與 Antigravity；Cursor 只裝 MCP + Skill）：
- **程式碼變了 → 看板自動更新。** AI 一輪回覆結束、第一次出現新的漂移時，`Stop` 鉤子會讓同一個 AI 先呼叫 `check_drift` 把這些卡片改對，再結束這一輪。它只核對原始碼、更新看板，不改業務程式碼。
- **對著看板提需求 → AI 看得到。** 你在卡片上提的修改需求（`REQ-01`）會作為參考附加到你的下一則訊息裡。AI 仍照你的話做事，只有你明確要求時（例如「處理 REQ-01」）才會領取。

`glasspipe doctor` 檢查的是設定；即時同步還需要服務在執行、專案已建圖、用戶端已連線，Codex 首次啟動時還要核准新鉤子。各個入口都會標出對不上的卡片（`源码缺失` / `源码已变`），`glasspipe drift` 會列出它們。從舊版升級請先執行 `glasspipe setup --dry-run`。完整說明見 **[即時同步教學](../guides/zh/live-sync.md)**（[EN](../guides/live-sync.md)）。

---

<h2 id="實機截圖">實機截圖</h2>

### 1. 在 VS Code / Cursor 裡（左側邊欄 `.vsix`）
安裝擴充套件後常駐在左側活動列，緊鄰程式碼編輯區。點開任意節點可檢視說明、影響行號與程式碼預覽，點 **「在編輯器開啟」** 直接跳到右側對應程式碼行，提交修改要求與檢視 `git diff` 也都在側邊欄完成。

<p align="center">
  <img src="../../docs/assets/preview-vscode.png" alt="Glasspipe 在 VS Code / Cursor 側邊欄中點選節點並直達右側程式碼行" width="100%" />
</p>

### 2. 在 Claude / AI 對話視窗裡（MCP Apps `ui://`）
在支援 MCP Apps 的圖形用戶端（Claude Desktop、Cursor、VS Code Chat）中，請 AI 呼叫 `show_glasspipe`，對話訊息內就會原地嵌出可互動地圖：自動跟隨宿主深色／淺色主題，點選節點後還可按 **「發回對話」** 將修改要求送回輸入框。

<p align="center">
  <img src="../../docs/assets/preview-claude-chat.png" alt="Glasspipe 透過 MCP Apps 直接內嵌在 Claude / AI 對話視窗中" width="100%" />
</p>

### 3. 在終端機裡（`glasspipe tui`）
直接在 Ghostty 或 tmux 窗格裡顯示 2D 框線架構圖、使用者流程與執行進度。支援滑鼠單擊選取、雙擊展開子流程、滾輪捲動，以及方向鍵選卡片、按 `v` 看原始碼、按 `g` 看 `git diff`、按 `r` 提交修改要求、按 `/` 搜尋。

<p align="center">
  <img src="../../docs/assets/preview-tui.png" alt="Glasspipe 終端機 2D TUI 在 tmux 中的實機畫面" width="100%" />
</p>

### 三張連動檢視（完整畫布細節）

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>使用者全流程與錯誤分支</strong><br />
      <sub>從使用者的真實起點逐層展開，每一種成功結果、錯誤訊息與旁路條件都連到原始碼行。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-journey.png" alt="使用者全流程分支樹與錯誤分支" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>系統架構</strong><br />
      <sub>依層級由左到右排列模組與呼叫關係，點 <code>+N</code> 可繼續展開內部流程，也支援先畫規劃中的虛線卡片。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-arch.png" alt="系統架構正交模組圖" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>工作紀錄檢視（Agent 與腳本執行歷程）</strong><br />
      <sub>把零散的終端機指令與工具呼叫整理成可讀的階段（調研、修改、驗證）與受影響模組，原始步驟明細預設摺疊，需要排查時再展開。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-work.png" alt="工作階段與受影響模組檢視" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="執行方式">執行方式</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/surfaces-light.svg">
  <img alt="Glasspipe 核心連接終端機 TUI、IDE 側邊欄與 MCP Apps 對話視窗" src="../../docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| 使用介面 | 適合情境 | 可執行的操作 | 開啟方式 |
|---|---|---|---|
| **終端機 TUI** | 習慣在 tmux / Ghostty 使用 Claude Code、Codex CLI | 瀏覽 2D 架構圖/流程圖/工作進度，滑鼠與方向鍵導覽，看原始碼（`v`）與 `git diff`（`g`），提要求（`r`），驗收通過或退回（`a`/`x`），搜尋（`/`） | `glasspipe tui` |
| **IDE 側邊欄** | VS Code（`^1.85`）、Cursor 使用者 | 自動跟隨工作區或切換多根目錄，點程式碼參照直接跳到編輯器對應行，在側邊欄內提要求、看 diff 驗收、重新掃描 | 安裝 `extensions/vscode/glasspipe-1.3.0.vsix` |
| **AI 對話視窗（`ui://`）** | Claude Desktop、Cursor、VS Code Chat 等支援 MCP Apps 的用戶端 | 在對話視窗中原地繪製 `ui://glasspipe/viewer`（`text/html;profile=mcp-app`），隨宿主切換明暗主題，支援「發回對話」（`ui/message`），沙箱內不發出外部網路請求 | 呼叫 MCP 工具 `show_glasspipe` |
| **瀏覽器** *（選用）* | 想大螢幕檢視，或並排對照多個專案 | 每個分頁依 `/?project=<id>` 隔離，支援 `⌘K` 全域搜尋與執行重播 | `glasspipe` |

### 分情境詳細教學（[English](../guides/workflows.md) / [简体中文](../guides/zh/workflows.md)）
- **[即時同步：三步開箱](../guides/zh/live-sync.md)**（[EN](../guides/live-sync.md)）
- **[終端機 2D TUI 與 tmux 4 窗格教學](../guides/zh/terminal-tui.md)**（[EN](../guides/terminal-tui.md)）
- **[VS Code / Cursor 側邊欄教學](../guides/zh/ide-sidebar.md)**（[EN](../guides/ide-sidebar.md)）
- **[AI 對話視窗內嵌教學（MCP Apps · `ui://`）](../guides/zh/mcp-apps.md)**（[EN](../guides/mcp-apps.md)）
- **[連接 AI 用戶端教學（`glasspipe setup` 與外掛）](../guides/zh/ai-clients.md)**（[EN](../guides/ai-clients.md)）
- **[四種日常工作流實作教學](../guides/zh/workflows.md)**（[EN](../guides/workflows.md)）

### 設計邊界
- **不寫入目標專案目錄**：所有地圖、修改請求與執行紀錄都依專案存放在 `~/.glasspipe/projects/<id>/`，不會產生 `.pipeline/`。
- **原始碼讀取具沙箱保護**：原始碼預覽與 `git diff` 嚴格限制在專案根目錄內，攔截 `..`、跳出根目錄的符號連結、`.env*`、`.pem`、`.key`；執行紀錄中的機密資訊在寫入前會先遮罩。
- **不需額外 API Key**：Glasspipe 本身不呼叫外部大型語言模型，只直接從程式碼提取入口與錯誤字串，畫圖與改程式都透過 MCP 沿用你正在使用的 AI 用戶端。

---

<h2 id="安裝">安裝</h2>

需要 Node.js `20.19+`（或 `22.12+`）與 Git。

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

安裝完成後，在任意專案目錄執行：

```bash
cd /path/to/your/project

glasspipe tui           # 在目前終端機開啟即時 2D 畫布 TUI
glasspipe tui --once    # 輸出一幀靜態畫面後結束（適合腳本或非 TTY）
glasspipe               # 選用：在瀏覽器開啟
glasspipe doctor        # 檢查背景服務、各用戶端與目前專案的看板
glasspipe drift         # 列出與原始碼對不上的卡片
glasspipe status        # 查看執行狀態
glasspipe stop          # 停止共用的背景程序
```

如果你在 tmux 搭配多個命令列 AI 一起工作，很適合用 4 窗格配置：左上主控（65% 高）、左下常駐 `glasspipe tui`（35% 高），右側上下平分給 Claude Code 與 Codex（各 50% 高）。想看大圖時在 TUI 窗格按 `Ctrl-b z` 放大，看完再按一次還原。

---

<h2 id="連接-ai-用戶端">連接 AI 用戶端</h2>

### 方式一：`glasspipe setup`（推薦）
`glasspipe setup` 會自動偵測已安裝的用戶端，裝好 MCP 服務、Skill 與即時同步鉤子，只修改**使用者層級設定檔**，不會更動專案目錄。它保留 JSONC / TOML 原有註解與格式以及既有鉤子，內容一致不重複寫入，遇到衝突會停下來提示而不是覆寫，寫完後會輸出收據路徑供 `--undo` 還原。裝完重新啟動用戶端，再執行 `glasspipe doctor`。

```bash
glasspipe setup --dry-run                       # 先預覽將修改的檔案
# 任選一種：
glasspipe setup                                 #   MCP + Skill + 即時同步鉤子（預設）
glasspipe setup --no-hooks                      #   只裝 MCP 與 Skill（不會移除已裝的鉤子）
# 選用：
glasspipe setup --client codex,claude,cursor,agy  # 只設定部分用戶端
glasspipe setup --undo /path/to/receipt.json    # 依收據還原未手動改過的項目
glasspipe doctor                                # 檢查背景服務、各用戶端與目前專案的看板
```

| 用戶端 | 使用者層級 MCP 設定檔 | Skill 目錄 | 即時同步鉤子 |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop 等** | 新增 stdio 指令 `glasspipe`，參數 `["mcp"]` | 支援 `show_glasspipe` 與 `ui://glasspipe/viewer` | — |

### 方式二：外掛市集安裝
*（同一用戶端在 `glasspipe setup` 與外掛套件間擇一即可，避免重複註冊。）*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

**Antigravity** 可從 `plugins/antigravity/glasspipe/` 安裝（支援 `agy plugin validate --strict ./plugins/antigravity/glasspipe` 驗證）。

### 方式三：VS Code / Cursor 擴充套件（`.vsix`）
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor：cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="常見用法">常見用法</h2>

### 接手陌生專案，先看清主流程與錯誤分支
在連好 Glasspipe 的 AI 對話裡說一句：
> 「用 Glasspipe 畫出這個專案的整體架構和核心流程」

AI 會先呼叫 `get_cold_start_context` 取得入口檔案與錯誤訊息（不必全倉盲搜），畫出「使用者全流程」與「系統架構」兩張圖，再跑 `check_drift` 核對每張卡片的程式碼位置。在支援 MCP Apps 的用戶端裡，直接說「用 Glasspipe 顯示目前專案地圖」就會在對話中展開互動圖。

### 寫程式前先畫藍圖
> 「先用 Glasspipe 梳理一下要做的 [功能 X] 模組和異常分支，先畫圖暫不寫程式」

AI 會用虛線「規劃中」卡片畫出模組與分支。先對著圖調整設計，定案後再開始實作；每完成一塊程式碼並關聯上去，對應卡片就會轉成正式卡片。

### 指著某條分支讓 AI 改，對照 diff 驗收
1. 在 TUI（按 `r`）、IDE 側邊欄、MCP Apps 或瀏覽器選中某個步驟或某一條錯誤。
2. 寫清楚修改內容並送入佇列（在 MCP Apps 中也可直接按「發回對話」）。
3. 告訴任意連著 Glasspipe 的 AI：「處理我在地圖標記的那一處」（或使用 `/glasspipe:glasspipe_next`）。
4. AI 領取請求（`REQ-01`），依指定範圍修改並同步更新地圖。回到卡片點開統一 `git diff`，確認無誤按 `a` 通過，不滿意按 `x` 退回。

### 查看 AI 執行過程或串接自有測試腳本
**Claude Code** 與 **Codex CLI** 的執行紀錄會自動被收集，整理成階段與受影響模組，不需額外設定。若要把自己的 E2E 或自動化腳本接進來，可使用 MCP（`start_run` / `record_span` / `finish_run`）或 HTTP：

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"匯入流程回歸"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"驗證 404 攔截","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="介面參考">介面參考</h2>

<details>
<summary><strong>MCP 資源、提示詞與工具</strong></summary>

<br />

| 類型 | 名稱 | 用途 |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | 單檔自包含的 MCP Apps 互動檢視器（`text/html;profile=mcp-app`） |
| Prompt | `map_project` | 為既有程式碼庫繪製使用者全流程與系統架構 |
| Prompt | `design_blueprint` | 寫程式前先繪製規劃中的藍圖 |
| Prompt | `glasspipe_next` | 領取、實作、更新地圖並回報下一筆修改請求 |
| Tool | `show_glasspipe` | 在對話視窗開啟內嵌檢視（`_meta.ui.resourceUri`），純文字用戶端回退為簡短摘要 |
| Tool | `resolve_project` | 依工作區絕對路徑解析 `project_id` 與回環連結 |
| Tool | `get_cold_start_context` | 一次回傳套件結構、入口、錯誤字串與尚未涵蓋的熱點檔案 |
| Tool | `sync_pipeline` / `upsert_nodes` | 整版寫入或依 id 增量更新畫布、狀態與幕後步驟 |
| Tool | `check_drift` / `get_pipeline_context` | 檢查卡片是否落後於原始碼，或讀取完整節點脈絡 |
| Tool | `delete_board` | 刪除不再需要的畫板，並清理指向它的連結 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 查看、原子領取並回報地圖上的修改請求 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 上報或查詢結構化執行紀錄 |
| Tool（僅 App） | `glasspipe_app_read` / `glasspipe_app_mutate` | 供 `ui://glasspipe/viewer` 沙箱呼叫的白名單讀寫工具（`visibility: ["app"]`） |

</details>

<details>
<summary><strong>環境變數與本機 HTTP / WebSocket 介面</strong></summary>

<br />

| 環境變數 | 預設值 | 說明 |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Web、REST、WebSocket 與 MCP 共用的本機連接埠 |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | 地圖、請求佇列、執行紀錄與 setup 收據的存放目錄 |
| `PIPELINE_WATCH` | `1` | 設為 `0` 關閉檔案變更與本機工作階段監測 |
| `GLASSPIPE_DEV_ORIGINS` | *（空）* | 開發時明確允許的前端來源（例如 `http://localhost:5173`，不接受萬用字元） |

背景服務模式下，專案介面一律帶 `?project_id=<編碼後的編號>`（例如 `GET /api/boards`、`GET /api/search`、`GET /api/file`、`GET /api/diff`、`POST /api/requests`、`WS /ws?project_id=<id>`）。完整規格見 [docs/CONTRACT.md](../../docs/CONTRACT.md)。

</details>

---

<h2 id="本機開發">本機開發</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # 本機開發模式
npm run build:release              # 建置 server、web、cli 與單檔 MCP App 檢視器
npm run test:mcp-app               # MCP Apps 伺服端/代理 (7) + 客端橋接 (31)
npm run test:tui-canvas            # 終端機 2D 框線畫布引擎 (13)
npm run test:tui                   # 終端機 TUI、PTY、SGR 滑鼠與即時服務測試 (31)
npm run test:vscode                # VS Code / Cursor 擴充橋接與 VSIX 測試 (83)
npm run test:plugins               # Codex、Claude Code、Antigravity 外掛驗證
npm run test:v13                   # 背景服務隔離、CLI 與 setup 全套測試 (284)
npm run test:live-sync             # 即時同步鉤子、setup、drift 與 doctor 測試 (80)
```

```text
glasspipe/
├── server/              # 本機背景服務（REST、WS、MCP、ui:// MCP Apps、程式碼掃描）
├── cli/                 # 命令列工具（glasspipe、tui、setup、mcp stdio 代理、2D TUI）
├── web/                 # React/XYFlow 前端（瀏覽器、IDE 側邊欄橋接、MCP App 客端）
├── extensions/vscode/   # VS Code / Cursor 側邊欄擴充套件（.vsix）
├── plugins/             # Codex、Claude Code、Antigravity 外掛套件
├── skills/glasspipe/    # 給 AI 用的 SKILL.md 工作流說明
└── docs/                # PRODUCT_VISION.md、CONTRACT.md 與 README 配圖
```

### 相關文件與授權
- [產品定位與路線圖](../../docs/PRODUCT_VISION.md)
- [介面契約](../../docs/CONTRACT.md)
- [Agent Skill 說明](../../skills/glasspipe/SKILL.md)
- [即時同步教學](../guides/zh/live-sync.md)
- 授權條款：MIT
