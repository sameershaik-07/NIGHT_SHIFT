#!/usr/bin/env node
/**
 * Crash-and-resume demo for the Night Shift crew.
 *
 * A child process runs one offline scripted cycle whose Tirion stand-in hangs.
 * The parent kills the child with SIGKILL while `handoff_to_tirion` is in
 * flight, then resumes the same cycle from the last atomic checkpoint in a new
 * process. Tirion is called twice (hung once, finished on resume); completed
 * supersteps are not replayed and the workflow finishes with a report and one
 * memory episode.
 */
import { spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, REPO_ROOT } from "../src/config.mjs";
import { compactTimestamp, ensureDir, readJsonSafe, writeJsonAtomic } from "../src/fsutil.mjs";
import { SessionLogger } from "../src/logger.mjs";
import { resumeCycle, runCycle } from "../src/orchestrator.mjs";
import { runProcess } from "../src/process.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const FAKE_TIRION = resolve(dirname(SCRIPT), "fake-tirion.mjs");

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function readLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
}

function readJsonLines(file) {
  return readLines(file)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        return null;
      }
    })
    .filter((value) => value !== null);
}

function copyIfExists(source, target) {
  if (!existsSync(source)) return false;
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  return true;
}

function demoConfig(rootDir, fakeEnv = {}) {
  const inheritedMarker = process.env.NIGHT_SHIFT_FAKE_TIRION_DIR;
  const markerEnv = { ...(inheritedMarker ? { NIGHT_SHIFT_FAKE_TIRION_DIR: inheritedMarker } : {}), ...fakeEnv };
  return loadConfig(process.env, {
    rootDir,
    offline: true,
    modelMode: "scripted",
    tirionEnabled: true,
    runsDir: "runs",
    stateDir: ".omega/night-shift",
    reportsDir: "reports",
    tirion: {
      bin: FAKE_TIRION,
      timeoutSeconds: 45,
      allowNetwork: "",
      access: "workspace",
      permissionMode: "allow-and-record",
      env: markerEnv
    },
    checks: { disabled: true },
    sonar: { branch: "crash-demo" }
  });
}

async function runChild(workspaceDir) {
  const config = demoConfig(workspaceDir);
  const runDir = join(config.runsDir, "crash-demo");
  const logger = new SessionLogger(runDir, "crash-demo", { stdout: true });
  const summary = await runCycle(config, { runId: "crash-demo", cycle: 1, logger });
  if (!summary.ok) process.exitCode = 1;
}

async function git(cwd, args, allowFailure = false) {
  const result = await runProcess("git", args, { cwd, env: process.env, timeoutMs: 30_000 });
  if (!allowFailure && (result.code !== 0 || result.timedOut)) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.error || result.code}`);
  }
  return result;
}

async function prepareWorkspace(workspaceDir) {
  ensureDir(join(workspaceDir, "app"));
  writeFileSync(
    join(workspaceDir, "app", "service.js"),
    [
      "export function status() {",
      "  return { status: \"broken\", updatedBy: \"crash-demo\" };",
      "}",
      "",
      "if (import.meta.url === `file://${process.argv[1]}`) {",
      "  console.log(status().status);",
      "}",
      ""
    ].join("\n")
  );
  writeFileSync(join(workspaceDir, ".gitignore"), ".omega/\nruns/\nreports/\nnode_modules/\n*.tmp\n");
  await git(workspaceDir, ["init", "-q"]);
  await git(workspaceDir, ["config", "user.email", "crash-demo@example.invalid"]);
  await git(workspaceDir, ["config", "user.name", "Night Shift Crash Demo"]);
  await git(workspaceDir, ["add", "app/service.js", ".gitignore"]);
  await git(workspaceDir, ["commit", "-qm", "crash demo baseline"]);
}

async function waitForHangingTirion(callsFile, child, exited, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (readLines(callsFile).length > 0) return true;
    if (child.exitCode !== null || child.signalCode !== null) {
      const exit = await exited;
      throw new Error(`workflow child exited before hanging in Tirion (code=${exit.code}, signal=${exit.signal})`);
    }
    await sleep(25);
  }
  return false;
}

