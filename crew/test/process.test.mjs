import test from "node:test";
import assert from "node:assert/strict";
import { runProcess } from "../src/process.mjs";

test("runProcess captures stdout, stderr, exit code and stdin", async () => {
  const result = await runProcess(process.execPath, [
    "-e",
    "process.stdin.on('data', d => process.stdout.write('out:' + d)); process.stderr.write('err');"
  ], { input: "hello", timeoutMs: 5_000 });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "out:hello");
  assert.equal(result.stderr, "err");
  assert.equal(result.timedOut, false);
  assert.equal(result.error, null);
  assert.equal(typeof result.durationMs, "number");
});

test("runProcess returns non-zero exits as data", async () => {
  const result = await runProcess(process.execPath, ["-e", "process.exit(3)"], { timeoutMs: 5_000 });
  assert.equal(result.code, 3);
  assert.equal(result.timedOut, false);
  assert.equal(result.error, null);
});

test("runProcess reports a missing executable without rejecting", async () => {
  const result = await runProcess("/definitely/not/a/command", [], { timeoutMs: 1_000 });
  assert.equal(result.code, null);
  assert.match(result.error, /ENOENT|spawn/i);
});

test("runProcess kills a command that exceeds its timeout", async () => {
  const result = await runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    timeoutMs: 150
  });
  assert.equal(result.timedOut, true);
  assert.notEqual(result.signal, null);
});
