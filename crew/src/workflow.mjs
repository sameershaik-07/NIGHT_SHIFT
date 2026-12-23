import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { createAgentSpecs } from "./agents.mjs";
import { reporterInput, triageInput } from "./prompts.mjs";

/** Build the Night Shift workflow and its two Omega agent specs. */
export function buildWorkflow(model) {
  const agents = createAgentSpecs(model);
  const [triageAgent, reporterAgent] = agents;
  const defined = defineWorkflow({
    id: "night-shift-crew",
    name: "Night Shift tech-debt crew",
    description:
      "Deterministic tools read SonarQube Cloud and GitHub, Triage writes a work order, Tirion applies the fix headlessly, checks and the quality gate are re-read, and Reporter writes the morning report.",
    steps: [
      inputStep(),
      toolStep("recall_memory", "recall_memory", { arguments: {} }),
      toolStep("gate_before", "sonar_gate", { arguments: {} }),
      toolStep("sonar_findings", "sonar_findings", { arguments: {} }),
      toolStep("github_issues", "github_issues", { arguments: {} }),
      toolStep("select_issue", "select_issue", {
        arguments: {
          findings: "{{nodes.sonar_findings.content}}",
          github: "{{nodes.github_issues.content}}",
          memory: "{{nodes.recall_memory.content}}"
        }
      }),
      toolStep("triage_facts", "triage_facts", {
        arguments: {
          runId: "{{input.runId}}",
          cycle: "{{input.cycle}}",
          date: "{{input.date}}",
          gateBefore: "{{nodes.gate_before.content}}",
          findings: "{{nodes.sonar_findings.content}}",
          github: "{{nodes.github_issues.content}}",
          memory: "{{nodes.recall_memory.content}}",
          selection: "{{nodes.select_issue.content}}"
        }
      }),
      agentStep("triage", triageAgent, { input: triageInput() }),
      toolStep("handoff_to_tirion", "handoff_to_tirion", {
        arguments: {
          workOrder: "{{nodes.triage.content}}",
          issue: "{{nodes.select_issue.content.issue}}"
        }
      }),
      toolStep("run_checks", "run_checks", { arguments: {} }),
      toolStep("sonar_scan", "sonar_scan", {
        arguments: {
          changedCount: "{{nodes.handoff_to_tirion.content.changedCount}}"
        }
      }),
      toolStep("verify_gate", "verify_gate", {
        arguments: {
          since: "{{nodes.sonar_scan.content.beforeDate}}",
          scanSkipped: "{{nodes.sonar_scan.content.skipped}}"
        }
      }),
      toolStep("findings_after", "sonar_findings", { arguments: {} }),
      toolStep("report_facts", "report_facts", {
        arguments: {
          runId: "{{input.runId}}",
          cycle: "{{input.cycle}}",
          date: "{{input.date}}",
          request: "{{input.request}}",
          selection: "{{nodes.select_issue.content}}",
          gateBefore: "{{nodes.gate_before.content}}",
          findingsBefore: "{{nodes.sonar_findings.content}}",
          github: "{{nodes.github_issues.content}}",
          triage: "{{nodes.triage.content}}",
          handoff: "{{nodes.handoff_to_tirion.content}}",
          checks: "{{nodes.run_checks.content}}",
          scan: "{{nodes.sonar_scan.content}}",
          gateAfter: "{{nodes.verify_gate.content}}",
          findingsAfter: "{{nodes.findings_after.content}}"
        }
      }),
      agentStep("reporter", reporterAgent, { input: reporterInput() }),
      toolStep("write_report", "write_report", {
        arguments: { report: "{{nodes.reporter.content}}" }
      }),
      toolStep("remember_run", "remember_run", {
        arguments: {
          runId: "{{input.runId}}",
          cycle: "{{input.cycle}}",
          report: "{{nodes.reporter.content}}",
          gateBefore: "{{nodes.gate_before.content}}",
          gateAfter: "{{nodes.verify_gate.content}}",
          issue: "{{nodes.select_issue.content.issue}}",
          handoff: "{{nodes.handoff_to_tirion.content}}",
          checks: "{{nodes.run_checks.content}}",
          findingsAfter: "{{nodes.findings_after.content}}",
          reportPath: "{{nodes.write_report.content.path}}"
        }
      }),
      outputStep("final", { inputFrom: "nodes.remember_run.content" })
    ]
  });
  return { workflow: defined.workflow, agents };
}
