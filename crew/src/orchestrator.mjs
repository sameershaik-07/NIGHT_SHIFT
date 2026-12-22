import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry
} from "@future-agi/omega-core";
import { buildWorkflow } from "./workflow.mjs";
import { createModelProvider } from "./model.mjs";
import { createTools } from "./tools.mjs";
import {
  appendJsonLine,
  ensureDir,
  exists,
  makeId,
  readJsonSafe,
  tailText,
  truncate,
  writeJsonAtomic
} from "./fsutil.mjs";

export function cycleDirFor(config, runId, cycle) {
  const padded = String(cycle).padStart(3, "0");
  return join(config.stateDir, "cycles", runId, `cycle-${padded}`);
}

export function activePointerPath(config) {
  return join(config.stateDir, "active.json");
}

export function readActivePointer(config) {
  return readJsonSafe(activePointerPath(config), null);
}

/** Persist the pointer a later `resume` uses to find the interrupted cycle. */
export function writeActivePointer(config, patch) {
  const next = { ...(readActivePointer(config) ?? {}), ...patch, updatedAt: new Date().toISOString() };
  writeJsonAtomic(activePointerPath(config), next);
  return next;
}

/**
 * Crash-safe checkpoint saver: every `workflow.checkpointed` event is written
 * atomically (tmp + rename) before Omega starts the next superstep.
 */
export function createCheckpointSaver(dir, meta = {}) {
  return (event) => {
    if (event?.kind !== "workflow.checkpointed" || !event.checkpoint) return;
    const savedAt = new Date().toISOString();
    const payload = {
      workflowRunId: event.workflowRunId ?? null,
      workflowId: event.workflowId ?? null,
      runId: meta.runId ?? null,
      cycle: meta.cycle ?? null,
      input: meta.input ?? null,
      savedAt,
      checkpoint: event.checkpoint
    };
    writeJsonAtomic(join(dir, "checkpoint.json"), payload, 0);
    appendJsonLine(join(dir, "checkpoints.jsonl"), {
      ts: savedAt,
      workflowRunId: payload.workflowRunId,
      phase: event.checkpoint.phase,
      superstep: event.checkpoint.superstep,
      completed: event.checkpoint.completedNodeIds?.length ?? 0,
      next: event.checkpoint.nextNodeIds ?? [],
      status: event.checkpoint.status ?? null
    });
  };
}

export function readCheckpoint(dir) {
  return readJsonSafe(join(dir, "checkpoint.json"), null);
}

/** Translate Omega workflow stream events into concise log lines. */
export function createEventLogger(logger) {
  return (event) => {
    if (!logger || !event) return;
    if (event.kind === "workflow.checkpointed") {
      const checkpoint = event.checkpoint ?? {};
      logger.log("omega", "checkpointed", {
        superstep: checkpoint.superstep,
        phase: checkpoint.phase,
        completed: checkpoint.completedNodeIds?.length ?? 0,
        next: (checkpoint.nextNodeIds ?? []).join(",")
      });
      return;
    }
    if (
      event.kind === "workflow.started" ||
      event.kind === "workflow.finished" ||
      event.kind === "workflow.failed" ||
      event.kind === "workflow.waiting"
    ) {
      logger.record(event.kind, {
        workflowId: event.workflowId ?? null,
        workflowRunId: event.workflowRunId ?? null,
        nodeId: event.nodeId ?? null
      });
      logger.log("omega", event.kind, {
        workflow: event.workflowId ?? "",
        run: event.workflowRunId ?? "",
        node: event.nodeId ?? ""
      });
      return;
    }
    if (
      event.kind === "workflow.step.started" ||
      event.kind === "workflow.step.finished" ||
      event.kind === "workflow.step.failed" ||
      event.kind === "workflow.step.retrying"
    ) {
      logger.log("omega", event.kind, {
        node: event.nodeId ?? "",
        kind: event.nodeKind ?? "",
        attempt: event.attempt ?? 1,
        ...(event.error ? { error: tailText(event.error, 300) } : {})
      });
    }
  };
}

/** Build a fresh Omega runtime (agent specs, workflow, tool registry, model provider). */
export function createCrew(config, deps = {}) {
  const model = createModelProvider(config, deps);
  const { workflow, agents } = buildWorkflow(model);
  const definitions = createTools(config, deps);
  const registry = new ToolRegistry({ validateInput: true });
  for (const definition of definitions) registry.register(definition);
  const providers = new ProviderRegistry().register(model);
  const runtime = new OmegaRuntime({ tools: registry, providers });
  return { model, workflow, agents, tools: definitions, registry, runtime };
}

