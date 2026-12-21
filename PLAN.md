# NIGHT SHIFT — End-to-End Execution Plan

> Hackathon: WeMakeDevs **Night Shift** (Dec 17–23, 2026)
> Submission deadline: **Wed Dec 23, 2026, 11:59 PM IST**
> Repo: `sameershaik-07/NIGHT_SHIFT` · SonarQube project: `sameershaik-07_NIGHT_SHIFT`
> Team: Sameer + 1 teammate

---

## 0. One-line strategy

Build a **Tech Debt Night Crew**: Omega agents read SonarQube issues, hand every fix to
**Tirion headless**, run tests, and only merge when the **SonarQube quality gate passes** —
then leave it running 8 hours overnight and wake up to a morning report.

**Qualification gates**

- [ ] Public repo, built with Tirion, README explains the agents and how to run them
- [ ] SonarQube Cloud project link, quality gate **PASSED on `main`** on real code
- [ ] `runs/` log showing agents worked unattended for **≥ 6 hours**
- [ ] Pull-the-plug test: kill mid-job → restart → resumes without repeating finished work
- [ ] Demo video **≤ 3 minutes** showing Tirion building, agents working, plug test
- [ ] Feedback form on Tirion + Omega submitted
- [ ] Submission on the WeMakeDevs project page before the deadline

**Bonus targets**

- [ ] Best Morning Report (honest, useful, fun)
- [ ] X + LinkedIn post tagging Sonar, Future AGI, WeMakeDevs
- [x] Omega starred on GitHub (HomeView draw)

---

## 1. Project definition

**Chore:** maintain a small TypeScript/JavaScript service (`app/`) by clearing safe SonarQube
issues every night. The repo also contains the crew itself (`crew/`), the run logs (`runs/`),
and the morning reports (`reports/`).

```
NIGHT_SHIFT/
├── app/                     # small Node service with real seeded issues + tests
│   ├── src/
│   ├── test/
│   └── package.json
├── crew/                    # Omega agent team (built with Tirion)
│   ├── src/
│   │   ├── agents.mjs       # triager, fixer, verifier, reporter
│   │   ├── tools/sonar.mjs  # issues, gate, measures, wait-for-analysis
│   │   ├── tools/tirion.mjs # headless Tirion worker
│   │   ├── tools/git.mjs    # branch, commit, push, PR, merge
│   │   ├── workflow.mjs     # per-issue workflow + checkpointing
│   │   └── run.mjs          # entrypoint, resume, loop, logs
│   └── package.json
├── runs/                    # committed run logs, checkpoints, summaries
├── reports/                 # morning reports
├── README.md
├── PLAN.md
├── .env.example
└── .gitignore
```

---

## 2. Architecture

```
SonarQube Cloud ──issues/gate──► Triager ──plan──► Fixer ──tirion --prompt──► worktree
       ▲                                              │
       │                                              ▼
   Verifier ◄──tests + analysis poll──────────────  commit/push/PR
       │
       ├── gate PASSED + issue resolved → merge → mark done (checkpoint)
       └── gate FAILED → close/rollback → log failure → next issue

Backlog empty → poll for new issues + heartbeat until target hours → Reporter → morning report
```

### Agent roles

| Agent | Responsibility | Tools |
|---|---|---|
| **Triager** | Fetch open SonarQube issues, filter safe rules, prioritize, cap per night | `sonar_issues`, `sonar_gate` |
| **Fixer** | One issue at a time: create worktree/branch, call `tirion --prompt`, summarize diff | `tirion_fix`, `git_branch`, `run_tests` |
| **Verifier** | Run tests, push, wait for analysis, confirm issue resolved and gate not worse | `run_tests`, `git_push`, `sonar_wait`, `sonar_issue`, `sonar_gate` |
| **Reporter** | Compile the morning report from state + logs | `read_state`, `write_report` |

### Per-issue state machine (each step checkpointed)

`select → branch → fix → test → push → await_analysis → verify_issue → verify_gate → merge → record`

- Branch name: `nightshift/<issueKey>`; if branch/PR exists, reuse.
- State ledger: `runs/<runId>/state.json` (`pending`, `fixed`, `verified`, `merged`, `failed`).
- Merge only when tests pass **and** the gate is not worse; otherwise keep the PR open under
  "needs you".

### Crash-safety (Omega cookbook 39 pattern)

- `AgentWorkflowRunner` + `onEvent` checkpoint saver.
- Write `checkpoint.json.tmp` then `rename` before the next superstep; append `checkpoints.jsonl`.
- `runner.resume(workflow, { input }, { checkpoint })` on restart.
- One workflow run **per issue**; an outer loop owns the issue ledger. A crash mid-issue resumes
  that issue, then continues the loop.
- In-flight steps rerun on resume — branch/PR existence checks make them idempotent.

### Logging

`runs/<runId>/run.log` — one line per event:

```
2026-12-21T20:30:00Z [orchestrator] run_start
2026-12-21T20:30:05Z [triager] issues=18 gate=ERROR
2026-12-21T20:31:10Z [fixer] issue=AZ123 rule=typescript:S1854 file=app/src/orders.js
2026-12-21T20:33:42Z [fixer] tirion_exit=0 files=2
2026-12-21T20:35:01Z [verifier] tests=pass gate=ERROR
2026-12-22T04:40:12Z [orchestrator] run_end duration=8h10m
```

Also `events.jsonl` and `summary.json` (`startedAt`, `endedAt`, `durationHours`, issue counts,
gate before/after). Heartbeat every 10 minutes while idle.

### Morning report

`reports/morning-<date>.md`: greeting, runtime, table of issues fixed / PRs / tests, gate
before → after, failures and why, "needs you", next-night plan. Optional Discord webhook via
`MORNING_REPORT_WEBHOOK`.

---

## 3. Setup checklist (before the run)

1. **Repo**: clone `sameershaik-07/NIGHT_SHIFT`; verify `git push` auth (token via env, never
   committed).
2. **Quality gate**: create **"Night Shift gate"** without the coverage condition, select it for
   the project:
   - New reliability rating worse than A
   - New security rating worse than A
   - New maintainability rating worse than A
   - New duplicated lines density > 3%
   - New security hotspots reviewed < 100%
   Verify `project_status` returns `OK` after analysis.
3. **Model provider**: `ChatCompletionsCompatibleProvider` with
   `baseUrl=https://opencode.ai/inference/go/v1`, `OPENCODE_API_KEY`, model from
   `~/.omega/config.json` (`big-pickle`). Confirm one model call works.
4. **Tirion headless**:

   ```sh
   tirion --cd <worktree> --prompt "Fix Sonar issue <key> in <file>. Run tests." \
     --mode build --format result-json \
     --prompt-permission-mode auto-approve-ask --allow-network \
     --max-model-requests 40
   ```

5. **Secrets**: launcher sources `~/.config/nightshift/secrets.env`; `.env` gitignored;
   `tirion secrets` before every push.

---

## 4. Timeline

### Mon Dec 21 (today)

| Time (IST) | Task | Done when |
|---|---|---|
| 15:00–15:45 | Lock scope; clone repo; verify push; save plan | Repo cloned, push works |
| 15:45–16:30 | Create custom quality gate; seed `app/` with 15–20 real issues + tests | Sonar flags issues; gate red |
| 16:30–17:00 | Verify Omega provider + `tirion --prompt` headless | Both work |
| 17:00–19:00 | **Vertical slice**: issue → Tirion fix → tests → push → analysis → verify → checkpoint → kill/restart skips it | All 7 steps pass |
| 19:00–20:15 | Scale crew, logs, morning report, idempotent branches/PRs, dry runs | One full cycle works |
| 20:15–20:30 | Preflight: sleep disabled, env, disk, token, push | Green |
| **20:30** | **Start 8-hour run** (nohup/setsid) | `runs/<id>/run.log` growing |
| 21:00 | Record Tirion build session | ≥ 2 min footage |
| 23:00 | Spot-check log + checkpoint | Run alive |

### Tue Dec 22

| Time | Task | Done when |
|---|---|---|
| 06:30 | Run ends; verify `durationHours ≥ 6` | `summary.json` + log |
| 07:00 | Merge verified fixes; wait for analysis; gate **PASSED on `main`** | Dashboard + API |
| 07:30 | Finalize morning report | `reports/morning-2026-12-22.md` |
| 08:00 | Record deliberate pull-the-plug test | Clip + log |
| 09:00–12:00 | Edit ≤ 3 min video; write README | Video + README |
| 12:00–13:00 | Feedback form | Submitted |
| 13:00–14:00 | Submit; post X + LinkedIn | Confirmation |
| 14:00–23:59 | Buffer | — |

### Wed Dec 23

Buffer only. Verify submission is live; no new work after 18:00.

---

## 5. Overnight run procedure

**Preflight**

- [ ] Custom gate selected; current status known
- [ ] 15–20 issues seeded and analyzed
- [ ] `tirion --prompt` works headless in a worktree
- [ ] One issue completes end-to-end
- [ ] Kill/restart resumes without repeating
- [ ] Run under `nohup`/`setsid`; env sourced
- [ ] Sleep disabled; lid open; network stable; disk space
- [ ] `.env` not committed

**Launch**

```sh
set -a; . ~/.config/nightshift/secrets.env; set +a
cd ~/Music/NIGHT_SHIFT
nohup npm --prefix crew run start -- --hours 8 --resume \
  > runs/launch.log 2>&1 &
echo $! > runs/crew.pid
```

**During run**

- Do not edit the repo.
- Spot-check at 23:00: log alive, checkpoint updating, no duplicate branches.
- If dead: `npm --prefix crew run start -- --resume`.

**Finish**

- Let it complete or stop after ≥ 8h.
- Commit `runs/` and `reports/`.
- Ensure `main` gate passes.