function markdownTimeline(timeline) {
  const lines = [
    "# Night Shift crash-and-resume demo",
    "",
    `- When: ${timeline.startedAt} → ${timeline.finishedAt}`,
    `- Workspace: temporary git repository (offline scripted mode, fake Tirion)`,
    `- Crash: killed by ${timeline.crash.signal} during handoff_to_tirion (child exit code ${timeline.crash.code})`,
    `- Checkpoint before crash: superstep ${timeline.preResume.checkpointSuperstep}, completed ${timeline.preResume.completedNodes}, next [${timeline.preResume.nextNodes.join(", ")}]`,
    `- Tirion calls: ${timeline.preResume.tirionCalls} before resume, ${timeline.resume.tirionCalls} after resume`,
    `- Resume: workflow ${timeline.resume.workflowStatus} in ${timeline.resume.resumedFromSuperstep}→${timeline.resume.finalSuperstep} supersteps; changed files [${timeline.resume.changedFiles.join(", ")}]`,
    `- Report written: ${timeline.resume.reportPath ?? "none"}`,
    `- Memory episode: ${timeline.resume.memoryId ?? "none"}`,
    "",
    "## Assertions",
    ""
  ];
  for (const [name, value] of Object.entries(timeline.assertions)) {
    lines.push(`- [${value ? "x" : " "}] ${name}`);
  }
  lines.push("", "Evidence files: `timeline.json`, `pre-crash.checkpoint.json`, `pre-crash.checkpoints.jsonl`, `final.checkpoint.json`, `final.checkpoints.jsonl`, `calls.jsonl`, `summary.json`, `report.md`, `resumed/run.log`.", "");
  return lines.join("\n");
}