function nodeContent(steps, nodeId) {
  const step = steps.find((candidate) => candidate.nodeId === nodeId);
  return step?.output?.content ?? null;
}

function stepStatuses(steps) {
  return steps.map((step) => ({
    nodeId: step.nodeId,
    kind: step.kind,
    status: step.status,
    superstep: step.superstep,
    durationMs: Math.max(0, new Date(step.endedAt).getTime() - new Date(step.startedAt).getTime())
  }));
}

function gateSummary(gate) {
  if (!gate) return null;
  return {
    ok: gate.ok === true,
    status: gate.status ?? "UNKNOWN",
    source: gate.source ?? "unknown",
    branch: gate.branch ?? null,
    failing: (gate.failing ?? []).map((condition) => condition.metricKey),
    conditions: (gate.conditions ?? []).map((condition) => ({
      metricKey: condition.metricKey,
      actualValue: condition.actualValue,
      status: condition.status
    })),
    analysisDate: gate.analysisDate ?? null,
    analysisFresh: gate.analysisFresh ?? null,
    analysisTimedOut: gate.analysisTimedOut === true,
    url: gate.url ?? null,
    error: gate.error ?? null
  };
}

function handoffSummary(handoff) {
  if (!handoff) return null;
  return {
    ok: handoff.ok === true,
    skipped: handoff.skipped === true,
    reason: handoff.reason ?? null,
    issueKey: handoff.issueKey ?? null,
    changed: handoff.changed === true,
    changedCount: handoff.changedCount ?? 0,
    changedFiles: handoff.changedFiles ?? [],
    exitCode: handoff.exitCode ?? null,
    timedOut: handoff.timedOut === true,
    durationSeconds: handoff.durationSeconds ?? 0,
    sessionId: handoff.sessionId ?? null,
    offlineResolved: handoff.offlineResolved === true,
    finalText: truncate(handoff.finalText ?? "", 800),
    error: handoff.error ?? null
  };
}

function checksSummary(checks) {
  if (!checks) return null;
  return {
    ok: checks.ok === true,
    skipped: checks.skipped === true,
    exitCode: checks.exitCode ?? null,
    timedOut: checks.timedOut === true,
    durationSeconds: checks.durationSeconds ?? 0,
    summary: checks.summary ?? null,
    reason: checks.reason ?? null,
    error: checks.error ?? null
  };
}

function scanSummary(scan) {
  if (!scan) return null;
  return {
    ok: scan.ok === true,
    skipped: scan.skipped === true,
    beforeDate: scan.beforeDate ?? null,
    afterDate: scan.afterDate ?? null,
    durationSeconds: scan.durationSeconds ?? 0,
    reason: scan.reason ?? null,
    error: scan.error ?? null
  };
}

/** Build the compact, structured cycle summary stored in summary.json and run logs. */
export function summarizeCycle(config, output, meta = {}) {
  const steps = output?.steps ?? [];
  const gateBefore = nodeContent(steps, "gate_before");
  const findingsBefore = nodeContent(steps, "sonar_findings");
  const selection = nodeContent(steps, "select_issue");
  const handoff = nodeContent(steps, "handoff_to_tirion");
  const checks = nodeContent(steps, "run_checks");
  const scan = nodeContent(steps, "sonar_scan");
  const gateAfter = nodeContent(steps, "verify_gate");
  const findingsAfter = nodeContent(steps, "findings_after");
  const report = nodeContent(steps, "write_report");
  const remembered = nodeContent(steps, "remember_run");
  const triage = steps.find((step) => step.nodeId === "triage");
  const reporter = steps.find((step) => step.nodeId === "reporter");
  const status = output?.status ?? "failed";
  const failedStep = steps.find((step) => step.status === "failed");
  return {
    ok: status === "succeeded",
    runId: meta.runId ?? null,
    cycle: meta.cycle ?? null,
    offline: config.offline === true,
    modelMode: config.model.mode,
    workflowRunId: output?.id ?? null,
    workflowId: output?.workflowId ?? "night-shift-crew",
    traceId: output?.traceId ?? null,
    status,
    startedAt: output?.startedAt ?? null,
    endedAt: output?.endedAt ?? null,
    supersteps: output?.supersteps ?? 0,
    cycleDir: meta.cycleDir ?? null,
    checkpointPath: meta.cycleDir ? join(meta.cycleDir, "checkpoint.json") : null,
    gateBefore: gateSummary(gateBefore),
    findingsBefore: findingsBefore
      ? {
          ok: findingsBefore.ok === true,
          source: findingsBefore.source ?? null,
          total: findingsBefore.total ?? 0,
          error: findingsBefore.error ?? null
        }
      : null,
    selection: selection
      ? {
          source: selection.source ?? "none",
          issue: selection.issue ?? null,
          candidates: selection.candidates ?? 0,
          warnings: selection.warnings ?? []
        }
      : null,
    triage: triage
      ? { status: triage.status, chars: String(triage.output?.content ?? "").length, error: triage.error ?? null }
      : null,
    handoff: handoffSummary(handoff),
    checks: checksSummary(checks),
    scan: scanSummary(scan),
    gateAfter: gateSummary(gateAfter),
    findingsAfter: findingsAfter
      ? {
          ok: findingsAfter.ok === true,
          source: findingsAfter.source ?? null,
          total: findingsAfter.total ?? 0,
          error: findingsAfter.error ?? null
        }
      : null,
    reporter: reporter
      ? { status: reporter.status, chars: String(reporter.output?.content ?? "").length, error: reporter.error ?? null }
      : null,
    reportPath: report?.path ?? null,
    reportBytes: report?.bytes ?? 0,
    memoryId: remembered?.id ?? null,
    error: output?.status === "succeeded" ? null : failedStep?.error ?? output?.statusReason ?? meta.error ?? "workflow failed",
    steps: stepStatuses(steps)
  };
}

