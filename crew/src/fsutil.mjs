import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname } from "node:path";

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function exists(filePath) {
  return existsSync(filePath);
}

/** Read JSON, returning `fallback` when the file is missing. */
export function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

/** Read JSON, returning `fallback` for a missing or corrupt file. */
export function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

/** Write JSON atomically: write a sibling temp file, then rename over the target. */
export function writeJsonAtomic(filePath, value, spacing = 2) {
  ensureDir(dirname(filePath));
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, spacing)}\n`);
  renameSync(tmp, filePath);
  return filePath;
}

export function writeTextAtomic(filePath, text) {
  ensureDir(dirname(filePath));
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, filePath);
  return filePath;
}

export function appendLine(filePath, line) {
  ensureDir(dirname(filePath));
  let prefix = "";
  if (existsSync(filePath)) {
    const existing = readFileSync(filePath, "utf8");
    if (existing.length > 0 && !existing.endsWith("\n")) prefix = "\n";
  }
  appendFileSync(filePath, `${prefix}${line}\n`);
}

export function appendJsonLine(filePath, value) {
  appendLine(filePath, JSON.stringify(value));
}

export function compactTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function makeId(prefix, date = new Date()) {
  const stamp = date.toISOString().replace(/[:.]/g, "-");
  const suffix = randomBytes(3).toString("hex");
  return `${prefix}-${stamp}-${suffix}`;
}

export function tailText(text, maxChars = 2000) {
  const value = String(text ?? "");
  if (value.length <= maxChars) return value;
  return `…${value.slice(value.length - maxChars)}`;
}

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function truncate(value, maxChars = 500) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}
