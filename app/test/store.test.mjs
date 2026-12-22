import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handover-store-"));
  return { dir, file: path.join(dir, "nested", "tickets.json") };
}

test("store loads empty when the data file is missing", () => {
  const { dir, file } = tempFile();
  try {
    const store = createStore(file);
    store.load();
    assert.deepEqual(store.all(), []);
    assert.equal(store.get(1), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store creates, updates and persists tickets", () => {
  const { dir, file } = tempFile();
  try {
    const store = createStore(file);
    store.load();

    const first = store.create({
      title: "Leaking sink",
      severity: "high",
      status: "open",
      createdAt: "2026-12-21T10:00:00.000Z",
      owner: null
    });
    assert.equal(first.id, 1);
    assert.equal(first.number, 1);

    const second = store.create({
      title: "Boiler issue",
      number: 5,
      severity: "critical",
      status: "open",
      createdAt: "2026-12-21T11:00:00.000Z",
      owner: null
    });
    assert.equal(second.id, 2);
    assert.equal(second.number, 5);

    const third = store.create({ title: "Flicker", severity: "low", status: "open" });
    assert.equal(third.number, 6);

    const updated = store.update(1, { status: "in_progress", owner: "Asha", note: undefined });
    assert.equal(updated.status, "in_progress");
    assert.equal(updated.owner, "Asha");
    assert.equal(updated.title, "Leaking sink");
    assert.equal(store.get(1).owner, "Asha");
    assert.equal(store.update(999, { status: "resolved" }), null);

    assert.ok(fs.existsSync(file));
    assert.ok(!fs.existsSync(`${file}.tmp`));

    const reloaded = createStore(file);
    reloaded.load();
    assert.equal(reloaded.all().length, 3);
    assert.equal(reloaded.get(2).title, "Boiler issue");
    const next = reloaded.create({ title: "New", severity: "medium", status: "open" });
    assert.equal(next.id, 4);
    assert.equal(next.number, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store keeps working when the data file is corrupt", () => {
  const { dir, file } = tempFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not-json", "utf8");
    const store = createStore(file);
    store.load();
    assert.deepEqual(store.all(), []);
    const created = store.create({ title: "Recovered", severity: "low", status: "open" });
    assert.equal(created.id, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