function buildRunner(crew, onEvent) {
  return new AgentWorkflowRunner({
    runtime: crew.runtime,
    agents: crew.agents,
    journal: false,
    onEvent
  });
}

function finishCycle(config, meta, summary, logger) {
  writeJsonAtomic(join(meta.cycleDir, "summary.json"), summary);
  writeActivePointer(config, {
    runId: summary.runId,
    cycle: summary.cycle,
    cycleDir: meta.cycleDir,
    status: summary.ok ? "completed" : "failed",
    ok: summary.ok,
    error: summary.error,
    workflowRunId: summary.workflowRunId,
    reportPath: summary.reportPath
  });
  if (logger) {
    logger.record("cycle.completed", summary);
    logger.log("cycle", summary.ok ? "completed" : "failed", {
      runId: summary.runId,
      cycle: summary.cycle,
      status: summary.status,
      gateBefore: summary.gateBefore?.status ?? "n/a",
      gateAfter: summary.gateAfter?.status ?? "n/a",
      issue: summary.selection?.issue?.key ?? "none",
      report: summary.reportPath ?? "none",
      error: summary.error ?? ""
    });
  }
  return summary;
}

/**
 * Run one complete Night Shift cycle: Sonar + GitHub triage, Triage agent work
 * order, Tirion headless fix, checks, scan, gate verification, Reporter report.
 */
export async function runCycle(config, options = {}) {
  const runId = options.runId ?? makeId("run");
  const cycle = options.cycle ?? 1;
  const cycleDir = options.cycleDir ?? cycleDirFor(config, runId, cycle);
  const now = options.deps?.now ?? Date.now;
  ensureDir(cycleDir);
  const logger = options.logger ?? null;
  const input = {
    runId,
    cycle,
    request: options.request ?? config.request,
    branch: config.sonar.branch,
    date: new Date(now()).toISOString()
  };
  writeJsonAtomic(join(cycleDir, "meta.json"), { runId, cycle, input, startedAt: new Date(now()).toISOString() });
  writeActivePointer(config, {
    runId,
    cycle,
    cycleDir,
    status: "running",
    input,
    pid: process.pid,
    startedAt: new Date(now()).toISOString()
  });
  if (logger) {
    logger.log("cycle", "starting", {
      runId,
      cycle,
      model: config.model.mode,
      offline: config.offline,
      tirion: config.tirion.enabled,
      branch: config.sonar.branch
    });
  }

  const saver = createCheckpointSaver(cycleDir, { runId, cycle, input });
  const eventLogger = createEventLogger(logger);
  let crew;
  let output;
  let failure = null;
  try {
    crew = createCrew(config, options.deps ?? {});
    const runner = buildRunner(crew, async (event) => {
      saver(event);
      eventLogger(event);
    });
    output = await runner.run(crew.workflow, { input });
  } catch (error) {
    failure = error;
  }
  const summary = summarizeCycle(config, output, {
    runId,
    cycle,
    cycleDir,
    error: failure ? failure.message : null
  });
  if (logger && failure) logger.log("cycle", "error", { runId, cycle, error: failure.message });
  return finishCycle(config, metaFor(runId, cycle, cycleDir), summary, logger);
}

