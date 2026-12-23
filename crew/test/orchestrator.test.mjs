import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { SessionLogger } from "../src/logger.mjs";
import {
  activePointerPath,
  createCheckpointSaver,
  cycleDirFor,
  findResumeTarget,
  readActivePointer,
  readCheckpoint,
  resumeCycle,
  runCycle,
  summarizeCycle
} from "../src/orchestrator.mjs";
import { buildWorkflow } from "../src/workflow.mjs";
import { runCrashDemo } from "../scripts/crash-demo.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

function testConfig(dir) {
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

test("buildWorkflow defines the deterministic tools and both Omega agents", () => {
  const { workflow, agents } = buildWorkflow({ id: "scripted" });
  assert.equal(workflow.id, "night-shift-crew");
  const ids = workflow.nodes.map((node) => node.id);
  assert.deepEqual(ids, [
    "input",
    "recall_memory",
    "gate_before",
    "sonar_findings",
    "github_issues",
    "select_issue",
    "triage_facts",
    "triage",
    "handoff_to_tirion",
    "run_checks",
    "sonar_scan",
    "verify_gate",
    "findings_after",
    "report_facts",
    "reporter",
    "write_report",
    "remember_run",
    "final"
  ]);
  assert.deepEqual(agents.map((agent) => agent.id), ["triage", "reporter"]);
});

test("checkpoint saver writes atomically and resume target discovery works", () => {
  const dir = makeTempDir();
  try {
    const config = testConfig(dir);
    const cycleDir = cycleDirFor(config, "run-a", 2);
    mkdirSync(cycleDir, { recursive: true });
    const saver = createCheckpointSaver(cycleDir, {
      runId: "run-a",
      cycle: 2,
      input: { runId: "run-a", cycle: 2, request: "r" }
    });
    const checkpoint = {
      id: "checkpoint_1",
      phase: "after_superstep",
      superstep: 3,
      completedNodeIds: ["input", "a", "b"],
      nextNodeIds: ["c"],
      state: { input: { runId: "run-a", cycle: 2, request: "r" } }
    };
    saver({ kind: "workflow.step.finished" });
    assert.equal(existsSync(join(cycleDir, "checkpoint.json")), false);
    saver({ kind: "workflow.checkpointed", workflowRunId: "wf_1", workflowId: "wf", checkpoint });
    const saved = readCheckpoint(cycleDir);
    assert.equal(saved.checkpoint.id, "checkpoint_1");
    assert.equal(saved.input.runId, "run-a");
    assert.equal(readFileSync(join(cycleDir, "checkpoints.jsonl"), "utf8").includes('"next":["c"]'), true);
    const target = findResumeTarget(config, { cycleDir });
    assert.equal(target.runId, "run-a");
    assert.equal(target.cycle, 2);
    const scanned = findResumeTarget(config);
    assert.equal(scanned.cycleDir, cycleDir);
    assert.equal(readActivePointer(config), null);
    assert.equal(findResumeTarget(config, { cycleDir: join(dir, "missing") }), null);
  } finally {
    cleanup(dir);
  }
});

test("runCycle completes the whole offline workflow and records evidence", async () => {
  const dir = makeTempDir();
  try {
    const config = testConfig(dir);
    const logger = new SessionLogger(join(config.runsDir, "cycle-test"), "cycle-test", { stdout: false });
    const summary = await runCycle(config, {
      runId: "cycle-test",
      cycle: 1,
      request: "Fix the sample issue.",
      logger
    });
    assert.equal(summary.ok, true);
    assert.equal(summary.status, "succeeded");
    assert.equal(summary.selection.issue.key, "SAMPLE-1");
    assert.equal(summary.gateBefore.status, "ERROR");
    assert.equal(summary.gateAfter.status, "ERROR");
    assert.equal(summary.checks.ok, true);
    assert.equal(summary.checks.skipped, true);
    assert.equal(summary.scan.skipped, true);
    assert.equal(typeof summary.reportPath, "string");
    assert.equal(existsSync(summary.reportPath), true);
    assert.match(readFileSync(summary.reportPath, "utf8"), /Night Shift Morning Report/);
    assert.equal(typeof summary.memoryId, "string");
    assert.equal(summary.steps.length, 18);
    const cycleDir = cycleDirFor(config, "cycle-test", 1);
    assert.equal(readCheckpoint(cycleDir).checkpoint.phase, "finished");
    assert.equal(existsSync(join(cycleDir, "summary.json")), true);
    const active = readActivePointer(config);
    assert.equal(active.status, "completed");
    assert.equal(active.cycleDir, cycleDir);
    assert.equal(existsSync(join(config.runsDir, "cycle-test", "run.log")), true);
    assert.equal(existsSync(join(config.runsDir, "cycle-test", "events.jsonl")), true);
    assert.equal(findResumeTarget(config), null);
  } finally {
    cleanup(dir);
  }
});

test("runCycle records a failed model honestly and remains resumable", async () => {
  const dir = makeTempDir();
  try {
    const config = testConfig(dir);
    const failingModel = {
      id: "scripted",
      supports: ["text"],
      billing: "free",
      billingSource: "caller",
      honorsMaxOutputTokens: true,
      hardBudget: { estimateInputTokens: () => 1 },
      async generate() {
        throw new Error("model exploded");
      }
    };
    const summary = await runCycle(config, {
      runId: "failed-test",
      cycle: 1,
      deps: { model: failingModel }
    });
    assert.equal(summary.ok, false);
    assert.equal(summary.status, "failed");
    assert.match(summary.error, /model exploded/);
    const active = readActivePointer(config);
    assert.equal(active.status, "failed");
    assert.equal(active.ok, false);
    const target = findResumeTarget(config);
    assert.equal(target?.runId, "failed-test");
  } finally {
    cleanup(dir);
  }
});

test("resumeCycle returns no_checkpoint when nothing is resumable", async () => {
  const dir = makeTempDir();
  try {
    const config = testConfig(dir);
    const result = await resumeCycle(config);
    assert.equal(result.ok, false);
    assert.equal(result.status, "no_checkpoint");
    assert.equal(result.resumed, false);
    assert.equal(activePointerPath(config).endsWith("active.json"), true);
  } finally {
    cleanup(dir);
  }
});

test("summarizeCycle tolerates missing and partial workflow output", () => {
  const config = testConfig("/tmp/summarize-test");
  const summary = summarizeCycle(config, undefined, {
    runId: "r",
    cycle: 1,
    cycleDir: "/tmp/summarize-test/cycle",
    error: "failed to start"
  });
  assert.equal(summary.ok, false);
  assert.equal(summary.status, "failed");
  assert.equal(summary.error, "failed to start");
  assert.deepEqual(summary.steps, []);
  assert.equal(summary.gateBefore, null);
});

test("the crash demo persists a checkpoint, kills the child and resumes", { timeout: 180_000 }, async () => {
  const evidenceDir = makeTempDir("night-shift-crash-evidence-");
  try {
    const timeline = await runCrashDemo({ evidenceDir, hangTimeoutMs: 90_000 });
    assert.equal(timeline.ok, true);
    assert.equal(timeline.crash.signal, "SIGKILL");
    assert.equal(timeline.preResume.tirionCalls, 1);
    assert.equal(timeline.resume.tirionCalls, 2);
    assert.equal(timeline.preResume.nextNodes.includes("handoff_to_tirion"), true);
    assert.equal(timeline.resume.workflowStatus, "succeeded");
    assert.equal(timeline.resume.changedFiles.includes("app/service.js"), true);
    assert.equal(existsSync(join(evidenceDir, "timeline.json")), true);
    assert.equal(existsSync(join(evidenceDir, "pre-crash.checkpoint.json")), true);
    assert.equal(existsSync(join(evidenceDir, "final.checkpoints.jsonl")), true);
    assert.equal(existsSync(join(evidenceDir, "report.md")), true);
    assert.match(readFileSync(join(evidenceDir, "crash-demo.md"), "utf8"), /crash-and-resume/);
    writeFileSync(join(evidenceDir, "keep.txt"), "evidence");
  } finally {
    cleanup(evidenceDir);
  }
});
