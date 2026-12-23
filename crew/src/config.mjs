import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const DEFAULT_REQUEST =
  "Triage the repository's SonarQube Cloud and GitHub findings, hand the highest-value fix to Tirion, verify tests and the quality gate, and write the overnight report.";

function numberOr(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolOr(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).toLowerCase() === "true";
}

function withoutTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end -= 1;
  return url.slice(0, end);
}

/** Build the crew configuration from environment variables. */
export function loadConfig(env = process.env, overrides = {}) {
  const rootDir = resolve(overrides.rootDir ?? env.NIGHT_SHIFT_ROOT_DIR ?? REPO_ROOT);
  const hasOpenCodeKey = Boolean(env.OPENCODE_API_KEY);
  const hasCompatibleKey = Boolean(env.NIGHT_SHIFT_MODEL_API_KEY);
  const modelMode =
    overrides.modelMode ??
    env.NIGHT_SHIFT_MODEL ??
    (hasOpenCodeKey ? "opencode-go" : hasCompatibleKey ? "openai-compatible" : "scripted");
  const liveModel = modelMode === "opencode-go" || modelMode === "openai-compatible";
  const openaiCompatible = modelMode === "openai-compatible";
  const scripted = !liveModel;
  const offline = overrides.offline ?? boolOr(env.NIGHT_SHIFT_OFFLINE, scripted);
  const tirionEnabled = overrides.tirionEnabled ?? boolOr(env.NIGHT_SHIFT_ENABLE_TIRION, liveModel);

  const config = {
    rootDir,
    runsDir: resolve(rootDir, overrides.runsDir ?? env.NIGHT_SHIFT_RUNS_DIR ?? "runs"),
    stateDir: resolve(rootDir, overrides.stateDir ?? env.NIGHT_SHIFT_STATE_DIR ?? ".omega/night-shift"),
    reportsDir: resolve(rootDir, overrides.reportsDir ?? env.NIGHT_SHIFT_REPORTS_DIR ?? "reports"),
    model: {
      mode: modelMode,
      id: liveModel ? modelMode : "scripted",
      name: openaiCompatible
        ? env.NIGHT_SHIFT_MODEL_NAME ?? "qwen2.5:1.5b"
        : env.OPENCODE_MODEL ?? "deepseek-v4.1-flash",
      baseUrl: openaiCompatible
        ? env.NIGHT_SHIFT_MODEL_BASE_URL ?? "http://127.0.0.1:11434/v1"
        : env.OPENCODE_BASE_URL ?? "https://opencode.ai/inference/go/v1",
      apiKey: openaiCompatible ? env.NIGHT_SHIFT_MODEL_API_KEY ?? "ollama" : env.OPENCODE_API_KEY ?? "",
      session: env.OPENCODE_SESSION ?? "omega-night-shift",
      timeoutMs: numberOr(env.NIGHT_SHIFT_MODEL_TIMEOUT_MS, 120_000)
    },
    offline,
    request: overrides.request ?? env.NIGHT_SHIFT_REQUEST ?? DEFAULT_REQUEST,
    cycleSeconds: numberOr(env.NIGHT_SHIFT_CYCLE_SECONDS, 900),
    heartbeatSeconds: numberOr(env.NIGHT_SHIFT_HEARTBEAT_SECONDS, 300),
    overnight: {
      hours: numberOr(env.NIGHT_SHIFT_OVERNIGHT_HOURS, 8)
    },
    workspaceId: env.NIGHT_SHIFT_WORKSPACE_ID ?? "night-shift",
    maxFixPerCycle: 1,
    sonar: {
      token: env.SONAR_TOKEN ?? "",
      organization: env.SONAR_ORGANIZATION ?? "sameershaik-07",
      projectKey: env.SONAR_PROJECT_KEY ?? "sameershaik-07_NIGHT_SHIFT",
      hostUrl: withoutTrailingSlashes(env.SONAR_HOST_URL ?? "https://sonarcloud.io"),
      branch: overrides.branch ?? env.SONAR_BRANCH ?? "main",
      waitSeconds: numberOr(env.SONAR_WAIT_SECONDS, 240),
      pollSeconds: numberOr(env.SONAR_POLL_SECONDS, 5),
      scanTimeoutSeconds: numberOr(env.SONAR_SCAN_TIMEOUT_SECONDS, 300)
    },
    github: {
      token: env.GITHUB_TOKEN ?? "",
      repository: env.GITHUB_REPOSITORY ?? "sameershaik-07/NIGHT_SHIFT",
      apiUrl: env.GITHUB_API_URL ?? "https://api.github.com"
    },
    tirion: {
      enabled: tirionEnabled,
      bin: overrides.tirionBin ?? env.NIGHT_SHIFT_TIRION_BIN ?? "tirion",
      access: env.NIGHT_SHIFT_TIRION_ACCESS ?? "workspace",
      permissionMode: env.NIGHT_SHIFT_TIRION_PERMISSION_MODE ?? "allow-and-record",
      allowNetwork: env.NIGHT_SHIFT_TIRION_ALLOW_NETWORK ?? "sonarcloud.io,api.github.com,registry.npmjs.org",
      timeoutSeconds: numberOr(env.NIGHT_SHIFT_TIRION_TIMEOUT_SECONDS, 900),
      maxRequests: numberOr(env.NIGHT_SHIFT_TIRION_MAX_REQUESTS, 30)
    },
    checks: {
      npmBin: env.NIGHT_SHIFT_NPM_BIN ?? "npm",
      args: ["test", "--silent"],
      disabled: boolOr(env.NIGHT_SHIFT_CHECKS_DISABLED, false),
      timeoutMs: numberOr(env.NIGHT_SHIFT_CHECKS_TIMEOUT_MS, 300_000)
    }
  };
  if (overrides.sonar) config.sonar = { ...config.sonar, ...overrides.sonar };
  if (overrides.github) config.github = { ...config.github, ...overrides.github };
  if (overrides.tirion) config.tirion = { ...config.tirion, ...overrides.tirion };
  if (overrides.model) config.model = { ...config.model, ...overrides.model };
  if (overrides.checks) config.checks = { ...config.checks, ...overrides.checks };
  return config;
}

/** Return the report path for a date string (YYYY-MM-DD in UTC). */
export function reportPathFor(config, date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  return join(config.reportsDir, `morning-${day}.md`);
}
