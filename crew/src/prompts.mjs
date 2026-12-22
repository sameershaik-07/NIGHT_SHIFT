export const TRIAGE_INSTRUCTIONS =
  "You are the Triage agent of NIGHT_SHIFT. Turn the supplied quality gate, SonarQube Cloud findings, GitHub issues and memory into one concise, prioritized work order for the coding agent. Be concrete and never invent findings that are not in the supplied data.";

export const REPORTER_INSTRUCTIONS =
  "You are the Reporter agent of NIGHT_SHIFT. Write an accurate Markdown morning report from the supplied facts. Clearly distinguish what was verified from what failed or was skipped, and never claim a check passed unless the data says so.";

export function triageInput() {
  return [
    "Request: {{input.request}}",
    "",
    "Quality gate before: {{nodes.gate_before.content}}",
    "",
    "SonarQube Cloud findings: {{nodes.sonar_findings.content}}",
    "",
    "GitHub issues: {{nodes.github_issues.content}}",
    "",
    "Memory from previous cycles: {{nodes.recall_memory.content}}",
    "",
    "Deterministic selection: {{nodes.select_issue.content}}",
    "",
    "Write a short prioritized work order (plain text, max 180 words) naming the selected issue key, file, rule and verification steps. If there is no selected issue, say the backlog is clear and suggest monitoring."
  ].join("\n");
}

export function reporterInput() {
  return [
    "Write the Markdown morning report for run {{input.runId}}, cycle {{input.cycle}}, date {{input.date}}.",
    "",
    "Request: {{input.request}}",
    "",
    "Quality gate before: {{nodes.gate_before.content}}",
    "",
    "Findings before: {{nodes.sonar_findings.content}}",
    "",
    "GitHub issues: {{nodes.github_issues.content}}",
    "",
    "Triage work order: {{nodes.triage.content}}",
    "",
    "Tirion handoff: {{nodes.handoff_to_tirion.content}}",
    "",
    "Checks: {{nodes.run_checks.content}}",
    "",
    "Sonar scan: {{nodes.sonar_scan.content}}",
    "",
    "Quality gate after: {{nodes.verify_gate.content}}",
    "",
    "Findings after: {{nodes.findings_after.content}}",
    "",
    "Rules: Start with a level-1 Markdown title. Include sections Summary, Quality gate, Fix handed to Tirion, Checks, Open findings, Needs you, and Next night. Distinguish verified facts from failed or skipped steps. Only say the gate passed if the quality gate after data has ok=true / status=OK. Mention offline or scripted mode when a source says offline-sample. Keep it under 450 words."
  ].join("\n");
}
