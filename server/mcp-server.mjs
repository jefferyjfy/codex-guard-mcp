#!/usr/bin/env node
/**
 * codex-guard-mcp — Standalone Cross-Platform MCP Stdio Server
 *
 * Zero external dependencies. Bridges any MCP client (Claude Code, Cursor,
 * Windsurf, Antigravity, etc.) to your local OpenAI Codex CLI under a
 * deterministic Triple-Lock Zero-API-Billing Guard.
 */

import { spawn, spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  PLUS_LOCK_CONFIG_ARGS,
  buildSanitizedCodexEnv,
  evaluateCodexPlusGuard,
  getCodexHome,
  loadSessions,
  readCodexModelsCatalog,
  recordSession,
  repairCodexConfigToml,
  resolveSlotDispatch,
  saveSessions,
  setCodexDefaultModel,
  summarizeGuardTelemetry,
  updatePlusLockSettings,
} from '../lib/triple-lock.mjs';

export const SERVER_INFO = {
  name: 'codex-guard-mcp',
  version: '1.0.0',
};

// ---------------------------------------------------------------------------
// Dynamic Cross-Platform Codex Binary Discovery (Highest Semver Wins)
// ---------------------------------------------------------------------------

export function parseSemverTuple(str) {
  const m = String(str || '').match(
    /(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.?(\d+)(?:\.(\d+))?)?/i
  );
  if (!m) return { major: 0, minor: 0, patch: 0, stability: 0, pre1: 0, pre2: 0 };
  const pre = (m[4] || '').toLowerCase();
  const stability = !pre ? 3 : pre === 'rc' ? 2 : pre === 'beta' ? 1 : 0;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    stability,
    pre1: Number(m[5] || 0),
    pre2: Number(m[6] || 0),
  };
}

export function compareCodexBinDesc(a, b) {
  const fields = ['major', 'minor', 'patch', 'stability', 'pre1', 'pre2'];
  for (const f of fields) {
    if (a.semver[f] !== b.semver[f]) return b.semver[f] - a.semver[f];
  }
  return String(b.raw || '').localeCompare(String(a.raw || ''));
}

let cachedCodexBin = { path: null, checkedAt: 0 };

export function probeCodexVersion(binPath) {
  try {
    return execFileSync(binPath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      windowsHide: true,
    }).trim();
  } catch {
    return '';
  }
}

function discoverWindowsCodexAppxBinaries() {
  if (process.platform !== 'win32') return [];
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | ForEach-Object { Join-Path $_.InstallLocation 'app\\resources\\codex.exe' }",
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000, windowsHide: true }
    ).trim();
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((p) => p && fs.existsSync(p));
  } catch {
    return [];
  }
}

function resolveExtensionArchDirs() {
  if (process.platform === 'win32') {
    return process.arch === 'arm64'
      ? ['windows-aarch64', 'windows-x86_64']
      : ['windows-x86_64'];
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64'
      ? ['macos-aarch64', 'macos-x86_64']
      : ['macos-x86_64', 'macos-aarch64'];
  }
  return process.arch === 'arm64'
    ? ['linux-aarch64', 'linux-x86_64']
    : ['linux-x86_64'];
}

