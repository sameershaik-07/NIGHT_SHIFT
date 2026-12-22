import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  appendJsonLine,
  appendLine,
  compactTimestamp,
  ensureDir,
  exists,
  isObject,
  makeId,
  readJson,
  readJsonSafe,
  tailText,
  truncate,
  writeJsonAtomic,
  writeTextAtomic
} from "../src/fsutil.mjs";
import { SessionLogger, cleanLogValue, formatFields } from "../src/logger.mjs";
import { makeTempDir, cleanup } from "./helpers.mjs";

test("filesystem helpers write atomically and read safely", () => {
  const dir = makeTempDir();
  try {
    const nested = join(dir, "a", "b");
    ensureDir(nested);
    assert.equal(exists(nested), true);
    assert.equal(exists(join(dir, "nope")), false);
    assert.equal(readJson(join(dir, "nope.json"), "fallback"), "fallback");
    const jsonPath = join(nested, "data.json");
    writeJsonAtomic(jsonPath, { a: 1 });
    assert.deepEqual(readJson(jsonPath), { a: 1 });
    assert.equal(readFileSync(jsonPath, "utf8").endsWith("\n"), true);
    assert.equal(existsSync(`${jsonPath}.tmp`), false);
    writeFileSync(jsonPath, "{not json");
    assert.equal(readJsonSafe(jsonPath, "fallback"), "fallback");
    assert.throws(() => readJson(jsonPath), SyntaxError);
    const textPath = join(nested, "note.txt");
    writeTextAtomic(textPath, "hello");
    assert.equal(readFileSync(textPath, "utf8"), "hello");
    appendLine(textPath, "world");
    appendJsonLine(textPath, { ok: true });
    assert.equal(readFileSync(textPath, "utf8"), 'hello\nworld\n{"ok":true}\n');
  } finally {
    cleanup(dir);
  }
});

test("small utility helpers behave predictably", () => {
  assert.equal(isObject({}), true);
  assert.equal(isObject([]), false);
  assert.equal(isObject(null), false);
  assert.equal(tailText("abcdef", 4), "…cdef");
  assert.equal(tailText("abc", 4), "abc");
  assert.equal(truncate("abcdef", 4), "abc…");
  assert.equal(truncate({ a: 1 }, 20), '{"a":1}');
  assert.equal(truncate("abc", 10), "abc");
  assert.match(makeId("run", new Date("2026-12-21T10:11:12.123Z")), /^run-2026-12-21T10-11-12-123Z-[0-9a-f]{6}$/);
  assert.equal(compactTimestamp(new Date("2026-12-21T10:11:12.123Z")), "20261221T101112Z");
});

test("log values cannot forge extra lines", () => {
  assert.equal(cleanLogValue("a\nb\tc\u0000d"), "a b c d");
  assert.equal(cleanLogValue(undefined), "");
  assert.equal(formatFields({ a: 1, b: true, c: "x\ny", d: null, e: undefined }), 'a=1 b=true c="x\\ny" d=null');
});

test("SessionLogger appends run.log and events.jsonl", () => {
  const dir = makeTempDir();
  try {
    const logger = new SessionLogger(dir, "run-1", {
      stdout: false,
      now: () => new Date("2026-12-21T10:00:00.000Z")
    });
    logger.log("agent", "did a thing\nwith newline", { count: 2 });
    logger.record("thing.happened", { value: 42 });
    const log = readFileSync(join(dir, "run.log"), "utf8");
    assert.match(log, /2026-12-21T10:00:00.000Z \[agent\] did a thing with newline count=2/);
    const event = JSON.parse(readFileSync(join(dir, "events.jsonl"), "utf8"));
    assert.deepEqual(event, {
      ts: "2026-12-21T10:00:00.000Z",
      runId: "run-1",
      kind: "thing.happened",
      value: 42
    });
  } finally {
    cleanup(dir);
  }
});

test("SessionLogger mirrors to stdout only when enabled", () => {
  const dir = makeTempDir();
  const original = process.stdout.write;
  let captured = "";
  process.stdout.write = (chunk) => {
    captured += String(chunk);
    return true;
  };
  try {
    const silent = new SessionLogger(dir, "silent", { stdout: false });
    silent.log("a", "quiet");
    const loud = new SessionLogger(dir, "loud", { stdout: true });
    loud.log("b", "visible");
    assert.match(captured, /visible/);
    assert.doesNotMatch(captured, /quiet/);
  } finally {
    process.stdout.write = original;
    cleanup(dir);
  }
});
