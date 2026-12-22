import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { SAMPLE_ISSUE, offlineFindings } from "../src/sample.mjs";
import {
  buildTirionArgs,
  buildTirionPrompt,
  handoffToTirion,
  workspaceSnapshot
} from "../src/tirion.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

function configFor(rootDir, overrides = {}) {
  return loadConfig(
    { OPENCODE_API_KEY: "test-key", NIGHT_SHIFT_OFFLINE: "false" },
    { rootDir, reportsDir: "reports", stateDir: "state", runsDir: "runs", ...overrides }
  );
}

function fakeGit({ diff = "", afterDiff = null } = {}) {
  let diffCalls = 0;
  return async (command, args) => {
    if (command === "git" && args[0] === "diff" && args[1] === "--binary") {
      diffCalls += 1;
      const value = diffCalls > 1 && afterDiff !== null ? afterDiff : diff;
      return { code: 0, stdout: value, stderr: "", timedOut: false, error: null };
    }
    if (command === "git" && args[0] === "diff" && args[1] === "--name-only") {
      return { code: 0, stdout: diffCalls > 1 && afterDiff !== null ? "app/src/a.js" : "", stderr: "", error: null };
    }
    if (command === "git" && args[0] === "ls-files") {
      return { code: 0, stdout: "new-file.txt", stderr: "", error: null };
    }
    return { code: 0, stdout: "", stderr: "", error: null };
  };
}

test("buildTirionPrompt includes the issue, work order and safety constraints", () => {
  const prompt = buildTirionPrompt({
    issue: SAMPLE_ISSUE,
    workOrder: "Fix the hash carefully.",
    request: "Keep main green."
  });
  assert.match(prompt, /Issue: SAMPLE-1/);
  assert.match(prompt, /Location: app\/src\/util\.js:21/);
  assert.match(prompt, /Fix the hash carefully\./);
  assert.match(prompt, /do not commit or push/);
  assert.match(prompt, /Keep main green\./);
  const bare = buildTirionPrompt({ issue: SAMPLE_ISSUE });
  assert.match(bare, /Apply the minimal fix/);
});

test("buildTirionArgs builds headless flags and optional network allow-list", () => {
  const config = configFor("/tmp/x");
  const args = buildTirionArgs(config, "fix it");
  assert.deepEqual(args.slice(0, 4), ["--cd", "/tmp/x", "--prompt", "fix it"]);
  assert.ok(args.includes("result-json"));
  assert.ok(args.includes("--prompt-permission-mode"));
  assert.ok(args.includes("allow-and-record"));
  assert.ok(args.some((arg) => arg.startsWith("--allow-network=")));
  const noNet = configFor("/tmp/x", { tirion: { allowNetwork: "" } });
  assert.equal(buildTirionArgs(noNet, "p").some((arg) => arg.startsWith("--allow-network")), false);
});

test("workspaceSnapshot hashes tracked diffs and untracked files", async () => {
  const snapshot = await workspaceSnapshot(fakeGit({ diff: "diff --git a/x b/x", afterDiff: "" }), "/tmp/x");
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.hash.length, 64);
  assert.deepEqual(snapshot.files, ["new-file.txt"]);
  const unavailable = await workspaceSnapshot(async () => ({ code: 1, stdout: "", stderr: "not a repo" }), "/tmp/x");
  assert.equal(unavailable.available, false);
});

test("handoffToTirion skips missing issues and disabled Tirion", async () => {
  const config = configFor("/tmp/x");
  const none = await handoffToTirion(config, { issue: null });
  assert.equal(none.skipped, true);
  assert.equal(none.reason, "no_issue");
  const disabledConfig = configFor("/tmp/x", { tirionEnabled: false });
  const disabled = await handoffToTirion(disabledConfig, { issue: SAMPLE_ISSUE });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.skipped, true);
  assert.equal(disabled.reason, "tirion_disabled");
});

test("handoffToTirion runs Tirion, parses result JSON and detects changed files", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir, { offline: true });
    const calls = [];
    const tirionStdout = `warning: harmless\n${JSON.stringify({
      session_id: "sess_1",
      outcome: { status: "completed" },
      final_text: "Changed the hash to sha256 and ran tests.",
      tools: { calls: 3 },
      usage: { turn: { input_tokens: 10 } }
    })}`;
    const git = fakeGit({ diff: "diff --git a/a b/a", afterDiff: "diff --git a/a b/a\n+fixed" });
    const runProcess = async (command, args, options) => {
      calls.push({ command, args, options });
      if (command === "git") return git(command, args, options);
      return {
        code: 0,
        stdout: tirionStdout,
        stderr: "",
        timedOut: false,
        error: null
      };
    };
    let clock = 1000;
    const result = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      workOrder: "Fix it",
      request: "Nightly",
      runProcess,
      now: () => {
        clock += 2500;
        return clock;
      }
    });
    assert.equal(result.ok, true);
    assert.equal(result.skipped, false);
    assert.equal(result.changed, true);
    assert.equal(result.changedCount, 2);
    assert.deepEqual(result.changedFiles, ["app/src/a.js", "new-file.txt"]);
    assert.equal(result.sessionId, "sess_1");
    assert.equal(result.tools.calls, 3);
    assert.equal(result.offlineResolved, true);
    assert.match(result.finalText, /sha256/);
    const tirionCall = calls.find((call) => call.command !== "git");
    assert.ok(tirionCall.args.includes("--cd"));
    assert.equal(tirionCall.options.cwd, dir);
    assert.equal(offlineFindings(config).total, 0);
  } finally {
    cleanup(dir);
  }
});

test("handoffToTirion reports unchanged workspaces, failures, timeouts and bad outcomes", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const unchangedGit = fakeGit();
    const unchanged = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      runProcess: async (command, args, options) => {
        if (command === "git") return unchangedGit(command, args, options);
        return { code: 0, stdout: '{"outcome":{"status":"completed"},"final_text":"nothing to do"}', stderr: "", timedOut: false, error: null };
      }
    });
    assert.equal(unchanged.ok, true);
    assert.equal(unchanged.changed, false);
    assert.equal(unchanged.changedCount, 0);
    const failedGit = fakeGit();
    const failed = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      runProcess: async (command, args, options) => {
        if (command === "git") return failedGit(command, args, options);
        return { code: 2, stdout: "", stderr: "boom", timedOut: false, error: null };
      }
    });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /exit.*code 2|code 2/);
    const timedOutGit = fakeGit();
    const timedOut = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      runProcess: async (command, args, options) => {
        if (command === "git") return timedOutGit(command, args, options);
        return { code: null, stdout: "", stderr: "", timedOut: true, error: null };
      }
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error, "tirion timed out");
    assert.equal(timedOut.timedOut, true);
    const spawnGit = fakeGit();
    const spawnError = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      runProcess: async (command, args, options) => {
        if (command === "git") return spawnGit(command, args, options);
        return { code: null, stdout: "", stderr: "", timedOut: false, error: "ENOENT" };
      }
    });
    assert.equal(spawnError.error, "ENOENT");
    const badGit = fakeGit();
    const badOutcome = await handoffToTirion(config, {
      issue: SAMPLE_ISSUE,
      runProcess: async (command, args, options) => {
        if (command === "git") return badGit(command, args, options);
        return { code: 0, stdout: '{"outcome":{"status":"max_turns"},"final_text":""}', stderr: "", timedOut: false, error: null };
      }
    });
    assert.equal(badOutcome.ok, false);
    assert.match(badOutcome.error, /max_turns/);
    assert.equal(badOutcome.changed, false);
  } finally {
    cleanup(dir);
  }
});
