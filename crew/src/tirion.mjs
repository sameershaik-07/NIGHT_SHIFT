import { createHash } from "node:crypto";
import { runProcess as defaultRunProcess } from "./process.mjs";
import { markOfflineResolved } from "./sample.mjs";
import { tailText } from "./fsutil.mjs";

/** Build the prompt handed to `tirion --prompt`. */
export function buildTirionPrompt({ issue, workOrder, request }) {
  const lines = [
    `You are the Night Shift fixer working in this repository. ${request ?? ""}`.trim(),
    "",
    "Fix exactly one finding with the smallest safe change:",
    `- Issue: ${issue.key}`,
    `- Rule: ${issue.rule}`,
    `- Type/severity: ${issue.type}/${issue.severity}`,
    `- Location: ${issue.file || "see issue"}${issue.line ? `:${issue.line}` : ""}`,
    `- Message: ${issue.message}`,
    ...(issue.url ? [`- Link: ${issue.url}`] : []),
    "",
    "Triage work order:",
    String(workOrder ?? "").trim() || "Apply the minimal fix, run the tests and summarize.",
    "",
    "Constraints: do not commit or push; do not edit .env or secrets; keep the public API stable; run the relevant tests and finish with a one-paragraph summary of what changed and what you verified."
  ];
  return lines.join("\n");
}

/** Build the headless Tirion CLI arguments. */
export function buildTirionArgs(config, prompt) {
  const args = [
    "--cd",
    config.rootDir,
    "--prompt",
    prompt,
    "--format",
    "result-json",
    "--quiet",
    "--access",
    config.tirion.access,
    "--prompt-permission-mode",
    config.tirion.permissionMode,
    "--timeout",
    String(config.tirion.timeoutSeconds),
    "--max-model-requests",
    String(config.tirion.maxRequests)
  ];
  if (config.tirion.allowNetwork) args.push(`--allow-network=${config.tirion.allowNetwork}`);
  return args;
}

async function runGit(runProcess, cwd, args) {
  return runProcess("git", args, { cwd, env: process.env, timeoutMs: 30_000 });
}

/** Snapshot the working tree's tracked diff and untracked files. */
export async function workspaceSnapshot(runProcess, cwd) {
  const diff = await runGit(runProcess, cwd, ["diff", "--binary"]);
  if (diff.code !== 0) {
    return { available: false, hash: "", files: [] };
  }
  const names = await runGit(runProcess, cwd, ["diff", "--name-only"]);
  const untracked = await runGit(runProcess, cwd, ["ls-files", "--others", "--exclude-standard"]);
  const files = new Set();
  for (const line of `${names.stdout ?? ""}\n${untracked.stdout ?? ""}`.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) files.add(trimmed);
  }
  const sortedFiles = [...files].sort((left, right) => left.localeCompare(right));
  const hash = createHash("sha256")
    .update(diff.stdout ?? "")
    .update("\n--untracked--\n")
    .update(sortedFiles.join("\n"))
    .digest("hex");
  return { available: true, hash, files: sortedFiles };
}

function parseResult(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const lines = text.split(/\r?\n/).reverse();
    for (const line of lines) {
      if (!line.trim().startsWith("{")) continue;
      try {
        return JSON.parse(line);
      } catch (lineError) {
        if (!(lineError instanceof SyntaxError)) throw lineError;
      }
    }
    return null;
  }
}

function handoffError(result, ok, outcomeStatus) {
  if (result.error) return result.error;
  if (result.timedOut) return "tirion timed out";
  if (ok) return null;
  const suffix = outcomeStatus ? ` (${outcomeStatus})` : "";
  return `tirion exited with code ${result.code}${suffix}: ${tailText(result.stderr ?? "", 400)}`;
}

/** Invoke Tirion headlessly for one issue and summarize what changed. */
export async function handoffToTirion(config, { issue, workOrder, request, runProcess = defaultRunProcess, now = Date.now } = {}) {
  if (!issue || !issue.key) {
    return { ok: true, skipped: true, reason: "no_issue", changed: false, changedCount: 0, changedFiles: [], durationSeconds: 0 };
  }
  if (!config.tirion.enabled) {
    return {
      ok: true,
      skipped: true,
      reason: "tirion_disabled",
      issueKey: issue.key,
      changed: false,
      changedCount: 0,
      changedFiles: [],
      durationSeconds: 0
    };
  }
  const prompt = buildTirionPrompt({ issue, workOrder, request });
  const args = buildTirionArgs(config, prompt);
  const started = now();
  const before = await workspaceSnapshot(runProcess, config.rootDir);
  const result = await runProcess(config.tirion.bin, args, {
    cwd: config.rootDir,
    env: { ...process.env, ...(config.tirion.env ?? {}) },
    timeoutMs: (config.tirion.timeoutSeconds + 30) * 1000
  });
  const after = await workspaceSnapshot(runProcess, config.rootDir);
  const parsed = parseResult(result.stdout);
  const outcomeStatus = parsed?.outcome?.status;
  const ok = result.code === 0 && !result.timedOut && (outcomeStatus === undefined || outcomeStatus === "completed");
  const actualChanged = before.available && after.available ? before.hash !== after.hash : ok;
  const changedFiles = actualChanged ? after.files : [];
  const changedCount = actualChanged ? Math.max(1, changedFiles.length) : 0;
  let offlineResolved = false;
  if (ok && config.offline) {
    markOfflineResolved(config, issue.key);
    offlineResolved = true;
  }
  const errorText = handoffError(result, ok, outcomeStatus);
  return {
    ok,
    skipped: false,
    issueKey: issue.key,
    exitCode: result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    durationSeconds: Number(((now() - started) / 1000).toFixed(2)),
    finalText: tailText(parsed?.final_text ?? "", 4000),
    sessionId: parsed?.session_id ?? null,
    tools: parsed?.tools ?? null,
    usage: parsed?.usage?.turn ?? null,
    changed: actualChanged,
    changedCount,
    changedFiles,
    offlineResolved,
    error: errorText
  };
}
