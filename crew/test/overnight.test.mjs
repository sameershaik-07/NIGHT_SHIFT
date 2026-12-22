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

test("runOvernight --resume continues an interrupted cycle from checkpoint and keeps the schedule", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const base = Date.parse("2026-12-22T00:00:00.000Z");
    let clock = base + 5000;
    const runId = "overnight-resume";
    const runDir = join(config.runsDir, runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "status.json"),
      JSON.stringify({
        runId,
        status: "running",
        startedAt: new Date(base).toISOString(),
        deadlineAt: new Date(base + 25000).toISOString(),
        plannedDurationSeconds: 25,
        cycleSeconds: 10,
        heartbeatSeconds: 5,
        cyclesStarted: 2,
        cyclesCompleted: 1,
        cyclesFailed: 0,
        currentCycle: 2,
        beats: 1,
        runDir
      })
    );
    writeFileSync(
      join(runDir, "events.jsonl"),
      `${[
        JSON.stringify({ ts: new Date(base).toISOString(), runId, kind: "overnight.started" }),
        JSON.stringify({
          ts: new Date(base + 4000).toISOString(),
          runId,
          kind: "cycle.summary",
          cycle: 1,
          ok: true,
          status: "succeeded",
          issueKey: "GH-5",
          handoff: { ok: true },
          checks: { ok: true },
          gateBefore: "OK",
          gateAfter: "OK",
          findingsAfter: 0,
          reportPath: "/tmp/one.md",
          error: null
        })
      ].join("\n")}\n`
    );
    const cycleDir = join(config.stateDir, "cycles", runId, "cycle-002");
    mkdirSync(cycleDir, { recursive: true });
    writeFileSync(
      join(cycleDir, "checkpoint.json"),
      JSON.stringify({
        runId,
        cycle: 2,
        input: { runId, cycle: 2 },
        checkpoint: {
          phase: "after_superstep",
          superstep: 8,
          completedNodeIds: ["input", "recall_memory"],
          nextNodeIds: ["sonar_scan"]
        }
      })
    );
    mkdirSync(config.stateDir, { recursive: true });
    writeFileSync(
      join(config.stateDir, "active.json"),
      JSON.stringify({ runId, cycle: 2, cycleDir, status: "running" })
    );

    const resumeCalls = [];
    const freshCalls = [];
    const finished = await runOvernight(config, {
      runId,
      resume: true,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      resumeCycleImpl: async (cycleConfig, options) => {
        resumeCalls.push({
          cycle: options.target.cycle,
          cycleDir: options.target.cycleDir,
          superstep: options.target.payload.checkpoint.superstep
        });
        const reportPath = join(cycleConfig.reportsDir, "morning-2026-12-22.md");
        mkdirSync(cycleConfig.reportsDir, { recursive: true });
        writeFileSync(reportPath, "# Resumed cycle 2\n");
        return {
          ok: true,
          status: "succeeded",
          runId,
          cycle: 2,
          resumed: true,
          selection: { issue: { key: "GH-4" } },
          handoff: { ok: true, skipped: false, changedCount: 1 },
          checks: { ok: true, skipped: false },
          gateBefore: { status: "OK" },
          gateAfter: { status: "OK" },
          findingsAfter: { total: 0 },
          reportPath,
          error: null
        };
      },
      runCycleImpl: async (cycleConfig, options) => {
        freshCalls.push(options.cycle);
        return fakeCycle()(cycleConfig, options);
      }
    });

    assert.deepEqual(resumeCalls, [{ cycle: 2, cycleDir, superstep: 8 }]);
    assert.deepEqual(freshCalls, [3]);
    assert.equal(finished.ok, true);
    assert.equal(finished.resumed, true);
    assert.equal(finished.cyclesStarted, 3);
    assert.equal(finished.cyclesCompleted, 3);
    assert.equal(finished.cyclesFailed, 0);
    assert.deepEqual(
      finished.cycles.map((entry) => entry.cycle),
      [1, 2, 3]
    );
    assert.equal(finished.elapsedSeconds, 25);
    assert.equal(existsSync(join(runDir, "reports", "cycle-002.md")), true);
    assert.match(readFileSync(join(runDir, "reports", "cycle-002.md"), "utf8"), /Resumed cycle 2/);
    const log = readFileSync(join(runDir, "run.log"), "utf8");
    assert.match(log, /overnight.*resumed/);
    assert.match(log, /cycle\.resume/);
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(events.filter((event) => event.kind === "cycle.summary").length, 3);
    assert.equal(events.filter((event) => event.kind === "cycle.resumed").length, 1);
    const status = JSON.parse(readFileSync(join(runDir, "status.json"), "utf8"));
    assert.equal(status.status, "completed");
    assert.equal(status.cyclesCompleted, 3);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight --resume restarts a cycle that crashed before its first checkpoint", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const base = Date.parse("2026-12-22T01:00:00.000Z");
    let clock = base + 2000;
    const runId = "overnight-restart";
    const runDir = join(config.runsDir, runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "status.json"),
      JSON.stringify({
        runId,
        status: "running",
        startedAt: new Date(base).toISOString(),
        deadlineAt: new Date(base + 10000).toISOString(),
        plannedDurationSeconds: 10,
        cycleSeconds: 10,
        heartbeatSeconds: 5,
        cyclesStarted: 1,
        cyclesCompleted: 0,
        cyclesFailed: 0,
        currentCycle: 1,
        beats: 0,
        runDir
      })
    );
    mkdirSync(config.stateDir, { recursive: true });
    writeFileSync(
      join(config.stateDir, "active.json"),
      JSON.stringify({
        runId,
        cycle: 1,
        cycleDir: join(config.stateDir, "cycles", runId, "cycle-001"),
        status: "running"
      })
    );
    const freshCalls = [];
    const finished = await runOvernight(config, {
      runId,
      resume: true,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      runCycleImpl: async (cycleConfig, options) => {
        freshCalls.push(options.cycle);
        return fakeCycle()(cycleConfig, options);
      }
    });
    assert.deepEqual(freshCalls, [1]);
    assert.equal(finished.cyclesStarted, 1);
    assert.equal(finished.cyclesCompleted, 1);
    assert.match(readFileSync(join(runDir, "run.log"), "utf8"), /cycle\.restart/);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight --resume skips a cycle whose checkpoint already finished", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const base = Date.parse("2026-12-22T02:00:00.000Z");
    let clock = base + 3000;
    const runId = "overnight-skip";
    const runDir = join(config.runsDir, runId);
    const cycleDir = join(config.stateDir, "cycles", runId, "cycle-002");
    mkdirSync(runDir, { recursive: true });
    mkdirSync(cycleDir, { recursive: true });
    writeFileSync(
      join(runDir, "status.json"),
      JSON.stringify({
        runId,
        status: "running",
        startedAt: new Date(base).toISOString(),
        deadlineAt: new Date(base + 12000).toISOString(),
        plannedDurationSeconds: 12,
        cycleSeconds: 10,
        heartbeatSeconds: 5,
        cyclesStarted: 2,
        cyclesCompleted: 2,
        cyclesFailed: 0,
        currentCycle: 2,
        beats: 0,
        runDir
      })
    );
    writeFileSync(
      join(cycleDir, "checkpoint.json"),
      JSON.stringify({ runId, cycle: 2, checkpoint: { phase: "finished", superstep: 16, completedNodeIds: [], nextNodeIds: [] } })
    );
    writeFileSync(join(config.stateDir, "active.json"), JSON.stringify({ runId, cycle: 2, cycleDir, status: "completed" }));
    const freshCalls = [];
    const finished = await runOvernight(config, {
      runId,
      resume: true,
      stdout: false,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      runCycleImpl: async (cycleConfig, options) => {
        freshCalls.push(options.cycle);
        return fakeCycle()(cycleConfig, options);
      }
    });
    assert.deepEqual(freshCalls, [3]);
    assert.equal(finished.cyclesStarted, 3);
    assert.match(readFileSync(join(runDir, "run.log"), "utf8"), /resume\.skip_cycle/);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight --resume returns the existing overview for a completed run", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    const runDir = join(config.runsDir, "overnight-done");
    mkdirSync(runDir, { recursive: true });
    const overview = { ok: true, runId: "overnight-done", status: "completed", cyclesCompleted: 3 };
    writeFileSync(join(runDir, "status.json"), JSON.stringify({ runId: "overnight-done", status: "completed" }));
    writeFileSync(join(runDir, "overview.json"), JSON.stringify(overview));
    let freshCalls = 0;
    const result = await runOvernight(config, {
      runId: "overnight-done",
      resume: true,
      stdout: false,
      runCycleImpl: async () => {
        freshCalls += 1;
        return {};
      }
    });
    assert.deepEqual(result, overview);
    assert.equal(freshCalls, 0);
  } finally {
    cleanup(dir);
  }
});

test("runOvernight --resume rejects missing or non-running runs", async () => {
  const dir = makeTempDir();
  try {
    const config = configFor(dir);
    await assert.rejects(() => runOvernight(config, { resume: true, stdout: false }), /requires a run ID/);
    await assert.rejects(
      () => runOvernight(config, { resume: true, runId: "missing", stdout: false }),
      /No overnight status found/
    );
    const runDir = join(config.runsDir, "overnight-stopped");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "status.json"), JSON.stringify({ status: "stopped" }));
    await assert.rejects(
      () => runOvernight(config, { resume: true, runId: "overnight-stopped", stdout: false }),
      /Cannot resume overnight run overnight-stopped with status stopped/
    );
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
