import { existsSync, readFileSync } from "node:fs";

/** Parse KEY=VALUE lines, supporting comments, `export`, quotes and inline comments. */
export function parseDotEnv(text) {
  const result = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
    const index = normalized.indexOf("=");
    if (index <= 0) continue;
    const key = normalized.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    result[key] = parseValue(normalized.slice(index + 1).trim());
  }
  return result;
}

function parseValue(raw) {
  const quote = raw[0];
  if ((quote === '"' || quote === "'") && raw.length >= 2 && raw.endsWith(quote)) {
    const inner = raw.slice(1, -1);
    if (quote === "'") return inner;
    return inner
      .replaceAll("\\n", "\n")
      .replaceAll("\\r", "\r")
      .replaceAll("\\t", "\t")
      .replaceAll('\\"', '"')
      .replaceAll("\\\\", "\\");
  }
  const commentAt = raw.search(/\s#/);
  return commentAt === -1 ? raw : raw.slice(0, commentAt).trim();
}

/**
 * Load a .env file into `env` without overwriting keys already present in the
 * shell. Returns only the keys that were added.
 */
export function loadDotEnv(filePath, env = process.env) {
  if (!existsSync(filePath)) return {};
  const parsed = parseDotEnv(readFileSync(filePath, "utf8"));
  const loaded = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) {
      env[key] = value;
      loaded[key] = value;
    }
  }
  return loaded;
}
