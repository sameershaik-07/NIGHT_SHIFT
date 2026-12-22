import test from "node:test";
import assert from "node:assert/strict";
import { severityLabel, isEscalated, buildDigest } from "../src/handover.js";

const NOW = "2026-12-21T18:00:00.000Z";

function hoursAgo(hours) {
  return new Date(new Date(NOW).getTime() - hours * 3600000).toISOString();
}

test("severityLabel maps each severity", () => {
  assert.equal(severityLabel("critical"), "CRITICAL");
  assert.equal(severityLabel("high"), "HIGH");
  assert.equal(severityLabel("medium"), "MEDIUM");
  assert.equal(severityLabel("low"), "LOW");
});

test("isEscalated is true only for critical and high", () => {
  assert.equal(isEscalated({ severity: "critical" }), true);
  assert.equal(isEscalated({ severity: "high" }), true);
  assert.equal(isEscalated({ severity: "medium" }), false);
  assert.equal(isEscalated({ severity: "low" }), false);
});

test("buildDigest lists open tickets and summarizes counts", () => {
  const tickets = [
    { title: "Power out", severity: "critical", status: "open", createdAt: hoursAgo(1), owner: null },
    { title: "Boiler leak", severity: "critical", status: "in_progress", createdAt: hoursAgo(16), owner: "Asha" },
    { title: "Lift stuck", severity: "critical", status: "open", createdAt: hoursAgo(2), owner: "Ravi" },
    { title: "Cooling fan", severity: "high", status: "open", createdAt: hoursAgo(10), owner: "Ravi" },
    { title: "Door sensor", severity: "high", status: "in_progress", createdAt: hoursAgo(3), owner: "Asha" },
    { title: "Sink leak", severity: "medium", status: "in_progress", createdAt: hoursAgo(5), owner: "Mina" },
    { title: "Flickering light", severity: "low", status: "open", createdAt: hoursAgo(4), owner: null },
    { title: "Old fix", severity: "critical", status: "resolved", createdAt: hoursAgo(48), owner: "Asha" }
  ];

  const digest = buildDigest(tickets, { nowIso: NOW, shift: "night" });
  const lines = digest.split("\n");

  assert.equal(lines[0], "Handover digest — night shift — 7 open (3 critical, 2 high)");
  assert.ok(digest.includes("[!!] Lift stuck — Ravi"));
  assert.ok(digest.includes("[!!] Boiler leak — Asha — Unassigned follow-up overdue"));
  assert.ok(digest.includes("[!!] Power out — Unassigned — escalate now"));
  assert.ok(digest.includes("[!] Cooling fan — Ravi — Unassigned backlog 8h+"));
  assert.ok(digest.includes("[!] Door sensor — Asha"));
  assert.ok(digest.includes("[-] Sink leak — Mina — in progress"));
  assert.ok(digest.includes("[.] Flickering light — Unassigned — Unassigned triage"));
  assert.ok(!digest.includes("Old fix"));
  assert.equal(lines.at(-1), "Unassigned: 2 · oldest open: 16h 0m");
  assert.ok(digest.indexOf("Lift stuck") < digest.indexOf("Boiler leak"));
  assert.ok(digest.indexOf("Boiler leak") < digest.indexOf("Power out"));
});

test("buildDigest handles an empty board with defaults", () => {
  const digest = buildDigest([]);
  assert.match(digest, /^Handover digest — night shift — 0 open \(0 critical, 0 high\)\nUnassigned: 0 · oldest open: 0m$/);
});

test("buildDigest tolerates unknown severity values", () => {
  const digest = buildDigest(
    [{ title: "Mystery", severity: "weird", status: "open", createdAt: hoursAgo(1), owner: null }],
    { nowIso: NOW }
  );
  assert.ok(digest.includes("[-] Mystery — Unassigned — Unassigned triage"));
});
