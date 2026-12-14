<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-CN.md"><strong>简体中文</strong></a> |
  <a href="README.ja.md">日本語</a>
</p>

<h1 align="center">codex-guard-mcp</h1>

<p align="center">
  <strong>零依赖、跨平台的本地 OpenAI Codex CLI MCP 桥接服务与「三重防扣费安全锁」守卫。</strong><br/>
  让 Claude Code、Cursor、Windsurf 或 Antigravity 安全协同你本地已有的 ChatGPT Plus / Pro / Team 订阅版 Codex CLI，确定性杜绝意外触发 API Key 信用卡计费或付费 Credits 溢出扣费。
</p>

<p align="center">
  <a href="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml"><img src="https://github.com/jefferyjfy/codex-guard-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"/></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white" alt="Node >= 18"/>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero Dependencies"/>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"/></a>
  <img src="https://img.shields.io/badge/MCP-compatible-8A2BE2" alt="MCP Compatible"/>
</p>

<p align="center">
  <img src="assets/hero-demo.svg" alt="codex-guard-mcp 三重防扣费安全锁演示" width="880"/>
</p>

---

## 为什么需要 `codex-guard-mcp`？

在 Claude Code 或 Cursor 中引入本地 OpenAI Codex CLI，可以非常高效地开展**异构跨模型盲审（Blind-First Code Review）**与**架构交叉核验**。但对于已经开通 ChatGPT Plus / Pro / Team 订阅的开发者来说，直接调用 Codex CLI 往往会踩到两个昂贵的坑：

1. **静默触发 API Key 扣费**：终端环境变量或 `.env` 中残留的 `OPENAI_API_KEY`、`CODEX_API_KEY`、`OPENAI_BASE_URL` 会让 Codex CLI 悄悄走按量付费 API 账单。
2. **订阅额度耗尽后滑入付费 Credits**：当 5 小时窗口或 7 天周窗口达到 100% 时，任务可能无缝滑入账户绑定的付费 Credits 余额继续扣费。

`codex-guard-mcp` 以**纯 Node.js ESM（零第三方 npm 依赖）**构建，全面兼容 macOS / Linux / Windows，为官方本地 Codex CLI 加上**三重防扣费安全锁（Triple-Lock）**，并通过标准 MCP stdio 协议提供 5 个开箱即用的工具。

---

## 三重防扣费架构（Triple-Lock）

```mermaid
flowchart LR
    Host["MCP 客户端 (Claude Code / Cursor / Windsurf)"] -->|"JSON-RPC stdio"| Server["codex-guard-mcp 服务"]
    Server --> Lock1["第一重锁：启动前元数据校验\nauth_mode=chatgpt · OPENAI_API_KEY=null\n有效 Plus/Pro/Team 订阅"]
    Lock1 -->|"通过"| Lock2["第二重锁：26 项环境变量净化 + 强制 CLI 参数\n清除 API/云凭证环境变量\n强制 forced_login_method=chatgpt"]
    Lock2 -->|"净化子进程"| Lock3["第三重锁：5h & 7d 实时额度熔断器\n读取 ~/.codex/sessions 遥测\n达到 98% 自动熔断 OPEN（禁止滑入 Credits）"]
    Lock3 -->|"熔断器 CLOSED"| CLI["官方本地 OpenAI Codex CLI\n（自动发现最高语义版本）"]
    Lock1 -->|"拦截"| Block["安全阻断（$0.00 API 计费）"]
    Lock3 -->|"熔断 OPEN"| Block
```

### 三重锁保障明细

| 安全锁 | 拦截与保护机制 | 防止的风险 |
| :--- | :--- | :--- |
| **第一重锁 (Lock 1)** | 启动前校验 `~/.codex/auth.json` 非敏感元数据 | 若未登录、处于 `apikey` 模式、存在非空 `OPENAI_API_KEY` 字段，或账号不属于允许的订阅套餐（`plus` / `pro` / `team` / `edu` / `enterprise`），直接阻断执行。**绝不读取、记录、存储或传输任何原始 OAuth Token 字符串。** |
| **第二重锁 (Lock 2)** | 26 项环境变量不区分大小写净化 + 强制 `-c` CLI 参数 | 每次派生子进程时清除 `OPENAI_API_KEY`、`CODEX_API_KEY`、`OPENAI_BASE_URL`、`AWS_*`、`AZURE_*`、`GOOGLE_APPLICATION_CREDENTIALS` 等 26 项变量，并强制注入 `forced_login_method="chatgpt"`、`model_provider="openai"`、`chatgpt_base_url="https://chatgpt.com/backend-api/"` 与 `service_tier="default"`。 |
| **第三重锁 (Lock 3)** | 5 小时 / 7 天实时额度自动熔断器 | 解析本地 `~/.codex/sessions/**/rollout-*.jsonl` 中的实时 `rate_limits` 遥测，在达到可配置阈值（默认 **98%**，`allowCreditsFallback: false`）时自动将熔断器置为 `OPEN`，彻底杜绝付费 Credits 溢出。 |

---

## 合规与使用条款说明

