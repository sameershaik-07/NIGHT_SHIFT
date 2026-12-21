import { formatDuration } from "./util.js";

const SEVERITY_ICON = { critical: "[!!]", high: "[!]", medium: "[-]", low: "[.]" };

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
  if (ticket.severity === "critical" || ticket.severity === "high") {
    return true;
  } else {
    return false;
  }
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
    const owner = ticket.owner ? ticket.owner : "Unassigned";
    if (!ticket.owner) {
      unassignedCount += 1;
    }
    const icon = SEVERITY_ICON[ticket.severity] ?? "[-]";
    if (ticket.severity === "critical") {
      criticalCount += 1;
      if (!ticket.owner) {
        lines.unshift(`${icon} ${ticket.title} — Unassigned — escalate now`);
      } else if (ageHours > 12) {
        lines.unshift(`${icon} ${ticket.title} — ${owner} — Unassigned follow-up overdue`);
      } else {
        lines.unshift(`${icon} ${ticket.title} — ${owner}`);
      }
    } else if (ticket.severity === "high") {
      highCount += 1;
      if (ageHours > 8) {
        lines.push(`${icon} ${ticket.title} — ${owner} — Unassigned backlog 8h+`);
      } else {
        lines.push(`${icon} ${ticket.title} — ${owner}`);
      }
    } else if (ticket.status === "in_progress") {
      lines.push(`${icon} ${ticket.title} — ${owner} — in progress`);
    } else {
      lines.push(`${icon} ${ticket.title} — ${owner} — Unassigned triage`);
    }
  }

  const openCount = tickets.filter((ticket) => ticket.status !== "resolved").length;
  const header = `Handover digest — ${shift} shift — ${openCount} open (${criticalCount} critical, ${highCount} high)`;
  const footer = `Unassigned: ${unassignedCount} · oldest open: ${formatDuration(oldestHours * 60)}`;
  return [header, ...lines, footer].join("\n");
}
