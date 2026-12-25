import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { createLiveProvider, createModelProvider, createScriptedProvider } from "../src/model.mjs";
import { createAgentSpecs } from "../src/agents.mjs";
import { reporterInput, triageInput } from "../src/prompts.mjs";

test("scripted provider writes a triage work order from supplied facts", async () => {
  const provider = createScriptedProvider();
  assert.equal(provider.id, "scripted");
  assert.equal(provider.billing, "free");
  const request = {
    messages: [
      { role: "user", content: '{"key":"SAMPLE-1","file":"app/src/util.js","status":"ERROR"}' }
    ],
    agent: { instructions: "You are the Triage agent" }
  };
  const response = await provider.generate(request);
  assert.match(response.content, /Prioritized work order/);
  assert.match(response.content, /SAMPLE-1 in app\/src\/util.js/);
  assert.ok(provider.hardBudget.estimateInputTokens(request) > 0);
  const empty = await provider.generate({ messages: [], agent: { instructions: "Triage" } });
  assert.match(empty.content, /top finding/);
});

test("scripted provider writes a Markdown report for the Reporter agent", async () => {
  const provider = createScriptedProvider();
  const response = await provider.generate({
    messages: [
      {
        role: "user",
        content: '{"status":"ERROR"} ... {"status":"OK"} and "status":"OK"'
      }
    ],
    agent: { instructions: "You are the Reporter agent of NIGHT_SHIFT." }
  });
  assert.match(response.content, /^# Night Shift Morning Report/);
  assert.match(response.content, /ERROR before the fix, OK after the fix/);
  const arrayContent = await provider.generate({
    messages: [{ role: "user", content: [{ type: "text", text: "plain" }, { text: "part" }, "raw"] }],
    agent: { instructions: "Reporter" }
  });
  assert.match(arrayContent.content, /plain\npart\nraw/);
});

test("createModelProvider selects scripted, live or an injected model", () => {
  const scriptedConfig = loadConfig({}, { rootDir: "/tmp/night-shift-model-test" });
  assert.equal(createModelProvider(scriptedConfig).id, "scripted");
  const injected = { id: "custom", supports: ["text"] };
  assert.equal(createModelProvider(scriptedConfig, { model: injected }), injected);
  const liveConfig = loadConfig(
    { OPENCODE_API_KEY: "test-key", OPENCODE_SESSION: "sess", OPENCODE_MODEL: "model-x" },
    { rootDir: "/tmp/night-shift-model-test" }
  );
  const compatConfig = loadConfig(
    { NIGHT_SHIFT_MODEL: "openai-compatible", NIGHT_SHIFT_MODEL_NAME: "qwen2.5:1.5b" },
    { rootDir: "/tmp/night-shift-model-test" }
  );
  assert.equal(createLiveProvider(compatConfig).id, "openai-compatible");
  assert.equal(createModelProvider(compatConfig).id, "openai-compatible");
  const live = createLiveProvider(liveConfig);
  assert.equal(live.id, "opencode-go");
  assert.equal(createModelProvider(liveConfig).id, "opencode-go");
});

test("agent specs and prompt templates describe both agents", () => {
  const specs = createAgentSpecs({ id: "scripted" });
  assert.deepEqual(
    specs.map((spec) => spec.id),
    ["triage", "reporter"]
  );
  assert.deepEqual(specs[0].tools, []);
  assert.match(triageInput(), /nodes\.triage_facts\.content\.text/);
  assert.match(triageInput(), /DETERMINISTIC SELECTION line is authoritative/);
  assert.match(reporterInput(), /nodes\.report_facts\.content\.text/);
  assert.match(reporterInput(), /under 180 words/);
  assert.equal(specs[0].temperature, 0.1);
  assert.equal(specs[1].temperature, 0.1);
});
