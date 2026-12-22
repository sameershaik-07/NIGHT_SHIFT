import { join } from "node:path";
import { readJsonSafe, writeJsonAtomic } from "./fsutil.mjs";

/** Deterministic offline sample issue used by the scripted demo and tests. */
export const SAMPLE_ISSUE = {
  key: "SAMPLE-1",
  rule: "javascript:S4790",
  type: "SECURITY_HOTSPOT",
  severity: "HIGH",
  component: "app/src/util.js",
  file: "app/src/util.js",
  line: 21,
  message: "Make sure this weak hashing algorithm is not used in a sensitive context.",
  effort: "15min",
  url: "https://sonarcloud.io/project/issues?id=sameershaik-07_NIGHT_SHIFT&open=SAMPLE-1"
};

export const SAMPLE_GITHUB_ISSUES = [
  {
    number: 1,
    title: "Document the overnight crew runbook",
    labels: ["documentation", "chore"],
    url: "https://github.com/sameershaik-07/NIGHT_SHIFT/issues/1"
  }
];

export function offlineStatePath(config) {
  return join(config.stateDir, "offline-state.json");
}

export function readOfflineState(config) {
  const state = readJsonSafe(offlineStatePath(config), null);
  if (state && Array.isArray(state.resolved)) return state;
  return { resolved: [] };
}

export function markOfflineResolved(config, issueKey) {
  const state = readOfflineState(config);
  if (!state.resolved.includes(issueKey)) state.resolved.push(issueKey);
  writeJsonAtomic(offlineStatePath(config), state);
  return state;
}

export function offlineFindings(config) {
  const state = readOfflineState(config);
  const issues = [SAMPLE_ISSUE].filter((issue) => !state.resolved.includes(issue.key));
  return {
    ok: true,
    source: "offline-sample",
    total: issues.length,
    issues,
    hotspots: issues.filter((issue) => issue.type === "SECURITY_HOTSPOT").map((issue) => ({ ...issue, status: "TO_REVIEW" })),
    selected: issues[0] ?? null,
    fetchedAt: new Date().toISOString()
  };
}

export function offlineGate(config) {
  const findings = offlineFindings(config);
  const open = findings.total;
  const conditions = [
    {
      metricKey: "new_security_rating",
      comparator: "GT",
      errorThreshold: "1",
      actualValue: open > 0 ? "3" : "1",
      status: open > 0 ? "ERROR" : "OK"
    },
    {
      metricKey: "new_coverage",
      comparator: "LT",
      errorThreshold: "80",
      actualValue: "96.8",
      status: "OK"
    },
    {
      metricKey: "new_security_hotspots_reviewed",
      comparator: "LT",
      errorThreshold: "100",
      actualValue: open > 0 ? "0.0" : "100.0",
      status: open > 0 ? "ERROR" : "OK"
    }
  ];
  return {
    ok: open === 0,
    status: open === 0 ? "OK" : "ERROR",
    source: "offline-sample",
    projectKey: config.sonar.projectKey,
    branch: config.sonar.branch,
    conditions,
    failing: conditions.filter((condition) => condition.status === "ERROR"),
    url: `${config.sonar.hostUrl}/dashboard?id=${config.sonar.projectKey}`,
    fetchedAt: new Date().toISOString()
  };
}

export function offlineGithubIssues() {
  return {
    ok: true,
    source: "offline-sample",
    total: SAMPLE_GITHUB_ISSUES.length,
    issues: SAMPLE_GITHUB_ISSUES,
    fetchedAt: new Date().toISOString()
  };
}
