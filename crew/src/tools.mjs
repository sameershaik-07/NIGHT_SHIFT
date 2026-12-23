import { join } from "node:path";
import { tool } from "@future-agi/omega-core";
import { runChecks, scanSonar } from "./checks.mjs";
import { formatReportFacts, formatTriageFacts } from "./facts.mjs";
import { fetchGithubIssues } from "./github.mjs";
import { truncate, writeTextAtomic } from "./fsutil.mjs";
import { recallMemory, rememberRun } from "./memory.mjs";
import { runProcess as defaultRunProcess } from "./process.mjs";
import { reportPathFor } from "./config.mjs";
import { offlineGate, offlineFindings } from "./sample.mjs";
import { sonarFindings, sonarGate, verifyGate } from "./sonar.mjs";
import { handoffToTirion } from "./tirion.mjs";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const anyObjectSchema = {
  type: "object",
  properties: {},
  additionalProperties: true
};

function cleanIssue(issue) {
  if (!issue) return null;
  return {
    key: issue.key,
    rule: issue.rule,
    type: issue.type,
    severity: issue.severity,
    file: issue.file ?? issue.component ?? "",
    line: issue.line ?? 0,
    message: issue.message ?? "",
    effort: issue.effort ?? "",
    url: issue.url ?? ""
  };
}

function githubLabelList(issue) {
  return (issue?.labels ?? []).map((label) => String(label).toLowerCase());
}

/** Pick the highest-value open finding deterministically (Sonar first, then labelled GitHub issues). */
export function selectIssue({ findings, github, memory } = {}) {
  const warnings = [];
  const completedKeys = new Set(
    (memory?.runs ?? []).map((run) => run?.metadata?.issueKey).filter((key) => typeof key === "string" && key.length > 0)
  );
  let selected = null;
  let source = "none";
  if (findings?.ok === false) warnings.push(`sonar findings unavailable: ${findings.error ?? "unknown error"}`);
  if (github?.ok === false) warnings.push(`github unavailable: ${github.error ?? "unknown error"}`);
  if (memory?.ok === false) warnings.push(`memory unavailable: ${memory.error ?? "unknown error"}`);

  if (findings?.ok && findings.selected) {
    selected = cleanIssue(findings.selected);
    source = "sonar";
  } else {
    const candidates = [];
    for (const issue of github?.issues ?? []) {
      if (!githubLabelList(issue).includes("night-shift")) continue;
      const key = `GH-${issue.number}`;
      if (completedKeys.has(key)) continue;
      const body = typeof issue.body === "string" ? issue.body.trim() : "";
      candidates.push({
        key,
        rule: "github-issue",
        type: "ISSUE",
        severity: "MINOR",
        file: "",
        line: 0,
        message: body ? `${issue.title}\n\n${body}` : issue.title,
        effort: "",
        url: issue.url ?? ""
      });
    }
    selected = candidates[0] ?? null;
    if (selected) source = "github";
  }

  const summary = selected
    ? `Selected ${selected.key} (${selected.rule}) in ${selected.file || "repository"}: ${selected.message}`
    : "No actionable findings selected.";
  return {
    ok: true,
    source,
    issue: selected,
    candidates: findings?.total ?? 0,
    githubNightShift: (github?.issues ?? []).filter((issue) => githubLabelList(issue).includes("night-shift")).length,
    githubCompleted: [...completedKeys],
    warnings,
    summary
  };
}

function guard(label, handler) {
  return async (args = {}) => {
    try {
      return await handler(args ?? {});
    } catch (error) {
      return { ok: false, error: `${label}: ${error.message}` };
    }
  };
}

/**
 * Build all deterministic tool steps for the crew. Each tool returns structured
 * data and never throws into the workflow; failures are reported honestly.
 */
