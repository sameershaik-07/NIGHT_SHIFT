# NIGHT SHIFT

**Sleep while the debt gets paid.**

An autonomous overnight tech-debt crew built for the WeMakeDevs **Night Shift** hackathon (Dec 17–23, 2026) with **Omega** (`@future-agi/omega-core` + `@future-agi/omega-memory`), headless **Tirion**, and **SonarQube Cloud**.

Every night it reads the live SonarQube Cloud quality gate and findings, picks the highest-value open issue (or a labelled GitHub issue), hands at most one fix to a headless Tirion session, verifies the fix with tests and a live Sonar scan, re-reads the quality gate, and leaves an honest morning report plus an episodic memory. Cycles are checkpointed with Omega and can be killed or rebooted mid-flight without repeating completed work.

- **Public repo:** https://github.com/sameershaik-07/NIGHT_SHIFT
- **SonarQube Cloud:** https://sonarcloud.io/dashboard?id=sameershaik-07_NIGHT_SHIFT&branch=main
- **Demo video (< 3 min):** [`docs/night-shift-demo.mp4`](docs/night-shift-demo.mp4)
- **Agent morning report:** [`reports/morning-2026-12-23.md`](reports/morning-2026-12-23.md)
- **Night summary (curated):** [`reports/night-summary-2026-12-23.md`](reports/night-summary-2026-12-23.md)

## What happened

