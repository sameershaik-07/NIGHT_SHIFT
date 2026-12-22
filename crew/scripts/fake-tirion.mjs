#!/usr/bin/env node
/**
 * Deterministic stand-in for `tirion --format result-json` used by the crash
 * demo and tests. The first call records itself and hangs forever (simulating
 * a stuck coding agent); every later call applies a tiny fix to the demo
 * workspace and returns a valid Tirion result JSON document.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
function flagValue(name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : null;
}

const workspace = resolve(flagValue("--cd") ?? process.cwd());
const markerDir = resolve(process.env.NIGHT_SHIFT_FAKE_TIRION_DIR ?? join(workspace, ".fake-tirion"));
mkdirSync(markerDir, { recursive: true });
const callsFile = join(markerDir, "calls.jsonl");
let previous = [];
if (existsSync(callsFile)) {
  previous = readFileSync(callsFile, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
}
const attempt = previous.length + 1;
appendFileSync(
  callsFile,
  `${JSON.stringify({ attempt, pid: process.pid, workspace, at: new Date().toISOString() })}\n`
);

if (attempt === 1) {
  // Simulate a hung coding agent: never answer, never exit.
  setInterval(() => {}, 60_000);
} else {
  const target = join(workspace, "app", "service.js");
  const before = existsSync(target) ? readFileSync(target, "utf8") : "";
  const after = before.includes("status: \"broken\"")
    ? before.replace("status: \"broken\"", "status: \"fixed\"")
    : `${before}\n// fixed by the fake Tirion in the crash-resume demo\n`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, after);
  const result = {
    schema_version: 1,
    session_id: `sess_fake_${attempt}_${Date.now()}`,
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    turn_ids: ["turn-1"],
    final_text:
      "Updated app/service.js so the demo service reports status fixed. Verified by reading the file back; full test suite was skipped in the crash demo configuration.",
    stop_reason: "end_turn",
    tools: { calls: 2, successes: 2, errors: 0, denials: 0 },
    permissions: { mode: "allow-and-record", auto_approved: 1, denied: 0 },
    usage: { turn: { input_tokens: 120, output_tokens: 60 } }
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = 0;
}
