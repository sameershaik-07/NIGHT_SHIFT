import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { fetchGithubIssues } from "../src/github.mjs";
import {
  issuePriority,
  sonarAnalysisDate,
  sonarFindings,
  sonarGate,
  sortFindings,
  verifyGate,
  waitForAnalysis
} from "../src/sonar.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

function liveConfig(overrides = {}) {
  return loadConfig(
    {
      OPENCODE_API_KEY: "test-key",
      NIGHT_SHIFT_OFFLINE: "false",
      SONAR_TOKEN: "sonar-token",
      GITHUB_TOKEN: "github-token"
    },
    { rootDir: "/tmp/night-shift-sonar-test", ...overrides }
  );
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

test("issuePriority and sortFindings put the most valuable finding first", () => {
  const issues = [
    { key: "B", type: "CODE_SMELL", severity: "MINOR" },
    { key: "A", type: "VULNERABILITY", severity: "BLOCKER" },
    { key: "C", type: "SECURITY_HOTSPOT", severity: "HIGH" }
  ];
  assert.ok(issuePriority(issues[1]) > issuePriority(issues[2]));
  assert.deepEqual(
    sortFindings(issues).map((issue) => issue.key),
    ["A", "C", "B"]
  );
});

test("sonarGate reads an offline sample gate", async () => {
  const config = loadConfig({}, { rootDir: "/tmp/night-shift-sonar-test" });
  const gate = await sonarGate(config);
  assert.equal(gate.source, "offline-sample");
  assert.equal(typeof gate.status, "string");
  assert.ok(Array.isArray(gate.conditions));
});

test("sonarGate reports a live passing gate with conditions", async () => {
  const config = liveConfig();
  const gate = await sonarGate(config, {
    fetchImpl: async () =>
      jsonResponse({
        projectStatus: {
          status: "OK",
          conditions: [
            { metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "91.0", status: "OK" },
            { metricKey: "new_bugs", comparator: "GT", errorThreshold: "0", actualValue: "0", status: "OK" }
          ]
        }
      })
  });
  assert.equal(gate.ok, true);
  assert.equal(gate.status, "OK");
  assert.equal(gate.conditions.length, 2);
  assert.equal(gate.failing.length, 0);
});

test("sonarGate surfaces HTTP failures, missing tokens and thrown errors as data", async () => {
  const config = liveConfig();
  const http = await sonarGate(config, { fetchImpl: async () => jsonResponse({}, 500) });
  assert.equal(http.ok, false);
  assert.match(http.error, /HTTP 500/);
  const thrown = await sonarGate(config, {
    fetchImpl: async () => {
      throw new Error("network down");
    }
  });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /network down/);
  const missing = await sonarGate(loadConfig({ NIGHT_SHIFT_OFFLINE: "false" }, { rootDir: "/tmp/x" }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /SONAR_TOKEN/);
});

test("sonarFindings merges issues and hotspots and strips the component prefix", async () => {
  const config = liveConfig();
  const findings = await sonarFindings(config, {
    fetchImpl: async (url) => {
      if (String(url).includes("/api/issues/search")) {
        return jsonResponse({
          issues: [
            {
              key: "ISSUE-1",
              rule: "javascript:S1",
              type: "BUG",
              severity: "MAJOR",
              component: "sameershaik-07_NIGHT_SHIFT:app/src/a.js",
              line: 4,
              message: "bug",
              effort: "5min",
              status: "OPEN"
            }
          ]
        });
      }
      return jsonResponse({
        hotspots: [
          {
            key: "HOT-1",
            ruleKey: "javascript:S4790",
            vulnerabilityProbability: "HIGH",
            component: "sameershaik-07_NIGHT_SHIFT:app/src/b.js",
            line: 9,
            message: "hotspot",
            status: "TO_REVIEW"
          }
        ]
      });
    }
  });
  assert.equal(findings.ok, true);
  assert.equal(findings.total, 2);
  assert.equal(findings.issues[0].file, "app/src/a.js");
  assert.equal(findings.hotspots[0].type, "SECURITY_HOTSPOT");
  assert.equal(findings.selected.key, "HOT-1");
  assert.match(findings.selected.url, /project\/issues/);
});

test("sonarFindings keeps partial results when one endpoint fails", async () => {
  const config = liveConfig();
  const findings = await sonarFindings(config, {
    fetchImpl: async (url) => {
      if (String(url).includes("/api/issues/search")) throw new Error("issues down");
      return jsonResponse({ hotspots: [] });
    }
  });
  assert.equal(findings.ok, true);
  assert.equal(findings.total, 0);
  assert.equal(findings.warnings.length, 1);
  assert.match(findings.warnings[0], /issues down/);
});

test("sonarFindings reports a total failure when both endpoints reject", async () => {
  const config = liveConfig();
  const findings = await sonarFindings(config, {
    fetchImpl: async () => {
      throw new Error("all down");
    }
  });
  assert.equal(findings.ok, false);
  assert.match(findings.error, /all down/);
  const missing = await sonarFindings(loadConfig({ NIGHT_SHIFT_OFFLINE: "false" }, { rootDir: "/tmp/x" }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /SONAR_TOKEN/);
});

test("sonarAnalysisDate returns the latest date or null on failure", async () => {
  const config = liveConfig();
  const date = await sonarAnalysisDate(config, {
    fetchImpl: async () => jsonResponse({ analyses: [{ date: "2026-12-21T00:00:00Z" }] })
  });
  assert.equal(date, "2026-12-21T00:00:00Z");
  const missing = await sonarAnalysisDate(config, {
    fetchImpl: async () => {
      throw new Error("nope");
    }
  });
  assert.equal(missing, null);
});

test("waitForAnalysis polls until a new analysis date appears", async () => {
  const config = liveConfig({ sonar: { waitSeconds: 5, pollSeconds: 1 } });
  let calls = 0;
  let clock = 0;
  const result = await waitForAnalysis(config, {
    since: "old",
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ analyses: [{ date: calls < 2 ? "old" : "new" }] });
    }
  });
  assert.equal(result.fresh, true);
  assert.equal(result.analysisDate, "new");
  assert.equal(calls, 2);
});

