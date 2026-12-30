<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/hero-light.svg">
  <img alt="Glasspipe — コードベースの動きを図で把握し、箇所を指定して AI に修正させ、diff で確認する" src="../../docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](../../README.md) &nbsp;|&nbsp; [简体中文](../../README_zh.md) &nbsp;|&nbsp; [繁體中文](README.zh-TW.md) &nbsp;|&nbsp; **日本語** &nbsp;|&nbsp; [한국어](README.ko.md) &nbsp;|&nbsp; [Español](README.es.md)

<br />

[![Version](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](../../docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](../../cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](../../docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#クイックスタート">クイックスタート</a> ·
  <a href="#スクリーンショット">スクリーンショット</a> ·
  <a href="#動作環境と表示先">表示先</a> ·
  <a href="#インストール">インストール</a> ·
  <a href="#ai-クライアントとの連携">AI 連携</a> ·
  <a href="#主な使い方">使い方</a> ·
  <a href="#リファレンス">リファレンス</a> ·
  <a href="#開発">開発</a>
</p>

</div>

---

Glasspipe は、実際のソースコード行に紐づいたリポジトリのインタラクティブマップを維持するツールです。ユーザーの操作フローとエラー分岐、モジュール間の構成、そして AI コーディングエージェントが今変更している箇所を一画面で確認できます。

Glasspipe は普段使っている開発環境へそのまま組み込める**拡張機能・プラグイン・ターミナルクライアント**です。VS Code / Cursor のサイドバー拡張、Claude / Codex / Antigravity 向け MCP & MCP Apps プラグイン、そしてターミナル用 `glasspipe tui` として動作します。専用ブラウザや追加の LLM API キーは不要で、対象リポジトリには読み取り専用でアクセスし、状態はすべて `~/.glasspipe/` に分けて保存するためリポジトリ内にファイルを生成しません。

---

<h2 id="クイックスタート">クイックスタート：3 ステップでリアルタイム同期まで</h2>

```bash
# 1. CLI をインストール（Node.js 20.19+ と Git が必要）
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. AI クライアントに MCP + Skill + 同期フックを追加し、クライアントを再起動
glasspipe setup

# 3. プロジェクトで接続を確認し、マップを開く
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

この 3 ステップで、マップとコードが双方向につながります（フック対応：Codex CLI・Claude Code・Antigravity。Cursor は MCP + Skill のみ）。
- **コードが変わる → マップが更新される。** AI のターン終了時に新しいずれが初めて見つかると、`Stop` フックが同じ AI に `check_drift` を実行させ、該当カードを直してからターンを終えます。確認するのはコードとマップの更新だけで、アプリのコードは変えません。
- **マップで依頼する → AI に見える。** カードに登録した修正依頼（`REQ-01`）は参考として次のメッセージに添付されます。AI はあなたの指示どおりに動き、明確に頼んだとき（例：「处理 REQ-01」）だけ依頼を引き受けます。

`glasspipe doctor` が確認するのは設定です。同期にはサービスの起動、プロジェクトのマップ、クライアントの接続も必要で、Codex は初回起動時に新しいフックの承認を求めます。ずれたカードはすべての表示先で示され（`源码缺失` / `源码已变`）、`glasspipe drift` で一覧できます。旧バージョンからの更新はまず `glasspipe setup --dry-run` を実行してください。詳細は **[Live Sync ガイド](../guides/live-sync.md)**（[中文](../guides/zh/live-sync.md)）。

---

<h2 id="スクリーンショット">スクリーンショット</h2>

### 1. VS Code / Cursor 内（サイドバー `.vsix`）
左側のアクティビティバーからエディタと並べて表示できます。ノードを選んで説明や影響行を確認し、**エディタで開く**を押すと右側の該当行へそのままジャンプ。修正依頼の登録や `git diff` の確認も IDE 内で完結します。

<p align="center">
  <img src="../../docs/assets/preview-vscode.png" alt="VS Code / Cursor のサイドバーからエディタの該当行へジャンプする Glasspipe" width="100%" />
</p>

### 2. Claude / AI チャット内（MCP Apps `ui://`）
MCP Apps 対応クライアント（Claude Desktop、Cursor、VS Code Chat）で `show_glasspipe` を呼び出すと、会話スレッド内に `ui://glasspipe/viewer` がインライン描画されます。ダーク/ライトテーマへ自動追従し、各ノードからそのままチャットへ返信できます。

<p align="center">
  <img src="../../docs/assets/preview-claude-chat.png" alt="AI チャット内に MCP Apps として埋め込まれた Glasspipe" width="100%" />
</p>

### 3. ターミナル内（`glasspipe tui`）
Ghostty や tmux のペイン内に 2D の構成図・フロー図・実行状況を描画します。マウスクリック、ホイールスクロール、矢印キーによる空間移動に対応し、モーダルでソース表示（`v`）、`git diff`（`g`）、修正依頼の登録（`r`）、検索（`/`）を行えます。

<p align="center">
  <img src="../../docs/assets/preview-tui.png" alt="tmux 上で動作する Glasspipe 2D TUI" width="100%" />
</p>

### 3 つの連動ビュー（フルキャンバス詳細）

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>ユーザーフローとエラー分岐</strong><br />
      <sub>ユーザーの操作を起点に、成功パターン・エラーメッセージ・ガード分岐・該当ソース行まで展開できます。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-journey.png" alt="ユーザーフローの分岐ツリーとエラー表示" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>システム構成図</strong><br />
      <sub>レイヤー順に左から右へモジュールと依存関係を配置。<code>+N</code> から内部フローへドリルダウンでき、実装前の計画ノードも描けます。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-arch.png" alt="システム構成の直交モジュール図" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>エージェント / スクリプト実行ビュー</strong><br />
      <sub>細かいコマンドやツール呼び出しを「調査 → 実装 → 検証」のフェーズと影響モジュールに集約します。生ログは既定で折りたたまれます。</sub>
      <br /><br />
      <img src="../../docs/assets/preview-work.png" alt="マクロフェーズと影響モジュールの一覧" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="動作環境と表示先">動作環境と表示先</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/surfaces-light.svg">
  <img alt="Glasspipe コアがターミナル TUI、IDE サイドバー、MCP Apps へ接続する構成" src="../../docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| 表示先 | 向いている環境 | 主な操作 | 開き方 |
|---|---|---|---|
| **ターミナル TUI** | tmux、Ghostty、Claude Code、Codex CLI | 2D 構成図・フロー・実行状況の閲覧、マウス/キー操作、ソース（`v`）・`git diff`（`g`）確認、修正依頼（`r`）、承認/差し戻し（`a`/`x`）、検索（`/`） | `glasspipe tui` |
| **IDE サイドバー** | VS Code（`^1.85`）、Cursor | ワークスペース自動追従・マルチルート選択、エディタの該当行へのジャンプ、依頼送信・diff レビュー・再スキャン | `extensions/vscode/glasspipe-1.3.0.vsix` を導入 |
| **MCP Apps（`ui://`）** | Claude Desktop、Cursor、VS Code Chat などの対応クライアント | チャット内に `ui://glasspipe/viewer`（`text/html;profile=mcp-app`）をインライン描画。ホストのダーク/ライトテーマ追従とチャット送信（`ui/message`）に対応、iframe から外部通信なし | MCP ツール `show_glasspipe` |
| **ブラウザ** *（任意）* | 全画面での確認や複数リポジトリの並列比較 | タブごとに `/?project=<id>` で分離、`⌘K` 検索、実行リプレイ | `glasspipe` |

### 詳細ガイド（English / 简体中文）
- **[Live Sync：3 ステップ導入](../guides/live-sync.md)**（[中文](../guides/zh/live-sync.md)）
- **[ターミナル 2D TUI & tmux 4 ペイン](../guides/terminal-tui.md)**（[中文](../guides/zh/terminal-tui.md)）
- **[VS Code / Cursor サイドバー（.vsix）](../guides/ide-sidebar.md)**（[中文](../guides/zh/ide-sidebar.md)）
- **[MCP Apps インラインチャット（`ui://`）](../guides/mcp-apps.md)**（[中文](../guides/zh/mcp-apps.md)）
- **[AI クライアント連携（`glasspipe setup`・プラグイン）](../guides/ai-clients.md)**（[中文](../guides/zh/ai-clients.md)）
- **[4 つの日常ワークフロー](../guides/workflows.md)**（[中文](../guides/zh/workflows.md)）

### 設計上の制約
- **リポジトリを汚さない**：マップ・修正キュー・実行履歴は `~/.glasspipe/projects/<id>/` に保存し、対象リポジトリに `.pipeline/` などを生成しません。
- **読み取りサンドボックス**：ソース表示と `git diff` はプロジェクトルート内に制限し、`..`、ルート外へのシンボリックリンク、`.env*`、`.pem`、`.key` を拒否します。記録内のシークレットは保存前にマスクされます。
- **追加の API キー不要**：Glasspipe 自体は外部 LLM を呼びません。コードからルートやエラー文字列を直接抽出し、すでに使っている AI クライアントと MCP で連携します。

---

<h2 id="インストール">インストール</h2>

Node.js `20.19+`（または `22.12+`）と Git が必要です。

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

任意のリポジトリで実行します：

```bash
cd /path/to/your/project

glasspipe tui           # 現在のターミナルで 2D TUI を開く
glasspipe tui --once    # 1 フレーム出力して終了（スクリプトや非 TTY 向け）
glasspipe               # 任意：ブラウザで開く
glasspipe doctor        # サービス・各クライアント・このプロジェクトのマップを確認
glasspipe drift         # コードとずれたカードを一覧
glasspipe status        # 実行状態を確認
glasspipe stop          # 共有エンジンを停止
```

tmux で複数の CLI エージェントを使う場合は、左上にメインエージェント（高さ 65%）、左下に `glasspipe tui`（高さ 35%）、右側を上下 50% ずつ Claude Code と Codex に分ける 4 ペイン構成が扱いやすくなります。大きな図を見たいときは TUI ペインで `Ctrl-b z` を押せば一時的に全画面へ拡大できます。

---

<h2 id="ai-クライアントとの連携">AI クライアントとの連携</h2>

### 方法 1：`glasspipe setup`（推奨）
`glasspipe setup` はインストール済みクライアントを検出し、MCP サーバー・Skill・同期フックを**ユーザー設定ファイル**にだけ追加します。JSONC / TOML の書式と既存のフックを保ち、同一内容は書き直さず、競合する設定は上書きせずに停止し、`--undo` 用のレシートパスを出力します。追加後はクライアントを再起動し、`glasspipe doctor` を実行してください。

```bash
glasspipe setup --dry-run                       # 変更予定を確認（書き込みなし）
# どちらか一方：
glasspipe setup                                 #   MCP + Skill + 同期フック（既定）
glasspipe setup --no-hooks                      #   MCP と Skill のみ（導入済みのフックは削除しない）
# 任意：
glasspipe setup --client codex,claude,cursor,agy  # 一部のクライアントだけ
glasspipe setup --undo /path/to/receipt.json    # 未変更の項目を安全にロールバック
glasspipe doctor                                # サービス・各クライアント・このプロジェクトのマップを確認
```

| クライアント | MCP 設定ファイル | Skill ディレクトリ | 同期フック |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop など** | stdio コマンド `glasspipe`、引数 `["mcp"]` | `show_glasspipe` と `ui://glasspipe/viewer` に対応 | — |

### 方法 2：プラグインマーケットプレイス
*（重複登録を防ぐため、同一クライアントでは `glasspipe setup` かプラグインのどちらか一方のみを使用してください。）*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

**Antigravity** は `plugins/antigravity/glasspipe/` から導入できます（`agy plugin validate --strict ./plugins/antigravity/glasspipe` で検証可能）。

### 方法 3：VS Code / Cursor 拡張機能（`.vsix`）
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor の場合：cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="主な使い方">主な使い方</h2>

### 初めて触るリポジトリの構造とエラーを把握する
連携済みの AI に次のように依頼します：
> 「Glasspipe でこのプロジェクトの全体構成と主要なユーザーフローを描いて」

AI は `get_cold_start_context` でエントリーポイントとエラー文字列をまとめて取得し、ユーザーフローとシステム構成図を作成したうえで `check_drift` によりコードとの整合性を検証します。MCP Apps 対応ホストでは「Glasspipe でこのプロジェクトのマップを表示して」と頼むとチャット内にそのまま描画されます。

### 実装前に設計の下書きを作る
> 「コードを書く前に、Glasspipe で [機能 X] のモジュール構成とエラー分岐を設計して」

AI は破線の計画ノード（`planned`）で図を作成します。図上で方針を固めてから実装に入ると、コードと紐づいたノードから順に通常のカードへ切り替わります。

### 箇所を指定して AI に修正させ、diff で確認する
1. TUI（`r`）、IDE サイドバー、MCP Apps、またはブラウザで対象のステップやエラーを選択します。
2. 変更内容を入力してキューへ登録します（MCP Apps ではチャットへ直接送信も可能）。
3. 任意の AI クライアントで「Glasspipe でマークした箇所を修正して」（または `/glasspipe:glasspipe_next`）と指示します。
4. AI がリクエスト（`REQ-01`）を取得して修正・マップ更新後に報告します。カード上の `git diff` を確認し、承認（`a`）または再修正（`x`）を選びます。

### エージェントや独自テストの実行状況を追う
**Claude Code** / **Codex CLI** セッションは自動で読み取られ、フェーズと影響モジュールに整理されます。独自の E2E やスクリプトは MCP（`start_run` / `record_span` / `finish_run`）または HTTP から送信できます：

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

<h2 id="リファレンス">リファレンス</h2>

<details>
<summary><strong>MCP リソース・プロンプト・ツール一覧</strong></summary>

<br />

| 種別 | 名前 | 役割 |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | 単一ファイル構成の MCP Apps ビューア（`text/html;profile=mcp-app`） |
| Prompt | `map_project` | 既存リポジトリのユーザーフローとシステム構成図を作成 |
| Prompt | `design_blueprint` | 実装前の計画ノードによる設計図を作成 |
| Prompt | `glasspipe_next` | キュー内の修正依頼を取得・実装・同期して報告 |
| Tool | `show_glasspipe` | インライン MCP App を表示（`_meta.ui.resourceUri`）。テキスト専用ホストには要約を返却 |
| Tool | `resolve_project` | ワークスペース絶対パスから `project_id` と URL を解決 |
| Tool | `get_cold_start_context` | パッケージ構成、エントリーポイント、エラー文字列、未カバーの高頻度ファイルを返却 |
| Tool | `sync_pipeline` / `upsert_nodes` | ボードやノード・エッジ・内部トレースの一括/差分更新 |
| Tool | `check_drift` / `get_pipeline_context` | ソースコードとの差分検証、またはノード詳細の取得 |
| Tool | `delete_board` | 不要になったボードを削除し、そこへのリンクを解除 |
| Tool | `list_requests` / `claim_request` / `complete_request` | 修正依頼の一覧・排他取得・完了報告 |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | 構造化された実行履歴の記録と取得 |
| Tool（App 専用） | `glasspipe_app_read` / `glasspipe_app_mutate` | サンドボックス内のビューアから呼ばれるホワイトリスト制の読み書きツール（`visibility: ["app"]`） |

</details>

<details>
<summary><strong>環境変数とローカル HTTP / WebSocket API</strong></summary>

<br />

| 環境変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Web・REST・WebSocket・MCP で共有するループバックポート |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | マップ、依頼、実行履歴、setup レシートの保存先 |
| `PIPELINE_WATCH` | `1` | `0` にするとファイル監視とローカルセッション検出を無効化 |
| `GLASSPIPE_DEV_ORIGINS` | *（空）* | 開発時に明示的に許可するオリジン（例：`http://localhost:5173`、ワイルドカード不可） |

プロジェクト単位の API には `?project_id=<encoded>` を付与します（`GET /api/boards`、`GET /api/search`、`GET /api/file`、`GET /api/diff`、`POST /api/requests`、`WS /ws?project_id=<id>` など）。詳細仕様は [docs/CONTRACT.md](../../docs/CONTRACT.md) を参照してください。

</details>

---

<h2 id="開発">開発</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # ローカル開発モード
npm run build:release              # server / web / cli / 単一ファイル MCP App をビルド
npm run test:mcp-app               # MCP Apps サーバー・stdio (7) + ゲストブリッジ (31)
npm run test:tui-canvas            # 2D TUI レイアウト・キャンバスエンジン (13)
npm run test:tui                   # TUI・PTY・SGR マウス・ライブサーバー統合テスト (31)
npm run test:vscode                # VS Code / Cursor 拡張ブリッジ・VSIX テスト (83)
npm run test:plugins               # Codex / Claude Code / Antigravity プラグイン検証
npm run test:v13                   # サーバー分離・CLI・setup テストスイート (284)
npm run test:live-sync             # 同期フック・setup・drift・doctor テスト (80)
```

```text
glasspipe/
├── server/              # バックグラウンドサーバー（REST / WS / MCP / ui:// MCP Apps / スキャナ）
├── cli/                 # CLI（glasspipe / tui / setup / mcp stdio プロキシ / 2D TUI）
├── web/                 # React/XYFlow UI（ブラウザ / IDE サイドバー / MCP App ゲスト）
├── extensions/vscode/   # VS Code / Cursor サイドバー拡張機能（.vsix）
├── plugins/             # Codex / Claude Code / Antigravity 向けプラグイン
├── skills/glasspipe/    # エージェント向け SKILL.md
└── docs/                # PRODUCT_VISION.md、CONTRACT.md、README 画像
```

### ドキュメント・ライセンス
- [プロダクト方針](../../docs/PRODUCT_VISION.md)
- [インターフェース仕様](../../docs/CONTRACT.md)
- [Agent Skill](../../skills/glasspipe/SKILL.md)
- [Live Sync ガイド](../guides/live-sync.md)
- ライセンス：MIT
