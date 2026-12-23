#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnv } from "./env.mjs";
import { loadConfig, REPO_ROOT } from "./config.mjs";
import { SessionLogger } from "./logger.mjs";
import { ensureDir, makeId, readJsonSafe, writeJsonAtomic } from "./fsutil.mjs";
import { findResumeTarget, readActivePointer, resumeCycle, runCycle } from "./orchestrator.mjs";
import { runOvernight } from "./overnight.mjs";

const USAGE = `Night Shift crew CLI

Usage:
  npm start -- [--request "..."] [--cycle N] [--quiet] [--json]
  npm run resume -- [--dir <cycleDir>] [--quiet]
  npm run overnight -- [--hours 8] [--duration-seconds N] [--cycle-seconds N]
                       [--heartbeat-seconds N] [--max-cycles N] [--run-id ID] [--quiet]
  npm run overnight -- --resume --run-id ID   (resume after a crash or reboot)
  npm run report -- [--print] [--path <file>]
  npm run status
  npm run list

Environment: copy .env.example to .env. Live mode uses OPENCODE_API_KEY,
SONAR_TOKEN and Tirion headless; NIGHT_SHIFT_MODEL=openai-compatible can point
at a local/remote OpenAI-compatible server; without credentials the crew falls
back to the deterministic scripted model and offline sample data.
`;

