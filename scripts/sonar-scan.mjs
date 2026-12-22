#!/usr/bin/env node
/**
 * Run tests with coverage, upload the SonarQube Cloud analysis for
 * SONAR_BRANCH, wait for the Compute Engine task to finish, print the quality
 * gate, and exit non-zero unless the gate passed.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "sonarqube-scanner";
import { loadDotEnv } from "../crew/src/env.mjs";
import { runProcess } from "../crew/src/process.mjs";
import { cleanLogValue } from "../crew/src/logger.mjs";
import { tailText } from "../crew/src/fsutil.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
loadDotEnv(join(root, ".env"));

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const numberOr = (value, fallback) => {
  const parsed = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
};

function withoutTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end -= 1;
  return url.slice(0, end);
}

const settings = {
  token: process.env.SONAR_TOKEN ?? "",
  hostUrl: withoutTrailingSlashes(process.env.SONAR_HOST_URL ?? "https://sonarcloud.io"),
  organization: process.env.SONAR_ORGANIZATION ?? "sameershaik-07",
  projectKey: process.env.SONAR_PROJECT_KEY ?? "sameershaik-07_NIGHT_SHIFT",
  branch: process.env.SONAR_BRANCH || "main",
  waitSeconds: numberOr(process.env.SONAR_WAIT_SECONDS, 240),
  pollSeconds: numberOr(process.env.SONAR_POLL_SECONDS, 5)
};

function safe(value, max = 300) {
  const cleaned = typeof value === "string" ? cleanLogValue(value) : String(value ?? "");
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function authHeaders() {
  return {
    Authorization: `Basic ${Buffer.from(`${settings.token}:`).toString("base64")}`,
    Accept: "application/json"
  };
}

async function sonarGet(pathname, params) {
  const url = new URL(`${settings.hostUrl}${pathname}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    const error = new Error(`${pathname} returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function readReportTask() {
  try {
    const text = readFileSync(join(root, ".scannerwork", "report-task.txt"), "utf8");
    const fields = {};
    for (const line of text.split(/\r?\n/)) {
      const index = line.indexOf("=");
      if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1).trim();
    }
    return fields;
  } catch {
    return {};
  }
}

async function latestAnalysis(branch) {
  const payload = await sonarGet("/api/project_analyses/search", {
    project: settings.projectKey,
    branch,
    ps: 1
  });
  return payload.analyses?.[0]?.key ?? null;
}

async function waitForTask(taskId) {
  const deadline = Date.now() + settings.waitSeconds * 1000;
  let lastStatus = "PENDING";
  while (Date.now() <= deadline) {
    try {
      const payload = await sonarGet("/api/ce/task", { id: taskId });
      const task = payload.task ?? {};
      lastStatus = task.status ?? lastStatus;
      if (lastStatus === "SUCCESS") return task;
      if (lastStatus === "FAILED" || lastStatus === "CANCELED") {
        const detail = task.errorMessage ? `: ${safe(task.errorMessage)}` : "";
        throw new Error(`SonarQube task ${safe(taskId)} finished with ${lastStatus}${detail}`);
      }
    } catch (error) {
      if (/finished with (FAILED|CANCELED)/.test(error.message)) throw error;
      process.stderr.write(`waiting for SonarQube task: ${safe(error.message)}\n`);
    }
    await sleep(settings.pollSeconds * 1000);
  }
  throw new Error(`timed out after ${settings.waitSeconds}s waiting for SonarQube task ${safe(taskId)} (last ${safe(lastStatus)})`);
}

async function waitForNewAnalysis(previousKey) {
  const deadline = Date.now() + settings.waitSeconds * 1000;
  let lastKey = previousKey;
  while (Date.now() <= deadline) {
    try {
      const key = await latestAnalysis(settings.branch);
      if (key && key !== previousKey) return key;
      lastKey = key;
    } catch (error) {
      process.stderr.write(`waiting for analysis: ${safe(error.message)}\n`);
    }
    await sleep(settings.pollSeconds * 1000);
  }
  throw new Error(`timed out after ${settings.waitSeconds}s waiting for analysis (last key ${safe(lastKey ?? "none")})`);
}

async function runCoverage() {
  process.stdout.write("Running tests with coverage before the SonarQube Cloud upload...\n");
  const result = await runProcess("npm", ["run", "test:coverage", "--silent"], {
    cwd: root,
    env: process.env,
    timeoutMs: 300_000
  });
  if (result.code !== 0 || result.timedOut) {
    process.stderr.write(`${safe(tailText(`${result.stdout}\n${result.stderr}`, 2500))}\n`);
    throw new Error(`test:coverage failed (exit ${result.code ?? "none"}, timedOut=${result.timedOut})`);
  }
}

async function printGate() {
  let payload;
  try {
    payload = await sonarGet("/api/qualitygates/project_status", {
      projectKey: settings.projectKey,
      branch: settings.branch
    });
  } catch (error) {
    if (error.status === 403 && settings.branch !== "main") {
      process.stdout.write(
        `${JSON.stringify({
          projectKey: settings.projectKey,
          branch: settings.branch,
          status: "UNAVAILABLE",
          error: "SonarQube Cloud free organizations only expose gate data for the main branch"
        })}\n`
      );
      return "UNAVAILABLE";
    }
    throw error;
  }
  const status = payload.projectStatus?.status ?? "NONE";
  const conditions = payload.projectStatus?.conditions ?? [];
  const failing = conditions.filter((condition) => condition.status !== "OK");
  process.stdout.write(
    `${JSON.stringify({
      projectKey: settings.projectKey,
      branch: settings.branch,
      status,
      conditions: conditions.map((condition) => ({
        metricKey: condition.metricKey,
        actualValue: condition.actualValue,
        status: condition.status
      }))
    })}\n`
  );
  for (const condition of failing) {
    process.stdout.write(
      `FAILED ${safe(condition.metricKey, 80)} actual=${safe(condition.actualValue, 40)} threshold=${safe(condition.errorThreshold, 40)} comparator=${safe(condition.comparator, 10)}\n`
    );
  }
  process.stdout.write(
    `Quality gate: ${safe(status, 20)} — ${safe(`${settings.hostUrl}/dashboard?id=${encodeURIComponent(settings.projectKey)}&branch=${encodeURIComponent(settings.branch)}`, 300)}\n`
  );
  return status;
}

async function main() {
  if (!settings.token) {
    process.stderr.write("SONAR_TOKEN is required in .env (or the environment) to run the SonarQube Cloud scan.\n");
    return 1;
  }
  await runCoverage();
  let previousKey = null;
  if (settings.branch === "main") {
    try {
      previousKey = await latestAnalysis(settings.branch);
    } catch (error) {
      process.stderr.write(`could not read previous analysis: ${safe(error.message)}\n`);
    }
  }
  process.stdout.write(`Uploading analysis for ${safe(settings.projectKey)} on branch ${safe(settings.branch)}...\n`);
  const scanOptions = {
    serverUrl: settings.hostUrl,
    token: settings.token,
    jvmOptions: ["-Djava.net.preferIPv4Stack=true"],
    options: {
      "sonar.projectBaseDir": root,
      "sonar.projectKey": settings.projectKey,
      "sonar.organization": settings.organization,
      "sonar.branch.name": settings.branch
    }
  };
  let lastScanError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await scan(scanOptions);
      lastScanError = null;
      break;
    } catch (error) {
      lastScanError = error;
      process.stderr.write(`sonar scanner attempt ${attempt} failed: ${safe(error?.message ?? String(error))}\n`);
      if (attempt < 3) await sleep(5_000);
    }
  }
  if (lastScanError) throw lastScanError;

  const reportTask = readReportTask();
  const taskId = reportTask.ceTaskId ?? reportTask.ceTaskURL?.split("id=").at(-1) ?? null;
  let analysisKey;
  if (taskId) {
    const task = await waitForTask(taskId);
    analysisKey = task.analysisId ?? null;
  } else {
    analysisKey = await waitForNewAnalysis(previousKey);
  }
  process.stdout.write(`Analysis processed: ${safe(analysisKey ?? taskId ?? "unknown")}\n`);
  const status = await printGate();
  if (status === "UNAVAILABLE") {
    process.stderr.write("Quality gate data is only available for the main branch on this SonarQube Cloud plan.\n");
    return 1;
  }
  return status === "OK" ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`Sonar scan failed: ${safe(error?.message ?? String(error))}\n`);
  process.exitCode = 1;
}