export function createTools(config, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const runProcess = deps.runProcess ?? defaultRunProcess;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;

  const sonarGateImpl = deps.sonarGate ?? ((options) => sonarGate(config, { branch: config.sonar.branch, offline: config.offline, fetchImpl, ...options }));
  const sonarFindingsImpl = deps.sonarFindings ?? ((options) => sonarFindings(config, { branch: config.sonar.branch, offline: config.offline, fetchImpl, ...options }));
  const githubImpl = deps.githubIssues ?? (() => fetchGithubIssues(config, { offline: config.offline, fetchImpl }));
  const handoffImpl = deps.handoff ?? ((args) => handoffToTirion(config, { request: config.request, runProcess, now, ...args }));
  const checksImpl = deps.runChecks ?? (() => runChecks(config, { runProcess, now }));
  const scanImpl = deps.scan ?? ((args) => scanSonar(config, { branch: config.sonar.branch, runProcess, fetchImpl, now, ...args }));
  const verifyImpl =
    deps.verifyGate ??
    ((args) => verifyGate(config, { branch: config.sonar.branch, offline: config.offline, fetchImpl, sleep, now, since: args.since ?? null }));
  const recallImpl = deps.recallMemory ?? (() => recallMemory(config, { store: deps.memoryStore }));
  const rememberImpl = deps.rememberRun ?? ((entry) => rememberRun(config, entry, { store: deps.memoryStore }));

  const recall = tool({
    name: "recall_memory",
    description: "Recall recent Night Shift episodes from Omega memory.",
    inputSchema: anyObjectSchema,
    execute: guard("recall_memory", () => recallImpl())
  });

  const gate = tool({
    name: "sonar_gate",
    description: "Read the SonarQube Cloud quality gate status for the configured branch.",
    inputSchema: anyObjectSchema,
    execute: guard("sonar_gate", () => sonarGateImpl({}))
  });

  const findings = tool({
    name: "sonar_findings",
    description: "List open SonarQube Cloud issues and security hotspots for the configured branch.",
    inputSchema: anyObjectSchema,
    execute: guard("sonar_findings", () => sonarFindingsImpl({}))
  });

  const github = tool({
    name: "github_issues",
    description: "List open GitHub issues for the configured repository.",
    inputSchema: anyObjectSchema,
    execute: guard("github_issues", () => githubImpl())
  });

  const select = tool({
    name: "select_issue",
    description: "Select the highest-value finding from the Sonar and GitHub results and memory.",
    inputSchema: anyObjectSchema,
    execute: guard("select_issue", (args) =>
      selectIssue({
        findings: args.findings,
        github: args.github,
        memory: args.memory
      })
    )
  });

  const triageFacts = tool({
    name: "triage_facts",
    description: "Build a compact verified fact sheet for the Triage agent from the live tool results.",
    inputSchema: anyObjectSchema,
    execute: guard("triage_facts", (args) => ({
      ok: true,
      text: formatTriageFacts({
        runId: args.runId,
        cycle: args.cycle,
        date: args.date,
        gateBefore: args.gateBefore,
        findings: args.findings,
        github: args.github,
        memory: args.memory,
        selection: args.selection
      })
    }))
  });

  const handoff = tool({
    name: "handoff_to_tirion",
    description: "Hand the selected issue and Triage work order to Tirion headlessly and report the diff.",
    inputSchema: anyObjectSchema,
    execute: guard("handoff_to_tirion", (args) =>
      handoffImpl({
        issue: args.issue ?? null,
        workOrder: typeof args.workOrder === "string" ? args.workOrder : "",
        offlineResolved: config.offline
      })
    )
  });

  const checks = tool({
    name: "run_checks",
    description: "Run the repository test suite after Tirion's change.",
    inputSchema: anyObjectSchema,
    execute: guard("run_checks", () => checksImpl())
  });

  const scan = tool({
    name: "sonar_scan",
    description: "Trigger a local SonarQube Cloud scan when Tirion changed files.",
    inputSchema: anyObjectSchema,
    execute: guard("sonar_scan", (args) =>
      scanImpl({
        changedCount: Number(args.changedCount) || 0
      })
    )
  });

  const verify = tool({
    name: "verify_gate",
    description: "Wait for the new SonarQube analysis and read the quality gate afterwards.",
    inputSchema: anyObjectSchema,
    execute: guard("verify_gate", (args) =>
      verifyImpl({
        since: typeof args.since === "string" && args.since.length > 0 ? args.since : null,
        scanSkipped: args.scanSkipped === true
      })
    )
  });

  const reportFacts = tool({
    name: "report_facts",
    description: "Build a compact verified fact sheet for the Reporter agent from the live cycle results.",
    inputSchema: anyObjectSchema,
    execute: guard("report_facts", (args) => ({
      ok: true,
      text: formatReportFacts({
        runId: args.runId,
        cycle: args.cycle,
        date: args.date,
        request: args.request,
        selection: args.selection,
        gateBefore: args.gateBefore,
        findingsBefore: args.findingsBefore,
        github: args.github,
        triage: args.triage,
        handoff: args.handoff,
        checks: args.checks,
        scan: args.scan,
        gateAfter: args.gateAfter,
        findingsAfter: args.findingsAfter
      })
    }))
  });

  const writeReport = tool({
    name: "write_report",
    description: "Write the Reporter's Markdown morning report to reports/morning-<date>.md.",
    inputSchema: anyObjectSchema,
    execute: guard("write_report", (args) => {
      const date = new Date(now());
      const path = reportPathFor(config, date);
      const raw = typeof args.report === "string" ? args.report.trim() : "";
      const day = date.toISOString().slice(0, 10);
      let text = raw;
      if (!text) text = `# Night Shift Morning Report — ${day}\n\nThe Reporter produced no text. Check the run log for facts.\n`;
      if (!/^#\s/.test(text)) text = `# Night Shift Morning Report — ${day}\n\n${text}`;
      if (!text.endsWith("\n")) text += "\n";
      writeTextAtomic(path, text);
      return { ok: true, path, bytes: Buffer.byteLength(text), date: day };
    })
  });

  const remember = tool({
    name: "remember_run",
    description: "Persist a concise episode of this cycle in Omega memory for the next night.",
    inputSchema: anyObjectSchema,
    execute: guard("remember_run", async (args) => {
      const gateBefore = args.gateBefore ?? {};
      const gateAfter = args.gateAfter ?? {};
      const issue = args.issue ?? null;
      const handoffResult = args.handoff ?? {};
      const checksResult = args.checks ?? {};
      const findingsAfter = args.findingsAfter ?? {};
      const reportText = typeof args.report === "string" ? args.report.replace(/\s+/g, " ").trim() : "";
      const entry = {
        runId: args.runId ?? null,
        cycle: Number(args.cycle) || 0,
        at: new Date(now()).toISOString(),
        gateBefore: {
          status: gateBefore.status ?? "UNKNOWN",
          ok: gateBefore.ok === true,
          source: gateBefore.source ?? "unknown"
        },
        gateAfter: {
          status: gateAfter.status ?? "UNKNOWN",
          ok: gateAfter.ok === true,
          source: gateAfter.source ?? "unknown",
          analysisFresh: gateAfter.analysisFresh ?? null,
          analysisTimedOut: gateAfter.analysisTimedOut === true
        },
        issueKey: issue?.key ?? null,
        issueRule: issue?.rule ?? null,
        handoff: {
          ok: handoffResult.ok === true,
          skipped: handoffResult.skipped === true,
          changedCount: Number(handoffResult.changedCount) || 0,
          error: handoffResult.error ?? null
        },
        checks: {
          ok: checksResult.ok === true,
          skipped: checksResult.skipped === true,
          summary: checksResult.summary ?? null
        },
        findingsAfterTotal: findingsAfter.total ?? null,
        reportPath: args.reportPath ?? null,
        summary: truncate(reportText, 400)
      };
      const stored = await rememberImpl(entry);
      return { ok: stored.ok === true, id: stored.id ?? null, entry, error: stored.error ?? null };
    })
  });

  return [recall, gate, findings, github, select, triageFacts, handoff, checks, scan, verify, reportFacts, writeReport, remember];
}

export { offlineFindings, offlineGate };
