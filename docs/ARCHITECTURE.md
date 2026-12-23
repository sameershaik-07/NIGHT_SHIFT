# Night Shift Architecture

Night Shift is an overnight tech-debt crew built on **Omega** (`@future-agi/omega-core` and `@future-agi/omega-memory`), a headless **Tirion** coding agent, and **SonarQube Cloud**. One cycle triages findings, hands at most one fix to Tirion, verifies tests and the quality gate, writes a morning report, and records the outcome in memory.

## Two Omega agents, deterministic tools around them

The workflow (`night-shift-crew`, defined in `crew/src/workflow.mjs`) contains exactly two Omega agents (`crew/src/agents.mjs`):

- **Triage** (`Night Shift Triage`) — turns the supplied quality gate, SonarQube findings, GitHub issues, recalled memory and deterministic selection into a short prioritized work order. It is instructed never to invent findings not in the supplied data (`TRIAGE_INSTRUCTIONS` in `crew/src/prompts.mjs`).
- **Reporter** (`Night Shift Reporter`) — writes the Markdown morning report from verified facts, distinguishing passed checks from failed or skipped ones (`REPORTER_INSTRUCTIONS`).

Both agents are given `tools: []`; they only reason over inputs prepared for them. Every read, fix, check, scan, gate verification, file write and memory write is a deterministic `toolStep` whose handlers live in `crew/src/tools.mjs`. Tool failures are caught by `guard()` and reported as structured `{ ok: false, error }` results rather than thrown into the workflow, so a failed source degrades honestly instead of aborting the cycle.

## Cycle flow

Steps run in this order:

1. `input` — run ID, cycle number, request, branch and date.
2. `recall_memory` — searches Omega episodic memory (`crew/src/memory.mjs`) for prior cycle episodes.
3. `gate_before` — reads the current SonarQube Cloud quality gate (`/api/qualitygates/project_status`).
4. `sonar_findings` — fetches open issues and security hotspots (`/api/issues/search`, `/api/hotspots/search`) and ranks them by type/severity score.
5. `github_issues` — lists open GitHub issues for the configured repository.
6. `select_issue` — deterministic selection: Sonar findings first; otherwise open GitHub issues labelled `night-shift`, skipping keys already recorded as completed in Omega memory. If nothing qualifies, the cycle reports a clear backlog and hands nothing off.
7. `triage` — the Triage agent writes the work order for the selected issue.
8. `handoff_to_tirion` — invokes Tirion headlessly (`crew/src/tirion.mjs`) with the issue, work order and constraints (no commit or push, no `.env` or secret edits, stable public API, run tests). A working-tree snapshot hash (tracked diff plus untracked files) is compared before and after to detect what changed.
9. `run_checks` — runs `npm test --silent` and parses the summary.
10. `sonar_scan` — if Tirion changed files, runs `npm run sonar` with `SONAR_BRANCH` set to the configured branch; otherwise the scan is skipped with a reason.
11. `verify_gate` — polls `/api/project_analyses/search` until a new analysis lands after the pre-scan analysis date, then re-reads the quality gate.
12. `findings_after` — re-fetches open findings to report what remains.
13. `reporter` — the Reporter agent writes the morning report from the facts above.
14. `write_report` — atomically writes `reports/morning-<YYYY-MM-DD>.md`.
15. `remember_run` — stores a concise episodic record in Omega memory (workspace-scoped `FileMemoryStore` at `.omega/night-shift/memory.json`) with the issue key, gate before/after, handoff, checks and report path, so the next night's `select_issue` does not pick the same issue again.
16. `final` — outputs the memory record as the cycle result.

In offline or scripted mode (no `OPENCODE_API_KEY`), Sonar and GitHub calls return sample data from `crew/src/sample.mjs` and Tirion is disabled, so the full workflow can be exercised without network access.

## Crash-safe checkpointing and resume

Omega emits `workflow.checkpointed` events before each superstep. In `crew/src/orchestrator.mjs`, `createCheckpointSaver` persists each event in two ways:

- **`checkpoint.json`** inside the cycle directory (`.omega/night-shift/cycles/<runId>/cycle-<NNN>/`) is rewritten through `writeJsonAtomic` (`crew/src/fsutil.mjs`), which writes a sibling `.tmp` file and then renames it over the target. Rename is atomic on POSIX filesystems, so a crash mid-write leaves either the old or the new checkpoint, never a torn file.
- **`checkpoints.jsonl`** receives an append-only line per checkpoint with timestamp, workflow run ID, phase, superstep, completed node count, next node IDs and status, giving an audit trail of progress.

An **active pointer** (`.omega/night-shift/active.json`), also written atomically, records the current run, cycle, cycle directory, status and report path. `resumeCycle` uses `findResumeTarget`: it prefers the active pointer when its status is not `completed` and the checkpoint phase is not `finished`, and otherwise scans cycle directories for the newest non-finished `checkpoint.json`. It then calls `runner.resume(workflow, { input }, { checkpoint })` with the saved checkpoint, so Omega restores completed supersteps and continues from the next node instead of replaying work that already finished. On a clean finish, `summary.json` is written atomically and the active pointer is updated to `completed` or `failed`.

## SonarQube Cloud branch and quality gate

Night Shift targets `main` by default (`SONAR_BRANCH`, default `main`). SonarQube Cloud **free organizations expose quality gate data only for the main branch**, so branch-scoped gate and analysis queries use `main`. The project uses the default **Sonar way** quality gate. Verification treats the gate as passed only when the post-scan `project_status` response reports `status: OK`; a skipped scan or a timed-out analysis wait is reported as such, never as a pass.