- **3 real GitHub issues fixed by headless Tirion** on the first overnight run (`2026-12-22`), merged via PR #6 and closed with evidence:
  - `GH-5` → [`.github/workflows/ci.yml`](.github/workflows/ci.yml) — CI runs `npm ci`, `npm test`, and coverage on Node 22
  - `GH-4` → [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Omega agents, deterministic tools, checkpointing, model providers, Sonar gate
  - `GH-3` → [`docs/RUNBOOK.md`](docs/RUNBOOK.md) — setup, env vars, commands, crash recovery, cron supervisor
- **SonarQube Cloud quality gate: OK on `main`** — 6/6 conditions OK, **93.5% coverage on new code** (threshold 80%), 0 bugs/vulnerabilities/code smells, 0 security hotspots, **104/104 tests passing**.
- **Crash/resume verified twice** — a scripted `SIGKILL` crash test passes 14/14 assertions, and a **real host reboot** mid-cycle on Dec 22 resumed from superstep 8, skipped 9 completed nodes, and finished the cycle.
- **Final unattended 8-hour run** (`overnight-2026-12-23`): completed `2026-12-23T14:44:59Z` (8.19h elapsed, 15/15 cycles, 0 failed, 53 heartbeats; 16 supervised resume events across host reboots; 4 cycles saw transient Sonar API `fetch failed` gate reads but the final gate was OK) on a local OpenAI-compatible model (`qwen2.5:1.5b` via Ollama) after the OpenCode Go monthly quota ran out. Full logs, heartbeat trail, status, and per-cycle reports are committed in [`runs/overnight-2026-12-23/`](runs/overnight-2026-12-23/).

All evidence is preserved honestly: the Dec 22 run is a **partial ~2h run** that fixed three issues and then hit an OpenCode Go quota wall (see [`runs/overnight-2026-12-22/INCIDENT.md`](runs/overnight-2026-12-22/INCIDENT.md)); the Dec 23 run is the completed 8-hour clean run. Failed attempts and host incidents are archived in [`runs/incidents/`](runs/incidents/).

## Architecture

```
                 ┌───────────────────────────── nightly cycle (18 Omega supersteps) ─────────────────────────────┐
 SonarQube Cloud │ recall_memory → gate_before → sonar_findings → github_issues → select_issue → triage_facts      │
 GitHub issues   │       → [Triage agent] → handoff_to_tirion → run_checks → sonar_scan → verify_gate              │
 Omega memory    │       → findings_after → report_facts → [Reporter agent] → write_report → remember_run → final   │
                 └───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Two Omega agents, zero agent tools.** `Night Shift Triage` writes one short work order; `Night Shift Reporter` writes the Markdown morning report. Both are given `tools: []` and only see a compact, deterministic **verified fact sheet** (`triage_facts` / `report_facts` in `crew/src/facts.mjs`). They cannot invent findings, call APIs, or claim a check passed when it did not.
- **Deterministic guarded tools around them.** All reads, selection, Tirion invocation, tests, scan, gate polling, report writing, and memory writes are Omega `toolStep`s (`crew/src/tools.mjs`) that return structured `{ ok, error }` results on failure instead of throwing.
- **Two real Omega agents + memory.** Episodic records live in Omega's workspace-scoped `FileMemoryStore` (`.omega/night-shift/memory.json`), so later cycles skip issues already fixed (no repeat work).
- **Crash-safe checkpointing.** After every superstep Omega emits `workflow.checkpointed`; the orchestrator atomically writes `checkpoint.json` (`tmp` + rename) and appends `checkpoints.jsonl`, plus an atomic `active.json` pointer. Resume calls Omega's `runner.resume(..., { checkpoint })` so completed supersteps are skipped.
- **Tirion as the fixer.** `handoff_to_tirion` invokes `tirion --cd <repo> --prompt ... --format result-json --access workspace --prompt-permission-mode allow-and-record` with the issue, work order, constraints (no commit/push, no `.env` edits, stable API, run tests), and a `--timeout`/`--max-model-requests` budget. A tracked+untracked workspace snapshot hash detects changed files.
- **Live Sonar gate verification.** Before and after each cycle the crew calls SonarQube Cloud's API directly; after a scan it polls `/api/project_analyses/search` for a new analysis, then re-reads `/api/qualitygates/project_status`. The free SonarQube Cloud organization exposes gate data for `main`, so `SONAR_BRANCH=main` is the default.

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · Runbook: [`docs/RUNBOOK.md`](docs/RUNBOOK.md)

## The repository

```
app/                        Small Node.js "handover board" service the crew maintains (source + tests)
crew/
  src/workflow.mjs          Omega workflow: 2 agents + deterministic tools (18 supersteps)
  src/agents.mjs            Night Shift Triage and Night Shift Reporter (tools: [])
  src/facts.mjs             Compact verified fact sheets for the two agents
  src/prompts.mjs           Strict Triage/Reporter instructions
  src/tools.mjs             Guarded tool handlers (gate, findings, GitHub, select, handoff, checks, scan, report, memory)
  src/tirion.mjs            Headless Tirion invocation + workspace diff snapshot
  src/model.mjs             opencode-go / openai-compatible / scripted providers
  src/orchestrator.mjs      Omega runtime, atomic checkpoint saver, resume logic, summaries
  src/overnight.mjs         Unattended 8h loop with heartbeats, status and resume
  src/memory.mjs            Omega FileMemoryStore recall/remember
  scripts/crash-demo.mjs    Real SIGKILL + checkpoint resume verification
scripts/
  sonar-scan.mjs            Coverage + sonar-scanner upload + gate wait (exits non-zero on red gate)
  night-shift-supervisor.sh Cron/reboot supervisor: starts Ollama + runner, resumes dead runs
runs/                       Raw logs, events, reports, crash demo, local benchmarks, incident archives
reports/                    Morning reports (agent-written)
docs/                       Architecture, runbook, demo video
```

## Quickstart

Requires **Node.js 22.18+**, a SonarQube Cloud token, and (for live runs) either an OpenCode Go key or a local OpenAI-compatible model server. Tirion CLI is required for actual fixes.

```sh
cp .env.example .env        # fill in tokens/keys; never commit .env
npm install
npm test                    # 104 tests across app/test and crew/test
npm run test:coverage       # c8 coverage (Sonar reads coverage/lcov.info)
```

### Run the crew

```sh
npm start                                   # one live cycle
npm run report                              # print newest reports/morning-*.md
npm run status                              # active pointer + newest run status
npm run resume                              # resume an interrupted cycle from its checkpoint
npm run overnight -- --hours 8              # unattended 8h run, 15-min cycles
npm run overnight -- --resume --run-id <ID> # resume an interrupted overnight run
npm run crash:demo                          # SIGKILL + resume proof
SONAR_BRANCH=main npm run sonar             # tests+coverage, scan main, wait, require gate OK
```

Tirion never commits or pushes. The crew edits the working tree, verifies, and writes a report; changes land on `main` only through reviewed pull requests (no direct pushes to `main`).

### Local model fallback (used for the clean 8h run)

When OpenCode Go's quota is exhausted, switch the provider to any OpenAI-compatible endpoint — here Ollama running `qwen2.5:1.5b` on CPU:

```sh
# .env
NIGHT_SHIFT_MODEL=openai-compatible
NIGHT_SHIFT_MODEL_BASE_URL=http://127.0.0.1:11434/v1
NIGHT_SHIFT_MODEL_NAME=qwen2.5:1.5b
NIGHT_SHIFT_MODEL_API_KEY=ollama
NIGHT_SHIFT_MODEL_TIMEOUT_MS=480000
OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS=300000
OMEGA_MODEL_STREAM_IDLE_TIMEOUT_MS=300000
```

Why the fact sheets exist: the first local attempt stalled because a 7 KB raw-history prompt exceeded Omega's default 60s first-byte guard on CPU. Compact verified fact sheets (~0.5–1 KB) plus the raised stream guards fixed it; see [`runs/incidents/`](runs/incidents/) and [`runs/local-bench/`](runs/local-bench/). `qwen2.5:1.5b` was chosen over `0.5b` after a head-to-head digest run showed it follows the strict no-invention prompts reliably (~24s triage / ~55s reporter idle, slower under load).

### Surviving reboots (cron supervisor)

On the run host, `scripts/night-shift-supervisor.sh` is installed in the user crontab with both `@reboot` and every-minute entries. It takes a `flock` lock, starts Ollama if `NIGHT_SHIFT_MODEL=openai-compatible`, launches a fresh run if none exists, and runs `overnight --resume --run-id <ID>` if `status.json` says `running` but the runner process is gone. It stops once the run is `completed` or a `PAUSE` file exists in the run directory. See [`docs/RUNBOOK.md`](docs/RUNBOOK.md#unattended-survival-cron-supervisor).

## Evidence

| Evidence | Where |
|---|---|
| Agent morning report (final cycle) | [`reports/morning-2026-12-23.md`](reports/morning-2026-12-23.md) |
| Curated night summary + raw cycle reports | [`reports/night-summary-2026-12-23.md`](reports/night-summary-2026-12-23.md), [`runs/overnight-2026-12-23/reports/`](runs/overnight-2026-12-23/reports/) |
| Final 8h run logs + overview | [`runs/overnight-2026-12-23/run.log`](runs/overnight-2026-12-23/run.log), [`events.jsonl`](runs/overnight-2026-12-23/events.jsonl), [`overview.json`](runs/overnight-2026-12-23/overview.json) |
| Tirion fixes + real reboot resume (partial Dec 22 run) | [`runs/overnight-2026-12-22/INCIDENT.md`](runs/overnight-2026-12-22/INCIDENT.md), [`run.log`](runs/overnight-2026-12-22/run.log), [`console-resume.log`](runs/overnight-2026-12-22/console-resume.log), [`reports/`](runs/overnight-2026-12-22/reports/) |
| Scripted SIGKILL crash/resume proof (14/14) | [`runs/crash-demo-20261222T070522Z/crash-demo.md`](runs/crash-demo-20261222T070522Z/crash-demo.md), [`timeline.json`](runs/crash-demo-20261222T070522Z/timeline.json) |
| Archived failed attempts / incidents | [`runs/incidents/`](runs/incidents/) |
| Local model benchmarks | [`runs/local-bench/`](runs/local-bench/) |
| Demo video (≤ 3 min, 1080p) | [`docs/night-shift-demo.mp4`](docs/night-shift-demo.mp4) |
| CI workflow + status | [`.github/workflows/ci.yml`](.github/workflows/ci.yml), [Actions](https://github.com/sameershaik-07/NIGHT_SHIFT/actions) |
| Fixed GitHub issues | [#5](https://github.com/sameershaik-07/NIGHT_SHIFT/issues/5), [#4](https://github.com/sameershaik-07/NIGHT_SHIFT/issues/4), [#3](https://github.com/sameershaik-07/NIGHT_SHIFT/issues/3) (closed after PR #6) |

## Honest limitations

- **Dec 22 run is partial.** Cycles 1–3 fixed GH-5/GH-4/GH-3 and survived a real reboot mid-cycle; cycle 4 failed with OpenCode Go `GoUsageLimitError` (HTTP 429, monthly quota), and the run was paused around 09:14Z after ~2h. It is **not** counted as an 8h run and has no `overview.json`. See [`runs/overnight-2026-12-22/INCIDENT.md`](runs/overnight-2026-12-22/INCIDENT.md).
- **The clean 8h run mostly monitors.** Once the three open issues were completed, later cycles truthfully report a clear backlog and change no files, while still live-reading the gate, findings, and memory and writing reports. That is the intended steady state.
- **Local small model.** `qwen2.5:1.5b` is slower and less articulate than a frontier model; strict compact fact sheets keep outputs honest and within timeouts. Two earlier attempts (stream timeout, report wording) are archived under `runs/incidents/`, not hidden.
- **SonarQube Cloud free tier** exposes quality gate data only for the main branch; `SONAR_BRANCH=main` is intentional.
- **Reports are overwritten per cycle.** `reports/morning-<date>.md` always holds the latest agent-written report; every cycle's raw copy is archived under `runs/<runId>/reports/`.
- **Supervisor scope.** The cron supervisor restarts the runner and local model server after crashes/reboots; it does not prevent host instability, and it does not commit/push code.

## Stack

- **Omega** `@future-agi/omega-core` 1.5.0, `@future-agi/omega-memory` 1.5.0 — workflow runtime, checkpoint/resume, agents, tools, episodic memory
- **Tirion** — headless coding agent invoked as a subprocess
- **SonarQube Cloud** — static analysis, coverage, `Sonar way` quality gate on `main`
- **OpenCode Go** — default OpenAI-compatible model provider; **Ollama** `qwen2.5:1.5b` — local fallback used for the clean run
- **Node.js 22** — ESM, built-in test runner, GitHub Actions CI

## License

MIT — see [LICENSE](./LICENSE).
