import { clamp, slugify } from "./util.js";

export const STATUSES = ["open", "in_progress", "resolved"];
export const SEVERITIES = ["low", "medium", "high", "critical"];

const SEVERITY_WEIGHT = { low: 1, medium: 2, high: 3, critical: 4 };
const URGENCY_BY_WEIGHT = { 2: 10, 3: 25, 4: 40 };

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

function ageBonus(ageHours) {
  if (ageHours > 12) return 20;
  if (ageHours > 4) return 10;
  return 0;
}

export function calculatePriority(ticket, nowIso = new Date().toISOString()) {
  const weight = SEVERITY_WEIGHT[ticket.severity] ?? 1;
  const ageHours = Math.max(
    0,
    (new Date(nowIso).getTime() - new Date(ticket.createdAt).getTime()) / 3600000
  );
  const urgency = URGENCY_BY_WEIGHT[weight] ?? 0;
  const active = ticket.status === "in_progress" ? 5 : 0;
  return clamp(weight * 10 + urgency + ageBonus(ageHours) + active, 0, 100);
}

export function rankTickets(tickets, nowIso = new Date().toISOString()) {
  return [...tickets].sort(
    (a, b) => calculatePriority(b, nowIso) - calculatePriority(a, nowIso)
  );
}

export function staleTickets(tickets, nowIso) {
  const now = new Date(nowIso).getTime();
  const stale = [];
  for (const ticket of tickets) {
    const ageHours = (now - new Date(ticket.createdAt).getTime()) / 3600000;
    if (ticket.status !== "resolved" && ageHours >= 24) {
      stale.push(ticket);
    }
  }
  return stale;
}

export function nextTicketNumber(tickets) {
  const last = tickets.reduce(
    (highest, ticket) => Math.max(highest, ticket.number ?? 0),
    0
  );
  return last + 1;
}