function metaFor(runId, cycle, cycleDir) {
  return { runId, cycle, cycleDir };
}

/** Locate the cycle a `resume` should continue. */
export function findResumeTarget(config, options = {}) {
  if (options.cycleDir) {
    const payload = readCheckpoint(options.cycleDir);
    if (!payload) return null;
    return {
      cycleDir: options.cycleDir,
      runId: payload.runId ?? options.runId ?? null,
      cycle: payload.cycle ?? options.cycle ?? null,
      payload
    };
  }
  const active = readActivePointer(config);
  if (active?.cycleDir && active.status !== "completed" && exists(join(active.cycleDir, "checkpoint.json"))) {
    const payload = readCheckpoint(active.cycleDir);
    if (payload && payload.checkpoint?.phase !== "finished") {
      return { cycleDir: active.cycleDir, runId: payload.runId ?? active.runId, cycle: payload.cycle ?? active.cycle, payload };
    }
  }
  const root = join(config.stateDir, "cycles");
  if (!exists(root)) return null;
  const candidates = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "checkpoint.json") candidates.push(full);
    }
  };
  walk(root);
  const scored = [];
  for (const file of candidates) {
    const payload = readJsonSafe(file, null);
    if (!payload?.checkpoint || payload.checkpoint.phase === "finished") continue;
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch (error) {
      mtime = 0;
    }
    scored.push({ file, payload, mtime });
  }
  scored.sort((a, b) => b.mtime - a.mtime);
  const best = scored[0];
  if (!best) return null;
  const cycleDir = best.file.slice(0, -"/checkpoint.json".length);
  return {
    cycleDir,
    runId: best.payload.runId ?? options.runId ?? null,
    cycle: best.payload.cycle ?? options.cycle ?? null,
    payload: best.payload
  };
}

/** Resume the interrupted cycle from its last atomic checkpoint. */
export async function resumeCycle(config, options = {}) {
  const logger = options.logger ?? null;
  const target = options.target ?? findResumeTarget(config, options);
  if (!target) {
    return {
      ok: false,
      status: "no_checkpoint",
      resumed: false,
      error: "no resumable checkpoint found"
    };
  }
  const payload = target.payload ?? readCheckpoint(target.cycleDir);
  const checkpoint = payload?.checkpoint;
  if (!checkpoint) {
    return { ok: false, status: "no_checkpoint", resumed: false, error: "checkpoint file is missing a checkpoint" };
  }
  const meta = {
    runId: options.runId ?? payload.runId ?? target.runId ?? makeId("run"),
    cycle: options.cycle ?? payload.cycle ?? target.cycle ?? 1,
    cycleDir: target.cycleDir
  };
  const input = checkpoint.state?.input ?? payload.input ?? {};
  const now = options.deps?.now ?? Date.now;
  writeActivePointer(config, {
    runId: meta.runId,
    cycle: meta.cycle,
    cycleDir: meta.cycleDir,
    status: "running",
    resumedAt: new Date(now()).toISOString()
  });
  if (logger) {
    logger.log("resume", "starting", {
      runId: meta.runId,
      cycle: meta.cycle,
      phase: checkpoint.phase,
      superstep: checkpoint.superstep,
      completed: checkpoint.completedNodeIds?.length ?? 0,
      next: (checkpoint.nextNodeIds ?? []).join(",")
    });
  }
  const saver = createCheckpointSaver(meta.cycleDir, { runId: meta.runId, cycle: meta.cycle, input });
  const eventLogger = createEventLogger(logger);
  let crew;
  let output;
  let failure = null;
  try {
    crew = createCrew(config, options.deps ?? {});
    const runner = buildRunner(crew, async (event) => {
      saver(event);
      eventLogger(event);
    });
    output = await runner.resume(crew.workflow, { input }, { checkpoint });
  } catch (error) {
    failure = error;
  }
  const summary = summarizeCycle(config, output, {
    runId: meta.runId,
    cycle: meta.cycle,
    cycleDir: meta.cycleDir,
    error: failure ? failure.message : null
  });
  summary.resumed = true;
  summary.resumedFrom = {
    phase: checkpoint.phase,
    superstep: checkpoint.superstep,
    completed: checkpoint.completedNodeIds?.length ?? 0,
    next: checkpoint.nextNodeIds ?? []
  };
  if (logger && failure) logger.log("resume", "error", { runId: meta.runId, cycle: meta.cycle, error: failure.message });
  return finishCycle(config, meta, summary, logger);
}