---

## 6. Pull-the-plug test (evidence)

1. Start a run; wait for `[fixer] issue=…` in the log.
2. `kill -9` the process (or close the terminal).
3. Show `runs/<id>/checkpoint.json` — completed steps + `next`.
4. Restart with `--resume`.
5. Log shows `resumed at superstep N; skipping …`, continues with the next step, no duplicate
   branch/PR, no repeated finished issue.
6. Record terminal + file viewer; keep the log.

---

## 7. Demo video (≤ 3:00)

| Time | Beat |
|---|---|
| 0:00–0:15 | Hook: "Every team has a chore nobody wants. Ours ran overnight." |
| 0:15–0:45 | **Tirion building** the crew (timelapse + a real prompt) |
| 0:45–1:25 | Crew working: agents, handoffs, logs, issue → Tirion fix → tests |
| 1:25–1:55 | SonarQube: issues before, gate red → green, issues after |
| 1:55–2:30 | **Pull-the-plug**: kill, checkpoint, resume, no repeat |
| 2:30–3:00 | Morning report + results + repo/Sonar links |

Voiceover, captions, no dead air. Export 1080p.

---

## 8. Submission checklist

- [ ] Repo public, README complete, `runs/` + `reports/` committed
- [ ] SonarQube project link; gate PASSED on `main`
- [ ] Run log ≥ 6h with timestamps and summary
- [ ] Pull-the-plug evidence in video + log
- [ ] Demo ≤ 3 min uploaded
- [ ] Feedback form submitted
- [ ] Both team members registered; team set on submission
- [ ] X + LinkedIn posts with tags + links added
- [x] Omega starred

---

## 9. Winning moves (rubric)

| Criterion | Pts | How to max it |
|---|---|---|
| Tirion + SonarQube | 25 | Record Tirion building; every fix through `tirion --prompt`; issue keys in commits; gate green on real code |
| Omega | 25 | Clear roles + handoffs; checkpoint per step; resume proof; readable 8h log |
| Both together | 20 | **Best tier**: agents read Sonar results *and* hand changes to Tirion; nothing merges until gate passes |
| Real team would run it | 20 | Real chore, real repo, tests, honest failures in report |
| Demo video | 10 | Script above; show all three requirements clearly |
| Morning report bonus | — | Honest, useful, fun; links + "needs you" |
| Social bonus | — | Post on both platforms before deadline |

---

## 10. Team workflow

- **Person A (Sameer):** repo, Tirion build sessions, Sonar gate, merges, final submission.
- **Person B (teammate):** Omega crew, tools, checkpointing, run ops, morning report, video edit.
- **Shared:** seeded app + tests, demo footage, final verification.
- **Branches:** `main` = judged; `crew/*` and `app/*` work branches; PRs for visibility.
- **Cadence:** 15:00 kickoff, 20:00 preflight, 06:30 post-run, 12:00 submission review.
- **Rule:** if a task isn't done by its slot, cut scope (fewer issues), never cut the run or video.

---

## 11. Risk register

| Risk | Trigger | Mitigation |
|---|---|---|
| Gate can't pass (coverage) | `project_status` coverage failure | Custom gate without coverage |
| Tirion blocks headless | Permission card / non-zero exit | `--prompt-permission-mode auto-approve-ask`, `--allow-network`, `--max-model-requests` |
| Omega provider fails | Model call error | `ChatCompletionsCompatibleProvider` + OpenCode Go; fallback Ollama |
| Run dies early | Process gone | `nohup`/`setsid`, checkpoint/resume, 8h window, restart script |
| Analysis lag | Gate stale | Poll with backoff; never block the loop |
| Duplicate work on resume | Branch/PR exists | Idempotent branch/PR checks; state file |
| Time overrun | Slip past 20:30 | Start run with partial crew; polish after |
| Secrets leak | Token in log/config | Env only; `.gitignore`; `tirion secrets` before push |

---

## 12. First 60 minutes

1. Remove the empty local `.git`, clone `sameershaik-07/NIGHT_SHIFT`, verify `git push`.
2. Create the custom "Night Shift gate" without coverage and select it for the project.
3. Open Tirion in the repo, start recording, and have it scaffold `crew/` + `app/`.
4. Push the seeded app; confirm SonarQube analysis flags the issues and the gate goes red.
5. Run the vertical slice: one issue fixed by `tirion --prompt` headless, tests pass, push,
   analysis, verify, checkpoint, kill/restart.
6. If the slice passes, scale; if not, fix the slice before anything else.

---

## 13. Final verification (T-2 hours)

- [ ] `main` gate PASSED (screenshot + API)
- [ ] `runs/summary.json` duration ≥ 6h; log readable
- [ ] Checkpoint/resume demonstrated in video
- [ ] README has architecture, run instructions, run log link, Sonar link, results
- [ ] Demo ≤ 3:00, plays end-to-end, audio clear
- [ ] Feedback form + submission confirmed
- [ ] Social posts live with tags
