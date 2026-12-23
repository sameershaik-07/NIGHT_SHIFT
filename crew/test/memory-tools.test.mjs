import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { memoryFilePath, openMemoryStore, recallMemory, rememberRun } from "../src/memory.mjs";
import { createTools, selectIssue } from "../src/tools.mjs";
import { SAMPLE_GITHUB_ISSUES, SAMPLE_ISSUE } from "../src/sample.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

test("selectIssue prefers Sonar, then labelled GitHub issues, and skips completed work", () => {
  const sonar = selectIssue({
    findings: { ok: true, selected: SAMPLE_ISSUE, total: 1 },
    github: { ok: true, issues: SAMPLE_GITHUB_ISSUES },
    memory: { ok: true, runs: [] }
  });
  assert.equal(sonar.source, "sonar");
  assert.equal(sonar.issue.key, "SAMPLE-1");
  assert.match(sonar.summary, /SAMPLE-1/);

  const github = selectIssue({
    findings: { ok: true, selected: null, total: 0 },
    github: {
      ok: true,
      issues: [
        { number: 5, title: "Update runbook", labels: ["night-shift"], url: "u" },
        { number: 6, title: "Not ours", labels: ["docs"], url: "u2" }
      ]
    },
    memory: { ok: true, runs: [{ metadata: { issueKey: "GH-5" } }] }
  });
  assert.equal(github.source, "none");
  assert.equal(github.githubNightShift, 1);
  assert.equal(github.githubCompleted.includes("GH-5"), true);

  const freshGithub = selectIssue({
    findings: { ok: true, selected: null, total: 0 },
    github: { ok: true, issues: [{ number: 7, title: "Fix docs", body: "Write RUNBOOK.md", labels: ["night-shift"], url: "u" }] },
    memory: { ok: true, runs: [] }
  });
  assert.equal(freshGithub.source, "github");
  assert.equal(freshGithub.issue.key, "GH-7");
  assert.match(freshGithub.issue.message, /Write RUNBOOK\.md/);

  const warnings = selectIssue({
    findings: { ok: false, error: "sonar down" },
    github: { ok: false, error: "github down" },
    memory: { ok: false, error: "memory down" }
  });
  assert.equal(warnings.source, "none");
  assert.equal(warnings.warnings.length, 3);
  assert.equal(warnings.candidates, 0);
});

test("rememberRun and recallMemory round-trip an episode through Omega memory", async () => {
  const dir = makeTempDir();
  try {
    const config = loadConfig({}, { rootDir: dir, stateDir: "state" });
    const stored = await rememberRun(config, {
      runId: "run-1",
      cycle: 2,
      at: "2026-12-21T10:00:00.000Z",
      issueKey: "SAMPLE-1",
      gateBefore: { status: "ERROR" },
      gateAfter: { status: "OK" },
      handoff: { ok: true, skipped: false },
      checks: { ok: true, skipped: false },
      summary: "Fixed the hash and verified the gate."
    });
    assert.equal(stored.ok, true);
    assert.equal(typeof stored.id, "string");
    assert.match(stored.content, /SAMPLE-1/);
    assert.match(stored.content, /ERROR -> OK/);
    assert.match(stored.content, /checks passed/);
    const recalled = await recallMemory(config, { query: "SAMPLE-1 gate", limit: 10 });
    assert.equal(recalled.ok, true);
    assert.equal(recalled.count, 1);
    assert.equal(recalled.runs[0].metadata.issueKey, "SAMPLE-1");
    assert.equal(memoryFilePath(config).endsWith(join("state", "memory.json")), true);
    const skipped = await rememberRun(config, {
      issueKey: null,
      handoff: { skipped: true },
      checks: { skipped: true }
    });
    assert.match(skipped.content, /handoff skipped/);
    assert.match(skipped.content, /checks skipped/);
    const failed = await rememberRun(config, {
      issueKey: "X",
      handoff: { ok: false },
      checks: { ok: false }
    });
    assert.match(failed.content, /handoff failed/);
    assert.match(failed.content, /checks failed/);
  } finally {
    cleanup(dir);
  }
});

test("recallMemory reports store failures as data", async () => {
  const config = loadConfig({}, { rootDir: "/tmp/memory-test", stateDir: "state" });
  const failed = await recallMemory(config, {
    store: {
      async search() {
        throw new Error("memory unavailable");
      }
    }
  });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /memory unavailable/);
  const store = openMemoryStore(config);
  assert.equal(typeof store.search, "function");
});

