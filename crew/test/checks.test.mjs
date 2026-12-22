import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { runChecks, scanSonar } from "../src/checks.mjs";

function liveConfig(rootDir, overrides = {}) {
  return loadConfig(
    { OPENCODE_API_KEY: "test-key", NIGHT_SHIFT_OFFLINE: "false", SONAR_TOKEN: "sonar-token" },
    { rootDir, ...overrides }
  );
}

test("runChecks can be disabled", async () => {
  const config = liveConfig("/tmp/checks", { checks: { disabled: true } });
  const result = await runChecks(config);
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "disabled");
});

test("runChecks parses test summary and failure modes", async () => {
  const config = liveConfig("/tmp/checks");
  let clock = 1000;
  const ok = await runChecks(config, {
    now: () => {
      clock += 1500;
      return clock;
    },
    runProcess: async (command, args, options) => {
      assert.equal(command, "npm");
      assert.deepEqual(args, ["test", "--silent"]);
      assert.equal(options.cwd, "/tmp/checks");
      return { code: 0, stdout: "tests 31\npass 31\nfail 0\n", stderr: "", timedOut: false, error: null };
    }
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.summary, { tests: 31, pass: 31, fail: 0 });
  assert.equal(ok.durationSeconds, 1.5);
  const failing = await runChecks(config, {
    runProcess: async () => ({ code: 1, stdout: "tests 5\n", stderr: "fail 1", timedOut: false, error: null })
  });
  assert.equal(failing.ok, false);
  assert.match(failing.error, /checks exited with code 1/);
  const timedOut = await runChecks(config, {
    runProcess: async () => ({ code: null, stdout: "", stderr: "", timedOut: true, error: null })
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error, "checks timed out");
  const spawnFail = await runChecks(config, {
    runProcess: async () => ({ code: null, stdout: "", stderr: "", timedOut: false, error: "ENOENT" })
  });
  assert.equal(spawnFail.error, "ENOENT");
});

test("scanSonar skips offline runs, unchanged trees and missing tokens", async () => {
  const offline = loadConfig({}, { rootDir: "/tmp/checks" });
  assert.equal((await scanSonar(offline, { changedCount: 1 })).reason, "offline-sample");
  const config = liveConfig("/tmp/checks");
  assert.equal((await scanSonar(config, { changedCount: 0 })).reason, "no_changes");
  const noToken = loadConfig(
    { NIGHT_SHIFT_OFFLINE: "false" },
    { rootDir: "/tmp/checks" }
  );
  const missing = await scanSonar(noToken, { changedCount: 1 });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "missing_sonar_token");
});

test("scanSonar records the previous analysis and runs npm run sonar", async () => {
  const config = liveConfig("/tmp/checks", { sonar: { branch: "feature" } });
  let clock = 0;
  const calls = [];
  const result = await scanSonar(config, {
    changedCount: 1,
    now: () => {
      clock += 2000;
      return clock;
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { analyses: [{ date: "2026-12-21T00:00:00Z" }] };
      }
    }),
    runProcess: async (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: "analysis uploaded", stderr: "", timedOut: false, error: null };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.beforeDate, "2026-12-21T00:00:00Z");
  assert.equal(result.branch, "feature");
  assert.deepEqual(calls[0].args, ["run", "sonar", "--silent"]);
  assert.equal(calls[0].options.env.SONAR_BRANCH, "feature");
  assert.equal(result.durationSeconds, 2);
  const failing = await scanSonar(config, {
    changedCount: 2,
    fetchImpl: async () => ({ ok: false, status: 500, async json() { return {}; } }),
    runProcess: async () => ({ code: 1, stdout: "", stderr: "scanner failed", timedOut: false, error: null })
  });
  assert.equal(failing.ok, false);
  assert.match(failing.error, /sonar scan exited with code 1/);
  const timedOut = await scanSonar(config, {
    changedCount: 2,
    runProcess: async () => ({ code: null, stdout: "", stderr: "", timedOut: true, error: null })
  });
  assert.equal(timedOut.error, "sonar scan timed out");
});