export function findCodexBinary({ bypassCache = false } = {}) {
  if (process.env.CODEX_BIN && fs.existsSync(process.env.CODEX_BIN)) {
    return process.env.CODEX_BIN;
  }

  if (
    !bypassCache &&
    cachedCodexBin.path &&
    Date.now() - cachedCodexBin.checkedAt < 5 * 60 * 1000 &&
    fs.existsSync(cachedCodexBin.path)
  ) {
    return cachedCodexBin.path;
  }

  const candidatePaths = new Set();

  // 1. Check PATH
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const cmdArgs = process.platform === 'win32' ? ['codex'] : ['-a', 'codex'];
    let out = '';
    try {
      out = execFileSync(cmd, cmdArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim();
    } catch {
      if (process.platform !== 'win32') {
        out = execFileSync('which', ['codex'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      }
    }
    for (const line of out.split(/\r?\n/)) {
      const p = line.trim();
      if (p && fs.existsSync(p)) candidatePaths.add(p);
    }
  } catch {
    // not in PATH
  }

  // 2. Dynamic Codex Desktop discovery (Windows Appx / macOS App bundle)
  for (const appxBin of discoverWindowsCodexAppxBinaries()) {
    candidatePaths.add(appxBin);
  }
  if (process.platform === 'darwin') {
    const macAppBins = [
      '/Applications/Codex.app/Contents/Resources/codex',
      path.join(os.homedir(), 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'),
    ];
    for (const p of macAppBins) {
      if (fs.existsSync(p)) candidatePaths.add(p);
    }
  }

  const home = os.homedir();
  const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex';

  // 3. VS Code / Cursor / Windsurf / Antigravity OpenAI ChatGPT extension bundles
  const extRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.windsurf', 'extensions'),
    path.join(home, '.antigravity', 'extensions'),
  ];
  const archDirs = resolveExtensionArchDirs();

  for (const root of extRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root)) {
        if (!entry.startsWith('openai.chatgpt-')) continue;
        for (const archDir of archDirs) {
          const candidate = path.join(root, entry, 'bin', archDir, exeName);
          if (fs.existsSync(candidate)) candidatePaths.add(candidate);
        }
      }
    } catch {
      // ignore unreadable extension directories
    }
  }

  // 4. Codex home fallbacks
  const codexHome = getCodexHome();
  const fallbacks = [
    path.join(codexHome, '.sandbox-bin', exeName),
    path.join(codexHome, 'plugins', '.plugin-appserver', exeName),
  ];
  for (const fb of fallbacks) {
    if (fs.existsSync(fb)) candidatePaths.add(fb);
  }

  if (candidatePaths.size === 0) return null;

  // Probe actual `codex --version` across all discovered binaries and pick newest semver
  const scored = [...candidatePaths].map((p) => {
    const verText = probeCodexVersion(p);
    return {
      path: p,
      raw: verText || path.basename(path.dirname(p)),
      semver: parseSemverTuple(verText || p),
    };
  });
  scored.sort(compareCodexBinDesc);
  cachedCodexBin = { path: scored[0].path, checkedAt: Date.now() };
  return scored[0].path;
}

// ---------------------------------------------------------------------------
// Structured Output Schema Helper
// ---------------------------------------------------------------------------

function withTempSchemaFile(schemaObj, fn) {
  if (!schemaObj || typeof schemaObj !== 'object') {
    return fn(null);
  }
  const tmpPath = path.join(
    os.tmpdir(),
    `codex-guard-schema-${process.pid}-${crypto.randomUUID()}.json`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(schemaObj, null, 2), 'utf8');
  const cleanup = () => {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  };
  return Promise.resolve(fn(tmpPath)).finally(cleanup);
}

// ---------------------------------------------------------------------------
// Triple-Lock Pre-Flight & Codex CLI Execution
// ---------------------------------------------------------------------------

function enforcePreFlightPlusGuard(allowCreditsFallback = false) {
  const guard = evaluateCodexPlusGuard({
    overrideAllowCreditsFallback: Boolean(allowCreditsFallback),
  });
  if (!guard.allowedToRun) {
    throw new Error(
      `[codex-guard-mcp Triple-Lock Blocked Execution]\n` +
        guard.blockReasons.map((r, idx) => `${idx + 1}. ${r}`).join('\n') +
        `\nQuota snapshot: 5h used ${guard.quotas.window5h.usedPercent}% (${guard.quotas.window5h.remainingPercent}% left) | ` +
        `7d used ${guard.quotas.window7d.usedPercent}% (${guard.quotas.window7d.remainingPercent}% left)`
    );
  }
  return guard;
}

