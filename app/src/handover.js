import { formatDuration } from "./util.js";

const SEVERITY_ICON = { critical: "[!!]", high: "[!]", medium: "[-]", low: "[.]" };
const UNASSIGNED = "Unassigned";

export function severityLabel(severity) {
  return severity === "critical"
    ? "CRITICAL"
    : severity === "high"
      ? "HIGH"
      : severity === "medium"
        ? "MEDIUM"
        : "LOW";
}

export function isEscalated(ticket) {
  return ticket.severity === "critical" || ticket.severity === "high";
}

function criticalLine(ticket, owner, ageHours) {
  if (!ticket.owner) return `[!!] ${ticket.title} — ${UNASSIGNED} — escalate now`;
  if (ageHours > 12) return `[!!] ${ticket.title} — ${owner} — ${UNASSIGNED} follow-up overdue`;
  return `[!!] ${ticket.title} — ${owner}`;
}

function highLine(ticket, owner, ageHours) {
  if (ageHours > 8) return `[!] ${ticket.title} — ${owner} — ${UNASSIGNED} backlog 8h+`;
  return `[!] ${ticket.title} — ${owner}`;
}

/**
 * Build the plain-text shift handover digest posted to the facilities channel
 * at every shift change. Tickets are listed most-urgent first.
 */
export function buildDigest(tickets, options = {}) {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const shift = options.shift ?? "night";
  const now = new Date(nowIso).getTime();
  const lines = [];
  let criticalCount = 0;
  let highCount = 0;
  let unassignedCount = 0;
  let oldestHours = 0;

  for (const ticket of tickets) {
    if (ticket.status === "resolved") {
      continue;
    }
    const ageHours = Math.max(0, (now - new Date(ticket.createdAt).getTime()) / 3600000);
    if (ageHours > oldestHours) {
      oldestHours = ageHours;
    }
    const owner = ticket.owner ?? UNASSIGNED;
    if (!ticket.owner) {
      unassignedCount += 1;
    }
    if (ticket.severity === "critical") {
      criticalCount += 1;
      lines.unshift(criticalLine(ticket, owner, ageHours));
    } else if (ticket.severity === "high") {
      highCount += 1;
      lines.push(highLine(ticket, owner, ageHours));
    } else {
      const icon = SEVERITY_ICON[ticket.severity] ?? "[-]";
      const detail = ticket.status === "in_progress" ? "in progress" : `${UNASSIGNED} triage`;
      lines.push(`${icon} ${ticket.title} — ${owner} — ${detail}`);
    }
  }

  const openCount = tickets.filter((ticket) => ticket.status !== "resolved").length;
  const header = `Handover digest — ${shift} shift — ${openCount} open (${criticalCount} critical, ${highCount} high)`;
  const footer = `${UNASSIGNED}: ${unassignedCount} · oldest open: ${formatDuration(oldestHours * 60)}`;
  return [header, ...lines, footer].join("\n");
}
