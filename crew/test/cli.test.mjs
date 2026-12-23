import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { parseArgs } from "../src/cli.mjs";
import { runProcess } from "../src/process.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

const ROOT = new URL("../..", import.meta.url).pathname;

test("parseArgs reads commands, values, equals values and booleans", () => {
  const parsed = parseArgs([
    "overnight",
    "--hours",
    "8",
    "--cycle-seconds=60",
    "--quiet",
    "extra"
  ]);
  assert.equal(parsed.command, "overnight");
  assert.deepEqual(parsed.flags, { hours: "8", "cycle-seconds": "60", quiet: true });
  assert.deepEqual(parsed.positionals, ["extra"]);
  assert.deepEqual(parseArgs([]), { command: "help", flags: {}, positionals: [] });
});

test("parseArgs treats --resume as a boolean flag", () => {
  const parsed = parseArgs(["overnight", "--resume", "--run-id", "overnight-2026-12-22"]);
  assert.deepEqual(parsed.flags, { resume: true, "run-id": "overnight-2026-12-22" });
});

test("CLI overnight --resume requires a run ID", async () => {
  const result = await runProcess(process.execPath, [join(ROOT, "crew/src/cli.mjs"), "overnight", "--resume"], {
    cwd: ROOT,
    timeoutMs: 90_000
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /--resume requires --run-id/);
});

test("CLI help prints usage without starting a run", async () => {
  const result = await runProcess(process.execPath, [join(ROOT, "crew/src/cli.mjs"), "help"], {
    cwd: ROOT,
    timeoutMs: 90_000
  });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Night Shift crew CLI/);
  assert.match(result.stdout, /npm run overnight/);
});

test("CLI report prints the newest morning report", async () => {
  const dir = makeTempDir();
  try {
    const reports = join(dir, "reports");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(reports, "morning-2026-12-21.md"), "# Morning report\n\nAll good.\n");
    const result = await runProcess(
      process.execPath,
      [join(ROOT, "crew/src/cli.mjs"), "report", "--print"],
      {
        cwd: ROOT,
        env: { ...process.env, NIGHT_SHIFT_REPORTS_DIR: reports, NIGHT_SHIFT_OFFLINE: "true" },
        timeoutMs: 90_000
      }
    );
    assert.equal(result.code, 0);
    assert.match(result.stdout, /# Morning report/);
    assert.match(result.stdout, /All good/);
  } finally {
    cleanup(dir);
  }
});

test("CLI report fails cleanly when there is no report", async () => {
  const dir = makeTempDir();
  try {
    const result = await runProcess(
      process.execPath,
      [join(ROOT, "crew/src/cli.mjs"), "report", "--print"],
      {
        cwd: ROOT,
        env: { ...process.env, NIGHT_SHIFT_REPORTS_DIR: join(dir, "reports"), NIGHT_SHIFT_OFFLINE: "true" },
        timeoutMs: 90_000
      }
    );
    assert.equal(result.code, 1);
    assert.match(result.stderr, /No morning report/);
  } finally {
    cleanup(dir);
  }
});
