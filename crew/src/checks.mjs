import { runProcess as defaultRunProcess } from "./process.mjs";
import { sonarAnalysisDate } from "./sonar.mjs";
import { tailText } from "./fsutil.mjs";

function parseSummary(output) {
  const tests = /tests (\d+)/.exec(output);
  const pass = /\bpass (\d+)/.exec(output);
  const fail = /\bfail (\d+)/.exec(output);
  return {
    tests: tests ? Number(tests[1]) : null,
    pass: pass ? Number(pass[1]) : null,
    fail: fail ? Number(fail[1]) : null
  };
}

function processError(result, label) {
  if (result.timedOut) return `${label} timed out`;
  if (result.error) return result.error;
  return `${label} exited with code ${result.code}`;
}

/** Run the repository test suite. */
export async function runChecks(config, options = {}) {
  const { runProcess = defaultRunProcess, now = Date.now } = options;
  if (config.checks.disabled) {
    return { ok: true, skipped: true, reason: "disabled", exitCode: null, durationSeconds: 0, summary: null, outputTail: "" };
  }
  const started = now();
  const result = await runProcess(config.checks.npmBin, config.checks.args, {
    cwd: config.rootDir,
    env: process.env,
    timeoutMs: config.checks.timeoutMs
  });
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const ok = result.code === 0 && !result.timedOut;
  return {
    ok,
    skipped: false,
    command: `${config.checks.npmBin} ${config.checks.args.join(" ")}`,
    exitCode: result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    durationSeconds: Number(((now() - started) / 1000).toFixed(2)),
    summary: parseSummary(combined),
    outputTail: tailText(combined.trim(), 2500),
    error: ok ? null : processError(result, "checks")
  };
}

/** Run the SonarQube scanner for the current working tree. */
export async function scanSonar(config, options = {}) {
  const {
    changedCount = 0,
    branch = config.sonar.branch,
    runProcess = defaultRunProcess,
    fetchImpl = globalThis.fetch,
    now = Date.now
  } = options;
  if (config.offline) {
    return { ok: true, skipped: true, reason: "offline-sample", beforeDate: null, afterDate: null, durationSeconds: 0 };
  }
  if (!Number(changedCount)) {
    return { ok: true, skipped: true, reason: "no_changes", beforeDate: null, afterDate: null, durationSeconds: 0 };
  }
  if (!config.sonar.token) {
    return {
      ok: false,
      skipped: true,
      reason: "missing_sonar_token",
      beforeDate: null,
      afterDate: null,
      durationSeconds: 0,
      error: "SONAR_TOKEN is not configured"
    };
  }
  const started = now();
  const beforeDate = await sonarAnalysisDate(config, { branch, fetchImpl });
  const result = await runProcess(config.checks.npmBin, ["run", "sonar", "--silent"], {
    cwd: config.rootDir,
    env: { ...process.env, SONAR_BRANCH: branch },
    timeoutMs: config.sonar.scanTimeoutSeconds * 1000
  });
  const ok = result.code === 0 && !result.timedOut;
  return {
    ok,
    skipped: false,
    branch,
    exitCode: result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    beforeDate,
    afterDate: null,
    durationSeconds: Number(((now() - started) / 1000).toFixed(2)),
    outputTail: tailText(`${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim(), 2500),
    error: ok ? null : processError(result, "sonar scan")
  };
}
