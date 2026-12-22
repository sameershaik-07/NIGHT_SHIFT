import { offlineGate, offlineFindings } from "./sample.mjs";

const SEVERITY_SCORE = { BLOCKER: 100, CRITICAL: 80, HIGH: 60, MAJOR: 40, MEDIUM: 40, MINOR: 20, LOW: 20, INFO: 5 };
const TYPE_SCORE = { VULNERABILITY: 500, SECURITY_HOTSPOT: 400, BUG: 300, CODE_SMELL: 100, ISSUE: 50 };

function authHeader(token) {
  return `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
}

async function fetchJson(url, { token, fetchImpl = globalThis.fetch, timeoutMs = 30_000 } = {}) {
  const response = await fetchImpl(url, {
    headers: {
      Authorization: authHeader(token),
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) {
    const error = new Error(`SonarQube Cloud returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function stripComponent(component, projectKey) {
  const prefix = `${projectKey}:`;
  if (typeof component !== "string") return "";
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

function issueUrl(config, key, branch) {
  const id = encodeURIComponent(config.sonar.projectKey);
  const branchPart = branch ? `&branch=${encodeURIComponent(branch)}` : "";
  return `${config.sonar.hostUrl}/project/issues?id=${id}&open=${encodeURIComponent(key)}${branchPart}`;
}

export function issuePriority(issue) {
  return (TYPE_SCORE[issue.type] ?? 0) + (SEVERITY_SCORE[issue.severity] ?? 0);
}

export function sortFindings(issues) {
  return [...issues].sort((a, b) => issuePriority(b) - issuePriority(a) || String(a.key).localeCompare(String(b.key)));
}

/** Fetch the SonarQube Cloud quality gate status for one branch. */
export async function sonarGate(config, options = {}) {
  const { branch = config.sonar.branch, offline = config.offline, fetchImpl = globalThis.fetch } = options;
  if (offline) return offlineGate(config);
  const common = {
    source: "live",
    projectKey: config.sonar.projectKey,
    branch,
    url: `${config.sonar.hostUrl}/dashboard?id=${encodeURIComponent(config.sonar.projectKey)}&branch=${encodeURIComponent(branch)}`,
    fetchedAt: new Date().toISOString()
  };
  if (!config.sonar.token) {
    return { ok: false, status: "ERROR", ...common, conditions: [], failing: [], error: "SONAR_TOKEN is not configured" };
  }
  try {
    const url = new URL(`${config.sonar.hostUrl}/api/qualitygates/project_status`);
    url.searchParams.set("projectKey", config.sonar.projectKey);
    if (branch) url.searchParams.set("branch", branch);
    const payload = await fetchJson(url, { token: config.sonar.token, fetchImpl });
    const projectStatus = payload.projectStatus ?? {};
    const conditions = (projectStatus.conditions ?? []).map((condition) => ({
      metricKey: condition.metricKey,
      comparator: condition.comparator,
      errorThreshold: condition.errorThreshold,
      actualValue: condition.actualValue,
      status: condition.status
    }));
    const status = projectStatus.status ?? "ERROR";
    return {
      ok: status === "OK",
      status,
      ...common,
      conditions,
      failing: conditions.filter((condition) => condition.status !== "OK")
    };
  } catch (error) {
    return { ok: false, status: "ERROR", ...common, conditions: [], failing: [], error: error.message };
  }
}

/** Fetch open SonarQube Cloud issues and security hotspots. */
export async function sonarFindings(config, options = {}) {
  const { branch = config.sonar.branch, offline = config.offline, fetchImpl = globalThis.fetch } = options;
  if (offline) return offlineFindings(config);
  const common = {
    source: "live",
    projectKey: config.sonar.projectKey,
    branch,
    fetchedAt: new Date().toISOString()
  };
  if (!config.sonar.token) {
    return { ok: false, ...common, total: 0, issues: [], hotspots: [], selected: null, error: "SONAR_TOKEN is not configured" };
  }
  try {
    const base = config.sonar.hostUrl;
    const issuesUrl = new URL(`${base}/api/issues/search`);
    issuesUrl.searchParams.set("componentKeys", config.sonar.projectKey);
    issuesUrl.searchParams.set("resolved", "false");
    if (branch) issuesUrl.searchParams.set("branch", branch);
    issuesUrl.searchParams.set("types", "CODE_SMELL,BUG,VULNERABILITY");
    issuesUrl.searchParams.set("ps", "100");

    const hotspotsUrl = new URL(`${base}/api/hotspots/search`);
    hotspotsUrl.searchParams.set("projectKey", config.sonar.projectKey);
    hotspotsUrl.searchParams.set("status", "TO_REVIEW");
    if (branch) hotspotsUrl.searchParams.set("branch", branch);
    hotspotsUrl.searchParams.set("ps", "100");

    const [issuesResult, hotspotsResult] = await Promise.allSettled([
      fetchJson(issuesUrl, { token: config.sonar.token, fetchImpl }),
      fetchJson(hotspotsUrl, { token: config.sonar.token, fetchImpl })
    ]);
    const warnings = [];
    const issues = [];
    const hotspots = [];

    if (issuesResult.status === "fulfilled") {
      for (const issue of issuesResult.value.issues ?? []) {
        const file = stripComponent(issue.component, config.sonar.projectKey);
        issues.push({
          key: issue.key,
          rule: issue.rule,
          type: issue.type,
          severity: issue.severity,
          component: file,
          file,
          line: issue.line ?? 0,
          message: issue.message ?? "",
          effort: issue.effort ?? "",
          status: issue.status ?? "OPEN",
          url: issueUrl(config, issue.key, branch)
        });
      }
    } else {
      warnings.push(`issues: ${issuesResult.reason?.message ?? "failed"}`);
    }

    if (hotspotsResult.status === "fulfilled") {
      for (const hotspot of hotspotsResult.value.hotspots ?? []) {
        const file = stripComponent(hotspot.component, config.sonar.projectKey);
        hotspots.push({
          key: hotspot.key,
          rule: hotspot.ruleKey,
          type: "SECURITY_HOTSPOT",
          severity: hotspot.vulnerabilityProbability ?? "MEDIUM",
          component: file,
          file,
          line: hotspot.line ?? 0,
          message: hotspot.message ?? "",
          effort: hotspot.effort ?? "",
          status: hotspot.status ?? "TO_REVIEW",
          url: issueUrl(config, hotspot.key, branch)
        });
      }
    } else {
      warnings.push(`hotspots: ${hotspotsResult.reason?.message ?? "failed"}`);
    }

    if (issuesResult.status === "rejected" && hotspotsResult.status === "rejected") {
      return {
        ok: false,
        ...common,
        total: 0,
        issues: [],
        hotspots: [],
        selected: null,
        error: warnings.join("; ")
      };
    }

    const combined = sortFindings([...issues, ...hotspots]);
    return {
      ok: true,
      ...common,
      total: combined.length,
      issues,
      hotspots,
      selected: combined[0] ?? null,
      ...(warnings.length > 0 ? { warnings } : {})
    };
  } catch (error) {
    return { ok: false, ...common, total: 0, issues: [], hotspots: [], selected: null, error: error.message };
  }
}

/** Latest server-side analysis date for a branch, or null when unavailable. */
export async function sonarAnalysisDate(config, options = {}) {
  const { branch = config.sonar.branch, offline = config.offline, fetchImpl = globalThis.fetch } = options;
  if (offline || !config.sonar.token) return null;
  try {
    const url = new URL(`${config.sonar.hostUrl}/api/project_analyses/search`);
    url.searchParams.set("project", config.sonar.projectKey);
    if (branch) url.searchParams.set("branch", branch);
    url.searchParams.set("ps", "1");
    const payload = await fetchJson(url, { token: config.sonar.token, fetchImpl });
    return payload.analyses?.[0]?.date ?? null;
  } catch {
    return null;
  }
}

/** Poll until a new analysis lands after `since`, or the wait budget expires. */
export async function waitForAnalysis(config, options = {}) {
  const {
    branch = config.sonar.branch,
    since = null,
    fetchImpl = globalThis.fetch,
    sleep,
    now = Date.now,
    timeoutMs = config.sonar.waitSeconds * 1000,
    pollMs = config.sonar.pollSeconds * 1000
  } = options;
  if (!since) {
    const analysisDate = await sonarAnalysisDate(config, { branch, fetchImpl });
    return { fresh: null, timedOut: false, analysisDate };
  }
  const start = now();
  const deadline = start + timeoutMs;
  let attempts = 0;
  while (attempts < 200) {
    attempts += 1;
    const date = await sonarAnalysisDate(config, { branch, fetchImpl });
    if (date && date !== since) return { fresh: true, timedOut: false, analysisDate: date };
    if (now() >= deadline) return { fresh: false, timedOut: true, analysisDate: date };
    await sleep(pollMs);
    if (now() < start) break;
  }
  const analysisDate = await sonarAnalysisDate(config, { branch, fetchImpl });
  return { fresh: false, timedOut: true, analysisDate };
}

/** Wait for the post-scan analysis, then read the gate. */
export async function verifyGate(config, options = {}) {
  const { branch = config.sonar.branch, since = null, offline = config.offline, fetchImpl, sleep, now } = options;
  if (offline) {
    return { ...offlineGate(config), analysisDate: null, analysisFresh: null, analysisTimedOut: false };
  }
  const wait = await waitForAnalysis(config, { branch, since, fetchImpl, sleep, now });
  const gate = await sonarGate(config, { branch, offline: false, fetchImpl });
  return {
    ...gate,
    analysisDate: wait.analysisDate,
    analysisFresh: wait.fresh,
    analysisTimedOut: wait.timedOut
  };
}
