import { appendJsonLine, appendLine, ensureDir } from "./fsutil.mjs";
import { join } from "node:path";

const CONTROL_CHARS = /[\u0000-\u001F\u007F]+/g;

/** Collapse control characters so a value cannot forge extra log lines. */
export function cleanLogValue(value) {
  return String(value ?? "")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatValue(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function formatFields(fields = {}) {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${cleanLogValue(key)}=${formatValue(value)}`)
    .join(" ");
}

/** Append-only run logger: human-readable run.log, structured events.jsonl, console mirror. */
export class SessionLogger {
  constructor(dir, runId = "run", { stdout = true, now = () => new Date() } = {}) {
    ensureDir(dir);
    this.dir = dir;
    this.runId = runId;
    this.stdout = stdout;
    this.now = now;
    this.logPath = join(dir, "run.log");
    this.eventsPath = join(dir, "events.jsonl");
  }

  log(actor, message, fields = {}) {
    const actorClean = cleanLogValue(actor) || "orchestrator";
    const messageClean = cleanLogValue(message).slice(0, 500) || "event";
    const ts = this.now().toISOString();
    const fieldText = formatFields(fields);
    const line = `${ts} [${actorClean}] ${messageClean}${fieldText ? ` ${fieldText}` : ""}`;
    appendLine(this.logPath, line);
    if (this.stdout) process.stdout.write(`${line}\n`);
    return line;
  }

  record(kind, data = {}) {
    const event = { ts: this.now().toISOString(), runId: this.runId, kind, ...data };
    appendJsonLine(this.eventsPath, event);
    return event;
  }
}
