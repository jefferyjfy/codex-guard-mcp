/**
 * codex-guard-mcp — Triple-Lock Zero-API-Billing Guard & Session Slot Engine
 *
 * Pure Node.js ESM (>=18), zero external dependencies, 100% cross-platform.
 *
 * Security & Compliance Design:
 * - Personal local safety guardrail for developers who already hold a ChatGPT
 *   Plus / Pro / Team / Edu / Enterprise subscription and use the official
 *   OpenAI Codex CLI.
 * - Prevents accidental credit-card API billing caused by stray environment
 *   variables (OPENAI_API_KEY, CODEX_API_KEY, OPENAI_BASE_URL, etc.) or
 *   unintended spillover into paid Credits balance.
 * - NEVER reads, logs, stores, returns, or transmits raw OAuth access or
 *   refresh token strings — inspects non-secret subscription metadata only.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const GUARD_VERSION = 'triple-lock-v1';

export const ALLOWED_SUBSCRIPTION_PLANS = ['plus', 'pro', 'team', 'edu', 'enterprise'];

export const ALLOWED_REASONING_EFFORTS = new Set([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
]);

export const CODEX_MODEL_ALIASES = {
  'codex-ultra-6.3': 'gpt-6.3-astra',
  'ultra-6.3': 'gpt-6.3-astra',
  'gpt-6.3': 'gpt-6.3-astra',
  'astra-6.3': 'gpt-6.3-astra',
};

/**
 * Lock 2A: 26 environment variables stripped from every spawned Codex CLI child
 * process to prevent API-key billing, base-URL hijacking, or cloud-provider drift.
 */
export const STRIPPED_ENV_VARS = [
  // API Key & Token overrides that could trigger credit-card API billing (9)
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'CODEX_CONNECTORS_TOKEN',
  'CODEX_GUARDIAN_DECISIONS_API_KEY',
  'OPENAI_IDENTITY_TOKEN_FILE',
  'OPENAI_IDENTITY_TOKEN_SOURCE',
  'OPENAI_WORKLOAD_IDENTITY_CONTEXT',
  'OPENAI_FEDERATION_RULE_ID',
  // Base URL / Org / Project overrides (11)
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'OPENAI_ORG_ID',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT_ID',
  'OPENAI_PROJECT',
  'CODEX_APP_SERVER_CHATGPT_BASE_URL',
  'CODEX_AUTHAPI_BASE_URL',
  'CODEX_REFRESH_TOKEN_URL_OVERRIDE',
  'CODEX_REVOKE_TOKEN_URL_OVERRIDE',
  'CODEX_EXEC_SERVER_URL',
  // Multi-cloud provider drift prevention (6)
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_CLIENT_SECRET',
  'AZURE_FEDERATED_TOKEN_FILE',
  'GOOGLE_APPLICATION_CREDENTIALS',
];

/**
 * Lock 2B: Forced CLI config overrides prepended to every Codex CLI invocation.
 */
export const PLUS_LOCK_CONFIG_ARGS = [
  '-c',
  'forced_login_method="chatgpt"',
  '-c',
  'model_provider="openai"',
  '-c',
  'chatgpt_base_url="https://chatgpt.com/backend-api/"',
  '-c',
  'service_tier="default"',
  '-c',
  'features.multi_agent=false',
  '-c',
  'features.multi_agent_v2=false',
];

export const DEFAULT_LOCK_SETTINGS = {
  enabled: true,
  allowedPlans: [...ALLOWED_SUBSCRIPTION_PLANS],
  maxUsedPercent5h: 98,
  maxUsedPercent7d: 98,
  allowCreditsFallback: false,
  updatedAt: null,
};

const SAFE_MODEL_SLUG_RE = /^[A-Za-z0-9._-]+$/;
const BLIND_SLOT_RE = /blind|independent-review/i;

// ---------------------------------------------------------------------------
// Cross-Platform Path Resolution
// ---------------------------------------------------------------------------

export function getCodexHome(override = null) {
  if (override && typeof override === 'string') return path.resolve(override);
  if (process.env.CODEX_HOME && process.env.CODEX_HOME.trim()) {
    return path.resolve(process.env.CODEX_HOME.trim());
  }
  return path.join(os.homedir(), '.codex');
}

