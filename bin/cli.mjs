#!/usr/bin/env node
/**
 * codex-guard-mcp CLI
 *
 * Commands:
 *   codex-guard-mcp [serve]   Launch the MCP stdio server (default)
 *   codex-guard-mcp doctor    Run Triple-Lock safety & quota diagnostics
 *   codex-guard-mcp init      Print copy-paste MCP setup snippets
 *   codex-guard-mcp --version Show version
 *   codex-guard-mcp --help    Show usage
 */

import {
  STRIPPED_ENV_VARS,
  evaluateCodexPlusGuard,
  getCodexHome,
  getStateDir,
  readCodexModelsCatalog,
} from '../lib/triple-lock.mjs';
import {
  SERVER_INFO,
  findCodexBinary,
  probeCodexVersion,
  startMcpServer,
} from '../server/mcp-server.mjs';

const args = process.argv.slice(2);
const cmd = (args[0] || 'serve').toLowerCase();

function printHelp() {
  console.log(`codex-guard-mcp v${SERVER_INFO.version}
Zero-dependency MCP server & Triple-Lock zero-API-billing guardrail for OpenAI Codex CLI.

Usage:
  codex-guard-mcp [serve]       Start the MCP stdio server (default)
  codex-guard-mcp doctor [--json]
                                Print Triple-Lock safety & live 5h/7d quota diagnostics
  codex-guard-mcp init          Print copy-paste MCP configs for Claude Code, Cursor & Windsurf/Antigravity
  codex-guard-mcp --version     Print version
  codex-guard-mcp --help        Show this help text
`);
}

function runDoctor(asJson = false) {
  const guard = evaluateCodexPlusGuard();
  const codexBin = findCodexBinary();
  const codexVersion = codexBin ? probeCodexVersion(codexBin) || 'unknown' : null;
  const models = readCodexModelsCatalog().filter((m) => m.visibility === 'list');

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          version: SERVER_INFO.version,
          codex_home: getCodexHome(),
          state_dir: getStateDir(),
          codex_binary: codexBin,
          codex_version: codexVersion,
          guard_status: guard.status,
          circuit_state: guard.circuitState,
          allowed_to_run: guard.allowedToRun,
          auth: guard.auth,
          env_protection: guard.envProtection,
          quotas: guard.quotas,
          config: {
            exists: guard.config.exists,
            model: guard.config.model,
            reasoningEffort: guard.config.reasoningEffort,
            serviceTier: guard.config.serviceTier,
            warnings: guard.config.warnings,
          },
          checks: guard.checks,
          block_reasons: guard.blockReasons,
          available_models: models.map((m) => m.slug),
        },
        null,
        2
      )
    );
    return;
  }

  const ok = (pass) => (pass ? '[PASS]' : '[FAIL]');
  const lock1Pass = guard.checks.authModeIsChatgpt && guard.checks.apiKeyFileNull &&
    (!guard.auth.planType || guard.checks.planIsSubscription);
  const lock3Pass =
    guard.checks.window5hWithinLimit &&
    guard.checks.window7dWithinLimit &&
    guard.checks.noRateLimitFlag;

  console.log(`\ncodex-guard-mcp v${SERVER_INFO.version} — Triple-Lock Diagnostic Report`);
  console.log('====================================================================');
  console.log(`Codex Binary    : ${codexBin || 'NOT FOUND (set CODEX_BIN or install Codex CLI)'}`);
  console.log(`Codex Version   : ${codexVersion || 'n/a'}`);
  console.log(`Default Model   : ${guard.config.model} (effort: ${guard.config.reasoningEffort})`);
  console.log(`Circuit State   : ${guard.circuitState} (${guard.allowedToRun ? 'READY' : 'BLOCKED'})`);
  console.log('');
  console.log(`${ok(lock1Pass)} Lock 1 — Auth & Subscription Metadata (Zero Token Exposure)`);
  console.log(
    `       auth_mode=${guard.auth.authMode || 'missing'} | plan=${guard.auth.planType || 'unknown'} | OPENAI_API_KEY=${guard.auth.hasApiKeyField ? 'PRESENT (UNSAFE)' : 'null'}`
  );
  console.log(
    `${ok(true)} Lock 2 — Env Sanitization & Forced OAuth CLI Flags`
  );
  console.log(
    `       ${STRIPPED_ENV_VARS.length} API/cloud env vars stripped on spawn | parent env dangerous vars: ${
      guard.envProtection.dangerousParentVarsDetected.length === 0
        ? 'none'
        : guard.envProtection.dangerousParentVarsDetected.join(', ') + ' (will be stripped)'
    }`
  );
  console.log(
    `       forced_login_method="chatgpt" | model_provider="openai" | service_tier="default"`
  );
  console.log(`${ok(lock3Pass)} Lock 3 — 5h / 7d Live Quota Circuit Breaker`);
  console.log(
    `       5h window: ${guard.quotas.window5h.usedPercent}% used (${guard.quotas.window5h.remainingPercent}% left, ceiling ${guard.settings.maxUsedPercent5h}%)`
  );
  console.log(
    `       7d window: ${guard.quotas.window7d.usedPercent}% used (${guard.quotas.window7d.remainingPercent}% left, ceiling ${guard.settings.maxUsedPercent7d}%)`
  );
  console.log(
    `       Paid Credits fallback: ${guard.quotas.creditsFallbackBlocked ? 'BLOCKED ($0.00 API billing)' : 'ALLOWED'}`
  );

  if (guard.config.warnings.length > 0) {
    console.log('\nConfig Warnings:');
    for (const w of guard.config.warnings) {
      console.log(`  - ${w}`);
    }
  }

  if (guard.blockReasons.length > 0) {
    console.log('\nBlock Reasons:');
    for (const r of guard.blockReasons) {
      console.log(`  ! ${r}`);
    }
  }

  if (models.length > 0) {
    console.log(`\nCached Models (${models.length}): ${models.map((m) => m.slug).join(', ')}`);
  }
  console.log('');
}

function runInit() {
  console.log(`codex-guard-mcp v${SERVER_INFO.version} — 30-Second MCP Setup Snippets
====================================================================

1) Claude Code (CLI)
--------------------
claude mcp add codex-guard -- npx -y codex-guard-mcp

2) Cursor (.cursor/mcp.json)
----------------------------
{
  "mcpServers": {
    "codex-guard": {
      "command": "npx",
      "args": ["-y", "codex-guard-mcp"]
    }
  }
}

3) Windsurf / Antigravity (mcp_config.json)
-------------------------------------------
{
  "mcpServers": {
    "codex-guard": {
      "command": "npx",
      "args": ["-y", "codex-guard-mcp"]
    }
  }
}

Tip: Run "npx codex-guard-mcp doctor" first to verify all 3 locks are green!
`);
}

if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  printHelp();
} else if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log(SERVER_INFO.version);
} else if (cmd === 'doctor' || cmd === '--doctor') {
  runDoctor(args.includes('--json'));
} else if (cmd === 'init' || cmd === '--init') {
  runInit();
} else if (cmd === 'serve' || cmd === 'start') {
  startMcpServer();
} else {
  process.stderr.write(`Unknown command: ${args[0]}\nRun "codex-guard-mcp --help" for usage.\n`);
  process.exit(1);
}
