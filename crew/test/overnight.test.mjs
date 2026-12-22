import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { runOvernight } from "../src/overnight.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

function configFor(dir) {
  return loadConfig(
    {},
    {
      rootDir: dir,
      modelMode: "scripted",
      offline: true,
      tirionEnabled: false,
      runsDir: "runs",
      stateDir: "state",
      reportsDir: "reports",
      checks: { disabled: true }
    }
  );
}

function fakeCycle() {
  return async (cycleConfig, options) => {
    const reportPath = join(cycleConfig.reportsDir, "morning-2026-12-21.md");
    mkdirSync(cycleConfig.reportsDir, { recursive: true });
    writeFileSync(reportPath, `# Report for cycle ${options.cycle}\n`);
    return {
      ok: true,
      status: "succeeded",
      runId: options.runId,
      cycle: options.cycle,
      selection: { issue: { key: "SAMPLE-1" } },
      handoff: { ok: true, skipped: false, changedCount: 1 },
      checks: { ok: true, skipped: false },
      gateBefore: { status: "ERROR" },
      gateAfter: { status: "OK" },
      findingsAfter: { total: 0 },
      reportPath,
      error: null
    };
  };
}

test("runOvernight runs cycles on a fixed cadence with heartbeats and reports", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    let clock = 0;
    const finished = await runOvernight(config, {
      runId: "overnight-test",
      durationSeconds: 30,
      cycleSeconds: 10,
      heartbeatSeconds: 5,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      runCycleImpl: fakeCycle()
    });
    assert.equal(finished.ok, true);
    assert.equal(finished.status, "completed");
    assert.equal(finished.cyclesStarted, 3);
    assert.equal(finished.cyclesCompleted, 3);
    assert.equal(finished.cyclesFailed, 0);
    assert.equal(finished.beats, 6);
    assert.equal(finished.elapsedSeconds, 30);
    const runDir = join(config.runsDir, "overnight-test");
    assert.equal(existsSync(join(runDir, "overview.json")), true);
    assert.equal(existsSync(join(runDir, "report.md")), true);
    assert.equal(existsSync(join(runDir, "reports", "cycle-001.md")), true);
    assert.equal(existsSync(join(runDir, "reports", "cycle-003.md")), true);
    const status = JSON.parse(readFileSync(join(runDir, "status.json"), "utf8"));
    assert.equal(status.status, "completed");
    assert.equal(status.cyclesCompleted, 3);
    assert.equal(status.currentCycle, null);
    const log = readFileSync(join(runDir, "run.log"), "utf8");
    assert.match(log, /heartbeat.*alive/);
    assert.match(log, /cycle\.end/);
    assert.match(log, /overnight.*completed/);
    assert.match(readFileSync(join(runDir, "report.md"), "utf8"), /cycle 3/);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight keeps going after a failed cycle and respects maxCycles", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    let clock = 0;
    let calls = 0;
    const finished = await runOvernight(config, {
      runId: "overnight-mixed",
      durationSeconds: 100,
      cycleSeconds: 10,
      heartbeatSeconds: 5,
      maxCycles: 2,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      runCycleImpl: async (cycleConfig, options) => {
        calls += 1;
        if (calls === 1) throw new Error("first cycle failed");
        return fakeCycle()(cycleConfig, options);
      }
    });
    assert.equal(finished.cyclesStarted, 2);
    assert.equal(finished.cyclesCompleted, 1);
    assert.equal(finished.cyclesFailed, 1);
    assert.equal(finished.ok, true);
    assert.equal(finished.status, "completed");
    assert.equal(finished.cycles[0].error, "first cycle failed");
    assert.equal(finished.cycles[1].ok, true);
    const status = JSON.parse(readFileSync(join(config.runsDir, "overnight-mixed", "status.json"), "utf8"));
    assert.equal(status.cyclesFailed, 1);
    assert.equal(status.lastCycle.ok, true);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight fails honestly when every cycle fails", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    let clock = 0;
    const finished = await runOvernight(config, {
      runId: "overnight-fail",
      durationSeconds: 10,
      cycleSeconds: 10,
      heartbeatSeconds: 5,
      maxCycles: 1,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      runCycleImpl: async () => ({ ok: false, status: "failed", error: "nope" })
    });
    assert.equal(finished.ok, false);
    assert.equal(finished.cyclesFailed, 1);
    assert.equal(finished.cycles[0].error, "nope");
  } finally {
    cleanup(dir);
  }
});

test("runOvernight stops on SIGINT and removes its signal listeners", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const before = process.listenerCount("SIGINT");
    let clock = 0;
    const finished = await runOvernight(config, {
      runId: "overnight-stop",
      durationSeconds: 100,
      cycleSeconds: 10,
      heartbeatSeconds: 5,
      stdout: false,
      manageSignals: true,
      now: () => clock,
      sleep: async (ms) => {
        process.emit("SIGINT");
        clock += ms;
      },
      runCycleImpl: fakeCycle()
    });
    assert.equal(finished.status, "stopped");
    assert.equal(finished.stopSignal, "SIGINT");
    assert.equal(finished.ok, false);
    assert.equal(finished.cyclesStarted, 1);
    assert.equal(process.listenerCount("SIGINT"), before);
  } finally {
    cleanup(dir);
  }
});