export function getStateDir(override = null) {
  if (override && typeof override === 'string') return path.resolve(override);
  if (process.env.CODEX_GUARD_STATE_DIR && process.env.CODEX_GUARD_STATE_DIR.trim()) {
    return path.resolve(process.env.CODEX_GUARD_STATE_DIR.trim());
  }
  return path.join(os.homedir(), '.codex-guard-mcp');
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function readJsonSafe(targetPath, fallback = null) {
  try {
    if (!fs.existsSync(targetPath)) return fallback;
    const raw = fs.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(targetPath, data) {
  ensureDir(path.dirname(targetPath));
  const tmp = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Lock Settings Persistence (~/.codex-guard-mcp/settings.json)
// ---------------------------------------------------------------------------

export function getPlusLockSettings(stateDir = null) {
  const dir = getStateDir(stateDir);
  const filePath = path.join(dir, 'settings.json');
  const saved = readJsonSafe(filePath, {});
  const merged = {
    ...DEFAULT_LOCK_SETTINGS,
    ...(saved && typeof saved === 'object' ? saved : {}),
  };
  merged.enabled = merged.enabled !== false;
  merged.allowCreditsFallback = merged.allowCreditsFallback === true;
  merged.allowedPlans = Array.isArray(merged.allowedPlans) && merged.allowedPlans.length > 0
    ? merged.allowedPlans.map((p) => String(p).toLowerCase())
    : [...ALLOWED_SUBSCRIPTION_PLANS];
  merged.maxUsedPercent5h = Math.min(100, Math.max(10, Number(merged.maxUsedPercent5h) || 98));
  merged.maxUsedPercent7d = Math.min(100, Math.max(10, Number(merged.maxUsedPercent7d) || 98));
  return merged;
}

export function updatePlusLockSettings(patch = {}, stateDir = null) {
  const dir = getStateDir(stateDir);
  const filePath = path.join(dir, 'settings.json');
  const cur = getPlusLockSettings(dir);
  const next = { ...cur };
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.allowCreditsFallback === 'boolean') {
    next.allowCreditsFallback = patch.allowCreditsFallback;
  }
  if (Array.isArray(patch.allowedPlans) && patch.allowedPlans.length > 0) {
    next.allowedPlans = patch.allowedPlans.map((p) => String(p).toLowerCase());
  }
  if (patch.maxUsedPercent5h !== undefined) {
    next.maxUsedPercent5h = Math.min(100, Math.max(10, Number(patch.maxUsedPercent5h) || 98));
  }
  if (patch.maxUsedPercent7d !== undefined) {
    next.maxUsedPercent7d = Math.min(100, Math.max(10, Number(patch.maxUsedPercent7d) || 98));
  }
  next.updatedAt = new Date().toISOString();
  writeJsonAtomic(filePath, next);
  return next;
}

// ---------------------------------------------------------------------------
// Lock 2: 26-Var Case-Insensitive Environment Sanitization
// ---------------------------------------------------------------------------

export function buildSanitizedCodexEnv(baseEnv = process.env, codexHome = null) {
  const env = { ...baseEnv };
  delete env.TERM;

  const strippedUpper = new Set(STRIPPED_ENV_VARS.map((k) => k.toUpperCase()));
  for (const actualKey of Object.keys(env)) {
    if (strippedUpper.has(actualKey.toUpperCase())) {
      delete env[actualKey];
    }
  }

  if (!env.CODEX_HOME) {
    env.CODEX_HOME = getCodexHome(codexHome);
  }
  return env;
}

export function detectDangerousParentEnvVars(baseEnv = process.env) {
  const critical = new Set([
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'OPENAI_BASE_URL',
    'OPENAI_API_BASE',
    'CODEX_ACCESS_TOKEN',
  ]);
  const found = [];
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (critical.has(k.toUpperCase()) && typeof v === 'string' && v.trim().length > 0) {
      found.push(k);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Lock 1: Auth & Subscription Metadata Inspection (Zero Token Exposure)
// ---------------------------------------------------------------------------

function extractPlanFromOidcMetadata(idTokenLike) {
  // Reads ONLY non-secret subscription metadata claims (chatgpt_plan_type,
  // chatgpt_subscription_active_until) from a local OIDC id_token payload in
  // memory. Never stores, logs, returns, or transmits any token string.
  if (typeof idTokenLike !== 'string') return { planType: null, subscriptionActiveUntil: null };
  const parts = idTokenLike.split('.');
  if (parts.length !== 3) return { planType: null, subscriptionActiveUntil: null };
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const authClaim = payload?.['https://api.openai.com/auth'] || {};
    return {
      planType:
        typeof authClaim.chatgpt_plan_type === 'string'
          ? authClaim.chatgpt_plan_type
          : typeof payload?.chatgpt_plan_type === 'string'
            ? payload.chatgpt_plan_type
            : null,
      subscriptionActiveUntil:
        typeof authClaim.chatgpt_subscription_active_until === 'string'
          ? authClaim.chatgpt_subscription_active_until
          : null,
    };
  } catch {
    return { planType: null, subscriptionActiveUntil: null };
  }
}

/**
 * Inspect ~/.codex/auth.json metadata ONLY.
 * Guarantees no raw OAuth token strings are ever returned, logged, or stored.
 */
export function inspectCodexAuth(codexHome = null) {
  const home = getCodexHome(codexHome);
  const authPath = path.join(home, 'auth.json');
  const result = {
    exists: false,
    authMode: null,
    hasApiKeyField: false,
    hasOAuthSession: false,
    planType: null,
    subscriptionActiveUntil: null,
    lastRefresh: null,
  };
  if (!fs.existsSync(authPath)) return result;

  try {
    const parsed = readJsonSafe(authPath, null);
    if (!parsed || typeof parsed !== 'object') return result;

    result.exists = true;
    result.authMode = typeof parsed.auth_mode === 'string' ? parsed.auth_mode.trim() : null;
    result.hasApiKeyField = Boolean(
      typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim().length > 0
    );
    result.hasOAuthSession = Boolean(
      parsed.tokens &&
        typeof parsed.tokens === 'object' &&
        !Array.isArray(parsed.tokens) &&
        Object.keys(parsed.tokens).length > 0
    );
    result.lastRefresh = typeof parsed.last_refresh === 'string' ? parsed.last_refresh : null;

    // 1. Prefer explicit non-secret metadata fields if present
    const directPlan =
      parsed.plan_type ||
      parsed.chatgpt_plan_type ||
      parsed.subscription?.plan_type ||
      null;
    if (typeof directPlan === 'string' && directPlan.trim()) {
      result.planType = directPlan.trim().toLowerCase();
    }
    if (typeof parsed.subscription_active_until === 'string') {
      result.subscriptionActiveUntil = parsed.subscription_active_until;
    }

    // 2. Fallback to non-secret OIDC id_token plan metadata claim (never access/refresh tokens)
    if (!result.planType && typeof parsed.tokens?.id_token === 'string') {
      const meta = extractPlanFromOidcMetadata(parsed.tokens.id_token);
      if (meta.planType) result.planType = meta.planType.toLowerCase();
      if (meta.subscriptionActiveUntil && !result.subscriptionActiveUntil) {
        result.subscriptionActiveUntil = meta.subscriptionActiveUntil;
      }
    }
  } catch {
    // ignore malformed auth metadata
  }
  return result;
}

// ---------------------------------------------------------------------------
// Config Inspection, Safe Repair & Model Catalog
// ---------------------------------------------------------------------------

function parseTomlScalarValue(rhsRaw) {
  const s = String(rhsRaw || '').trim();
  if (!s) return '';
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        out += s[i + 1];
        i++;
      } else if (ch === '"') {
        return out;
      } else {
        out += ch;
      }
    }
    return out;
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end >= 0 ? s.slice(1, end) : s.slice(1);
  }
  const hashIdx = s.indexOf('#');
  return (hashIdx >= 0 ? s.slice(0, hashIdx) : s).trim();
}

export function inspectCodexConfig(codexHome = null) {
  const home = getCodexHome(codexHome);
  const cfgPath = path.join(home, 'config.toml');
  const info = {
    exists: false,
    model: 'gpt-6.3-astra',
    reasoningEffort: 'medium',
    serviceTier: 'default',
    contextWindow: null,
    forcedLoginMethod: null,
    hasRogueTopLevelBaseUrl: false,
    rogueBaseUrlValue: null,
    hasDuplicateBareSectionBug: false,
    warnings: [],
  };
  if (!fs.existsSync(cfgPath)) return info;

  try {
    const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    info.exists = true;
    const lines = raw.split(/\r?\n/);
    let inTopLevel = true;
    let currentArrayScope = '';
    const seenBareSections = new Map();

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[[')) {
        inTopLevel = false;
        currentArrayScope = `${trimmed}#${i}`;
        continue;
      }
      if (trimmed.startsWith('[')) {
        inTopLevel = false;
        const scopedKey = `${currentArrayScope}::${trimmed}`;
        const prevCount = seenBareSections.get(scopedKey) || 0;
        seenBareSections.set(scopedKey, prevCount + 1);
        if (prevCount >= 1) {
          info.hasDuplicateBareSectionBug = true;
        }
        continue;
      }
      if (!inTopLevel) continue;

      const kv = trimmed.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
      if (!kv) continue;
      const key = kv[1];
      const valRaw = parseTomlScalarValue(kv[2]);
      if (key === 'model') info.model = valRaw;
      else if (key === 'model_reasoning_effort') info.reasoningEffort = valRaw;
      else if (key === 'service_tier') info.serviceTier = valRaw;
      else if (key === 'forced_login_method') info.forcedLoginMethod = valRaw;
      else if (key === 'model_context_window') {
        const n = Number(valRaw);
        if (Number.isFinite(n)) info.contextWindow = n;
      } else if (key === 'base_url') {
        info.hasRogueTopLevelBaseUrl = true;
        info.rogueBaseUrlValue = valRaw;
      }
    }

    if (info.hasRogueTopLevelBaseUrl) {
      info.warnings.push(
        `Top-level base_url override detected in config.toml (${info.rogueBaseUrlValue})`
      );
    }
    if (info.hasDuplicateBareSectionBug) {
      info.warnings.push('Duplicate TOML section headers detected in config.toml');
    }
    if (info.serviceTier && info.serviceTier !== 'default') {
      info.warnings.push(
        `service_tier is set to "${info.serviceTier}" (recommended: "default" to conserve subscription quota)`
      );
    }
  } catch {
    // ignore malformed config
  }
  return info;
}

/**
 * Safely repair ~/.codex/config.toml (always writes a timestamped backup first):
 *  - Comments out stray top-level `base_url = ...`
 *  - Removes duplicate bare `[section]` blocks that break Codex CLI TOML parsing
 */
export function repairCodexConfigToml(codexHome = null) {
  const home = getCodexHome(codexHome);
  const cfgPath = path.join(home, 'config.toml');
  if (!fs.existsSync(cfgPath)) {
    return { repaired: false, changes: 0, reason: 'config.toml not found' };
  }

  const raw = fs.readFileSync(cfgPath, 'utf8');
  const hasBom = raw.startsWith('\uFEFF');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);

  const out = [];
  let inTopLevel = true;
  let skipDuplicateSection = false;
  let currentArrayScope = '';
  const seenSections = new Set();
  let changes = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('[[')) {
      inTopLevel = false;
      skipDuplicateSection = false;
      currentArrayScope = `${trimmed}#${i}`;
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('[') && !trimmed.startsWith('[[')) {
      inTopLevel = false;
      const scopedKey = `${currentArrayScope}::${trimmed}`;
      if (seenSections.has(scopedKey)) {
        skipDuplicateSection = true;
        changes++;
        continue;
      }
      skipDuplicateSection = false;
      seenSections.add(scopedKey);
      out.push(line);
      continue;
    }

    if (skipDuplicateSection) {
      changes++;
      continue;
    }

    if (inTopLevel && /^base_url\s*=/i.test(trimmed)) {
      out.push(`# [codex-guard-mcp disabled top-level base_url] ${trimmed}`);
      changes++;
      continue;
    }

    out.push(line);
  }

  if (changes === 0) {
    return { repaired: false, changes: 0 };
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${cfgPath}.bak-codex-guard-${ts}`;
  fs.copyFileSync(cfgPath, backupPath);

  const finalText = (hasBom ? '\uFEFF' : '') + out.join(eol);
  const tmp = `${cfgPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, finalText, 'utf8');
  fs.renameSync(tmp, cfgPath);

  return { repaired: true, changes, backupPath };
}

