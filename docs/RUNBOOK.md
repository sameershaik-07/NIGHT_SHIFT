# Night Shift Runbook

A concise guide for a new maintainer to set up, run, resume and inspect the Night Shift crew.

## Prerequisites

- **Node.js 22.18+** (`package.json` `engines.node` is `>=22.18.0`)
- **Tirion CLI** available as `tirion` on `PATH` (override with `NIGHT_SHIFT_TIRION_BIN`)
- **SonarQube Cloud token** (`SONAR_TOKEN`) for the `sameershaik-07` organization / `NIGHT_SHIFT` project
- **OpenCode Go API key** (`OPENCODE_API_KEY`) for live model calls

Without `OPENCODE_API_KEY` the crew falls back to the deterministic **scripted** model and offline sample data, and Tirion headless is disabled (enable it with `NIGHT_SHIFT_ENABLE_TIRION=true`).

## Setup

1. Copy the environment template and fill in real values:

   ```sh
   cp .env.example .env
   ```

   **Never commit `.env`** — it is gitignored (`.env.*` is ignored too; only `.env.example` is tracked). Existing shell variables take precedence over values in `.env`.

2. Install dependencies:

   ```sh
   npm install
   ```

Key variables (see `.env.example` for the full annotated list): `OPENCODE_API_KEY`, `OPENCODE_BASE_URL`, `OPENCODE_MODEL`, `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `SONAR_BRANCH` (default `main`), `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, plus optional `NIGHT_SHIFT_*` overrides for runs/state/reports dirs, cycle and heartbeat seconds, and Tirion settings.

## Tests

```sh
npm test             # node --test over app/test and crew/test
npm run test:coverage  # c8 coverage, text + lcov into coverage/
npm run verify       # npm test && npm run test:coverage
```

## Running the crew

- **One cycle:**

  ```sh
  npm start
  ```

  Optional flags: `--request "..."`, `--cycle N`, `--run-id ID`, `--quiet`, `--json`. Writes `runs/<runId>/summary.json`.

- **Resume an interrupted cycle** from the last checkpoint:

  ```sh
  npm run resume
  ```

  Optional flags: `--dir <cycleDir>`, `--quiet`, `--json`. Prints `No resumable checkpoint found.` if there is nothing to resume.

- **Unattended overnight run (8 hours):**

  ```sh
  npm run overnight -- --hours 8
  ```

  Optional flags: `--cycle-seconds N`, `--heartbeat-seconds N`, `--max-cycles N`, `--run-id ID`, `--quiet`. To resume an interrupted overnight run:

  ```sh
  npm run overnight -- --resume --run-id <ID>
  ```

- **Read the morning report:**

  ```sh
  npm run report
  ```

  Prints the newest `reports/morning-*.md`. Optional flags: `--path <file>`, `--print`.

- **Inspect runs:**

  ```sh
  npm run status   # active pointer + newest run status
  npm run list     # all runs with kind, status, startedAt, cycles
  ```

## Crash / resume demo

```sh
npm run crash:demo
```

Runs a self-contained offline scripted cycle in a temporary git workspace, SIGKILLs the child process while `handoff_to_tirion` is in flight, then resumes from the last atomic checkpoint and asserts completed supersteps are not replayed. Evidence (timeline, checkpoints, calls, report, logs) is written to `runs/crash-demo-<timestamp>/`.

## SonarQube Cloud scan

```sh
SONAR_BRANCH=main npm run sonar
```

Runs `npm run test:coverage` first, uploads the analysis for `SONAR_BRANCH`, waits for the Compute Engine task, prints the quality gate, and exits non-zero unless the gate is `OK`. `SONAR_TOKEN` is required. SonarQube Cloud free organizations expose quality gate data only for the `main` branch, so gate checks target `main`.

## Where things live

| What | Location |
|---|---|
| Run logs (single cycle) | `runs/<runId>/run.log`, `events.jsonl`, `summary.json` |
| Overnight run artifacts | `runs/<runId>/run.log`, `events.jsonl`, `status.json`, `overview.json`, `report.md`, `reports/cycle-NNN.md` |
| Crash-demo evidence | `runs/crash-demo-<timestamp>/` (`timeline.json`, `crash-demo.md`, checkpoints, calls, logs) |
| Checkpoints | `.omega/night-shift/cycles/<runId>/cycle-NNN/` — `checkpoint.json` (atomic write), `checkpoints.jsonl` (append-only), `meta.json` |
| Active resume pointer | `.omega/night-shift/active.json` |
| Morning reports | `reports/morning-<YYYY-MM-DD>.md` |
| Memory | `.omega/night-shift/memory.json` (Omega workspace-scoped `FileMemoryStore`) |
| Coverage output | `coverage/` (`lcov.info`, text report) |
| Sonar scanner temp | `.scannerwork/` |

`.omega/`, `coverage/`, `.scannerwork/` and `.env` are gitignored; `runs/` and `reports/` artifacts are kept in the repository (except `*.tmp` and `*.lock`).
