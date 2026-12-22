import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SessionLogger } from "./logger.mjs";
import { ensureDir, makeId, writeJsonAtomic } from "./fsutil.mjs";
import { runCycle as defaultRunCycle } from "./orchestrator.mjs";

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

/**
 * Run the Night Shift crew unattended for `durationSeconds` (default 8h),
 * starting one cycle every `cycleSeconds`, with a heartbeat and status file
 * updated while it waits. Survives individual cycle failures and keeps going.
 */
export async function runOvernight(config, options = {}) {
  const hours = options.hours ?? config.overnight?.hours ?? 8;
  const durationSeconds = options.durationSeconds ?? hours * 3600;
  const durationMs = durationSeconds * 1000;
  const cycleSeconds = options.cycleSeconds ?? config.cycleSeconds ?? 900;
  const heartbeatSeconds = options.heartbeatSeconds ?? config.heartbeatSeconds ?? 300;
  const maxCycles = options.maxCycles ?? Number.POSITIVE_INFINITY;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  const runCycleImpl = options.runCycleImpl ?? defaultRunCycle;
  const runId = options.runId ?? makeId("night");
  const runDir = join(config.runsDir, runId);
  ensureDir(runDir);
  const logger = options.logger ?? new SessionLogger(runDir, runId, { stdout: options.stdout ?? true, now: () => new Date(now()) });
  const startMs = now();
  const deadlineMs = startMs + durationMs;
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

  const status = {
    runId,
    pid: process.pid,
    status: "running",
    startedAt: iso(startMs),
    deadlineAt: iso(deadlineMs),
    plannedDurationSeconds: durationSeconds,
    updatedAt: iso(startMs),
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
  const statusPath = join(runDir, "status.json");
  const updateStatus = (patch) => {
    Object.assign(status, patch, { updatedAt: iso(now()) });
    writeJsonAtomic(statusPath, status);
    return status;
  };
  updateStatus({});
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

  let beats = 0;
  let lastBeatMs = startMs;
  const digestList = [];
  let reportPath = null;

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

  try {
    while (!stopRequested && status.cyclesStarted < maxCycles) {
      if (status.cyclesStarted > 0 && now() - startMs >= durationMs) break;
      const cycle = status.cyclesStarted + 1;
      status.cyclesStarted = cycle;
      updateStatus({ currentCycle: cycle, nextCycleAt: null });
      logger.log("overnight", "cycle.start", { runId, cycle });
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
      if (status.cyclesStarted >= maxCycles) break;
      const nextAt = Math.min(now() + cycleMs, deadlineMs);
      if (nextAt > now()) {
        updateStatus({ nextCycleAt: iso(nextAt) });
        await waitUntil(nextAt);
      }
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