> **个人本地安全护栏定位**
>
> `codex-guard-mcp` 是面向**已持有合法 ChatGPT Plus / Pro / Team / Edu / Enterprise 订阅**开发者的本地安全护栏与官方 OpenAI Codex CLI MCP 桥接工具：
>
> - **绝不**绕过、破解或放大 OpenAI 的任何速率限制、订阅额度或认证检查；
> - **绝不**提取、打印、落盘或外发原始 OAuth `access_token` / `refresh_token`，仅检查本地非敏感元数据（`auth_mode`、`plan_type`、`OPENAI_API_KEY == null`）；
> - 全部模型推理均在本机由你个人账户下的官方 `codex` 可执行文件直接完成，严格遵守 OpenAI 服务条款。

---

## 30 秒快速接入

### 前置条件
- Node.js `>= 18`
- 已安装官方 OpenAI Codex CLI 并完成 `codex login`（ChatGPT 订阅 OAuth 登录）

### 第一步：运行本地三锁体检
```bash
npx -y codex-guard-mcp doctor
```

### 第二步：接入你的 MCP 客户端

可随时执行 `npx -y codex-guard-mcp init` 打印一键复制配置，或直接使用以下片段：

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

> **提示**：如需指定特定 Codex 二进制路径，可在 MCP 配置的 `env` 中设置 `CODEX_BIN`。默认情况下，`codex-guard-mcp` 会自动扫描 `PATH`、Windows Codex Desktop Appx / macOS `Codex.app` 以及 VS Code / Cursor / Windsurf / Antigravity 扩展目录，并动态选择 `--version` **语义版本最新**的二进制文件。

---

## MCP 工具与持久化槽位（Slot）说明

| 工具名 | 功能说明 | 关键参数 |
| :--- | :--- | :--- |
| **`codex_status`** | 输出三重锁 10 项安全检查、5h / 7d 实时额度、自动发现的 Codex 版本、当前默认模型与可用模型目录。 | *（无）* |
| **`codex_ask`** | 在三重锁保护下与 Codex 实时协作。默认 `sandbox: "read-only"`，支持 `output_schema` 严格 JSON 输出。 | `prompt`, `cwd`, `sandbox`, `slot`, `fresh`, `max_turns`（默认 `6`）, `output_schema`, `model`, `session_id` |
| **`codex_reply`** | 向指定 `session_id` 发送定向追问或反证验证。 | `session_id`, `prompt`, `cwd`, `output_schema`, `model` |
| **`codex_review`** | 调用原生 `codex exec review` 对未提交改动、分支 diff（`base`）或指定 `commit` 执行盲审。 | `cwd`, `uncommitted`, `base`, `commit`, `prompt`, `model` |
| **`codex_set_model`** | 切换默认模型（如 `gpt-6.3-astra`、`gpt-6.2-sol`）、推理档位（`low`..`ultra` / `persistent`）、5h/7d 熔断阈值，并支持安全修复 `~/.codex/config.toml`。 | `model`, `reasoning_effort`, `max_used_5h_percent`, `max_used_7d_percent`, `repair_config` |

### 持久化命名槽位与盲审隔离

在 `codex_ask` 中传入 `slot` 即可在同场景多轮协作中保持热上下文，同时杜绝上下文膨胀和评审锚定偏差：

- **热会话自动复用（如 `architect`、`co-builder`）**：自动按 `(cwd, slot, sandbox)` 复用现有热会话，达到 `max_turns`（默认 `6` 轮）后自动退役并轮转到全新会话。
- **沙箱边界隔离**：`read-only` 与 `workspace-write` 之间**绝不**跨沙箱复用会话。
- **盲审强隔离**：凡名称包含 `blind` 或 `independent-review` 的槽位（如 `slot: "blind_review"`）**永不复用历史会话**，确保独立客观的代码审查视角。
- **强制重开**：传入 `fresh: true` 可立即退役旧热会话并开启干净新会话。

---

## CLI 命令行工具

```bash
codex-guard-mcp               # 启动 MCP stdio 服务器（默认）
codex-guard-mcp doctor        # 打印三重锁与实时额度诊断报告
codex-guard-mcp doctor --json # 输出 JSON 格式诊断报告
codex-guard-mcp init          # 打印 Claude Code / Cursor / Windsurf 接入配置
```

---

## 关联生态

- **[`jefferyjfy/invariant-guard`](https://github.com/jefferyjfy/invariant-guard)** — 确定性 `PreToolUse` 不变量守卫，在 AI 编程代理写入磁盘前拦截任何破坏用户已确认需求的隐蔽回归。与 `codex-guard-mcp` 搭配使用，兼得「写入前确定性防回退」与「写入后跨模型盲审」。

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

## 参与贡献

欢迎提交 Issue、跨平台测试反馈与 Pull Request！提交前请先运行内置零依赖测试套件：

```bash
git clone https://github.com/jefferyjfy/codex-guard-mcp.git
cd codex-guard-mcp
npm test
```

## 开源协议

[MIT](LICENSE) © 2026 jefferyjfy
