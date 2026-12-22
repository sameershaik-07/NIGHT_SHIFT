import { join } from "node:path";
import { FileMemoryStore, createMemoryRecord } from "@future-agi/omega-memory";
import { truncate } from "./fsutil.mjs";

export function memoryFilePath(config) {
  return join(config.stateDir, "memory.json");
}

/** Open the workspace-scoped Omega memory store backed by a file. */
export function openMemoryStore(config) {
  return new FileMemoryStore(memoryFilePath(config), { encryption: false });
}

function resultRecord(result) {
  return result?.record ?? result;
}

/** Recall recent Night Shift episodes from Omega memory. */
export async function recallMemory(config, { query = "night shift gate issue handoff report", limit = 8, store } = {}) {
  try {
    const memory = store ?? openMemoryStore(config);
    const results = await memory.search({
      text: query,
      scopes: ["workspace"],
      workspaceId: config.workspaceId,
      kinds: ["episodic"],
      limit
    });
    const runs = results.map((result) => {
      const record = resultRecord(result);
      return {
        id: record.id,
        content: record.content,
        tags: record.tags ?? [],
        createdAt: record.createdAt,
        metadata: record.metadata ?? {}
      };
    });
    return { ok: true, count: runs.length, runs };
  } catch (error) {
    return { ok: false, count: 0, runs: [], error: error.message };
  }
}

/** Persist a concise episode for the next overnight cycle. */
export async function rememberRun(config, entry, { store } = {}) {
  const memory = store ?? openMemoryStore(config);
  const issueKey = entry?.issueKey ?? "none";
  const gateBefore = entry?.gateBefore?.status ?? "unknown";
  const gateAfter = entry?.gateAfter?.status ?? "unknown";
  const checks =
    entry?.checks?.ok === true ? "passed" : entry?.checks?.ok === false ? "failed" : "skipped";
  const handoff =
    entry?.handoff?.ok === true ? "ok" : entry?.handoff?.skipped === true ? "skipped" : "failed";
  const content = [
    `Night Shift cycle ${entry?.cycle ?? "?"} (${entry?.at ?? new Date().toISOString()}).`,
    `Issue ${issueKey}; handoff ${handoff}; checks ${checks}; gate ${gateBefore} -> ${gateAfter}.`,
    entry?.summary ? `Report note: ${truncate(entry.summary, 400)}` : ""
  ]
    .filter(Boolean)
    .join(" ");
  const record = await memory.put(
    createMemoryRecord({
      scope: "workspace",
      workspaceId: config.workspaceId,
      kind: "episodic",
      content,
      tags: ["night-shift", "cycle", issueKey].filter(Boolean),
      importance: 0.6,
      metadata: {
        runId: entry?.runId ?? null,
        cycle: entry?.cycle ?? null,
        issueKey,
        gateBefore,
        gateAfter,
        handoff,
        checks,
        reportPath: entry?.reportPath ?? null
      }
    })
  );
  return { ok: true, id: record.id, content: record.content };
}