export async function runCrashDemo(options = {}) {
  const startedAt = new Date();
  const evidenceDir = resolve(
    options.evidenceDir ?? join(REPO_ROOT, "runs", `crash-demo-${compactTimestamp(startedAt)}`)
  );
  ensureDir(evidenceDir);
  const demoRoot = mkdtempSync(join(tmpdir(), "night-shift-crash-"));
  const workspaceDir = join(demoRoot, "workspace");
  const markersDir = join(demoRoot, "markers");
  ensureDir(workspaceDir);
  ensureDir(markersDir);
  const hangTimeoutMs = options.hangTimeoutMs ?? 25_000;
  const callsFile = join(markersDir, "calls.jsonl");
  const childOut = join(demoRoot, "child.stdout.log");
  const childErr = join(demoRoot, "child.stderr.log");
  let timeline = null;

  try {
    await prepareWorkspace(workspaceDir);
    const outFd = openSync(childOut, "a");
    const errFd = openSync(childErr, "a");
    let child;
    try {
      child = spawn(process.execPath, [SCRIPT, "--run-child", workspaceDir], {
        cwd: REPO_ROOT,
        env: { ...process.env, NIGHT_SHIFT_FAKE_TIRION_DIR: markersDir },
        detached: true,
        stdio: ["ignore", outFd, errFd]
      });
    } finally {
      closeSync(outFd);
      closeSync(errFd);
    }
    const exited = new Promise((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
      child.once("error", (error) => resolveExit({ code: null, signal: null, error: error.message }));
    });

    const hanging = await waitForHangingTirion(callsFile, child, exited, hangTimeoutMs);
    if (!hanging) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        child.kill("SIGKILL");
      }
      const exit = await exited;
      throw new Error(`child never reached the hanging Tirion call (exit code=${exit.code}, signal=${exit.signal})`);
    }

    let crash;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      child.kill("SIGKILL");
    }
    crash = await Promise.race([
      exited,
      sleep(5_000).then(() => ({ code: child.exitCode, signal: child.signalCode, timedOut: true }))
    ]);

    const cycleDir = join(workspaceDir, ".omega", "night-shift", "cycles", "crash-demo", "cycle-001");
    const checkpointFile = join(cycleDir, "checkpoint.json");
    const checkpointsFile = join(cycleDir, "checkpoints.jsonl");
    const preCheckpoint = readJsonSafe(checkpointFile, null);
    const preCheckpointLines = readLines(checkpointsFile);
    const callsAtCrash = readJsonLines(callsFile);
    const reportsDir = join(workspaceDir, "reports");
    const reportsBefore = existsSync(reportsDir) ? readdirSync(reportsDir) : [];

    copyIfExists(checkpointFile, join(evidenceDir, "pre-crash.checkpoint.json"));
    copyIfExists(checkpointsFile, join(evidenceDir, "pre-crash.checkpoints.jsonl"));
    copyIfExists(callsFile, join(evidenceDir, "pre-crash.calls.jsonl"));
    copyIfExists(join(workspaceDir, "runs", "crash-demo", "run.log"), join(evidenceDir, "pre-crash.run.log"));
    copyIfExists(childOut, join(evidenceDir, "child.stdout.log"));
    copyIfExists(childErr, join(evidenceDir, "child.stderr.log"));

    if (!preCheckpoint?.checkpoint) {
      throw new Error("no checkpoint was persisted before the crash");
    }

    const resumeDir = join(evidenceDir, "resumed");
    const resumeLogger = new SessionLogger(resumeDir, "crash-demo-resume", { stdout: false });
    const config = demoConfig(workspaceDir, { NIGHT_SHIFT_FAKE_TIRION_DIR: markersDir });
    const resumed = await resumeCycle(config, { logger: resumeLogger });

    const finalCheckpoint = readJsonSafe(checkpointFile, null);
    const finalCheckpointLines = readLines(checkpointsFile);
    const appendedCheckpoints = finalCheckpointLines.slice(preCheckpointLines.length).map((line) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        return null;
      }
    });
    const appendedSupersteps = appendedCheckpoints
      .filter((entry) => entry !== null)
      .map((entry) => entry.superstep);
    const callsAfter = readJsonLines(callsFile);
    const reportPath = resumed.reportPath && existsSync(resumed.reportPath) ? resumed.reportPath : null;
    const serviceSource = readFileSync(join(workspaceDir, "app", "service.js"), "utf8");
    const diff = await git(workspaceDir, ["diff", "--no-color"], true);
    const resumedFromSuperstep = resumed.resumedFrom?.superstep ?? -1;
    const appendedOnlyAfterCheckpoint =
      appendedSupersteps.length > 0 && appendedSupersteps.every((step) => step > resumedFromSuperstep);
    const assertions = {
      crashedBySigkill: crash?.signal === "SIGKILL",
      checkpointPersistedBeforeCrash: Boolean(preCheckpoint?.checkpoint?.id),
      noReportBeforeResume: reportsBefore.length === 0,
      tirionCalledOnceBeforeCrash: callsAtCrash.length === 1,
      tirionCalledAgainOnResume: callsAfter.length === 2,
      resumedWorkflowSucceeded: resumed.ok === true && resumed.status === "succeeded",
      resumedFromSameCycle: resumed.runId === preCheckpoint.runId && resumed.cycle === preCheckpoint.cycle,
      completedSuperstepsNotReplayed: appendedOnlyAfterCheckpoint,
      handoffAppliedChange: resumed.handoff?.ok === true && resumed.handoff?.changed === true && resumed.handoff?.changedCount >= 1,
      changedFileIsService: (resumed.handoff?.changedFiles ?? []).includes("app/service.js"),
      serviceIsFixed: serviceSource.includes("status: \"fixed\""),
      reportWrittenAfterResume: reportPath !== null && reportPath.endsWith(".md"),
      memoryEpisodeWrittenOnce: typeof resumed.memoryId === "string" && resumed.memoryId.length > 0,
      finalCheckpointFinished: finalCheckpoint?.checkpoint?.phase === "finished"
    };
    const ok = Object.values(assertions).every(Boolean);

    copyIfExists(checkpointFile, join(evidenceDir, "final.checkpoint.json"));
    copyIfExists(checkpointsFile, join(evidenceDir, "final.checkpoints.jsonl"));
    copyIfExists(callsFile, join(evidenceDir, "calls.jsonl"));
    copyIfExists(join(cycleDir, "summary.json"), join(evidenceDir, "summary.json"));
    if (reportPath) copyIfExists(reportPath, join(evidenceDir, "report.md"));
    copyIfExists(join(resumeDir, "run.log"), join(evidenceDir, "resume.run.log"));
    writeFileSync(join(evidenceDir, "workspace-diff.txt"), `${diff.stdout ?? ""}`);
    writeFileSync(
      join(evidenceDir, "workspace-service.js"),
      serviceSource
    );

    timeline = {
      ok,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      evidenceDir,
      crash: { code: crash?.code ?? null, signal: crash?.signal ?? null },
      preResume: {
        checkpointId: preCheckpoint.checkpoint.id,
        checkpointPhase: preCheckpoint.checkpoint.phase,
        checkpointSuperstep: preCheckpoint.checkpoint.superstep,
        completedNodes: preCheckpoint.checkpoint.completedNodeIds?.length ?? 0,
        completedNodeIds: preCheckpoint.checkpoint.completedNodeIds ?? [],
        nextNodes: preCheckpoint.checkpoint.nextNodeIds ?? [],
        checkpointLines: preCheckpointLines.length,
        tirionCalls: callsAtCrash.length
      },
      resume: {
        resumedFromSuperstep,
        resumedFromPhase: resumed.resumedFrom?.phase ?? null,
        workflowStatus: resumed.status,
        ok: resumed.ok,
        workflowRunId: resumed.workflowRunId,
        finalSuperstep: finalCheckpoint?.checkpoint?.superstep ?? null,
        appendedCheckpointSupersteps: appendedSupersteps,
        tirionCalls: callsAfter.length,
        changedFiles: resumed.handoff?.changedFiles ?? [],
        handoffDurationSeconds: resumed.handoff?.durationSeconds ?? null,
        reportPath: resumed.reportPath ?? null,
        memoryId: resumed.memoryId ?? null,
        error: resumed.error ?? null
      },
      assertions
    };
    writeJsonAtomic(join(evidenceDir, "timeline.json"), timeline);
    writeFileSync(join(evidenceDir, "crash-demo.md"), markdownTimeline(timeline));
    return timeline;
  } catch (error) {
    copyIfExists(childOut, join(evidenceDir, "child.stdout.log"));
    copyIfExists(childErr, join(evidenceDir, "child.stderr.log"));
    throw error;
  } finally {
    if (options.keepWorkspace !== true) {
      try {
        rmSync(demoRoot, { recursive: true, force: true });
      } catch (error) {
        // Best-effort cleanup of the temporary demo workspace only.
      }
    } else {
      writeJsonAtomic(join(evidenceDir, "workspace-path.json"), { workspaceDir, demoRoot });
    }
  }
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : null;
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT) {
  if (process.argv[2] === "--run-child") {
    const workspaceDir = process.argv[3];
    try {
      await runChild(workspaceDir);
    } catch (error) {
      process.stderr.write(`crash-demo child failed: ${error.message}\n`);
      process.exitCode = 1;
    }
  } else {
    try {
      const timeline = await runCrashDemo({
        evidenceDir: argValue("--evidence-dir") ?? undefined,
        keepWorkspace: process.argv.includes("--keep-workspace"),
        hangTimeoutMs: argValue("--hang-timeout-ms") ? Number(argValue("--hang-timeout-ms")) : undefined
      });
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: timeline.ok,
            evidenceDir: timeline.evidenceDir,
            crash: timeline.crash,
            tirionCalls: timeline.resume.tirionCalls,
            resumedFromSuperstep: timeline.resume.resumedFromSuperstep,
            assertions: timeline.assertions
          },
          null,
          2
        )}\n`
      );
      if (!timeline.ok) process.exitCode = 1;
    } catch (error) {
      process.stderr.write(`crash demo failed: ${error.message}\n`);
      process.exitCode = 1;
    }
  }
}