function runCodex({
  subcommandArgs,
  prompt,
  cwd,
  timeoutSeconds = 155,
  expectJson = false,
  allowCreditsFallback = false,
  enableSubagents = false,
}) {
  // LOCK 1 & LOCK 3: Pre-Flight Auth Metadata + 5h/7d Quota Circuit Breaker
  enforcePreFlightPlusGuard(allowCreditsFallback);

  return new Promise((resolve, reject) => {
    const codexBin = findCodexBinary();
    if (!codexBin) {
      reject(
        new Error(
          'Could not locate codex executable. Set CODEX_BIN env var or install the official OpenAI Codex CLI.'
        )
      );
      return;
    }

    const workDir = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    // LOCK 2A: Sanitize all 26 API Key / Base URL / Cloud env vars
    const env = buildSanitizedCodexEnv(process.env);
    // LOCK 2B: Prepend forced ChatGPT OAuth config flags
    const lockArgs = enableSubagents
      ? PLUS_LOCK_CONFIG_ARGS.filter(
          (a, idx, arr) =>
            !a.startsWith('features.multi_agent') &&
            !(a === '-c' && String(arr[idx + 1] || '').startsWith('features.multi_agent'))
        )
      : PLUS_LOCK_CONFIG_ARGS;
    const fullArgs = [...lockArgs, ...subcommandArgs];

    const child = spawn(codexBin, fullArgs, {
      cwd: workDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000);
    }, Math.max(10, timeoutSeconds) * 1000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to spawn codex (${codexBin}): ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Codex timed out after ${timeoutSeconds}s.`));
        return;
      }

      let threadId = null;
      const messages = [];
      const activity = [];
      const warnings = [];
      let usage = null;
      const rawNonJson = [];

      for (const rawLine of stdoutBuf.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'thread.started' && ev.thread_id) {
            threadId = ev.thread_id;
          } else if (ev.type === 'item.completed' && ev.item) {
            const item = ev.item;
            if (item.type === 'agent_message' && typeof item.text === 'string') {
              messages.push(item.text);
            } else if (item.type === 'command_execution') {
              activity.push({
                type: 'command',
                command: item.command,
                exit_code: item.exit_code,
              });
            } else if (item.type === 'file_change') {
              activity.push({
                type: 'file_change',
                changes: item.changes || item.path || item.status,
              });
            } else if (item.type === 'error' && item.message) {
              if (
                !item.message.includes('ignoring') &&
                !item.message.includes('unrecognized configuration')
              ) {
                warnings.push(item.message);
              }
            }
          } else if (ev.type === 'turn.completed' && ev.usage) {
            usage = ev.usage;
          } else if (ev.type === 'error' && ev.message) {
            warnings.push(ev.message);
          }
        } catch {
          rawNonJson.push(line);
        }
      }

      const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
      const reply =
        messages.length > 0 ? messages.join('\n\n') : rawNonJson.join('\n').trim();

      if (code !== 0 && !reply) {
        reject(
          new Error(
            `Codex exited with code ${code}. ${warnings.join('; ') || stderrBuf.trim() || 'No output.'}`
          )
        );
        return;
      }

      let structured_output = undefined;
      if (expectJson && lastMsg) {
        try {
          structured_output = JSON.parse(lastMsg);
        } catch {
          // leave undefined if model returned non-JSON text
        }
      }

      let postGuard = null;
      try {
        postGuard = evaluateCodexPlusGuard({ preferredThreadId: threadId });
      } catch {
        // non-fatal post-turn telemetry read
      }

      resolve({
        thread_id: threadId,
        reply: reply || '(Codex returned no text message.)',
        structured_output,
        activity,
        warnings,
        usage,
        plus_quota_guard: postGuard ? summarizeGuardTelemetry(postGuard) : undefined,
        exit_code: code,
      });
    });

    if (typeof prompt === 'string' && prompt.length > 0) {
      child.stdin.write(prompt, 'utf8');
    }
    child.stdin.end();
  });
}

// ---------------------------------------------------------------------------
// MCP Tool Definitions (5 Tools)
// ---------------------------------------------------------------------------

export const TOOLS = [
  {
    name: 'codex_ask',
    description:
      'Collaborate with local OpenAI Codex CLI under Triple-Lock Zero-API-Billing protection (ChatGPT Plus/Pro/Team OAuth only). Supports persistent warm session slots, blind-review isolation, read-only default sandboxing, and strict JSON Schema outputs.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'The message, question, or structured Task Contract to send to Codex.',
        },
        cwd: {
          type: 'string',
          description: 'Absolute working directory for Codex (defaults to current directory).',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          default: 'read-only',
          description:
            "Sandbox policy: 'read-only' (default for architecture/review/arbitration) or 'workspace-write' (collaborative editing).",
        },
        output_schema: {
          type: 'object',
          description:
            'Optional JSON Schema enforcing Codex final response structure (set additionalProperties: false and list all properties in required).',
        },
        model: {
          type: 'string',
          description:
            'Optional Codex model override (e.g. gpt-6.3-astra, gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra).',
        },
        session_id: {
          type: 'string',
          description: 'Optional existing session_id (UUID) to explicitly resume.',
        },
        slot: {
          type: 'string',
          description:
            "Optional persistent slot name (e.g. 'architect', 'co-builder'). Reuses the warm Codex session for the same (cwd, slot, sandbox) up to max_turns; slots matching 'blind' or 'independent-review' never reuse prior sessions.",
        },
        fresh: {
          type: 'boolean',
          default: false,
          description:
            'Force a brand-new Codex session even if a warm session exists for this slot.',
        },
        max_turns: {
          type: 'number',
          default: 6,
          description:
            'Maximum turns per persistent slot before auto-rotating to a fresh session (default 6).',
        },
        title: {
          type: 'string',
          description: 'Short topic title for tracking this collaboration session.',
        },
        timeout_seconds: {
          type: 'number',
          default: 155,
          description: 'Maximum wait time in seconds (default 155).',
        },
        enable_subagents: {
          type: 'boolean',
          default: false,
          description:
            'Set true only to allow Codex internal multi-agent fan-out (disabled by default to conserve 5h quota).',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'codex_reply',
    description:
      'Send a targeted follow-up turn to an existing Codex session_id under Triple-Lock Zero-API-Billing protection.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: {
          type: 'string',
          description: 'The session_id (thread UUID) returned by codex_ask or codex_review.',
        },
        prompt: {
          type: 'string',
          description: 'Follow-up message, counter-evidence, or targeted verification request.',
        },
        cwd: {
          type: 'string',
          description: "Optional working directory (defaults to the session's recorded cwd).",
        },
        output_schema: {
          type: 'object',
          description: "Optional JSON Schema enforcing Codex's final response structure.",
        },
        model: {
          type: 'string',
          description: 'Optional Codex model override.',
        },
        timeout_seconds: {
          type: 'number',
          default: 155,
          description: 'Maximum wait time in seconds (default 155).',
        },
        enable_subagents: {
          type: 'boolean',
          default: false,
          description: 'Set true only to allow Codex internal multi-agent fan-out.',
        },
      },
      required: ['session_id', 'prompt'],
    },
  },
  {
    name: 'codex_review',
    description:
      'Run a native blind-first `codex exec review` on uncommitted git changes, a branch diff, or a specific commit under Triple-Lock Zero-API-Billing protection.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the git repository to review.',
        },
        uncommitted: {
          type: 'boolean',
          description:
            'Review staged, unstaged, and untracked changes (default true if base and commit are omitted).',
        },
        base: {
          type: 'string',
          description: "Review changes against this base branch (e.g. 'main').",
        },
        commit: {
          type: 'string',
          description: 'Review changes introduced by a specific commit SHA.',
        },
        prompt: {
          type: 'string',
          description: 'Optional custom review focus or acceptance criteria.',
        },
        model: {
          type: 'string',
          description: 'Optional Codex model override.',
        },
        timeout_seconds: {
          type: 'number',
          default: 155,
          description: 'Maximum wait time in seconds (default 155).',
        },
        enable_subagents: {
          type: 'boolean',
          default: false,
          description: 'Set true only to allow Codex internal multi-agent fan-out.',
        },
      },
    },
  },
  {
    name: 'codex_status',
    description:
      'Inspect Codex CLI binary discovery, Triple-Lock 10-point safety checks, live 5h & 7d subscription quota usage, active default model, and available models catalog (never exposes raw tokens).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'codex_set_model',
    description:
      'Switch the default Codex model (e.g. gpt-6.3-astra, gpt-6.2-sol), reasoning effort (low/medium/high/xhigh/max/ultra/persistent), or 5h/7d circuit-breaker ceilings, and optionally repair ~/.codex/config.toml.',
    inputSchema: {
      type: 'object',
      properties: {
        model: {
          type: 'string',
          description: 'Target Codex model slug (e.g. "gpt-6.3-astra", "gpt-6.2-sol").',
        },
        reasoning_effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
          description: 'Optional default reasoning effort.',
        },
        max_used_5h_percent: {
          type: 'number',
          description:
            'Optional 5-hour quota circuit-breaker ceiling (10-100, default 98 to block paid Credits spillover).',
        },
        max_used_7d_percent: {
          type: 'number',
          description: 'Optional 7-day quota circuit-breaker ceiling (10-100, default 98).',
        },
        repair_config: {
          type: 'boolean',
          description:
            'If true, safely back up and repair duplicate section headers or stray top-level base_url in ~/.codex/config.toml.',
        },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Tool Handlers
// ---------------------------------------------------------------------------

export async function handleToolCall(name, args = {}) {
  if (name === 'codex_status') {
    const codexBin = findCodexBinary();
    let version = null;
    let loginStatus = null;
    if (codexBin) {
      const cleanEnv = buildSanitizedCodexEnv(process.env);
      version = probeCodexVersion(codexBin) || 'unknown';
      try {
        const lr = spawnSync(codexBin, [...PLUS_LOCK_CONFIG_ARGS, 'login', 'status'], {
          encoding: 'utf8',
          env: cleanEnv,
          timeout: 8000,
          windowsHide: true,
        });
        loginStatus = `${lr.stdout || ''}${lr.stderr || ''}`.trim() || null;
      } catch {
        loginStatus = null;
      }
    }
    const guard = evaluateCodexPlusGuard();
    const sessions = Object.values(loadSessions());

    return {
      codex_available: Boolean(codexBin),
      codex_binary: codexBin,
      codex_version: version,
      codex_login_status: loginStatus,
      server_version: SERVER_INFO.version,
      plus_quota_guard: summarizeGuardTelemetry(guard),
      guard_checks: guard.checks,
      block_reasons: guard.blockReasons,
      available_models: readCodexModelsCatalog()
        .filter((m) => m.visibility === 'list')
        .map((m) => ({
          slug: m.slug,
          display_name: m.displayName,
          supported_reasoning_levels: m.supportedReasoningLevels,
          context_window: m.contextWindow,
        })),
      sessions_count: sessions.length,
      recent_sessions: sessions.slice(0, 12),
    };
  }

  if (name === 'codex_set_model') {
    const actions = {};
    if (args.repair_config) {
      actions.repaired = repairCodexConfigToml();
    }
    if (args.model) {
      actions.model_updated = setCodexDefaultModel({
        slug: args.model,
        reasoningEffort: args.reasoning_effort,
      });
    }
    if (
      args.max_used_5h_percent !== undefined ||
      args.max_used_7d_percent !== undefined
    ) {
      actions.guard_settings = updatePlusLockSettings({
        maxUsedPercent5h: args.max_used_5h_percent,
        maxUsedPercent7d: args.max_used_7d_percent,
      });
    }
    const guard = evaluateCodexPlusGuard();
    return {
      ok: true,
      ...actions,
      plus_quota_guard: summarizeGuardTelemetry(guard),
    };
  }

  if (name === 'codex_ask') {
    const {
      prompt,
      cwd,
      sandbox = 'read-only',
      output_schema,
      model,
      session_id,
      slot,
      fresh = false,
      max_turns = 6,
      title,
      timeout_seconds = 155,
      enable_subagents = false,
    } = args;

    if (!prompt || typeof prompt !== 'string') {
      throw new Error("Parameter 'prompt' is required and must be a string.");
    }

    const sessions = loadSessions();
    const resolvedCwd =
      cwd || (session_id ? sessions[session_id]?.cwd : null) || process.cwd();
    const activeDefaultModel = evaluateCodexPlusGuard().config.model;
    const effectiveModel = model || activeDefaultModel;

    const plan = resolveSlotDispatch({
      sessions,
      cwd: resolvedCwd,
      slot,
      sandbox,
      fresh: Boolean(fresh),
      maxTurns: Number(max_turns) || 6,
      sessionId: session_id || null,
    });

    if (plan.retireSessionId && sessions[plan.retireSessionId]) {
      sessions[plan.retireSessionId].retired = true;
      saveSessions(sessions);
    }

    const res = await withTempSchemaFile(output_schema, (schemaPath) => {
      let subArgs;
      // Never pass --ephemeral so rollout-*.jsonl continues recording live rate_limits telemetry.
      if (plan.effectiveSessionId) {
        subArgs = ['exec', 'resume', '--json', '--skip-git-repo-check'];
        if (model) subArgs.push('-m', model);
        if (schemaPath) subArgs.push('--output-schema', schemaPath);
        subArgs.push(plan.effectiveSessionId, '-');
      } else {
        subArgs = ['exec', '--json', '--skip-git-repo-check', '-s', sandbox];
        if (resolvedCwd) subArgs.push('-C', resolvedCwd);
        if (model) subArgs.push('-m', model);
        if (schemaPath) subArgs.push('--output-schema', schemaPath);
        subArgs.push('-');
      }

      return runCodex({
        subcommandArgs: subArgs,
        prompt,
        cwd: resolvedCwd,
        timeoutSeconds: timeout_seconds,
        expectJson: Boolean(schemaPath),
        enableSubagents: Boolean(enable_subagents),
      });
    });

    const finalSessionId = res.thread_id || plan.effectiveSessionId || null;
    const savedRec = recordSession({
      sessionId: finalSessionId,
      slot: plan.normSlot,
      title,
      cwd: resolvedCwd,
      sandbox,
      model: effectiveModel,
      usage: res.usage,
    });

    return {
      session_id: finalSessionId,
      slot: plan.normSlot,
      dispatch_mode: plan.dispatchMode,
      reused: plan.reused,
      turn_count: savedRec?.turns || 1,
      ...(plan.retireSessionId ? { retired_session_id: plan.retireSessionId } : {}),
      title: title || savedRec?.title || 'Codex Collaboration',
      model: effectiveModel,
      sandbox,
      cwd: resolvedCwd,
      reply: res.reply,
      ...(res.structured_output !== undefined
        ? { structured_output: res.structured_output }
        : {}),
      activity: res.activity,
      warnings: res.warnings,
      usage: res.usage,
      plus_quota_guard: res.plus_quota_guard,
    };
  }

  if (name === 'codex_reply') {
    const {
      session_id,
      prompt,
      cwd,
      output_schema,
      model,
      timeout_seconds = 155,
      enable_subagents = false,
    } = args;

    if (!session_id || typeof session_id !== 'string') {
      throw new Error("Parameter 'session_id' is required.");
    }
    if (!prompt || typeof prompt !== 'string') {
      throw new Error("Parameter 'prompt' is required.");
    }

    const sessions = loadSessions();
    const saved = sessions[session_id];
    const resolvedCwd = cwd || saved?.cwd || process.cwd();
    const effectiveModel = model || saved?.model || evaluateCodexPlusGuard().config.model;

    const res = await withTempSchemaFile(output_schema, (schemaPath) => {
      const subArgs = ['exec', 'resume', '--json', '--skip-git-repo-check'];
      if (model) subArgs.push('-m', model);
      if (schemaPath) subArgs.push('--output-schema', schemaPath);
      subArgs.push(session_id, '-');

      return runCodex({
        subcommandArgs: subArgs,
        prompt,
        cwd: resolvedCwd,
        timeoutSeconds: timeout_seconds,
        expectJson: Boolean(schemaPath),
        enableSubagents: Boolean(enable_subagents),
      });
    });

    const finalSessionId = res.thread_id || session_id;
    recordSession({
      sessionId: finalSessionId,
      slot: saved?.slot,
      title: saved?.title,
      cwd: resolvedCwd,
      sandbox: saved?.sandbox,
      model: effectiveModel,
      usage: res.usage,
    });

    return {
      session_id: finalSessionId,
      model: effectiveModel,
      cwd: resolvedCwd,
      reply: res.reply,
      ...(res.structured_output !== undefined
        ? { structured_output: res.structured_output }
        : {}),
      activity: res.activity,
      warnings: res.warnings,
      usage: res.usage,
      plus_quota_guard: res.plus_quota_guard,
    };
  }

  if (name === 'codex_review') {
    const {
      cwd,
      uncommitted,
      base,
      commit,
      prompt,
      model,
      timeout_seconds = 155,
      enable_subagents = false,
    } = args;

    const resolvedCwd = cwd || process.cwd();
    const effectiveModel = model || evaluateCodexPlusGuard().config.model;
    const subArgs = ['exec', 'review', '--json', '--skip-git-repo-check'];
    if (base) {
      subArgs.push('--base', base);
    } else if (commit) {
      subArgs.push('--commit', commit);
    } else if (uncommitted !== false) {
      subArgs.push('--uncommitted');
    }
    if (model) subArgs.push('-m', model);
    if (prompt) subArgs.push('-');

    const res = await runCodex({
      subcommandArgs: subArgs,
      prompt: prompt || '',
      cwd: resolvedCwd,
      timeoutSeconds: timeout_seconds,
      enableSubagents: Boolean(enable_subagents),
    });

    recordSession({
      sessionId: res.thread_id,
      title: 'Codex Blind-First Review',
      cwd: resolvedCwd,
      sandbox: 'read-only',
      model: effectiveModel,
      usage: res.usage,
    });

    return {
      session_id: res.thread_id,
      model: effectiveModel,
      cwd: resolvedCwd,
      review: res.reply,
      activity: res.activity,
      warnings: res.warnings,
      usage: res.usage,
      plus_quota_guard: res.plus_quota_guard,
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 Stdio Transport
// ---------------------------------------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      send({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
            isError: false,
          },
        });
      } catch (toolErr) {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: `Error: ${toolErr.message}`,
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    });
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err.message || 'Internal server error',
      },
    });
  }
}

export function startMcpServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (err) {
      process.stderr.write(`[codex-guard-mcp] Invalid JSON input: ${err.message}\n`);
      return;
    }
    handleRequest(req);
  });

  rl.on('close', () => {
    process.exit(0);
  });
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  startMcpServer();
}
