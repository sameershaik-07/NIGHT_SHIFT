import { truncate } from "./fsutil.mjs";

function listText(items, max = 6) {
  if (!Array.isArray(items) || items.length === 0) return "none";
  const shown = items.slice(0, max).map((item) => {
    if (item && typeof item === "object") return item.metricKey ?? item.key ?? item.name ?? JSON.stringify(item);
    return String(item);
  });
  const extra = items.length > max ? `,+${items.length - max} more` : "";
  return `${shown.join(",")}${extra}`;
}

function gateLine(label, gate) {
  if (!gate) return `${label}: unavailable`;
  const parts = [
    `ok=${gate.ok === true}`,
    `status=${gate.status ?? "UNKNOWN"}`,
    `source=${gate.source ?? "unknown"}`
  ];
  if (gate.branch) parts.push(`branch=${gate.branch}`);
  const conditions = Array.isArray(gate.conditions) ? gate.conditions : [];
  const coverage = conditions.find((condition) => condition?.metricKey === "new_coverage");
  if (coverage) parts.push(`coverage=${coverage.actualValue ?? "?"}%`);
  const unaffected = conditions
    .filter((condition) => condition?.metricKey !== "new_coverage")
    .map((condition) => `${condition.metricKey}=${condition.status ?? "?"}`);
  if (unaffected.length > 0) parts.push(`otherConditions=${unaffected.join(",")}`);
  parts.push(`failing=${listText(gate.failing)}`);
  if (gate.analysisFresh !== undefined && gate.analysisFresh !== null) parts.push(`analysisFresh=${gate.analysisFresh}`);
  if (gate.analysisTimedOut === true) parts.push("analysisTimedOut=true");
  if (gate.error) parts.push(`error=${truncate(String(gate.error), 200)}`);
  return `${label}: ${parts.join("; ")}`;
}

function findingsLine(label, findings) {
  if (!findings) return `${label}: unavailable`;
  const issues = Array.isArray(findings.issues) ? findings.issues.length : null;
  const hotspots = Array.isArray(findings.hotspots) ? findings.hotspots.length : null;
  const parts = [
    `ok=${findings.ok === true}`,
    `source=${findings.source ?? "unknown"}`,
    `total=${findings.total ?? 0}`
  ];
  if (issues !== null) parts.push(`issues=${issues}`);
  if (hotspots !== null) parts.push(`hotspots=${hotspots}`);
  if (findings.selected) parts.push(`selected=${findings.selected.key ?? findings.selected.rule ?? "yes"}`);
  if (findings.error) parts.push(`error=${truncate(String(findings.error), 200)}`);
  return `${label}: ${parts.join("; ")}`;
}

function githubLine(github, completedKeys = []) {
  if (!github) return "GitHub issues: unavailable";
  const completed = new Set(completedKeys);
  const issues = Array.isArray(github.issues) ? github.issues : [];
  const nightShift = issues.filter((issue) =>
    (issue?.labels ?? []).some((label) => String(label).toLowerCase() === "night-shift")
  );
  const parts = [
    `ok=${github.ok === true}`,
    `source=${github.source ?? "unknown"}`,
    `open=${issues.length}`,
    `nightShift=${nightShift.length}`
  ];
  if (github.error) parts.push(`error=${truncate(String(github.error), 200)}`);
  if (nightShift.length > 0) {
    const items = nightShift.slice(0, 6).map((issue) => {
      const key = `GH-${issue.number}`;
      const state = completed.has(key) ? "already completed in a previous cycle" : "open candidate";
      return `${key} [${state}]: ${truncate(String(issue.title ?? ""), 90)}`;
    });
    const extra = nightShift.length > 6 ? ` | +${nightShift.length - 6} more` : "";
    parts.push(`details=[${items.join(" | ")}${extra}]`);
  }
  return `GitHub issues: ${parts.join("; ")}`;
}

function memoryLines(memory) {
  if (!memory) return "- unavailable";
  if (memory.ok === false) return `- unavailable: ${truncate(String(memory.error ?? "error"), 180)}`;
  const runs = Array.isArray(memory.runs) ? memory.runs : [];
  if (runs.length === 0) return "- none";
  return runs
    .slice(0, 3)
    .map((run) => {
      const meta = run?.metadata ?? {};
      const parts = [
        `cycle ${meta.cycle ?? "?"}`,
        meta.issueKey || "no issue"
      ];
      if (meta.handoff) parts.push(`handoff ${meta.handoff}`);
      if (meta.checks) parts.push(`checks ${meta.checks}`);
      if (meta.gateBefore || meta.gateAfter) {
        parts.push(`gate ${meta.gateBefore ?? "?"}->${meta.gateAfter ?? "?"}`);
      }
      return `- ${parts.join("; ")}`;
    })
    .join("\n");
}

