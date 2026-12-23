import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { startServer } from "../src/server.js";

const TOKEN = "test-token";
let dir;
let baseUrl;
let server;
let store;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "handover-api-"));
  const dataFile = path.join(dir, "tickets.json");
  store = createStore(dataFile);
  const started = await startServer({ port: 0, store, token: TOKEN });
  server = started.server;
  baseUrl = `http://127.0.0.1:${started.port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("health endpoint reports liveness", async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.service, "handover");
  assert.ok(body.requestId);
});

test("ticket listing is empty at first and rejects unknown routes", async () => {
  const list = await fetch(`${baseUrl}/tickets`);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { count: 0, tickets: [] });

  const missing = await fetch(`${baseUrl}/nope`);
  assert.equal(missing.status, 404);
  const body = await missing.json();
  assert.equal(body.error, "not found");
  assert.ok(body.requestId);
});

test("creating a ticket requires the shift token", async () => {
  const res = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Power out", severity: "critical" })
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "unauthorized");
});

test("creating a ticket validates, normalizes and deduplicates", async () => {
  const payload = {
    title: "  Leaking   sink ",
    severity: "HIGH",
    area: "East Wing",
    createdAt: "2026-12-21T10:00:00.000Z"
  };
  const created = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify(payload)
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.ticket.id, 1);
  assert.equal(createdBody.ticket.title, "Leaking sink");
  assert.equal(createdBody.ticket.severity, "high");
  assert.equal(createdBody.ticket.area, "east-wing");
  assert.equal(createdBody.ticket.owner, null);
  assert.ok(createdBody.ticket.fingerprint);

  const duplicate = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify(payload)
  });
  assert.equal(duplicate.status, 200);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.deduplicated, true);
  assert.equal(duplicateBody.ticket.id, 1);
});

test("creating a ticket rejects invalid input", async () => {
  const badJson = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: "{broken"
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, "invalid JSON payload");

  const emptyBody = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "x-shift-token": TOKEN }
  });
  assert.equal(emptyBody.status, 400);
  assert.match((await emptyBody.json()).error, /title must not be empty/);

  const badSeverity = await fetch(`${baseUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify({ title: "Odd issue", severity: "urgent" })
  });
  assert.equal(badSeverity.status, 400);
  assert.match((await badSeverity.json()).error, /unknown severity/);
});

test("ticket status updates validate auth, status and existence", async () => {
  const unauthorized = await fetch(`${baseUrl}/tickets/1/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_progress" })
  });
  assert.equal(unauthorized.status, 401);

  const updated = await fetch(`${baseUrl}/tickets/1/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify({ status: "in_progress", owner: "Asha" })
  });
  assert.equal(updated.status, 200);
  const body = await updated.json();
  assert.equal(body.ticket.status, "in_progress");
  assert.equal(body.ticket.owner, "Asha");
  assert.equal(body.escalated, true);

  const partial = await fetch(`${baseUrl}/tickets/1/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify({ status: "resolved" })
  });
  assert.equal(partial.status, 200);
  const partialBody = await partial.json();
  assert.equal(partialBody.ticket.owner, "Asha");
  assert.equal(partialBody.escalated, true);

  const badStatus = await fetch(`${baseUrl}/tickets/1/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify({ status: "closed" })
  });
  assert.equal(badStatus.status, 400);
  assert.equal((await badStatus.json()).error, "unknown status");

  const notFound = await fetch(`${baseUrl}/tickets/999/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-shift-token": TOKEN },
    body: JSON.stringify({ status: "open" })
  });
  assert.equal(notFound.status, 404);
});

test("ticket listing filters, ranks and respects the limit", async () => {
  store.create({
    title: "Boiler leak",
    severity: "critical",
    status: "open",
    area: "boiler-room",
    createdAt: "2026-12-20T10:00:00.000Z",
    owner: null
  });
  store.create({
    title: "Flickering light",
    severity: "low",
    status: "open",
    area: "lobby",
    createdAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
    owner: null
  });

  const all = await fetch(`${baseUrl}/tickets`);
  const allBody = await all.json();
  assert.equal(allBody.count, 3);
  assert.equal(allBody.tickets[0].title, "Boiler leak");

  const limited = await fetch(`${baseUrl}/tickets?status=open&limit=1`);
  const limitedBody = await limited.json();
  assert.equal(limitedBody.count, 1);
  assert.equal(limitedBody.tickets[0].title, "Boiler leak");

  const capped = await fetch(`${baseUrl}/tickets?limit=999`);
  assert.equal((await capped.json()).count, 3);
});

test("stale and handover endpoints summarize current state", async () => {
  const stale = await fetch(`${baseUrl}/tickets/stale`);
  assert.equal(stale.status, 200);
  const staleBody = await stale.json();
  assert.equal(staleBody.count, 1);
  assert.equal(staleBody.tickets[0].title, "Boiler leak");

  const handover = await fetch(`${baseUrl}/handover?shift=night`);
  assert.equal(handover.status, 200);
  const handoverBody = await handover.json();
  assert.match(handoverBody.digest, /^Handover digest — night shift — 2 open/);
  assert.ok(handoverBody.digest.includes("Boiler leak"));
  assert.ok(handoverBody.generatedBy);
});

test("startServer loads the default store from disk when none is supplied", async () => {
  const dataFile = path.join(dir, "second.json");
  fs.writeFileSync(dataFile, JSON.stringify({ tickets: [{ id: 4, title: "Seeded", number: 9 }] }), "utf8");
  const started = await startServer({ port: 0, dataFile, token: TOKEN });
  try {
    assert.equal(started.store.all().length, 1);
    const res = await fetch(`http://127.0.0.1:${started.port}/tickets`);
    const body = await res.json();
    assert.equal(body.count, 1);
    assert.equal(body.tickets[0].title, "Seeded");
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
  }
});
