import { ChatCompletionsCompatibleProvider } from "@future-agi/omega-core";
import { truncate } from "./fsutil.mjs";

function partText(part) {
  if (typeof part === "string") return part;
  return typeof part?.text === "string" ? part.text : "";
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map(partText)
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messageText(messages[index].content);
  }
  return "";
}

function scriptedReporterText(facts) {
  const statuses = [...facts.matchAll(/"status":"(OK|ERROR)"/g)].map((match) => match[1]);
  const gateBefore = statuses[0] ?? "UNKNOWN";
  const gateAfter = statuses.at(-1) ?? "UNKNOWN";
  return [
    "# Night Shift Morning Report",
    "",
    "_Written by the deterministic scripted Reporter model (offline sample mode). Verified facts are in the run log._",
    "",
    "## Summary",
    "",
    `Quality gate status: ${gateBefore} before the fix, ${gateAfter} after the fix.`,
    "",
    "## Facts supplied to the reporter",
    "",
    "```text",
    truncate(facts, 2600),
    "```",
    "",
    "## Needs you",
    "",
    "Review the open findings and the run log before merging. No claim is made here beyond the supplied facts.",
    ""
  ].join("\n");
}

function scriptedTriageText(facts) {
  const key = /"key":"([^"]+)"/.exec(facts)?.[1] ?? "top finding";
  const file = /"file":"([^"]+)"/.exec(facts)?.[1] ?? "the affected file";
  return [
    "Prioritized work order (scripted Triage):",
    `- Target: ${key} in ${file}.`,
    "- Fix the smallest safe change, run the test suite and verify the SonarQube gate afterwards.",
    `- Facts: ${truncate(facts, 1200)}`
  ].join("\n");
}

function buildScriptedReply(request) {
  const facts = lastUserText(request.messages);
  const instructions = String(request.agent?.instructions ?? "");
  if (instructions.includes("Reporter")) return scriptedReporterText(facts);
  return scriptedTriageText(facts);
}

/** Deterministic, keyless provider used by tests, the crash demo and offline demos. */
export function createScriptedProvider({ id = "scripted" } = {}) {
  return {
    id,
    supports: ["text"],
    billing: "free",
    billingSource: "caller",
    honorsMaxOutputTokens: true,
    hardBudget: { estimateInputTokens: (request) => messageText(lastUserText(request.messages)).length },
    async generate(request) {
      return { content: buildScriptedReply(request) };
    }
  };
}

/** Live OpenCode Go provider (OpenAI-compatible Chat Completions). */
export function createLiveProvider(config) {
  return new ChatCompletionsCompatibleProvider({
    id: "opencode-go",
    model: config.model.name,
    baseUrl: config.model.baseUrl,
    apiKey: config.model.apiKey,
    defaultHeaders: { "x-opencode-session": config.model.session },
    timeoutMs: config.model.timeoutMs
  });
}

export function createModelProvider(config, deps = {}) {
  if (deps.model) return deps.model;
  if (config.model.mode === "opencode-go") return createLiveProvider(config);
  return createScriptedProvider({ id: config.model.id });
}
