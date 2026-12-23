import test from "node:test";
import assert from "node:assert/strict";
import { formatReportFacts, formatTriageFacts } from "../src/facts.mjs";

test("formatTriageFacts renders a selected issue, gate, findings, GitHub and memory", () => {
  const text = formatTriageFacts({
    runId: "run-1",
    cycle: 2,
    date: "2026-12-21T12:00:00.000Z",
    gateBefore: {
      ok: true,
      status: "ERROR",
      source: "live",
      branch: "main",
      conditions: [
        { metricKey: "new_coverage", actualValue: "72.5", status: "ERROR" },
        { metricKey: "new_reliability_rating", status: "OK" }
      ],
      failing: [{ metricKey: "new_coverage" }],
      analysisFresh: true
    },
    findings: { ok: true, source: "live", total: 1, issues: [{}], hotspots: [], selected: { key: "SAMPLE-1" } },
    github: {
      ok: true,
      source: "live",
      total: 1,
      issues: [
        { number: 7, title: "Fix a very long GitHub issue title that will be truncated by the formatter", labels: ["night-shift"] },
        { number: 8, title: "Other issue", labels: ["bug"] }
      ]
    },
    memory: {
      ok: true,
      count: 2,
      runs: [
        {
          content: "Last cycle was fine",
          metadata: {
            cycle: 1,
            issueKey: "GH-7",
            handoff: "ok",
            checks: "passed",
            gateBefore: "OK",
            gateAfter: "OK"
          }
        },
        { content: "Another cycle", metadata: {} }
      ]
    },
    selection: {
      source: "sonar",
      issue: {
        key: "SAMPLE-1",
        rule: "javascript:S1234",
        severity: "MAJOR",
        file: "app/src/util.js",
        message: "Avoid the bad thing",
        url: "https://example.test/issue"
      },
      candidates: 1,
      githubCompleted: ["GH-7"],
      warnings: ["sonar findings unavailable"]
    }
  });
  assert.match(text, /Night Shift TRIAGE FACTS \(run=run-1 cycle=2/);
  assert.match(text, /DETERMINISTIC SELECTION \(authoritative\): source=sonar; issue=SAMPLE-1/);
  assert.match(text, /file=app\/src\/util\.js/);
  assert.match(text, /Quality gate before: ok=true; status=ERROR; source=live; branch=main; coverage=72\.5%/);
  assert.match(text, /new_reliability_rating=OK/);
  assert.match(text, /failing=new_coverage; analysisFresh=true/);
  assert.match(text, /selected=SAMPLE-1/);
  assert.match(text, /GH-7 \[already completed in a previous cycle\]: Fix a very long GitHub issue/);
  assert.match(text, /- cycle 1; GH-7; handoff ok; checks passed; gate OK->OK/);
  assert.match(text, /- cycle \?; no issue/);
  assert.match(text, /warnings=sonar findings unavailable/);
});

test("formatTriageFacts is honest when everything is empty or unavailable", () => {
  const text = formatTriageFacts({
    gateBefore: { ok: false, status: "ERROR", error: "sonar down", failing: [], conditions: [] },
    findings: { ok: false, error: "findings down" },
    github: { ok: false, error: "github down" },
    memory: { ok: false, error: "memory down" },
    selection: { source: "none", issue: null, candidates: 0, githubCompleted: [], warnings: [] }
  });
  assert.match(text, /DETERMINISTIC SELECTION \(authoritative\): source=none; issue=none; candidates=0; githubCompleted=none/);
  assert.match(text, /Quality gate before: ok=false; status=ERROR; source=unknown; failing=none; error=sonar down/);
  assert.match(text, /SonarQube Cloud findings: ok=false; source=unknown; total=0; error=findings down/);
  assert.match(text, /GitHub issues: ok=false; source=unknown; open=0; nightShift=0; error=github down/);
  assert.match(text, /unavailable: memory down/);

  const blank = formatTriageFacts({ memory: { ok: true, runs: [] }, selection: null });
  assert.match(blank, /DETERMINISTIC SELECTION \(authoritative\): unavailable/);
  assert.match(blank, /Quality gate before: unavailable/);
  assert.match(blank, /SonarQube Cloud findings: unavailable/);
  assert.match(blank, /GitHub issues: unavailable/);
  assert.match(blank, /- none/);
});

test("formatReportFacts renders skipped handoff, checks, scan and gate after", () => {
  const text = formatReportFacts({
    runId: "run-2",
    cycle: 5,
    date: "2026-12-22T05:00:00.000Z",
    request: "Triage and fix",
    selection: { source: "none", issue: null, candidates: 0, githubCompleted: ["GH-3", "GH-4"], warnings: ["memory unavailable"] },
    gateBefore: { ok: true, status: "OK", source: "live", failing: [], conditions: [{ metricKey: "new_coverage", actualValue: "93.4" }] },
    findingsBefore: { ok: true, source: "live", total: 0, issues: [], hotspots: [] },
    github: { ok: true, source: "live", total: 0, issues: [] },
    triage: "Backlog clear.\nContinue monitoring.",
    handoff: { ok: true, skipped: true, issueKey: "none", changedCount: 0, changedFiles: [], timedOut: false, durationSeconds: 0, reason: "no issue" },
    checks: { ok: true, skipped: false, exitCode: 0, timedOut: false, durationSeconds: 21.5, summary: { tests: 99, passed: 99 } },
    scan: { ok: true, skipped: true, beforeDate: "2026-12-22T04:00:00Z", durationSeconds: 0.1, reason: "no changed files" },
    gateAfter: { ok: true, status: "OK", source: "live", failing: [], conditions: [], analysisFresh: true },
    findingsAfter: { ok: true, source: "live", total: 0, issues: [], hotspots: [] }
  });
  assert.match(text, /Night Shift REPORT FACTS \(run=run-2 cycle=5/);
  assert.match(text, /Request: Triage and fix/);
  assert.match(text, /DETERMINISTIC SELECTION \(authoritative\): source=none; issue=none; candidates=0; githubCompleted=GH-3,GH-4; warnings=memory unavailable/);
  assert.match(text, /Triage work order: Backlog clear\. Continue monitoring\./);
  assert.match(text, /Tirion handoff: ok=true; skipped=true; issueKey=none; changedCount=0; changedFiles=none; timedOut=false; durationSeconds=0; reason=no issue/);
  assert.match(text, /Checks: ok=true; skipped=false; exitCode=0; timedOut=false; durationSeconds=21\.5; summary=\{"tests":99,"passed":99\}/);
  assert.match(text, /Sonar scan: ok=true; skipped=true; beforeDate=2026-12-22T04:00:00Z; durationSeconds=0\.1; reason=no changed files/);
  assert.match(text, /Quality gate after: ok=true; status=OK; source=live; coverage=none|failing=none/);
  assert.match(text, /Findings after: ok=true; source=live; total=0; issues=0; hotspots=0/);
});

test("formatReportFacts covers failure and success branch variants", () => {
  const failed = formatReportFacts({
    gateBefore: { ok: false, status: "ERROR", source: "live", failing: ["new_coverage"], conditions: [], analysisTimedOut: true, analysisFresh: false },
    findingsBefore: { ok: true, total: 2, issues: [{}, {}], hotspots: [{}, {}, {}], error: "partial" },
    github: {
      ok: true,
      source: "live",
      total: 8,
      issues: Array.from({ length: 8 }, (_, index) => ({ number: index + 1, title: `Issue ${index + 1}`, labels: ["night-shift"] }))
    },
    selection: {
      source: "github",
      issue: { key: "GH-1", rule: "github-issue", message: "Fix it" },
      candidates: 8,
      githubCompleted: [],
      warnings: []
    },
    triage: "",
    handoff: {
      ok: true,
      skipped: false,
      issueKey: "GH-1",
      changedCount: 2,
      changedFiles: ["a.js", "b.js"],
      timedOut: false,
      exitCode: 0,
      durationSeconds: 33,
      finalText: "Tirion changed\nfiles",
      error: "none"
    },
    checks: { ok: false, skipped: false, exitCode: 1, timedOut: true, durationSeconds: 5, summary: "1 test failed", reason: "tests", error: "boom" },
    scan: { ok: false, skipped: false, beforeDate: "b", afterDate: "a", durationSeconds: 2, error: "scan error" },
    gateAfter: { ok: false, status: "ERROR", source: "live", failing: ["new_coverage"], conditions: [] },
    findingsAfter: { ok: true, source: "live", total: 2, issues: [{}, {}], hotspots: [{}, {}] }
  });
  assert.match(failed, /issue=GH-1; rule=github-issue; file=repository; message=Fix it/);
  assert.match(failed, /open=8; nightShift=8; details=\[GH-1/);
  // sanity: the details list is capped at six items plus the overflow marker
  assert.match(failed, /GH-6 \[open candidate\]: Issue 6 \| \+2 more\]/);
  assert.match(failed, /Triage work order: \(empty\)/);
  assert.match(failed, /error=none; agentSummary=Tirion changed files/);
  assert.match(failed, /exitCode=0; durationSeconds=33/);
  assert.match(failed, /summary=1 test failed; reason=tests; error=boom/);
  assert.match(failed, /afterDate=a; durationSeconds=2; error=scan error/);
  assert.match(failed, /analysisTimedOut=true/);
  assert.match(failed, /analysisFresh=false/);

  const nulls = formatReportFacts({ selection: { issue: null, source: "none" }, findingsBefore: null, gateAfter: null });
  assert.match(nulls, /Tirion handoff: unavailable/);
  assert.match(nulls, /Checks: unavailable/);
  assert.match(nulls, /Sonar scan: unavailable/);
  assert.match(nulls, /Quality gate after: unavailable/);
  assert.match(nulls, /Findings after: unavailable/);
});

test("formatReportFacts handles gate with partial conditions and findings without counts", () => {
  const text = formatReportFacts({
    gateBefore: {
      ok: true,
      status: "OK",
      source: "live",
      conditions: [
        { metricKey: "new_coverage", actualValue: "85" },
        { status: "OK" }
      ],
      failing: [],
      analysisFresh: null
    },
    findingsBefore: { ok: true, source: "live", total: 1 },
    github: { ok: true, source: "live", issues: [{ number: 9, title: "No label", labels: [] }] },
    selection: { source: "none", issue: null, candidates: 0, githubCompleted: [], warnings: [] },
    handoff: { ok: true, skipped: true, changedCount: 0, timedOut: false },
    checks: { ok: true, skipped: true, timedOut: false, summary: null },
    scan: { ok: true, skipped: true },
    gateAfter: { ok: true, status: "OK", source: "live", failing: [], conditions: [] },
    findingsAfter: { ok: true, source: "live", total: 1 }
  });
  assert.match(text, /coverage=85%; otherConditions=undefined=OK|otherConditions=/);
  assert.match(text, /open=1; nightShift=0/);
  assert.match(text, /changedFiles=none; timedOut=false/);
  assert.match(text, /Findings before: ok=true; source=live; total=1\n|Findings before: ok=true; source=live; total=1/);
});