export function parseArgs(argv = []) {
  const [command = "help", ...rest] = argv;
  const flags = {};
  const positionals = [];
  const booleanFlags = new Set(["quiet", "json", "print", "resume"]);
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    if (equals > 2) {
      flags[arg.slice(2, equals)] = arg.slice(equals + 1);
      continue;
    }
    const key = arg.slice(2);
    if (booleanFlags.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = rest[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags, positionals };
}

function numberFlag(flags, name) {
  if (flags[name] === undefined) return undefined;
  const value = Number(flags[name]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a non-negative number`);
  return value;
}

function newestRun(config) {
  if (!existsSync(config.runsDir)) return null;
  const entries = readdirSync(config.runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = join(config.runsDir, entry.name);
      const status = readJsonSafe(join(dir, "status.json"), null);
      return { dir, name: entry.name, status };
    })
    .sort((a, b) => String(b.status?.startedAt ?? b.name).localeCompare(String(a.status?.startedAt ?? a.name)));
  return entries[0] ?? null;
}

function latestReportPath(config) {
  if (!existsSync(config.reportsDir)) return null;
  const files = readdirSync(config.reportsDir)
    .filter((name) => /^morning-.*\.md$/.test(name))
    .sort((left, right) => left.localeCompare(right));
  const latest = files.at(-1);
  return latest ? join(config.reportsDir, latest) : null;
}

function printSummary(summary) {
  const issue = summary.selection?.issue?.key ?? "none";
  const before = summary.gateBefore?.status ?? "n/a";
  const after = summary.gateAfter?.status ?? "n/a";
  process.stdout.write(
    `${summary.ok ? "succeeded" : "failed"} run=${summary.runId} cycle=${summary.cycle} issue=${issue} gate=${before}->${after} report=${summary.reportPath ?? "none"}\n`
  );
}

async function commandStart(config, flags) {
  const runId = typeof flags["run-id"] === "string" ? flags["run-id"] : makeId("run");
  const cycle = numberFlag(flags, "cycle");
  const runDir = ensureDir(join(config.runsDir, runId));
  const logger = new SessionLogger(runDir, runId, { stdout: flags.quiet !== true });
  const summary = await runCycle(config, {
    runId,
    cycle: cycle && cycle >= 1 ? Math.floor(cycle) : 1,
    request: typeof flags.request === "string" ? flags.request : undefined,
    logger
  });
  writeJsonAtomic(join(runDir, "summary.json"), summary);
  if (flags.json === true) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else printSummary(summary);
  return summary.ok ? 0 : 1;
}

async function commandResume(config, flags) {
  const target = findResumeTarget(config, typeof flags.dir === "string" ? { cycleDir: resolve(flags.dir) } : {});
  if (!target) {
    process.stderr.write("No resumable checkpoint found.\n");
    return 1;
  }
  const runId = target.runId ?? makeId("resume");
  const runDir = ensureDir(join(config.runsDir, runId));
  const logger = new SessionLogger(runDir, runId, { stdout: flags.quiet !== true });
  const summary = await resumeCycle(config, { target, logger });
  writeJsonAtomic(join(runDir, "resume-summary.json"), summary);
  if (flags.json === true) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else printSummary(summary);
  return summary.ok ? 0 : 1;
}

async function commandOvernight(config, flags) {
  const options = {
    stdout: flags.quiet !== true,
    manageSignals: true
  };
  if (flags.resume === true) {
    if (typeof flags["run-id"] !== "string") {
      process.stderr.write("overnight --resume requires --run-id <ID>.\n");
      return 1;
    }
    options.resume = true;
    options.runId = flags["run-id"];
  }
  const hours = numberFlag(flags, "hours");
  if (hours !== undefined) options.hours = hours;
  const durationSeconds = numberFlag(flags, "duration-seconds");
  if (durationSeconds !== undefined) options.durationSeconds = durationSeconds;
  const cycleSeconds = numberFlag(flags, "cycle-seconds");
  if (cycleSeconds !== undefined) options.cycleSeconds = cycleSeconds;
  const heartbeatSeconds = numberFlag(flags, "heartbeat-seconds");
  if (heartbeatSeconds !== undefined) options.heartbeatSeconds = heartbeatSeconds;
  const maxCycles = numberFlag(flags, "max-cycles");
  if (maxCycles !== undefined) options.maxCycles = maxCycles;
  if (typeof flags["run-id"] === "string") options.runId = flags["run-id"];
  const finished = await runOvernight(config, options);
  if (flags.json === true) process.stdout.write(`${JSON.stringify(finished, null, 2)}\n`);
  else {
    process.stdout.write(
      `overnight ${finished.status} run=${finished.runId} elapsed=${finished.elapsedSeconds}s cycles=${finished.cyclesCompleted}/${finished.cyclesStarted} log=${finished.logPath}\n`
    );
  }
  return finished.ok ? 0 : 1;
}

function commandReport(config, flags) {
  const path = typeof flags.path === "string" ? resolve(flags.path) : latestReportPath(config);
  if (!path || !existsSync(path)) {
    process.stderr.write("No morning report found yet.\n");
    return 1;
  }
  const text = readFileSync(path, "utf8");
  if (flags.print === true) process.stdout.write(text);
  else process.stdout.write(`${path}\n\n${text}`);
  return 0;
}

function commandStatus(config) {
  const active = readActivePointer(config);
  const latest = newestRun(config);
  process.stdout.write(
    `${JSON.stringify(
      {
        active,
        latestRun: latest ? { name: latest.name, dir: latest.dir, status: latest.status } : null
      },
      null,
      2
    )}\n`
  );
  return 0;
}

function commandList(config) {
  const runs = [];
  if (existsSync(config.runsDir)) {
    for (const entry of readdirSync(config.runsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(config.runsDir, entry.name);
      const status = readJsonSafe(join(dir, "status.json"), null);
      const overview = readJsonSafe(join(dir, "overview.json"), null);
      let cycles = null;
      if (overview) cycles = `${overview.cyclesCompleted}/${overview.cyclesStarted}`;
      else if (status?.currentCycle) cycles = `cycle ${status.currentCycle}`;
      runs.push({
        runId: entry.name,
        kind: overview ? "overnight" : "single",
        status: status?.status ?? overview?.status ?? "unknown",
        startedAt: status?.startedAt ?? overview?.startedAt ?? null,
        cycles
      });
    }
  }
  runs.sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
  process.stdout.write(`${JSON.stringify(runs, null, 2)}\n`);
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  loadDotEnv(join(REPO_ROOT, ".env"));
  const config = loadConfig(process.env);
  const { command, flags } = parseArgs(argv);
  try {
    switch (command) {
      case "start":
        return await commandStart(config, flags);
      case "resume":
        return await commandResume(config, flags);
      case "overnight":
        return await commandOvernight(config, flags);
      case "report":
        return commandReport(config, flags);
      case "status":
        return commandStatus(config);
      case "list":
        return commandList(config);
      case "help":
      case "--help":
      case "-h":
        process.stdout.write(USAGE);
        return 0;
      default:
        process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await main();
  if (code !== 0) process.exitCode = code;
}
