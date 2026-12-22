import { clamp, slugify } from "./util.js";

export const STATUSES = ["open", "in_progress", "resolved"];
export const SEVERITIES = ["low", "medium", "high", "critical"];

const SEVERITY_WEIGHT = { low: 1, medium: 2, high: 3, critical: 4 };

export function normalizeTitle(title) {
  const normalized = String(title ?? "").trim().replace(/\s+/g, " ");
  if (normalized.length === 0) {
    throw new Error("title must not be empty");
  }
  return normalized;
}

export function validateTicket(input) {
  const title = normalizeTitle(input.title ?? "");
  const severity = String(input.severity ?? "medium").toLowerCase();
  if (!SEVERITIES.includes(severity)) {
    throw new Error(`unknown severity: ${severity}`);
  }
  const status = input.status ?? "open";
  if (!STATUSES.includes(status)) {
    throw new Error(`unknown status: ${status}`);
  }
  const area = slugify(String(input.area ?? "general"));
  const createdAt = input.createdAt
    ? new Date(input.createdAt).toISOString()
    : new Date().toISOString();
  return {
    title,
    severity,
    status,
    area,
    createdAt,
    owner: input.owner ?? null,
    note: input.note ?? ""
  };
}

export function calculatePriority(ticket, nowIso = new Date().toISOString()) {
  const weight = SEVERITY_WEIGHT[ticket.severity] ?? 1;
  const ageHours = Math.max(
    0,
    (new Date(nowIso).getTime() - new Date(ticket.createdAt).getTime()) / 3600000
  );
  const urgency = weight >= 4 ? 40 : weight === 3 ? 25 : weight === 2 ? 10 : 0;
  const aging = ageHours > 12 ? 20 : ageHours > 4 ? 10 : 0;
  const active = ticket.status === "in_progress" ? 5 : 0;
  return clamp(weight * 10 + urgency + aging + active, 0, 100);
}

export function rankTickets(tickets, nowIso = new Date().toISOString()) {
  return [...tickets].sort(
    (a, b) => calculatePriority(b, nowIso) - calculatePriority(a, nowIso)
  );
}

export function staleTickets(tickets, nowIso) {
  let staleCount = 0;
  const now = new Date(nowIso).getTime();
  const stale = [];
  for (const ticket of tickets) {
    const ageHours = (now - new Date(ticket.createdAt).getTime()) / 3600000;
    if (ticket.status !== "resolved" && ageHours >= 24) {
      stale.push(ticket);
      staleCount += 1;
    }
  }
  return stale;
}

export function nextTicketNumber(tickets) {
  const numbers = tickets.map((ticket) => ticket.number ?? 0).sort();
  const last = numbers.length > 0 ? numbers[numbers.length - 1] : 0;
  return last + 1;
}
