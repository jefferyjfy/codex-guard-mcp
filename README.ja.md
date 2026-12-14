<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-CN.md">简体中文</a> |
  <a href="README.ja.md"><strong>日本語</strong></a>
</p>

<h1 align="center">codex-guard-mcp</h1>

<p align="center">
  <strong>外部依存ゼロ・クロスプラットフォーム対応のローカル OpenAI Codex CLI 用 MCP サーバー＆「トリプルロック（Triple-Lock）」API 課金防止ガードレール。</strong><br/>
  Claude Code・Cursor・Windsurf・Antigravity から既存の ChatGPT Plus / Pro / Team サブスクリプション版 Codex CLI を安全に連携し、意図しない API キー課金や有料 Credits 超過を防ぎます。
</p>

<p align="center">
  <a href="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml"><img src="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"/></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white" alt="Node >= 18"/>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero Dependencies"/>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"/></a>
  <img src="https://img.shields.io/badge/MCP-compatible-8A2BE2" alt="MCP Compatible"/>
</p>

<p align="center">
  <img src="assets/hero-demo.svg" alt="codex-guard-mcp トリプルロック動作デモ" width="880"/>
</p>

---

## なぜ `codex-guard-mcp` が必要なのか？

Claude Code や Cursor とローカルの OpenAI Codex CLI を組み合わせることで、**異種モデルによるブラインド・コードレビュー**や**設計のクロス検証**が実現できます。しかし、すでに ChatGPT Plus / Pro / Team に加入している開発者でも、次の 2 つの落とし穴に陥りがちです：

1. **意図しない API キー従量課金**：シェル環境や `.env` に残った `OPENAI_API_KEY`・`CODEX_API_KEY`・`OPENAI_BASE_URL` により、知らないうちにクレジットカードの API 課金へ切り替わってしまう。
2. **有料 Credits へのスピルオーバー**：5 時間枠・7 日間枠が 100% に達した際、アカウントに紐づいたプリペイド Credits 残高が自動的に消費されてしまう。

`codex-guard-mcp` は、**外部 npm 依存ゼロの純粋な Node.js ESM** として macOS / Linux / Windows で動作し、公式ローカル Codex CLI を**3 段階の安全ロック（Triple-Lock）**で保護しながら 5 つの MCP ツールを提供します。

---

## トリプルロック（Triple-Lock）アーキテクチャ

```mermaid
flowchart LR
    Host["MCP クライアント (Claude Code / Cursor / Windsurf)"] -->|"JSON-RPC stdio"| Server["codex-guard-mcp サーバー"]
    Server --> Lock1["Lock 1: 実行前メタデータ検証\nauth_mode=chatgpt · OPENAI_API_KEY=null\n有効な Plus/Pro/Team プラン"]
    Lock1 -->|"通過"| Lock2["Lock 2: 26 環境変数の無害化 + 強制 CLI フラグ\nAPI/クラウド変数を除去\nforced_login_method=chatgpt を強制"]
    Lock2 -->|"無害化プロセス"| Lock3["Lock 3: 5時間/7日間クォータ遮断器\n~/.codex/sessions のテレメトリを監視\n98% 到達で OPEN（Credits 超過を防止）"]
    Lock3 -->|"Circuit CLOSED"| CLI["公式ローカル OpenAI Codex CLI\n（最新 Semver を自動検出）"]
    Lock1 -->|"ブロック"| Block["安全に停止（API 課金 $0.00）"]
    Lock3 -->|"Circuit OPEN"| Block
```

### 各ロックの保護内容

| ロック | 検証・制御レイヤー | 防止できるリスク |
| :--- | :--- | :--- |
| **Lock 1** | `~/.codex/auth.json` の非機密メタデータ事前検証 | 未ログイン、`apikey` モード、非空の `OPENAI_API_KEY`、または許可対象外プラン（許可：`plus` / `pro` / `team` / `edu` / `enterprise`）の場合は即座に実行をブロックします。**生の OAuth トークン文字列は一切読み取り・ログ出力・保存・送信しません。** |
| **Lock 2** | 26 種の環境変数の大文字小文字不問パージ + 強制 `-c` フラグ | 子プロセス起動時に `OPENAI_API_KEY`、`CODEX_API_KEY`、`OPENAI_BASE_URL`、`AWS_*`、`AZURE_*`、`GOOGLE_APPLICATION_CREDENTIALS` など計 26 個の変数を除去し、`forced_login_method="chatgpt"`、`model_provider="openai"`、`chatgpt_base_url="https://chatgpt.com/backend-api/"`、`service_tier="default"` を強制します。 |
| **Lock 3** | 5 時間 / 7 日間ライブクォータ・サーキットブレーカー | ローカルの `~/.codex/sessions/**/rollout-*.jsonl` から `rate_limits` を読み取り、設定上限（デフォルト **98%**、`allowCreditsFallback: false`）到達時に自動で `circuitState = "OPEN"` へ遮断し、有料 Credits への超過を防ぎます。 |

---

## コンプライアンスおよび利用規約に関する注意

> **個人ローカル環境向けの安全ガードレール**
>
> `codex-guard-mcp` は、すでに ChatGPT Plus / Pro / Team / Edu / Enterprise サブスクリプションをお持ちの開発者が**公式 OpenAI Codex CLI**を安全に利用するためのローカル保護ラッパーです。
>
> - OpenAI のレート制限・クォータ・認証機構を回避・改変・拡張するものではありません。
> - 生の OAuth アクセストークンやリフレッシュトークンを抽出・記録・保存・送信することは一切なく、非機密メタデータ（`auth_mode`、`plan_type`、`OPENAI_API_KEY == null`）のみを確認します。
> - すべての推論処理は、ご自身のマシン上にインストールされた公式 `codex` バイナリおよび OpenAI 利用規約のもとで直接実行されます。