test("createTools wires each deterministic tool and guards exceptions", async () => {
  const dir = makeTempDir();
  try {
    const config = loadConfig({}, {
      rootDir: dir,
      reportsDir: "reports",
      stateDir: "state",
      runsDir: "runs"
    });
    const captured = {};
    const deps = {
      now: () => Date.parse("2026-12-21T12:00:00.000Z"),
      sonarGate: async () => ({ ok: true, status: "OK", conditions: [], failing: [], source: "stub" }),
      sonarFindings: async () => ({ ok: true, total: 1, issues: [SAMPLE_ISSUE], hotspots: [], selected: SAMPLE_ISSUE }),
      githubIssues: async () => ({ ok: true, total: 1, issues: SAMPLE_GITHUB_ISSUES }),
      recallMemory: async () => ({ ok: true, count: 0, runs: [] }),
      handoff: async (args) => {
        captured.handoff = args;
        return { ok: true, skipped: false, changed: true, changedCount: 1, changedFiles: ["app/src/util.js"] };
      },
      runChecks: async () => ({ ok: true, skipped: false, summary: { tests: 31 } }),
      scan: async (args) => {
        captured.scan = args;
        return { ok: true, skipped: false, beforeDate: "before" };
      },
      verifyGate: async (args) => {
        captured.verify = args;
        return { ok: true, status: "OK", analysisFresh: true };
      },
      rememberRun: async (entry) => {
        captured.entry = entry;
        return { ok: true, id: "mem_1" };
      }
    };
    const tools = createTools(config, deps);
    const byName = Object.fromEntries(tools.map((definition) => [definition.name, definition]));
    assert.deepEqual(Object.keys(byName).sort(), [
      "github_issues",
      "handoff_to_tirion",
      "recall_memory",
      "remember_run",
      "report_facts",
      "run_checks",
      "select_issue",
      "sonar_findings",
      "sonar_gate",
      "sonar_scan",
      "triage_facts",
      "verify_gate",
      "write_report"
    ]);
    assert.equal((await byName.recall_memory.execute({}, {})).ok, true);
    assert.equal((await byName.sonar_gate.execute({}, {})).status, "OK");
    assert.equal((await byName.sonar_findings.execute({}, {})).total, 1);
    assert.equal((await byName.github_issues.execute({}, {})).total, 1);
    const selected = await byName.select_issue.execute(
      {
        findings: { ok: true, selected: SAMPLE_ISSUE, total: 1 },
        github: { ok: true, issues: SAMPLE_GITHUB_ISSUES },
        memory: { ok: true, runs: [] }
      },
      {}
    );
    assert.equal(selected.issue.key, "SAMPLE-1");
    const triageFacts = await byName.triage_facts.execute(
      {
        runId: "r1",
        cycle: 1,
        date: "2026-12-21T12:00:00.000Z",
        gateBefore: { ok: true, status: "OK" },
        findings: { ok: true, total: 0 },
        github: { ok: true, total: 0, issues: [] },
        memory: { ok: true, runs: [] },
        selection: selected
      },
      {}
    );
    assert.equal(triageFacts.ok, true);
    assert.match(triageFacts.text, /DETERMINISTIC SELECTION/);
    const reportFacts = await byName.report_facts.execute(
      {
        runId: "r1",
        cycle: 1,
        date: "2026-12-21T12:00:00.000Z",
        request: "fix it",
        selection: selected,
        gateBefore: { ok: true, status: "OK" },
        findingsBefore: { ok: true, total: 0 },
        github: { ok: true, total: 0, issues: [] },
        triage: "work order",
        handoff: { ok: true, skipped: true },
        checks: { ok: true, skipped: false },
        scan: { ok: true, skipped: true },
        gateAfter: { ok: true, status: "OK" },
        findingsAfter: { ok: true, total: 0 }
      },
      {}
    );
    assert.equal(reportFacts.ok, true);
    assert.match(reportFacts.text, /Night Shift REPORT FACTS/);
    const handoff = await byName.handoff_to_tirion.execute(
      { issue: SAMPLE_ISSUE, workOrder: "do it" },
      {}
    );
    assert.equal(handoff.ok, true);
    assert.equal(captured.handoff.issue.key, "SAMPLE-1");
    assert.equal(captured.handoff.workOrder, "do it");
    assert.equal((await byName.run_checks.execute({}, {})).ok, true);
    await byName.sonar_scan.execute({ changedCount: "1" }, {});
    assert.equal(captured.scan.changedCount, 1);
    await byName.verify_gate.execute({ since: "before", scanSkipped: true }, {});
    assert.deepEqual(captured.verify, { since: "before", scanSkipped: true });
    const report = await byName.write_report.execute({ report: "Plain text report." }, {});
    assert.equal(report.ok, true);
    assert.equal(report.date, "2026-12-21");
    assert.match(readFileSync(report.path, "utf8"), /^# Night Shift Morning Report — 2026-12-21/);
    const fallback = await byName.write_report.execute({}, {});
    assert.match(readFileSync(fallback.path, "utf8"), /Reporter produced no text/);
    const remembered = await byName.remember_run.execute(
      {
        runId: "r1",
        cycle: "2",
        report: "line one\nline two",
        gateBefore: { status: "ERROR", ok: false },
        gateAfter: { status: "OK", ok: true, analysisFresh: true },
        issue: SAMPLE_ISSUE,
        handoff: { ok: true, changedCount: 1 },
        checks: { ok: true, summary: { tests: 31 } },
        findingsAfter: { total: 0 },
        reportPath: report.path
      },
      {}
    );
    assert.equal(remembered.ok, true);
    assert.equal(remembered.id, "mem_1");
    assert.equal(captured.entry.issueKey, "SAMPLE-1");
    assert.equal(captured.entry.cycle, 2);
    assert.equal(captured.entry.gateAfter.analysisFresh, true);
    assert.match(captured.entry.summary, /line one line two/);
  } finally {
    cleanup(dir);
  }
});

test("tool guards turn exceptions into honest error data", async () => {
  const config = loadConfig({}, { rootDir: "/tmp/tool-test", reportsDir: "reports", stateDir: "state" });
  const tools = createTools(config, {
    sonarGate: async () => {
      throw new Error("gate exploded");
    },
    recallMemory: async () => {
      throw new Error("memory exploded");
    }
  });
  const byName = Object.fromEntries(tools.map((definition) => [definition.name, definition]));
  const gate = await byName.sonar_gate.execute({}, {});
  assert.equal(gate.ok, false);
  assert.match(gate.error, /sonar_gate: gate exploded/);
  const memory = await byName.recall_memory.execute({}, {});
  assert.equal(memory.ok, false);
  assert.match(memory.error, /recall_memory: memory exploded/);
});
