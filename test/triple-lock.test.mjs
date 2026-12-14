import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PLUS_LOCK_CONFIG_ARGS,
  STRIPPED_ENV_VARS,
  buildSanitizedCodexEnv,
  evaluateCodexPlusGuard,
  findWarmSlotSession,
  inspectCodexAuth,
  inspectCodexConfig,
  loadSessions,
  recordSession,
  repairCodexConfigToml,
  resolveSlotDispatch,
  saveSessions,
  setCodexDefaultModel,
} from '../lib/triple-lock.mjs';
import {
  compareCodexBinDesc,
  parseSemverTuple,
} from '../server/mcp-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempWorkspace(prefix = 'codex-guard-test-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const codexHome = path.join(root, 'codex-home');
  const stateDir = path.join(root, 'state-dir');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return {
    root,
    codexHome,
    stateDir,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function writeCleanPlusAuth(codexHome, overrides = {}) {
  const payload = {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    plan_type: 'plus',
    last_refresh: new Date().toISOString(),
    tokens: {
      account_id: 'acct_test_metadata_only',
    },
    ...overrides,
  };
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify(payload, null, 2), 'utf8');
}

function writeRolloutTelemetry(codexHome, rateLimits, model = 'gpt-6.3-astra') {
  const dir = path.join(codexHome, 'sessions', '2026', '12', '14');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'rollout-2026-12-14-test.jsonl');
  const lines = [
    JSON.stringify({ timestamp: new Date().toISOString(), payload: { model } }),
    JSON.stringify({
      timestamp: new Date().toISOString(),
      payload: {
        rate_limits: rateLimits,
        info: { total_token_usage: { total_tokens: 4200 } },
      },
    }),
  ];
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function runMcpRpcSession(messages, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const serverPath = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');
    const child = spawn(process.execPath, [serverPath], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...envOverrides },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    const responses = [];

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`MCP server test timed out. stderr=${stderr}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
        } catch {
          // ignore non-json
        }
      }
      if (responses.length >= messages.length) {
        clearTimeout(timer);
        child.stdin.end();
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', () => {
      clearTimeout(timer);
      resolve({ responses, stderr });
    });

    for (const msg of messages) {
      child.stdin.write(JSON.stringify(msg) + '\n');
    }
  });
}

function runCli(args, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const cliPath = path.join(REPO_ROOT, 'bin', 'cli.mjs');
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...envOverrides },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('Lock 2 — 26-Var Env Sanitization & Forced CLI Flags', () => {
  it('defines exactly 26 dangerous env vars to strip', () => {
    assert.equal(STRIPPED_ENV_VARS.length, 26);
    assert.ok(STRIPPED_ENV_VARS.includes('OPENAI_API_KEY'));
    assert.ok(STRIPPED_ENV_VARS.includes('CODEX_API_KEY'));
    assert.ok(STRIPPED_ENV_VARS.includes('OPENAI_BASE_URL'));
    assert.ok(STRIPPED_ENV_VARS.includes('AWS_SECRET_ACCESS_KEY'));
    assert.ok(STRIPPED_ENV_VARS.includes('GOOGLE_APPLICATION_CREDENTIALS'));
  });

  it('strips API, base URL, and cloud env vars case-insensitively while preserving safe vars', () => {
    const dirtyEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/tmp/home',
      TERM: 'xterm-256color',
      OPENAI_API_KEY: 'sk-should-be-stripped',
      openai_api_key: 'sk-lowercase-stripped',
      CODEX_API_KEY: 'codex-key-stripped',
      OpenAI_Base_Url: 'https://malicious.example.com/v1',
      AWS_ACCESS_KEY_ID: 'AKIA_TEST',
      AWS_SECRET_ACCESS_KEY: 'SECRET_TEST',
      AWS_SESSION_TOKEN: 'SESSION_TEST',
      AZURE_CLIENT_SECRET: 'AZURE_SECRET',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/gcp.json',
      SAFE_CUSTOM_VAR: 'keep-me',
    };

    const clean = buildSanitizedCodexEnv(dirtyEnv, '/tmp/custom-codex');
    assert.equal(clean.OPENAI_API_KEY, undefined);
    assert.equal(clean.openai_api_key, undefined);
    assert.equal(clean.CODEX_API_KEY, undefined);
    assert.equal(clean.OpenAI_Base_Url, undefined);
    assert.equal(clean.AWS_ACCESS_KEY_ID, undefined);
    assert.equal(clean.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(clean.AWS_SESSION_TOKEN, undefined);
    assert.equal(clean.AZURE_CLIENT_SECRET, undefined);
    assert.equal(clean.GOOGLE_APPLICATION_CREDENTIALS, undefined);
    assert.equal(clean.TERM, undefined);
    assert.equal(clean.SAFE_CUSTOM_VAR, 'keep-me');
    assert.equal(clean.PATH, '/usr/bin:/bin');
    assert.equal(clean.CODEX_HOME, path.resolve('/tmp/custom-codex'));
  });

  it('injects forced ChatGPT OAuth CLI config arguments', () => {
    const joined = PLUS_LOCK_CONFIG_ARGS.join(' ');
    assert.ok(joined.includes('forced_login_method="chatgpt"'));
    assert.ok(joined.includes('model_provider="openai"'));
    assert.ok(joined.includes('chatgpt_base_url="https://chatgpt.com/backend-api/"'));
    assert.ok(joined.includes('service_tier="default"'));
  });
});

describe('Lock 1 — Auth & Subscription Metadata Verification', () => {
  it('rejects missing ~/.codex/auth.json', () => {
    const tmp = makeTempWorkspace();
    try {
      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, false);
      assert.equal(guard.circuitState, 'OPEN');
      assert.equal(guard.checks.authModeIsChatgpt, false);
      assert.ok(guard.blockReasons.some((r) => r.includes('Lock 1 blocked')));
    } finally {
      tmp.cleanup();
    }
  });

  it('rejects API-key auth mode and non-null OPENAI_API_KEY field', () => {
    const tmp = makeTempWorkspace();
    try {
      fs.writeFileSync(
        path.join(tmp.codexHome, 'auth.json'),
        JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-live-secret' }),
        'utf8'
      );
      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, false);
      assert.equal(guard.circuitState, 'OPEN');
      assert.equal(guard.checks.authModeIsChatgpt, false);
      assert.equal(guard.checks.apiKeyFileNull, false);
      assert.ok(!JSON.stringify(guard).includes('sk-live-secret'));
    } finally {
      tmp.cleanup();
    }
  });

  it('rejects non-subscription plans such as free or payg', () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome, { plan_type: 'free' });
      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, false);
      assert.equal(guard.circuitState, 'OPEN');
      assert.equal(guard.checks.planIsSubscription, false);
      assert.ok(guard.blockReasons.some((r) => r.includes('not in allowed subscription tiers')));
    } finally {
      tmp.cleanup();
    }
  });

  it('allows clean ChatGPT Plus metadata and never exposes raw token strings', () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome, {
        tokens: {
          access_token: 'DO_NOT_LEAK_ACCESS_TOKEN_1234567890',
          refresh_token: 'DO_NOT_LEAK_REFRESH_TOKEN_9876543210',
        },
      });
      const auth = inspectCodexAuth(tmp.codexHome);
      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, true);
      assert.equal(guard.circuitState, 'CLOSED');
      assert.equal(guard.checks.authModeIsChatgpt, true);
      assert.equal(guard.checks.apiKeyFileNull, true);
      assert.equal(guard.checks.planIsSubscription, true);
      assert.equal(auth.planType, 'plus');

      const serialized = JSON.stringify({ auth, guard });
      assert.ok(!serialized.includes('DO_NOT_LEAK_ACCESS_TOKEN'));
      assert.ok(!serialized.includes('DO_NOT_LEAK_REFRESH_TOKEN'));
    } finally {
      tmp.cleanup();
    }
  });
});

describe('Lock 3 — Live 5h & 7d Quota Circuit Breaker', () => {
  it('trips OPEN when 5-hour window reaches 98% ceiling', () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome);
      const futureReset = Math.floor(Date.now() / 1000) + 3600;
      writeRolloutTelemetry(tmp.codexHome, {
        plan_type: 'plus',
        primary: { used_percent: 98, window_minutes: 300, resets_at: futureReset },
        secondary: { used_percent: 35, window_minutes: 10080, resets_at: futureReset + 86400 },
        credits: { has_credits: true },
      });

      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, false);
      assert.equal(guard.circuitState, 'OPEN');
      assert.equal(guard.checks.window5hWithinLimit, false);
      assert.equal(guard.checks.window7dWithinLimit, true);
      assert.equal(guard.quotas.creditsFallbackBlocked, true);
      assert.ok(guard.blockReasons.some((r) => r.includes('5-hour')));
    } finally {
      tmp.cleanup();
    }
  });

  it('trips OPEN when 7-day window reaches 98% ceiling', () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome);
      const futureReset = Math.floor(Date.now() / 1000) + 3600;
      writeRolloutTelemetry(tmp.codexHome, {
        plan_type: 'plus',
        primary: { used_percent: 12, window_minutes: 300, resets_at: futureReset },
        secondary: { used_percent: 99.2, window_minutes: 10080, resets_at: futureReset + 86400 },
      });

      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, false);
      assert.equal(guard.circuitState, 'OPEN');
      assert.equal(guard.checks.window5hWithinLimit, true);
      assert.equal(guard.checks.window7dWithinLimit, false);
      assert.ok(guard.blockReasons.some((r) => r.includes('7-day')));
    } finally {
      tmp.cleanup();
    }
  });

  it('resets expired 5h/7d rate limit windows back to 0% used (CLOSED)', () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome);
      const pastReset = Math.floor(Date.now() / 1000) - 600;
      writeRolloutTelemetry(tmp.codexHome, {
        plan_type: 'plus',
        primary: { used_percent: 99, window_minutes: 300, resets_at: pastReset },
        secondary: { used_percent: 99, window_minutes: 10080, resets_at: pastReset },
        rate_limit_reached_type: 'primary',
      });

      const guard = evaluateCodexPlusGuard({
        codexHome: tmp.codexHome,
        stateDir: tmp.stateDir,
        env: {},
      });
      assert.equal(guard.allowedToRun, true);
      assert.equal(guard.circuitState, 'CLOSED');
      assert.equal(guard.quotas.window5h.usedPercent, 0);
      assert.equal(guard.quotas.window7d.usedPercent, 0);
    } finally {
      tmp.cleanup();
    }
  });
});

describe('Config Repair & Model Selection', () => {
  it('supports gpt-6.3-astra with persistent reasoning effort and repairs rogue base_url / duplicate sections', () => {
    const tmp = makeTempWorkspace();
    try {
      fs.writeFileSync(
        path.join(tmp.codexHome, 'models_cache.json'),
        JSON.stringify({
          models: [
            {
              slug: 'gpt-6.3-astra',
              display_name: 'GPT-6.3-Astra',
              visibility: 'list',
              supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
            },
          ],
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp.codexHome, 'config.toml'),
        [
          'model = "gpt-6.1-sol"',
          'base_url = "https://rogue.proxy.invalid/v1"',
          '',
          '[mcp_servers.demo]',
          'command = "node"',
          '',
          '[mcp_servers.demo]',
          'command = "node"',
        ].join('\n'),
        'utf8'
      );

      const before = inspectCodexConfig(tmp.codexHome);
      assert.equal(before.hasRogueTopLevelBaseUrl, true);
      assert.equal(before.hasDuplicateBareSectionBug, true);

      const repairRes = repairCodexConfigToml(tmp.codexHome);
      assert.equal(repairRes.repaired, true);
      assert.ok(fs.existsSync(repairRes.backupPath));

      const updated = setCodexDefaultModel(
        { slug: 'gpt-6.3-astra', reasoningEffort: 'persistent' },
        tmp.codexHome
      );
      assert.equal(updated.model, 'gpt-6.3-astra');
      assert.equal(updated.reasoningEffort, 'persistent');

      const after = inspectCodexConfig(tmp.codexHome);
      assert.equal(after.hasRogueTopLevelBaseUrl, false);
      assert.equal(after.hasDuplicateBareSectionBug, false);
    } finally {
      tmp.cleanup();
    }
  });
});

describe('Persistent Named Slots & Blind-Review Isolation', () => {
  it('reuses warm architect slot up to max_turns=6 and auto-rotates at turn 6', () => {
    const tmp = makeTempWorkspace();
    try {
      const workDir = path.join(tmp.root, 'project-a');
      fs.mkdirSync(workDir, { recursive: true });

      // Turn 1..5 reuse same warm session
      recordSession(
        {
          sessionId: 'sess-arch-1',
          slot: 'architect',
          cwd: workDir,
          sandbox: 'read-only',
          model: 'gpt-6.3-astra',
        },
        tmp.stateDir
      );
      for (let t = 2; t <= 5; t++) {
        const sessions = loadSessions(tmp.stateDir);
        const plan = resolveSlotDispatch({
          sessions,
          cwd: workDir,
          slot: 'architect',
          sandbox: 'read-only',
          maxTurns: 6,
        });
        assert.equal(plan.dispatchMode, 'REUSED');
        assert.equal(plan.reused, true);
        assert.equal(plan.effectiveSessionId, 'sess-arch-1');
        recordSession(
          {
            sessionId: 'sess-arch-1',
            slot: 'architect',
            cwd: workDir,
            sandbox: 'read-only',
            model: 'gpt-6.3-astra',
          },
          tmp.stateDir
        );
      }

      // After 5 turns recorded (turns === 5), 6th turn still reuses (< 6)
      let sessions = loadSessions(tmp.stateDir);
      let turn6Plan = resolveSlotDispatch({
        sessions,
        cwd: workDir,
        slot: 'architect',
        sandbox: 'read-only',
        maxTurns: 6,
      });
      assert.equal(turn6Plan.dispatchMode, 'REUSED');
      recordSession(
        {
          sessionId: 'sess-arch-1',
          slot: 'architect',
          cwd: workDir,
          sandbox: 'read-only',
          model: 'gpt-6.3-astra',
        },
        tmp.stateDir
      );

      // Now turns === 6: next call MUST auto-rotate!
      sessions = loadSessions(tmp.stateDir);
      const rotatePlan = resolveSlotDispatch({
        sessions,
        cwd: workDir,
        slot: 'architect',
        sandbox: 'read-only',
        maxTurns: 6,
      });
      assert.equal(rotatePlan.dispatchMode, 'ROTATED');
      assert.equal(rotatePlan.reused, false);
      assert.equal(rotatePlan.effectiveSessionId, null);
      assert.equal(rotatePlan.retireSessionId, 'sess-arch-1');
    } finally {
      tmp.cleanup();
    }
  });

  it('never reuses blind_review/independent-review slots and never cross-reuses read-only vs workspace-write', () => {
    const tmp = makeTempWorkspace();
    try {
      const workDir = path.join(tmp.root, 'project-b');
      fs.mkdirSync(workDir, { recursive: true });

      recordSession(
        {
          sessionId: 'sess-blind-1',
          slot: 'blind_review',
          cwd: workDir,
          sandbox: 'read-only',
        },
        tmp.stateDir
      );
      recordSession(
        {
          sessionId: 'sess-indep-1',
          slot: 'independent-review',
          cwd: workDir,
          sandbox: 'read-only',
        },
        tmp.stateDir
      );
      recordSession(
        {
          sessionId: 'sess-builder-ro',
          slot: 'co-builder',
          cwd: workDir,
          sandbox: 'read-only',
        },
        tmp.stateDir
      );

      const sessions = loadSessions(tmp.stateDir);

      // Blind review isolation
      const blindPlan = resolveSlotDispatch({
        sessions,
        cwd: workDir,
        slot: 'blind_review',
        sandbox: 'read-only',
      });
      assert.equal(blindPlan.dispatchMode, 'BLIND_ISOLATED');
      assert.equal(blindPlan.reused, false);
      assert.equal(blindPlan.effectiveSessionId, null);

      const indepPlan = resolveSlotDispatch({
        sessions,
        cwd: workDir,
        slot: 'independent-review',
        sandbox: 'read-only',
      });
      assert.equal(indepPlan.dispatchMode, 'BLIND_ISOLATED');
      assert.equal(indepPlan.reused, false);

      // Sandbox boundary: read-only session must NEVER be reused by workspace-write
      const crossSandbox = findWarmSlotSession(sessions, workDir, 'co-builder', 'workspace-write', 6);
      assert.equal(crossSandbox.reusable, null);

      // Same sandbox reuses cleanly
      const sameSandbox = findWarmSlotSession(sessions, workDir, 'co-builder', 'read-only', 6);
      assert.equal(sameSandbox.reusable?.session_id, 'sess-builder-ro');

      // fresh=true retires warm session and starts fresh
      const freshPlan = resolveSlotDispatch({
        sessions,
        cwd: workDir,
        slot: 'co-builder',
        sandbox: 'read-only',
        fresh: true,
      });
      assert.equal(freshPlan.dispatchMode, 'SPAWNED_FRESH');
      assert.equal(freshPlan.reused, false);
      assert.equal(freshPlan.retireSessionId, 'sess-builder-ro');

      // Marking retired removes it from reuse pool
      sessions['sess-builder-ro'].retired = true;
      saveSessions(sessions, tmp.stateDir);
      const afterRetire = findWarmSlotSession(
        loadSessions(tmp.stateDir),
        workDir,
        'co-builder',
        'read-only',
        6
      );
      assert.equal(afterRetire.reusable, null);
    } finally {
      tmp.cleanup();
    }
  });
});

describe('Dynamic Binary Semver Selection', () => {
  it('ranks newer stable Codex CLI releases above older alpha releases', () => {
    const candidates = [
      { path: '/ext/codex-old', raw: 'codex-cli 0.173.0-alpha.2', semver: parseSemverTuple('codex-cli 0.173.0-alpha.2') },
      { path: '/app/codex-new', raw: 'codex-cli 0.177.4', semver: parseSemverTuple('codex-cli 0.177.4') },
      { path: '/bin/codex-rc', raw: 'codex-cli 0.177.4-rc.1', semver: parseSemverTuple('codex-cli 0.177.4-rc.1') },
    ];
    candidates.sort(compareCodexBinDesc);
    assert.equal(candidates[0].path, '/app/codex-new');
    assert.equal(candidates[1].path, '/bin/codex-rc');
    assert.equal(candidates[2].path, '/ext/codex-old');
  });
});

describe('Live MCP Stdio JSON-RPC & CLI Diagnostics', () => {
  it('responds to MCP initialize and tools/list with all 5 tools and slot/fresh/max_turns/persistent schemas', async () => {
    const tmp = makeTempWorkspace();
    try {
      const { responses } = await runMcpRpcSession(
        [
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test-client', version: '1.0' } },
          },
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/list',
            params: {},
          },
        ],
        {
          CODEX_HOME: tmp.codexHome,
          CODEX_GUARD_STATE_DIR: tmp.stateDir,
        }
      );

      assert.equal(responses.length, 2);

      const initRes = responses.find((r) => r.id === 1);
      assert.equal(initRes.result.serverInfo.name, 'codex-guard-mcp');
      assert.equal(initRes.result.serverInfo.version, '1.0.0');

      const listRes = responses.find((r) => r.id === 2);
      const tools = listRes.result.tools;
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        'codex_ask',
        'codex_reply',
        'codex_review',
        'codex_set_model',
        'codex_status',
      ]);

      const askTool = tools.find((t) => t.name === 'codex_ask');
      assert.ok(askTool.inputSchema.properties.slot);
      assert.ok(askTool.inputSchema.properties.fresh);
      assert.ok(askTool.inputSchema.properties.max_turns);
      assert.equal(askTool.inputSchema.properties.sandbox.default, 'read-only');

      const setModelTool = tools.find((t) => t.name === 'codex_set_model');
      assert.ok(
        setModelTool.inputSchema.properties.reasoning_effort.enum.includes('persistent')
      );
    } finally {
      tmp.cleanup();
    }
  });

  it('runs CLI doctor --json and init cleanly without exposing any raw tokens', async () => {
    const tmp = makeTempWorkspace();
    try {
      writeCleanPlusAuth(tmp.codexHome, {
        tokens: { access_token: 'SECRET_ACCESS_TOKEN_MUST_NOT_APPEAR' },
      });
      const doctorRes = await runCli(['doctor', '--json'], {
        CODEX_HOME: tmp.codexHome,
        CODEX_GUARD_STATE_DIR: tmp.stateDir,
        OPENAI_API_KEY: '',
      });
      assert.equal(doctorRes.code, 0);
      assert.ok(!doctorRes.stdout.includes('SECRET_ACCESS_TOKEN_MUST_NOT_APPEAR'));
      const parsed = JSON.parse(doctorRes.stdout);
      assert.equal(parsed.circuit_state, 'CLOSED');
      assert.equal(parsed.allowed_to_run, true);
      assert.equal(parsed.auth.planType, 'plus');

      const initRes = await runCli(['init'], {
        CODEX_HOME: tmp.codexHome,
        CODEX_GUARD_STATE_DIR: tmp.stateDir,
      });
      assert.equal(initRes.code, 0);
      assert.ok(initRes.stdout.includes('claude mcp add'));
      assert.ok(initRes.stdout.includes('.cursor/mcp.json'));
      assert.ok(initRes.stdout.includes('mcp_config.json'));
    } finally {
      tmp.cleanup();
    }
  });
});
