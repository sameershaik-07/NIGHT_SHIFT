import { REPORTER_INSTRUCTIONS, TRIAGE_INSTRUCTIONS } from "./prompts.mjs";

export function createAgentSpecs(model) {
  return [
    {
      id: "triage",
      name: "Night Shift Triage",
      instructions: TRIAGE_INSTRUCTIONS,
      model: model.id,
      temperature: 0.1,
      tools: []
    },
    {
      id: "reporter",
      name: "Night Shift Reporter",
      instructions: REPORTER_INSTRUCTIONS,
      model: model.id,
      temperature: 0.1,
      tools: []
    }
  ];
}
