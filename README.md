<p align="center">
  <a href="README.md"><strong>English</strong></a> |
  <a href="README.zh-CN.md">简体中文</a> |
  <a href="README.ja.md">日本語</a>
</p>

<h1 align="center">codex-guard-mcp</h1>

<p align="center">
  <strong>Zero-dependency MCP server &amp; Triple-Lock zero-API-billing guardrail for your local OpenAI Codex CLI.</strong><br/>
  Let Claude Code, Cursor, Windsurf, or Antigravity collaborate with local Codex using your existing ChatGPT Plus / Pro / Team subscription — with deterministic protection against accidental credit-card API billing or paid Credits spillover.
</p>

<p align="center">
  <a href="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml"><img src="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"/></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white" alt="Node >= 18"/>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero Dependencies"/>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"/></a>
  <img src="https://img.shields.io/badge/MCP-compatible-8A2BE2" alt="MCP Compatible"/>
</p>

<p align="center">
  <img src="assets/hero-demo.svg" alt="codex-guard-mcp Triple-Lock Zero-API-Billing Guard Demo" width="880"/>
</p>

---

## Why `codex-guard-mcp`?

Running a second frontier model (like OpenAI Codex CLI) alongside Claude Code or Cursor unlocks **heterogeneous blind-first code review** and **cross-model architecture verification**. However, developers who already pay for a ChatGPT Plus / Pro / Team subscription frequently hit two expensive traps:

1. **Silent API-Key Billing**: A stray `OPENAI_API_KEY`, `CODEX_API_KEY`, or `OPENAI_BASE_URL` sitting in your shell profile or `.env` quietly routes Codex CLI to pay-as-you-go API billing on your credit card.
2. **Paid Credits Spillover**: When your 5-hour or 7-day ChatGPT subscription window hits 100%, turns can spill over into attached prepaid Credits without warning.

`codex-guard-mcp` wraps the official local OpenAI Codex CLI behind a **Triple-Lock Zero-API-Billing Guard** and exposes 5 clean MCP tools over stdio — in **pure Node.js ESM with zero npm dependencies** on macOS, Linux, and Windows.

---

## Triple-Lock Architecture

```mermaid
flowchart LR
    Host["MCP Client (Claude Code / Cursor / Windsurf)"] -->|"JSON-RPC stdio"| Server["codex-guard-mcp Server"]
    Server --> Lock1["Lock 1: Pre-Flight Metadata Check\nauth_mode=chatgpt · OPENAI_API_KEY=null\nvalid Plus/Pro/Team plan"]
    Lock1 -->|"Pass"| Lock2["Lock 2: Env Sanitization + CLI Flags\nStrip 26 API & Cloud Env Vars\nForce forced_login_method=chatgpt"]
    Lock2 -->|"Sanitized Child"| Lock3["Lock 3: 5h & 7d Circuit Breaker\nRead ~/.codex/sessions rollout telemetry\nTrip OPEN at 98% ceiling (no Credits)"]
    Lock3 -->|"Circuit CLOSED"| CLI["Official Local OpenAI Codex CLI\n(Newest Semver Auto-Discovered)"]
    Lock1 -->|"Fail"| Block["Blocked ($0.00 API Billing)"]
    Lock3 -->|"Circuit OPEN"| Block
```

### What Each Lock Guarantees