---

## 30 秒クイックセットアップ

### 前提条件
- Node.js `>= 18`
- 公式 OpenAI Codex CLI がインストール済みで、`codex login`（ChatGPT サブスクリプション OAuth）によりログイン済みであること

### ステップ 1：3 つのロックをローカル診断
```bash
npx -y codex-guard-mcp doctor
```

### ステップ 2：MCP クライアントへ登録

`npx -y codex-guard-mcp init` でいつでも設定スニペットを表示できます：

#### Claude Code
```bash
claude mcp add codex-guard -- npx -y codex-guard-mcp
```

#### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "codex-guard": {
      "command": "npx",
      "args": ["-y", "codex-guard-mcp"]
    }
  }
}
```

#### Windsurf / Antigravity (`mcp_config.json`)
```json
{
  "mcpServers": {
    "codex-guard": {
      "command": "npx",
      "args": ["-y", "codex-guard-mcp"]
    }
  }
}
```

> **ヒント**：特定の Codex バイナリを固定したい場合は `CODEX_BIN` 環境変数を設定してください。未指定時は `PATH`、Codex Desktop（Windows Appx / macOS `.app`）、VS Code / Cursor / Windsurf / Antigravity 拡張フォルダを自動探索し、`--version` が**最も新しいセマンティックバージョン**を選択します。

---

## MCP ツール & 永続スロットリファレンス

| ツール名 | 用途 | 主なパラメータ |
| :--- | :--- | :--- |
| **`codex_status`** | Triple-Lock の 10 項目チェック、5 時間/7 日間の残クォータ、検出された Codex バイナリとバージョン、デフォルトモデル一覧を確認。 | *（なし）* |
| **`codex_ask`** | Triple-Lock 保護下で Codex と対話。デフォルトは `sandbox: "read-only"`、`output_schema` による厳密な JSON 出力にも対応。 | `prompt`, `cwd`, `sandbox`, `slot`, `fresh`, `max_turns`（既定 `6`）, `output_schema`, `model`, `session_id` |
| **`codex_reply`** | 既存の `session_id` に対して追加質問や反証検証を送信。 | `session_id`, `prompt`, `cwd`, `output_schema`, `model` |
| **`codex_review`** | 未コミット差分・ブランチ差分（`base`）・特定 `commit` に対し、ネイティブのブラインドレビュー（`codex exec review`）を実行。 | `cwd`, `uncommitted`, `base`, `commit`, `prompt`, `model` |
| **`codex_set_model`** | デフォルトモデル（`gpt-6.3-astra`、`gpt-6.2-sol` など）、推論強度（`low`..`ultra` / `persistent`）、5h/7d 遮断上限の変更および `~/.codex/config.toml` の安全修復。 | `model`, `reasoning_effort`, `max_used_5h_percent`, `max_used_7d_percent`, `repair_config` |

### 名前付き永続スロットとブラインドレビュー分離

`codex_ask` に `slot` を指定すると、同一プロジェクト・同一ロールの文脈を維持しつつ安全にセッション管理できます：

- **ウォーム再利用（`architect`、`co-builder` 等）**：`(cwd, slot, sandbox)` が一致するセッションを最大 `max_turns`（既定 `6` ターン）まで自動再利用し、上限到達時に自動で新しいセッションへローテーションします。
- **サンドボックス境界**：`read-only` と `workspace-write` の間でセッションが混在・流用されることはありません。
- **ブラインドレビュー完全分離**：`blind` または `independent-review` を含むスロット名（例：`slot: "blind_review"`）は**常に新規セッションで起動**し、先入観（アンカリングバイアス）を防ぎます。
- **明示的リセット**：`fresh: true` を指定すると既存スロットを退避してクリーンなセッションを開始します。

---

## CLI コマンド

```bash
codex-guard-mcp               # MCP stdio サーバーを起動（デフォルト）
codex-guard-mcp doctor        # Triple-Lock とライブクォータ診断を表示
codex-guard-mcp doctor --json # JSON 形式で診断結果を出力
codex-guard-mcp init          # Claude Code / Cursor / Windsurf 用設定スニペットを表示
```

---

## エコシステム

- **[`jefferyjfy/invariant-guard`](https://github.com/jefferyjfy/invariant-guard)** — ユーザー確定済みの要件を壊す変更をディスク書き込み前に確実にブロックする決定論的 `PreToolUse` ガードレール。`codex-guard-mcp` と組み合わせることで、「書き込み前の不変条件保護」と「書き込み後のクロスモデル・ブラインドレビュー」を両立できます。

---

## Star History

<a href="https://star-history.com/#jefferyjfy/codex-guard-mcp&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=jefferyjfy/codex-guard-mcp&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=jefferyjfy/codex-guard-mcp&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=jefferyjfy/codex-guard-mcp&type=Date" />
  </picture>
</a>

---

## コントリビューション

Issue 報告やプルリクエストを歓迎します。PR 送信前に外部依存なしのテストスイートを実行してください：

```bash
git clone https://github.com/jefferyjfy/codex-guard-mcp.git
cd codex-guard-mcp
npm test
```

## ライセンス

[MIT](LICENSE) © 2026 jefferyjfy