export function readCodexModelsCatalog(codexHome = null) {
  const home = getCodexHome(codexHome);
  const mcPath = path.join(home, 'models_cache.json');
  const raw = readJsonSafe(mcPath, null);
  const arr = Array.isArray(raw?.models) ? raw.models : Array.isArray(raw) ? raw : [];
  return arr
    .map((m, idx) => {
      const levels = Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels
            .map((x) => (typeof x === 'string' ? x : x?.effort || x?.level || null))
            .filter(Boolean)
        : ['low', 'medium', 'high', 'xhigh'];
      return {
        slug: String(m.slug || m.id || m.name || ''),
        displayName: String(m.display_name || m.title || m.slug || ''),
        description: String(m.description || ''),
        visibility: String(m.visibility || 'list'),
        priority: typeof m.priority === 'number' ? m.priority : idx,
        defaultReasoningLevel: String(m.default_reasoning_level || 'medium'),
        supportedReasoningLevels: levels,
        contextWindow: Number(m.context_window) || null,
      };
    })
    .filter((m) => Boolean(m.slug));
}

export function setCodexDefaultModel({ slug, reasoningEffort } = {}, codexHome = null) {
  const home = getCodexHome(codexHome);
  if (!slug || typeof slug !== 'string' || !SAFE_MODEL_SLUG_RE.test(slug.trim())) {
    throw new Error(
      'Invalid Codex model slug: must be a non-empty alphanumeric/dot/hyphen/underscore identifier.'
    );
  }
  const rawSlug = slug.trim();
  const cleanSlug = CODEX_MODEL_ALIASES[rawSlug.toLowerCase()] || rawSlug;
  const cleanEffort =
    reasoningEffort !== undefined && reasoningEffort !== null && String(reasoningEffort).trim()
      ? String(reasoningEffort).trim().toLowerCase()
      : undefined;

  if (cleanEffort !== undefined && !ALLOWED_REASONING_EFFORTS.has(cleanEffort)) {
    throw new Error(
      `Invalid reasoning effort "${reasoningEffort}". Allowed: ${[...ALLOWED_REASONING_EFFORTS].join(', ')}`
    );
  }

  const models = readCodexModelsCatalog(home);
  const matched = models.find((m) => m.slug === cleanSlug);
  if (models.length > 0 && !matched) {
    throw new Error(
      `Unknown Codex model "${cleanSlug}". Available: ${models.map((m) => m.slug).join(', ')}`
    );
  }
  if (
    cleanEffort &&
    matched &&
    Array.isArray(matched.supportedReasoningLevels) &&
    matched.supportedReasoningLevels.length > 0 &&
    !matched.supportedReasoningLevels.includes(cleanEffort)
  ) {
    throw new Error(
      `Reasoning effort "${cleanEffort}" is not supported by ${cleanSlug}. Supported: ${matched.supportedReasoningLevels.join(', ')}`
    );
  }

  ensureDir(home);
  const cfgPath = path.join(home, 'config.toml');
  if (!fs.existsSync(cfgPath)) {
    const content =
      `model = "${cleanSlug}"\n` +
      `model_reasoning_effort = "${cleanEffort || 'medium'}"\n` +
      `service_tier = "default"\n`;
    fs.writeFileSync(cfgPath, content, 'utf8');
    return { model: cleanSlug, reasoningEffort: cleanEffort || 'medium' };
  }

  const raw = fs.readFileSync(cfgPath, 'utf8');
  const hasBom = raw.startsWith('\uFEFF');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);

  let inTopLevel = true;
  let updatedModel = false;
  let updatedEffort = false;
  let firstSectionIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('[')) {
      if (inTopLevel) firstSectionIdx = i;
      inTopLevel = false;
      continue;
    }
    if (!inTopLevel) continue;

    if (/^model\s*=/i.test(trimmed)) {
      lines[i] = `model = "${cleanSlug}"`;
      updatedModel = true;
    } else if (cleanEffort && /^model_reasoning_effort\s*=/i.test(trimmed)) {
      lines[i] = `model_reasoning_effort = "${cleanEffort}"`;
      updatedEffort = true;
    }
  }

  const inserts = [];
  if (!updatedModel) inserts.push(`model = "${cleanSlug}"`);
  if (cleanEffort && !updatedEffort) inserts.push(`model_reasoning_effort = "${cleanEffort}"`);
  if (inserts.length > 0) {
    lines.splice(firstSectionIdx, 0, ...inserts);
  }

  const finalText = (hasBom ? '\uFEFF' : '') + lines.join(eol);
  const tmp = `${cfgPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, finalText, 'utf8');
  fs.renameSync(tmp, cfgPath);

  const after = inspectCodexConfig(home);
  return {
    model: after.model,
    reasoningEffort: after.reasoningEffort,
  };
}

// ---------------------------------------------------------------------------
// Lock 3: Live 5h & 7d Quota Telemetry & Circuit Breaker
// ---------------------------------------------------------------------------

function listRecentRolloutFiles(sessionsRoot, maxFiles = 14) {
  const found = [];
  if (!fs.existsSync(sessionsRoot)) return found;

  function walk(dir, depth) {
    if (depth > 5 || found.length >= maxFiles * 3) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Sort descending so newest YYYY/MM/DD directories are visited first
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (found.length >= maxFiles * 3) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  walk(sessionsRoot, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles);
}

/**
 * Scan ~/.codex/sessions/**\/*.jsonl for the newest live 5h/7d rate_limits event.
 */
export function readLatestCodexRateLimits(codexHome = null, preferredThreadId = null) {
  const home = getCodexHome(codexHome);
  const sessionsRoot = path.join(home, 'sessions');
  const files = listRecentRolloutFiles(sessionsRoot, 14);

  if (preferredThreadId) {
    files.sort((a, b) => {
      const aHit = a.path.includes(preferredThreadId) ? 1 : 0;
      const bHit = b.path.includes(preferredThreadId) ? 1 : 0;
      if (aHit !== bHit) return bHit - aHit;
      return b.mtimeMs - a.mtimeMs;
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);

  for (const file of files) {
    try {
      const maxRead = Math.min(file.size, 768 * 1024);
      if (maxRead <= 0) continue;
      const fd = fs.openSync(file.path, 'r');
      const buf = Buffer.alloc(maxRead);
      fs.readSync(fd, buf, 0, maxRead, file.size - maxRead);
      fs.closeSync(fd);

      const lines = buf.toString('utf8').split(/\r?\n/);
      let latestRlEvent = null;
      let observedModel = null;

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line.startsWith('{')) continue;
        if (!latestRlEvent && line.includes('"rate_limits"')) {
          try {
            const obj = JSON.parse(line);
            const rl = obj?.payload?.rate_limits || obj?.rate_limits;
            if (rl && (rl.primary || rl.secondary)) {
              latestRlEvent = {
                timestamp: obj.timestamp || new Date(file.mtimeMs).toISOString(),
                rateLimits: rl,
                totalTokenUsage: obj?.payload?.info?.total_token_usage || null,
                lastTokenUsage: obj?.payload?.info?.last_token_usage || null,
              };
            }
          } catch {
            // ignore partial/truncated line
          }
        }
        if (!observedModel && line.includes('"model"')) {
          try {
            const obj = JSON.parse(line);
            observedModel = obj?.payload?.model || obj?.model || null;
          } catch {
            // ignore
          }
        }
        if (latestRlEvent && observedModel) break;
      }

      if (latestRlEvent) {
        const rl = latestRlEvent.rateLimits;
        const p = rl.primary || null;
        const s = rl.secondary || null;

        const pExpired = Boolean(p?.resets_at && nowSec >= Number(p.resets_at));
        const sExpired = Boolean(s?.resets_at && nowSec >= Number(s.resets_at));

        const pUsed = p
          ? pExpired
            ? 0
            : Math.min(100, Math.max(0, Number(p.used_percent) || 0))
          : 0;
        const sUsed = s
          ? sExpired
            ? 0
            : Math.min(100, Math.max(0, Number(s.used_percent) || 0))
          : 0;

        return {
          available: true,
          source: 'rollout_jsonl',
          sessionFile: path.basename(file.path),
          observedAt: latestRlEvent.timestamp,
          observedModel,
          planType: typeof rl.plan_type === 'string' ? rl.plan_type.toLowerCase() : null,
          window5h: {
            usedPercent: Math.round(pUsed * 10) / 10,
            remainingPercent: Math.round((100 - pUsed) * 10) / 10,
            windowMinutes: p?.window_minutes || 300,
            resetsAt: p?.resets_at || null,
            resetsAtIso: p?.resets_at ? new Date(Number(p.resets_at) * 1000).toISOString() : null,
            windowExpiredSinceObservation: pExpired,
          },
          window7d: {
            usedPercent: Math.round(sUsed * 10) / 10,
            remainingPercent: Math.round((100 - sUsed) * 10) / 10,
            windowMinutes: s?.window_minutes || 10080,
            resetsAt: s?.resets_at || null,
            resetsAtIso: s?.resets_at ? new Date(Number(s.resets_at) * 1000).toISOString() : null,
            windowExpiredSinceObservation: sExpired,
          },
          creditsAccountAttached: Boolean(rl.credits?.has_credits),
          spendControlReached: rl.spend_control_reached === true,
          rateLimitReachedType: pExpired && sExpired ? null : rl.rate_limit_reached_type || null,
          lastSessionTokens: latestRlEvent.totalTokenUsage?.total_tokens || null,
        };
      }
    } catch {
      // continue next file
    }
  }

  return {
    available: false,
    source: 'none',
    sessionFile: null,
    observedAt: null,
    observedModel: null,
    planType: null,
    window5h: {
      usedPercent: 0,
      remainingPercent: 100,
      windowMinutes: 300,
      resetsAt: null,
      resetsAtIso: null,
      windowExpiredSinceObservation: false,
    },
    window7d: {
      usedPercent: 0,
      remainingPercent: 100,
      windowMinutes: 10080,
      resetsAt: null,
      resetsAtIso: null,
      windowExpiredSinceObservation: false,
    },
    creditsAccountAttached: false,
    spendControlReached: false,
    rateLimitReachedType: null,
    lastSessionTokens: null,
  };
}

/**
 * Evaluate the complete Triple-Lock Zero-API-Billing Guard.
 */
export function evaluateCodexPlusGuard({
  codexHome = null,
  stateDir = null,
  preferredThreadId = null,
  overrideAllowCreditsFallback = false,
  env = process.env,
} = {}) {
  const resolvedCodexHome = getCodexHome(codexHome);
  const resolvedStateDir = getStateDir(stateDir);
  const lockCfg = getPlusLockSettings(resolvedStateDir);
  const auth = inspectCodexAuth(resolvedCodexHome);
  const cfg = inspectCodexConfig(resolvedCodexHome);
  const rl = readLatestCodexRateLimits(resolvedCodexHome, preferredThreadId);
  const dangerousParentVars = detectDangerousParentEnvVars(env);

  const plan = (auth.planType || rl.planType || '').toLowerCase();
  const allowedLower = lockCfg.allowedPlans.map((x) => x.toLowerCase());
  const planAllowed = !plan || allowedLower.includes(plan);

  const checks = {
    authModeIsChatgpt: auth.authMode === 'chatgpt' && (auth.hasOAuthSession || Boolean(auth.planType)),
    apiKeyFileNull: !auth.hasApiKeyField,
    apiKeyEnvSanitized: true, // Always enforced by buildSanitizedCodexEnv()
    parentEnvClean: dangerousParentVars.length === 0,
    planIsSubscription: planAllowed && Boolean(plan),
    configClean: !cfg.hasRogueTopLevelBaseUrl && !cfg.hasDuplicateBareSectionBug,
    serviceTierDefault: !cfg.serviceTier || cfg.serviceTier === 'default',
    window5hWithinLimit: rl.window5h.usedPercent < lockCfg.maxUsedPercent5h,
    window7dWithinLimit: rl.window7d.usedPercent < lockCfg.maxUsedPercent7d,
    noRateLimitFlag: !rl.rateLimitReachedType && !rl.spendControlReached,
  };

  const blockReasons = [];
  if (lockCfg.enabled) {
    if (!auth.exists || !checks.authModeIsChatgpt) {
      blockReasons.push(
        `Lock 1 blocked: Codex CLI is not authenticated with ChatGPT OAuth (auth_mode=${auth.authMode || 'missing'}). Run "codex login" with a ChatGPT subscription account.`
      );
    }
    if (!checks.apiKeyFileNull) {
      blockReasons.push(
        'Lock 1 blocked: Non-empty OPENAI_API_KEY field detected in ~/.codex/auth.json. Remove it to guarantee zero API-key billing.'
      );
    }
    if (plan && !planAllowed) {
      blockReasons.push(
        `Lock 1 blocked: Account plan "${plan}" is not in allowed subscription tiers (${lockCfg.allowedPlans.join(', ')}).`
      );
    }

    const allowCredits = lockCfg.allowCreditsFallback || overrideAllowCreditsFallback;
    if (!allowCredits) {
      if (!checks.window5hWithinLimit) {
        blockReasons.push(
          `Lock 3 circuit breaker OPEN: 5-hour subscription window is at ${rl.window5h.usedPercent}% >= ceiling ${lockCfg.maxUsedPercent5h}% (resets ${rl.window5h.resetsAtIso || 'soon'}). Blocked to prevent paid Credits spillover.`
        );
      }
      if (!checks.window7dWithinLimit) {
        blockReasons.push(
          `Lock 3 circuit breaker OPEN: 7-day subscription window is at ${rl.window7d.usedPercent}% >= ceiling ${lockCfg.maxUsedPercent7d}% (resets ${rl.window7d.resetsAtIso || 'soon'}). Blocked to prevent paid Credits spillover.`
        );
      }
      if (!checks.noRateLimitFlag) {
        blockReasons.push(
          `Lock 3 circuit breaker OPEN: Rate-limit or spend-control flag detected (${rl.rateLimitReachedType || 'spend_control_reached'}).`
        );
      }
    }
  }

  const circuitState = blockReasons.length > 0 ? 'OPEN' : 'CLOSED';
  let status = 'protected';
  if (!lockCfg.enabled) status = 'unlocked_warning';
  else if (circuitState === 'OPEN') status = 'tripped_blocked';
  else if (cfg.warnings.length > 0 || dangerousParentVars.length > 0) {
    status = 'protected_with_warnings';
  }

  return {
    guardVersion: GUARD_VERSION,
    enabled: lockCfg.enabled,
    status,
    circuitState,
    allowedToRun: blockReasons.length === 0,
    blockReasons,
    settings: lockCfg,
    auth: {
      exists: auth.exists,
      authMode: auth.authMode,
      planType: plan || null,
      subscriptionActiveUntil: auth.subscriptionActiveUntil,
      hasOAuthSession: auth.hasOAuthSession,
      hasApiKeyField: auth.hasApiKeyField,
    },
    envProtection: {
      strippedVarCount: STRIPPED_ENV_VARS.length,
      dangerousParentVarsDetected: dangerousParentVars,
      sanitizedOnSpawn: true,
    },
    config: cfg,
    quotas: {
      available: rl.available,
      observedAt: rl.observedAt,
      observedModel: rl.observedModel,
      window5h: rl.window5h,
      window7d: rl.window7d,
      creditsAccountAttached: rl.creditsAccountAttached,
      creditsFallbackBlocked: !lockCfg.allowCreditsFallback,
      lastSessionTokens: rl.lastSessionTokens,
    },
    forcedCliFlags: [...PLUS_LOCK_CONFIG_ARGS],
    checks,
  };
}

export function summarizeGuardTelemetry(guard) {
  return {
    guard_version: guard.guardVersion,
    billing_guarantee: 'CHATGPT_SUBSCRIPTION_OAUTH_ONLY_ZERO_API_BILLING',
    plan_type: guard.auth.planType,
    auth_mode: guard.auth.authMode,
    circuit_state: guard.circuitState,
    credits_fallback_blocked: guard.quotas.creditsFallbackBlocked,
    stripped_env_var_count: STRIPPED_ENV_VARS.length,
    active_default_model: guard.config.model,
    reasoning_effort: guard.config.reasoningEffort,
    window_5h: guard.quotas.window5h,
    window_7d: guard.quotas.window7d,
    thresholds: {
      max_used_5h_percent: guard.settings.maxUsedPercent5h,
      max_used_7d_percent: guard.settings.maxUsedPercent7d,
    },
  };
}

// ---------------------------------------------------------------------------
// Persistent Session & Named Slot Management (~/.codex-guard-mcp/sessions.json)
// ---------------------------------------------------------------------------

export function getSessionsFilePath(stateDir = null) {
  return path.join(getStateDir(stateDir), 'sessions.json');
}

export function loadSessions(stateDir = null) {
  return readJsonSafe(getSessionsFilePath(stateDir), {}) || {};
}

export function saveSessions(sessions, stateDir = null) {
  try {
    writeJsonAtomic(getSessionsFilePath(stateDir), sessions);
  } catch (err) {
    process.stderr.write(`[codex-guard-mcp] Failed to save sessions: ${err.message}\n`);
  }
}

export function normalizeSlotName(slot) {
  let norm = String(slot || '')
    .trim()
    .toLowerCase()
    .replace(/[\s/\\:|'"`[\]()]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!norm) return null;
  if (norm.length > 48) norm = norm.slice(0, 48).replace(/-+$/, '');
  return norm || null;
}