function selectionLine(selection) {
  if (!selection) return "DETERMINISTIC SELECTION (authoritative): unavailable";
  const parts = [`source=${selection.source ?? "none"}`];
  if (selection.issue) {
    const issue = selection.issue;
    parts.push(`issue=${issue.key ?? "unknown"}`);
    parts.push(`rule=${issue.rule ?? "unknown"}`);
    if (issue.severity) parts.push(`severity=${issue.severity}`);
    parts.push(`file=${issue.file || "repository"}`);
    if (issue.url) parts.push(`url=${issue.url}`);
    if (issue.message) parts.push(`message=${truncate(String(issue.message), 500)}`);
  } else {
    parts.push("issue=none");
    parts.push(`candidates=${selection.candidates ?? 0}`);
    parts.push(`githubCompleted=${listText(selection.githubCompleted, 10)}`);
  }
  if (Array.isArray(selection.warnings) && selection.warnings.length > 0) {
    parts.push(`warnings=${selection.warnings.join(" | ")}`);
  }
  return `DETERMINISTIC SELECTION (authoritative): ${parts.join("; ")}`;
}

function handoffLine(handoff) {
  if (!handoff) return "Tirion handoff: unavailable";
  const parts = [
    `ok=${handoff.ok === true}`,
    `skipped=${handoff.skipped === true}`,
    `issueKey=${handoff.issueKey ?? "none"}`,
    `changedCount=${handoff.changedCount ?? 0}`,
    `changedFiles=${listText(handoff.changedFiles)}`,
    `timedOut=${handoff.timedOut === true}`
  ];
  if (handoff.exitCode !== null && handoff.exitCode !== undefined) parts.push(`exitCode=${handoff.exitCode}`);
  if (handoff.durationSeconds !== undefined) parts.push(`durationSeconds=${handoff.durationSeconds}`);
  if (handoff.reason) parts.push(`reason=${truncate(String(handoff.reason), 200)}`);
  if (handoff.error) parts.push(`error=${truncate(String(handoff.error), 260)}`);
  if (handoff.finalText) parts.push(`agentSummary=${truncate(String(handoff.finalText).replace(/\s+/g, " "), 260)}`);
  return `Tirion handoff: ${parts.join("; ")}`;
}

function checksLine(checks) {
  if (!checks) return "Checks: unavailable";
  const parts = [
    `ok=${checks.ok === true}`,
    `skipped=${checks.skipped === true}`
  ];
  if (checks.exitCode !== null && checks.exitCode !== undefined) parts.push(`exitCode=${checks.exitCode}`);
  if (checks.timedOut !== undefined) parts.push(`timedOut=${checks.timedOut === true}`);
  if (checks.durationSeconds !== undefined) parts.push(`durationSeconds=${checks.durationSeconds}`);
  if (checks.summary !== null && checks.summary !== undefined) {
    const text = typeof checks.summary === "string" ? checks.summary : JSON.stringify(checks.summary);
    parts.push(`summary=${truncate(text, 400)}`);
  }
  if (checks.reason) parts.push(`reason=${truncate(String(checks.reason), 200)}`);
  if (checks.error) parts.push(`error=${truncate(String(checks.error), 260)}`);
  return `Checks: ${parts.join("; ")}`;
}

function scanLine(scan) {
  if (!scan) return "Sonar scan: unavailable";
  const parts = [`ok=${scan.ok === true}`, `skipped=${scan.skipped === true}`];
  if (scan.beforeDate) parts.push(`beforeDate=${scan.beforeDate}`);
  if (scan.afterDate) parts.push(`afterDate=${scan.afterDate}`);
  if (scan.durationSeconds !== undefined) parts.push(`durationSeconds=${scan.durationSeconds}`);
  if (scan.reason) parts.push(`reason=${truncate(String(scan.reason), 200)}`);
  if (scan.error) parts.push(`error=${truncate(String(scan.error), 260)}`);
  return `Sonar scan: ${parts.join("; ")}`;
}

function runHeader(runId, cycle, date) {
  return `run=${runId ?? "?"} cycle=${cycle ?? "?"} date=${date ?? "?"}`;
}

/** Compact, verified fact sheet handed to the Triage agent. */
export function formatTriageFacts(facts = {}) {
  const selection = facts.selection ?? null;
  const lines = [
    `Night Shift TRIAGE FACTS (${runHeader(facts.runId, facts.cycle, facts.date)})`,
    selectionLine(selection),
    gateLine("Quality gate before", facts.gateBefore),
    findingsLine("SonarQube Cloud findings", facts.findings ?? facts.findingsBefore),
    githubLine(facts.github, selection?.githubCompleted ?? []),
    "Previous cycles (Omega memory):",
    memoryLines(facts.memory)
  ];
  return lines.join("\n");
}

/** Compact, verified fact sheet handed to the Reporter agent. */
export function formatReportFacts(facts = {}) {
  const selection = facts.selection ?? null;
  const lines = [
    `Night Shift REPORT FACTS (${runHeader(facts.runId, facts.cycle, facts.date)})`,
    `Request: ${truncate(String(facts.request ?? ""), 300)}`,
    selectionLine(selection),
    gateLine("Quality gate before", facts.gateBefore),
    findingsLine("Findings before", facts.findingsBefore ?? facts.findings),
    githubLine(facts.github, selection?.githubCompleted ?? []),
    `Triage work order: ${truncate(String(facts.triage ?? "").replace(/\s+/g, " "), 600) || "(empty)"}`,
    handoffLine(facts.handoff),
    checksLine(facts.checks),
    scanLine(facts.scan),
    gateLine("Quality gate after", facts.gateAfter),
    findingsLine("Findings after", facts.findingsAfter)
  ];
  return lines.join("\n");
}

export { gateLine, findingsLine, githubLine, selectionLine, handoffLine, checksLine, scanLine };
