import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { loadConfig, reportPathFor } from "../src/config.mjs";
import { loadDotEnv, parseDotEnv } from "../src/env.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";
import { writeFileSync } from "node:fs";

test("parseDotEnv handles comments, export, quotes and inline comments", () => {
  const parsed = parseDotEnv(
    [
      "# comment",
      "PLAIN=value",
      "export EXPORTED=yes",
      "SINGLE='a # b'",
      'DOUBLE="line\\nnext"',
      "INLINE=value # trailing",
      "INVALID LINE",
      "=nokey",
      "1BAD=no",
      ""
    ].join("\n")
  );
  assert.equal(parsed.PLAIN, "value");
  assert.equal(parsed.EXPORTED, "yes");
  assert.equal(parsed.SINGLE, "a # b");
  assert.equal(parsed.DOUBLE, "line\nnext");
  assert.equal(parsed.INLINE, "value");
  assert.equal(parsed["1BAD"], undefined);
  assert.equal(parsed[""], undefined);
});

test("loadDotEnv reads a file without overriding existing shell variables", () => {
  const dir = makeTempDir();
  try {
    const file = join(dir, ".env");
    writeFileSync(file, "A=from-file\nB=from-file\n");
    const env = { A: "from-shell" };
    const loaded = loadDotEnv(file, env);
    assert.equal(env.A, "from-shell");
    assert.equal(env.B, "from-file");
    assert.deepEqual(loaded, { B: "from-file" });
    assert.deepEqual(loadDotEnv(join(dir, "missing"), env), {});
  } finally {
    cleanup(dir);
  }
});

test("loadConfig defaults to scripted offline mode without a key", () => {
  const config = loadConfig({}, { rootDir: "/tmp/night-shift-config-test" });
  assert.equal(config.model.mode, "scripted");
  assert.equal(config.model.id, "scripted");
  assert.equal(config.offline, true);
  assert.equal(config.tirion.enabled, false);
  assert.equal(config.cycleSeconds, 900);
  assert.equal(config.heartbeatSeconds, 300);
  assert.equal(config.overnight.hours, 8);
  assert.equal(config.sonar.branch, "main");
  assert.equal(config.sonar.hostUrl, "https://sonarcloud.io");
  assert.equal(config.github.repository, "sameershaik-07/NIGHT_SHIFT");
});

test("loadConfig uses live settings when a key is present and honors overrides", () => {
  const env = {
    OPENCODE_API_KEY: "test-key",
    OPENCODE_MODEL: "test-model",
    OPENCODE_BASE_URL: "https://example.invalid/v1",
    OPENCODE_SESSION: "session",
    NIGHT_SHIFT_CYCLE_SECONDS: "60",
    NIGHT_SHIFT_HEARTBEAT_SECONDS: "15",
    NIGHT_SHIFT_OVERNIGHT_HOURS: "2",
    NIGHT_SHIFT_OFFLINE: "false",
    NIGHT_SHIFT_ENABLE_TIRION: "true",
    NIGHT_SHIFT_TIRION_TIMEOUT_SECONDS: "120",
    NIGHT_SHIFT_TIRION_MAX_REQUESTS: "7",
    SONAR_TOKEN: "sonar-token",
    SONAR_HOST_URL: "https://sonarcloud.example///",
    SONAR_BRANCH: "feature",
    SONAR_WAIT_SECONDS: "10",
    SONAR_POLL_SECONDS: "1",
    GITHUB_TOKEN: "github-token",
    GITHUB_REPOSITORY: "owner/repo",
    NIGHT_SHIFT_NPM_BIN: "node"
  };
  const config = loadConfig(env, { rootDir: "/tmp/night-shift-config-test", model: { timeoutMs: 5 } });
  assert.equal(config.model.mode, "opencode-go");
  assert.equal(config.model.name, "test-model");
  assert.equal(config.model.timeoutMs, 5);
  assert.equal(config.offline, false);
  assert.equal(config.tirion.enabled, true);
  assert.equal(config.tirion.timeoutSeconds, 120);
  assert.equal(config.tirion.maxRequests, 7);
  assert.equal(config.sonar.branch, "feature");
  assert.equal(config.sonar.hostUrl, "https://sonarcloud.example");
  assert.equal(config.sonar.waitSeconds, 10);
  assert.equal(config.github.repository, "owner/repo");
  assert.equal(config.checks.npmBin, "node");
  assert.equal(config.overnight.hours, 2);
});

test("loadConfig supports a generic OpenAI-compatible model endpoint", () => {
  const config = loadConfig(
    {
      NIGHT_SHIFT_MODEL: "openai-compatible",
      NIGHT_SHIFT_MODEL_BASE_URL: "http://127.0.0.1:11434/v1",
      NIGHT_SHIFT_MODEL_NAME: "qwen2.5:1.5b",
      NIGHT_SHIFT_MODEL_API_KEY: "ollama",
      NIGHT_SHIFT_MODEL_TIMEOUT_MS: "300000"
    },
    { rootDir: "/tmp/night-shift-config-test" }
  );
  assert.equal(config.model.mode, "openai-compatible");
  assert.equal(config.model.id, "openai-compatible");
  assert.equal(config.model.name, "qwen2.5:1.5b");
  assert.equal(config.model.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(config.model.apiKey, "ollama");
  assert.equal(config.model.timeoutMs, 300000);
  assert.equal(config.offline, false);
  assert.equal(config.tirion.enabled, true);
  const defaults = loadConfig(
    { NIGHT_SHIFT_MODEL: "openai-compatible" },
    { rootDir: "/tmp/night-shift-config-test" }
  );
  assert.equal(defaults.model.name, "qwen2.5:1.5b");
  assert.equal(defaults.model.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(defaults.model.apiKey, "ollama");
});

test("reportPathFor uses the UTC date", () => {
  const config = loadConfig({}, { rootDir: "/tmp/night-shift-config-test", reportsDir: "reports" });
  const path = reportPathFor(config, new Date("2026-12-21T23:59:00Z"));
  assert.equal(path, "/tmp/night-shift-config-test/reports/morning-2026-12-21.md");
});