export function isBlindReviewSlot(slot) {
  const norm = normalizeSlotName(slot);
  return Boolean(norm && BLIND_SLOT_RE.test(norm));
}

export function normCwdKey(dir) {
  try {
    const resolved = path.resolve(dir || process.cwd());
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  } catch {
    return String(dir || '').trim().toLowerCase();
  }
}

export function findWarmSlotSession(sessions, cwd, normSlot, sandbox, maxTurns = 6) {
  if (!normSlot || BLIND_SLOT_RE.test(normSlot)) {
    return { reusable: null, expired: null };
  }
  const targetCwd = normCwdKey(cwd);
  const matches = Object.values(sessions || {})
    .filter(
      (s) =>
        s &&
        !s.retired &&
        normalizeSlotName(s.slot) === normSlot &&
        normCwdKey(s.cwd) === targetCwd &&
        (!sandbox || !s.sandbox || s.sandbox === sandbox)
    )
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

  const latest = matches[0] || null;
  if (!latest) return { reusable: null, expired: null };
  const turns = Number(latest.turns) || 1;
  if (turns < maxTurns) {
    return { reusable: latest, expired: null };
  }
  return { reusable: null, expired: latest };
}

/**
 * Pure slot dispatch planner: determines whether to REUSE, ROTATE, SPAWN_FRESH,
 * or SPAWN for a given (slot, cwd, sandbox, fresh, maxTurns, sessionId).
 */
