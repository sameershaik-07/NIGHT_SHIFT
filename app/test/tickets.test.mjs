import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTitle,
  validateTicket,
  calculatePriority,
  rankTickets,
  staleTickets,
  nextTicketNumber
} from "../src/tickets.js";

const NOW = "2026-12-21T18:00:00.000Z";

function hoursAgo(hours) {
  return new Date(new Date(NOW).getTime() - hours * 3600000).toISOString();
}

test("normalizeTitle trims and collapses whitespace", () => {
  assert.equal(normalizeTitle("  Leaking   sink  "), "Leaking sink");
  assert.throws(() => normalizeTitle("   "), /title must not be empty/);
});

test("validateTicket applies defaults and normalizes fields", () => {
  const ticket = validateTicket({ title: "  Broken   light ", area: "East Wing", severity: "HIGH" });
  assert.equal(ticket.title, "Broken light");
  assert.equal(ticket.severity, "high");
  assert.equal(ticket.status, "open");
  assert.equal(ticket.area, "east-wing");
  assert.equal(ticket.owner, null);
  assert.equal(ticket.note, "");
  assert.ok(!Number.isNaN(new Date(ticket.createdAt).getTime()));

  const explicit = validateTicket({
    title: "Boiler pressure",
    severity: "critical",
    status: "in_progress",
    owner: "Asha",
    note: "call vendor",
    area: "Boiler Room",
    createdAt: "2026-12-20T06:00:00Z"
  });
  assert.equal(explicit.createdAt, "2026-12-20T06:00:00.000Z");
  assert.equal(explicit.owner, "Asha");
  assert.equal(explicit.note, "call vendor");
});

test("validateTicket rejects bad severity, status, or title", () => {
  assert.throws(() => validateTicket({ title: "x", severity: "urgent" }), /unknown severity/);
  assert.throws(() => validateTicket({ title: "x", status: "closed" }), /unknown status/);
  assert.throws(() => validateTicket({ title: "   " }), /title must not be empty/);
});

test("calculatePriority rewards severity, age and active work", () => {
  const base = { title: "t", createdAt: hoursAgo(1), status: "open" };
  assert.equal(calculatePriority({ ...base, severity: "critical" }, NOW), 80);
  assert.equal(calculatePriority({ ...base, severity: "high" }, NOW), 55);
  assert.equal(calculatePriority({ ...base, severity: "medium" }, NOW), 30);
  assert.equal(calculatePriority({ ...base, severity: "low" }, NOW), 10);

  assert.equal(calculatePriority({ ...base, severity: "high", createdAt: hoursAgo(6) }, NOW), 65);
  assert.equal(
    calculatePriority(
      { ...base, severity: "critical", createdAt: hoursAgo(13), status: "in_progress" },
      NOW
    ),
    100
  );
  assert.equal(calculatePriority({ ...base, severity: "unknown" }, NOW), 10);
});

test("rankTickets orders most urgent first without mutating input", () => {
  const tickets = [
    { title: "low", severity: "low", status: "open", createdAt: hoursAgo(1) },
    { title: "critical", severity: "critical", status: "open", createdAt: hoursAgo(1) },
    { title: "medium", severity: "medium", status: "in_progress", createdAt: hoursAgo(6) }
  ];
  const ranked = rankTickets(tickets, NOW);
  assert.deepEqual(
    ranked.map((ticket) => ticket.title),
    ["critical", "medium", "low"]
  );
  assert.equal(tickets[0].title, "low");
});

test("staleTickets returns open tickets older than 24 hours", () => {
  const tickets = [
    { title: "old-open", status: "open", createdAt: hoursAgo(30) },
    { title: "old-resolved", status: "resolved", createdAt: hoursAgo(30) },
    { title: "fresh-open", status: "open", createdAt: hoursAgo(2) },
    { title: "old-progress", status: "in_progress", createdAt: hoursAgo(25) }
  ];
  assert.deepEqual(
    staleTickets(tickets, NOW).map((ticket) => ticket.title),
    ["old-open", "old-progress"]
  );
});

test("nextTicketNumber starts at one and increments the highest number", () => {
  assert.equal(nextTicketNumber([]), 1);
  assert.equal(nextTicketNumber([{ number: 1 }, { number: 2 }]), 3);
  assert.equal(nextTicketNumber([{ number: 7 }]), 8);
  assert.equal(nextTicketNumber([{ number: 9 }, { number: 10 }]), 11);
});
