import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionLogger } from "./logger.mjs";
import { ensureDir, makeId, readJsonSafe, writeJsonAtomic } from "./fsutil.mjs";
import {
  cycleDirFor,
  readActivePointer,
  readCheckpoint,
  resumeCycle as defaultResumeCycle,
  runCycle as defaultRunCycle
} from "./orchestrator.mjs";

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function secondsBetween(startMs, endMs) {
  return Number(((endMs - startMs) / 1000).toFixed(3));
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function cycleDigest(summary, cycle) {
  return {
    cycle,
    ok: summary?.ok === true,
    status: summary?.status ?? "error",
    issueKey: summary?.selection?.issue?.key ?? null,
    handoff: {
      ok: summary?.handoff?.ok === true,
      skipped: summary?.handoff?.skipped === true,
      changedCount: summary?.handoff?.changedCount ?? 0,
      error: summary?.handoff?.error ?? null
    },
    checks: {
      ok: summary?.checks?.ok === true,
      skipped: summary?.checks?.skipped === true,
      error: summary?.checks?.error ?? null
    },
    gateBefore: summary?.gateBefore?.status ?? null,
    gateAfter: summary?.gateAfter?.status ?? null,
    findingsAfter: summary?.findingsAfter?.total ?? null,
    reportPath: summary?.reportPath ?? null,
    error: summary?.error ?? null
  };
}

function normalizeDigest(event) {
  if (!event || typeof event !== "object") return null;
  return {
    cycle: event.cycle ?? null,
    ok: event.ok === true,
    status: event.status ?? "error",
    issueKey: event.issueKey ?? null,
    handoff: event.handoff ?? null,
    checks: event.checks ?? null,
    gateBefore: event.gateBefore ?? null,
    gateAfter: event.gateAfter ?? null,
    findingsAfter: event.findingsAfter ?? null,
    reportPath: event.reportPath ?? null,
    error: event.error ?? null
  };
}

/** Rebuild prior cycle digests from the append-only events log after a restart. */
function readCycleDigests(eventsPath) {
  if (!existsSync(eventsPath)) return [];
  try {
    return readFileSync(eventsPath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter((event) => event?.kind === "cycle.summary")
      .map(normalizeDigest)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readExistingRun(config, runId) {
  if (!runId) throw new Error("overnight --resume requires a run ID");
  const runDir = join(config.runsDir, runId);
  const existing = readJsonSafe(join(runDir, "status.json"), null);
  if (!existing) throw new Error(`No overnight status found for run ${runId}`);
  if (existing.status === "completed") {
    const overview = readJsonSafe(join(runDir, "overview.json"), null);
    if (overview) return { runId, runDir, existing, overview };
    throw new Error(`Run ${runId} is completed but overview.json is missing`);
  }
  if (existing.status !== "running") {
    throw new Error(`Cannot resume overnight run ${runId} with status ${existing.status}`);
  }
  return { runId, runDir, existing, overview: null };
}

/**
 * Run the Night Shift crew unattended for `durationSeconds` (default 8h),
 * starting one cycle every `cycleSeconds`, with a heartbeat and status file
 * updated while it waits. Survives individual cycle failures and keeps going.
 *
 * With `resume: true` and an existing `runId`, it restores the run state and
 * resumes an interrupted cycle from its Omega checkpoint instead of starting
 * the night over. The original start time and deadline are preserved.
 */
export async function runOvernight(config, options = {}) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  const runCycleImpl = options.runCycleImpl ?? defaultRunCycle;
  const resumeCycleImpl = options.resumeCycleImpl ?? defaultResumeCycle;
  const resumed = options.resume === true;
  const resumeState = resumed ? readExistingRun(config, options.runId) : null;
  if (resumeState?.overview) return resumeState.overview;
  const existing = resumeState?.existing ?? null;
  const runId = options.runId ?? makeId("night");
  const runDir = resumeState?.runDir ?? join(config.runsDir, runId);
  ensureDir(runDir);
  const logger = options.logger ?? new SessionLogger(runDir, runId, { stdout: options.stdout ?? true, now: () => new Date(now()) });

  const hours = existing ? (existing.plannedDurationSeconds ?? 0) / 3600 : options.hours ?? config.overnight?.hours ?? 8;
  const durationSeconds = existing ? existing.plannedDurationSeconds : options.durationSeconds ?? hours * 3600;
  const durationMs = durationSeconds * 1000;
  const cycleSeconds = options.cycleSeconds ?? existing?.cycleSeconds ?? config.cycleSeconds ?? 900;
  const heartbeatSeconds = options.heartbeatSeconds ?? existing?.heartbeatSeconds ?? config.heartbeatSeconds ?? 300;
  const maxCycles = options.maxCycles ?? Number.POSITIVE_INFINITY;
  const startMs = existing ? Date.parse(existing.startedAt) : now();
  const deadlineMs = existing ? Date.parse(existing.deadlineAt) : startMs + durationMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(deadlineMs)) {
    throw new Error(`Overnight run ${runId} has invalid start/deadline timestamps`);
  }
  const cycleMs = Math.max(0, cycleSeconds * 1000);
  const heartbeatMs = Math.max(1, heartbeatSeconds * 1000);
  const manageSignals = options.manageSignals === true;
  let stopRequested = false;
  let stopSignal = null;

  const stopHandlers = new Map();
  const onSignal = (signal) => {
    if (stopRequested) return;
    stopRequested = true;
    stopSignal = signal;
    logger.log("overnight", "stop.requested", { signal });
  };
  const installSignal = (signal) => {
    const handler = () => onSignal(signal);
    stopHandlers.set(signal, handler);
    process.on(signal, handler);
  };
  if (manageSignals) {
    installSignal("SIGINT");
    installSignal("SIGTERM");
  }

  const initialStatus = {
    runId,
    pid: process.pid,
    status: "running",
    startedAt: iso(startMs),
    deadlineAt: iso(deadlineMs),
    plannedDurationSeconds: durationSeconds,
    updatedAt: iso(now()),
    model: config.model.mode,
    offline: config.offline === true,
    branch: config.sonar.branch,
    cycleSeconds,
    heartbeatSeconds,
    cyclesStarted: 0,
    cyclesCompleted: 0,
    cyclesFailed: 0,
    currentCycle: null,
    lastCycle: null,
    nextCycleAt: null,
    lastHeartbeatAt: null,
    beats: 0,
    runDir,
    logPath: logger.logPath,
    eventsPath: logger.eventsPath
  };
  const status = existing
    ? {
        ...initialStatus,
        ...existing,
        pid: process.pid,
        status: "running",
        model: config.model.mode,
        offline: config.offline === true,
        branch: config.sonar.branch,
        cycleSeconds,
        heartbeatSeconds,
        runDir,
        logPath: logger.logPath,
        eventsPath: logger.eventsPath,
        updatedAt: iso(now())
      }
    : initialStatus;
  const statusPath = join(runDir, "status.json");
  const updateStatus = (patch) => {
    Object.assign(status, patch, { updatedAt: iso(now()) });
    writeJsonAtomic(statusPath, status);
    return status;
  };
  updateStatus(existing ? { resumedAt: iso(now()) } : {});
  if (existing) {
    logger.record("overnight.resumed", {
      runId,
      resumedAt: iso(now()),
      elapsedSeconds: secondsBetween(startMs, now()),
      startedAt: status.startedAt,
      deadlineAt: status.deadlineAt,
      plannedDurationSeconds: durationSeconds,
      cyclesStarted: status.cyclesStarted,
      cyclesCompleted: status.cyclesCompleted,
      cyclesFailed: status.cyclesFailed,
      beats: status.beats ?? 0,
      pid: process.pid,
      model: config.model.mode,
      modelName: config.model.name
    });
    logger.log("overnight", "resumed", {
      runId,
      elapsedSeconds: secondsBetween(startMs, now()),
      deadlineAt: status.deadlineAt,
      cyclesStarted: status.cyclesStarted,
      cyclesCompleted: status.cyclesCompleted,
      beats: status.beats ?? 0,
      pid: process.pid,
      model: config.model.mode,
      modelName: config.model.name
    });
  } else {
    logger.record("overnight.started", {
      runId,
      startedAt: status.startedAt,
      deadlineAt: status.deadlineAt,
      durationSeconds,
      cycleSeconds,
      heartbeatSeconds,
      model: config.model.mode,
      offline: config.offline === true,
      branch: config.sonar.branch
    });
    logger.log("overnight", "starting", {
      runId,
      hours,
      durationSeconds,
      cycleSeconds,
      heartbeatSeconds,
      model: config.model.mode,
      offline: config.offline === true,
      branch: config.sonar.branch
    });
  }

  let beats = status.beats ?? 0;
  let lastBeatMs = now();
  const digestList = existing ? readCycleDigests(logger.eventsPath) : [];
  let reportPath = existing?.reportPath ?? (existsSync(join(runDir, "report.md")) ? join(runDir, "report.md") : null);

  const emitHeartbeat = (atMs) => {
    beats += 1;
    lastBeatMs = atMs;
    const elapsed = secondsBetween(startMs, atMs);
    const progress = durationSeconds > 0 ? Math.min(100, Math.round((elapsed / durationSeconds) * 1000) / 10) : 100;
    logger.log("heartbeat", "alive", {
      runId,
      elapsedSeconds: elapsed,
      progressPercent: progress,
      cyclesCompleted: status.cyclesCompleted,
      cyclesFailed: status.cyclesFailed,
      beats
    });
    updateStatus({ lastHeartbeatAt: iso(atMs), beats });
  };

  const waitUntil = async (targetMs) => {
    let sleptOnce = false;
    while (!stopRequested && now() < targetMs) {
      const current = now();
      const left = targetMs - current;
      const beatLeft = Math.max(1, heartbeatMs - (current - lastBeatMs));
      const cap = manageSignals ? 1000 : left;
      const chunk = Math.max(1, Math.min(left, beatLeft, cap));
      const before = now();
      await sleep(chunk);
      const after = now();
      if (after <= before) {
        // A sleep that does not advance time would spin forever; stop the wait.
        break;
      }
      sleptOnce = true;
      if (after - lastBeatMs >= heartbeatMs || after >= targetMs) {
        emitHeartbeat(Math.min(after, targetMs));
      }
    }
    return sleptOnce;
  };

  const applyCycleSummary = (summary, cycle) => {
    if (summary?.ok) status.cyclesCompleted += 1;
    else status.cyclesFailed += 1;
    const digest = cycleDigest(summary, cycle);
    digestList.push(digest);
    if (summary?.reportPath && existsSync(summary.reportPath)) {
      try {
        const reportsDir = ensureDir(join(runDir, "reports"));
        const padded = String(cycle).padStart(3, "0");
        copyFileSync(summary.reportPath, join(reportsDir, `cycle-${padded}.md`));
        copyFileSync(summary.reportPath, join(runDir, "report.md"));
        reportPath = join(runDir, "report.md");
      } catch (error) {
        logger.log("overnight", "report.copy.failed", { cycle, error: error.message });
      }
    }
    logger.record("cycle.summary", digest);
    logger.log("overnight", "cycle.end", {
      runId,
      cycle,
      ok: digest.ok,
      status: digest.status,
      issue: digest.issueKey ?? "none",
      gateBefore: digest.gateBefore ?? "n/a",
      gateAfter: digest.gateAfter ?? "n/a",
      cyclesCompleted: status.cyclesCompleted,
      cyclesFailed: status.cyclesFailed
    });
    updateStatus({
      currentCycle: null,
      lastCycleAt: iso(now()),
      lastCycle: digest,
      reportPath
    });
    return digest;
  };

  const waitForNextCycle = async () => {
    if (stopRequested || status.cyclesStarted >= maxCycles) return;
    const nextAt = Math.min(now() + cycleMs, deadlineMs);
    if (nextAt > now()) {
      updateStatus({ nextCycleAt: iso(nextAt) });
      await waitUntil(nextAt);
    }
  };

  const runFreshCycle = async (cycle) => {
    let summary;
    try {
      summary = await runCycleImpl(config, {
        runId,
        cycle,
        request: config.request,
        logger,
        deps: options.deps
      });
    } catch (error) {
      summary = { ok: false, runId, cycle, status: "error", error: error.message };
      logger.log("overnight", "cycle.error", { cycle, error: error.message });
    }
    return applyCycleSummary(summary, cycle);
  };

  try {
    if (existing) {
      const active = readActivePointer(config);
      const activeCycle = active?.runId === runId && active?.status === "running" && Number(active.cycle) > 0 ? Number(active.cycle) : null;
      const candidateCycle = activeCycle ?? (Number(status.currentCycle) > 0 ? Number(status.currentCycle) : null);
      if (candidateCycle) {
        const cycleDir = active?.runId === runId && active?.cycleDir && Number(active.cycle) === candidateCycle
          ? active.cycleDir
          : cycleDirFor(config, runId, candidateCycle);
        const payload = readCheckpoint(cycleDir);
        const checkpoint = payload?.checkpoint ?? null;
        if (checkpoint && checkpoint.phase !== "finished") {
          const target = { cycleDir, runId, cycle: candidateCycle, payload };
          logger.record("cycle.resumed", {
            cycle: candidateCycle,
            cycleDir,
            phase: checkpoint.phase ?? null,
            superstep: checkpoint.superstep ?? null,
            completed: checkpoint.completedNodeIds ?? [],
            next: checkpoint.nextNodeIds ?? []
          });
          logger.log("overnight", "cycle.resume", {
            runId,
            cycle: candidateCycle,
            phase: checkpoint.phase ?? "",
            superstep: checkpoint.superstep ?? "",
            completed: checkpoint.completedNodeIds?.length ?? 0,
            next: (checkpoint.nextNodeIds ?? []).join(",")
          });
          let summary;
          try {
            summary = await resumeCycleImpl(config, { target, logger });
          } catch (error) {
            summary = { ok: false, runId, cycle: candidateCycle, status: "error", error: error.message, resumed: true };
            logger.log("overnight", "cycle.resume.error", { cycle: candidateCycle, error: error.message });
          }
          applyCycleSummary(summary, candidateCycle);
          logger.log("overnight", "cycle.resumed.end", {
            runId,
            cycle: candidateCycle,
            ok: summary?.ok === true,
            status: summary?.status ?? "error",
            gateAfter: summary?.gateAfter?.status ?? "n/a",
            issue: summary?.selection?.issue?.key ?? "none"
          });
          await waitForNextCycle();
        } else if (!checkpoint && active?.status === "running" && Number(active.cycle) === candidateCycle) {
          logger.log("overnight", "cycle.restart", { runId, cycle: candidateCycle, reason: "no checkpoint yet" });
          updateStatus({ currentCycle: candidateCycle, nextCycleAt: null });
          await runFreshCycle(candidateCycle);
          await waitForNextCycle();
        } else {
          logger.log("overnight", "resume.skip_cycle", {
            runId,
            cycle: candidateCycle,
            reason: checkpoint ? "checkpoint_finished" : "no_pending_work"
          });
          updateStatus({ currentCycle: null });
        }
      }
    }

    while (!stopRequested && status.cyclesStarted < maxCycles) {
      if (status.cyclesStarted > 0 && now() - startMs >= durationMs) break;
      const cycle = status.cyclesStarted + 1;
      status.cyclesStarted = cycle;
      updateStatus({ currentCycle: cycle, nextCycleAt: null });
      logger.log("overnight", "cycle.start", { runId, cycle });
      await runFreshCycle(cycle);
      if (status.cyclesStarted >= maxCycles) break;
      await waitForNextCycle();
    }
  } finally {
    if (manageSignals) {
      for (const [signal, handler] of stopHandlers) process.removeListener(signal, handler);
    }
  }

  const endedMs = now();
  const elapsedSeconds = secondsBetween(startMs, endedMs);
  const finalStatus = stopRequested ? "stopped" : "completed";
  const finished = {
    ok: finalStatus === "completed" && status.cyclesCompleted > 0,
    runId,
    status: finalStatus,
    resumed: resumed || Boolean(status.resumedAt),
    stopSignal,
    startedAt: iso(startMs),
    endedAt: iso(endedMs),
    plannedDurationSeconds: durationSeconds,
    elapsedSeconds,
    elapsedHours: Number((elapsedSeconds / 3600).toFixed(4)),
    cyclesStarted: status.cyclesStarted,
    cyclesCompleted: status.cyclesCompleted,
    cyclesFailed: status.cyclesFailed,
    beats,
    runDir,
    logPath: logger.logPath,
    eventsPath: logger.eventsPath,
    statusPath,
    reportPath,
    cycles: digestList
  };
  writeJsonAtomic(join(runDir, "overview.json"), finished);
  updateStatus({
    status: finalStatus,
    ok: finished.ok,
    endedAt: finished.endedAt,
    elapsedSeconds,
    cyclesCompleted: finished.cyclesCompleted,
    cyclesFailed: finished.cyclesFailed,
    reportPath: finished.reportPath,
    currentCycle: null,
    nextCycleAt: null
  });
  logger.record("overnight.finished", {
    runId,
    status: finalStatus,
    stopSignal,
    elapsedSeconds,
    cyclesStarted: finished.cyclesStarted,
    cyclesCompleted: finished.cyclesCompleted,
    cyclesFailed: finished.cyclesFailed,
    beats
  });
  logger.log("overnight", finalStatus === "completed" ? "completed" : "stopped", {
    runId,
    elapsedSeconds,
    elapsedHours: finished.elapsedHours,
    cyclesStarted: finished.cyclesStarted,
    cyclesCompleted: finished.cyclesCompleted,
    cyclesFailed: finished.cyclesFailed,
    beats,
    report: reportPath ?? "none"
  });
  return finished;
}