export function resolveSlotDispatch({
  sessions,
  cwd,
  slot,
  sandbox = 'read-only',
  fresh = false,
  maxTurns = 6,
  sessionId = null,
}) {
  const normSlot = normalizeSlotName(slot);
  const limit = Math.max(1, Number(maxTurns) || 6);

  if (sessionId) {
    return {
      normSlot,
      effectiveSessionId: sessionId,
      dispatchMode: 'EXPLICIT_RESUME',
      reused: true,
      retireSessionId: null,
    };
  }

  if (normSlot && BLIND_SLOT_RE.test(normSlot)) {
    return {
      normSlot,
      effectiveSessionId: null,
      dispatchMode: 'BLIND_ISOLATED',
      reused: false,
      retireSessionId: null,
    };
  }

  if (normSlot && !fresh) {
    const { reusable, expired } = findWarmSlotSession(sessions, cwd, normSlot, sandbox, limit);
    if (reusable) {
      return {
        normSlot,
        effectiveSessionId: reusable.session_id,
        dispatchMode: 'REUSED',
        reused: true,
        retireSessionId: null,
      };
    }
    if (expired) {
      return {
        normSlot,
        effectiveSessionId: null,
        dispatchMode: 'ROTATED',
        reused: false,
        retireSessionId: expired.session_id,
      };
    }
  } else if (fresh && normSlot) {
    const { reusable } = findWarmSlotSession(sessions, cwd, normSlot, sandbox, Number.MAX_SAFE_INTEGER);
    return {
      normSlot,
      effectiveSessionId: null,
      dispatchMode: 'SPAWNED_FRESH',
      reused: false,
      retireSessionId: reusable ? reusable.session_id : null,
    };
  }

  return {
    normSlot,
    effectiveSessionId: null,
    dispatchMode: 'SPAWNED',
    reused: false,
    retireSessionId: null,
  };
}

export function recordSession(
  { sessionId, title, cwd, sandbox, model, usage, slot, retired },
  stateDir = null
) {
  if (!sessionId) return null;
  const sessions = loadSessions(stateDir);
  const now = new Date().toISOString();
  const existing = sessions[sessionId];
  const resolvedSlot = slot !== undefined ? normalizeSlotName(slot) : existing?.slot || null;
  const record = {
    session_id: sessionId,
    slot: resolvedSlot,
    title: title || existing?.title || 'Codex Collaboration',
    cwd: cwd || existing?.cwd || process.cwd(),
    sandbox: sandbox || existing?.sandbox || 'read-only',
    model: model || existing?.model || null,
    billing_mode: 'chatgpt_subscription_oauth_locked',
    turns: (existing?.turns || 0) + 1,
    retired: Boolean(retired ?? existing?.retired ?? false),
    last_tokens: usage?.total_tokens || existing?.last_tokens || null,
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  sessions[sessionId] = record;

  const entries = Object.entries(sessions)
    .sort((a, b) => (b[1].updated_at || '').localeCompare(a[1].updated_at || ''))
    .slice(0, 50);
  saveSessions(Object.fromEntries(entries), stateDir);
  return record;
}