test("waitForAnalysis times out without a new analysis and handles a missing since", async () => {
  const config = liveConfig({ sonar: { waitSeconds: 1, pollSeconds: 1 } });
  let clock = 0;
  const timedOut = await waitForAnalysis(config, {
    since: "old",
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetchImpl: async () => jsonResponse({ analyses: [{ date: "old" }] })
  });
  assert.equal(timedOut.fresh, false);
  assert.equal(timedOut.timedOut, true);
  const initial = await waitForAnalysis(config, {
    since: null,
    fetchImpl: async () => jsonResponse({ analyses: [{ date: "initial" }] })
  });
  assert.equal(initial.fresh, null);
  assert.equal(initial.analysisDate, "initial");
});

test("verifyGate returns the offline gate or a live gate with freshness", async () => {
  const offlineConfig = loadConfig({}, { rootDir: "/tmp/night-shift-sonar-test" });
  const offline = await verifyGate(offlineConfig);
  assert.equal(offline.analysisFresh, null);
  const config = liveConfig();
  let calls = 0;
  const live = await verifyGate(config, {
    since: "old",
    now: () => 0,
    sleep: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes("/api/project_analyses/search")) {
        calls += 1;
        return jsonResponse({ analyses: [{ date: calls === 1 ? "old" : "new" }] });
      }
      return jsonResponse({ projectStatus: { status: "OK", conditions: [] } });
    }
  });
  assert.equal(live.ok, true);
  assert.equal(live.analysisFresh, true);
  assert.equal(live.analysisTimedOut, false);
});

test("fetchGithubIssues filters pull requests and reports failures", async () => {
  const config = liveConfig();
  const ok = await fetchGithubIssues(config, {
    fetchImpl: async () =>
      jsonResponse([
        { number: 1, title: "issue", body: "details", labels: [{ name: "night-shift" }], state: "open", html_url: "u", updated_at: "t" },
        { number: 2, title: "pr", labels: [], state: "open", html_url: "u2", updated_at: "t2", pull_request: {} }
      ])
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.total, 1);
  assert.deepEqual(ok.issues[0].labels, ["night-shift"]);
  assert.equal(ok.issues[0].body, "details");
  const http = await fetchGithubIssues(config, { fetchImpl: async () => jsonResponse({}, 403) });
  assert.equal(http.ok, false);
  assert.match(http.error, /HTTP 403/);
  const thrown = await fetchGithubIssues(config, {
    fetchImpl: async () => {
      throw new Error("offline");
    }
  });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /offline/);
  const sample = await fetchGithubIssues(loadConfig({}, { rootDir: "/tmp/x" }));
  assert.equal(sample.source, "offline-sample");
});
