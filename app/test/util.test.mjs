import test from "node:test";
import assert from "node:assert/strict";
import {
  toIsoDate,
  minutesBetween,
  fingerprint,
  slugify,
  clamp,
  formatDuration,
  isWeekend
} from "../src/util.js";

test("toIsoDate formats dates and rejects garbage", () => {
  assert.equal(toIsoDate("2026-12-21T15:45:00Z"), "2026-12-21");
  assert.equal(toIsoDate(new Date("2026-01-02T00:30:00Z")), "2026-01-02");
  assert.throws(() => toIsoDate("not-a-date"), TypeError);
});

test("minutesBetween computes whole minutes and validates input", () => {
  assert.equal(minutesBetween("2026-12-21T10:00:00Z", "2026-12-21T10:45:00Z"), 45);
  assert.equal(minutesBetween("2026-12-21T10:00:00Z", "2026-12-21T12:30:00Z"), 150);
  assert.throws(() => minutesBetween("nope", "2026-12-21T10:00:00Z"), TypeError);
  assert.throws(() => minutesBetween("2026-12-21T10:00:00Z", "nope"), TypeError);
});

test("fingerprint is stable for equal payloads and differs otherwise", () => {
  const a = fingerprint({ title: "Leaking sink", area: "east-wing" });
  const b = fingerprint({ title: "Leaking sink", area: "east-wing" });
  const c = fingerprint({ title: "Leaking sink", area: "west-wing" });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("slugify produces lowercase dashed slugs", () => {
  assert.equal(slugify("  East Wing / Floor 2 "), "east-wing-floor-2");
  assert.equal(slugify("--Boiler--Room--"), "boiler-room");
  assert.equal(slugify(""), "");
});

test("clamp bounds numbers", () => {
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(7, 0, 10), 7);
  assert.equal(clamp(42, 0, 10), 10);
  assert.equal(clamp(Number.NaN, 3, 10), 3);
});

test("formatDuration renders hours and minutes", () => {
  assert.equal(formatDuration(-1), "0m");
  assert.equal(formatDuration(Number.NaN), "0m");
  assert.equal(formatDuration(45), "45m");
  assert.equal(formatDuration(125), "2h 5m");
  assert.equal(formatDuration(120), "2h 0m");
});

test("isWeekend detects Saturday and Sunday in UTC", () => {
  assert.equal(isWeekend("2026-12-19T12:00:00Z"), true);
  assert.equal(isWeekend("2026-12-20T12:00:00Z"), true);
  assert.equal(isWeekend("2026-12-21T12:00:00Z"), false);
});