| Lock | Enforcement Layer | What It Prevents |
| :--- | :--- | :--- |
| **Lock 1** | Pre-Flight `~/.codex/auth.json` metadata check | Blocks execution if Codex CLI is logged out, in `apikey` mode, has a non-null `OPENAI_API_KEY` field, or is not on an allowed subscription tier (`plus`, `pro`, `team`, `edu`, `enterprise`). **Never reads, logs, stores, or transmits raw OAuth tokens.** |
| **Lock 2** | 26-Var case-insensitive env sanitizer + forced `-c` flags | Strips `OPENAI_API_KEY`, `CODEX_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID`, `AWS_*`, `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, and 17 other override vars from every child process, and forces `forced_login_method="chatgpt"`, `model_provider="openai"`, `chatgpt_base_url="https://chatgpt.com/backend-api/"`, and `service_tier="default"`. |
| **Lock 3** | Live 5h & 7d quota circuit breaker | Reads official local `rate_limits` telemetry from `~/.codex/sessions/**/rollout-*.jsonl` and automatically trips `circuitState = "OPEN"` at the configurable ceiling (default **98%**, `allowCreditsFallback: false`) before paid Credits spillover can occur. |

---

## Compliance & Terms Notice

> **Personal Local Safety Guardrail Only**
>
> `codex-guard-mcp` is an open-source local safety wrapper around the **official OpenAI Codex CLI** designed for developers who already hold an active ChatGPT Plus, Pro, Team, Edu, or Enterprise subscription.
>
> - It **does not** circumvent, bypass, or increase OpenAI rate limits, quotas, or authentication requirements.
> - It **never** extracts, logs, stores, transmits, or replays raw OAuth access or refresh tokens — Lock 1 inspects non-secret local metadata (`auth_mode`, `plan_type`, `OPENAI_API_KEY == null`) only.
> - It delegates 100% of model execution to the official `codex` binary installed on your own machine under your own account and OpenAI's Terms of Use.

---

## 30-Second Setup

### Prerequisites
- Node.js `>= 18`
- Official OpenAI Codex CLI installed and authenticated via `codex login` (ChatGPT subscription OAuth)

### Step 1: Verify Your 3 Locks Locally
```bash
npx -y codex-guard-mcp doctor
```

### Step 2: Connect to Your MCP Client

Print ready-to-paste snippets anytime via `npx -y codex-guard-mcp init`, or copy below:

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

> **Tip:** Want to pin a specific Codex CLI binary? Set `CODEX_BIN=/path/to/codex` in your MCP server `env`. Otherwise, `codex-guard-mcp` automatically discovers `PATH`, Codex Desktop (Windows Appx / macOS `.app`), and VS Code / Cursor / Windsurf / Antigravity extension bundles, selecting the **highest semantic `--version`**.

---

## MCP Tools & Persistent Slots Reference

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| **`codex_status`** | Inspect Triple-Lock 10-point safety checks, live 5h/7d quota bars, discovered Codex binary & version, active default model, and cached models catalog. | *(none)* |
| **`codex_ask`** | Collaborate with Codex under Triple-Lock guard. Defaults to `sandbox: "read-only"` and supports strict JSON Schema output (`output_schema`). | `prompt`, `cwd`, `sandbox`, `slot`, `fresh`, `max_turns` (default `6`), `output_schema`, `model`, `session_id` |
| **`codex_reply`** | Send a targeted follow-up turn to an existing `session_id`. | `session_id`, `prompt`, `cwd`, `output_schema`, `model` |
| **`codex_review`** | Run native blind-first `codex exec review` on uncommitted changes, a branch diff (`base`), or a specific `commit`. | `cwd`, `uncommitted`, `base`, `commit`, `prompt`, `model` |
| **`codex_set_model`** | Switch default model (e.g. `gpt-6.3-astra`, `gpt-6.2-sol`), reasoning effort (`low`..`ultra` / `persistent`), 5h/7d breaker ceilings, or safely repair `~/.codex/config.toml`. | `model`, `reasoning_effort`, `max_used_5h_percent`, `max_used_7d_percent`, `repair_config` |

### Persistent Named Slots & Blind-Review Isolation

Pass `slot` in `codex_ask` to keep warm context across multi-turn work without re-explaining your codebase:

- **Warm Reuse (`architect`, `co-builder`, etc.)**: Automatically resumes the warm Codex session matching `(cwd, slot, sandbox)` up to `max_turns` (default `6`), then cleanly retires it and rotates to a fresh session to prevent context rot.
- **Sandbox Boundary**: A `read-only` session is **never** cross-reused by a `workspace-write` call (and vice versa).
- **Blind-First Review Isolation**: Any slot name containing `blind` or `independent-review` (e.g. `slot: "blind_review"`) **never** reuses prior sessions, preventing anchoring bias during code review.
- **Force Reset**: Pass `fresh: true` anytime to retire the current warm slot session and start clean.

---

## CLI Commands

```bash
codex-guard-mcp              # Start MCP stdio server (default)
codex-guard-mcp doctor       # Print Triple-Lock & live quota diagnostics
codex-guard-mcp doctor --json # Machine-readable diagnostic report
codex-guard-mcp init         # Print MCP setup snippets for Claude Code / Cursor / Windsurf
```

---

## Ecosystem

- **[`jefferyjfy/invariant-guard`](https://github.com/jefferyjfy/invariant-guard)** — Deterministic `PreToolUse` invariant guardrail that blocks AI coding agents from silently regressing user-confirmed requirements before edits touch disk. Pair `invariant-guard` + `codex-guard-mcp` for deterministic write-time invariants and blind-first cross-model code review.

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

## Contributing

Contributions, bug reports, and cross-platform PRs are welcome! Please run `npm test` before submitting a pull request (zero external dependencies, built-in `node:test` runner):

```bash
git clone https://github.com/jefferyjfy/codex-guard-mcp.git
cd codex-guard-mcp
npm test
```

## License

[MIT](LICENSE) © 2026 jefferyjfy
