# Incident: overnight-2026-12-22 stopped early (partial run, not 8h)

- Planned window: 2026-12-22T07:12:23Z → 2026-12-22T15:12:23Z (8 hours).
- Actual useful work: 07:12Z → ~09:14Z (~2 hours); **this run did not finish and has no `overview.json`**. Do not treat it as an 8-hour run.
- Cycles 1–3 succeeded and fixed real GitHub issues with headless Tirion:
  - cycle 1 (`GH-5`) created `.github/workflows/ci.yml`
  - cycle 2 (`GH-4`) created `docs/ARCHITECTURE.md`; a real host reboot stopped this cycle in `sonar_scan`, and the watchdog resumed it from checkpoint superstep 8 (9 completed nodes skipped)
  - cycle 3 (`GH-3`) created `docs/RUNBOOK.md`
- Cycle 4 failed at 2026-12-22T09:02:31Z before the model answered: OpenCode Go returned HTTP 429 `GoUsageLimitError` ("monthly, resets in 3d 2h"). The last heartbeat was at 09:07:29Z.
- Around 09:14Z the run was paused with the `PAUSE` marker; the host later hibernated/crashed and the process was gone. No further cycles ran after the quota failure.
- Recovery: OpenCode Go stays exhausted until ~Dec 25, so the crew gained an OpenAI-compatible local provider (Ollama) and a reboot-safe cron supervisor; a fresh 8-hour run (`overnight-2026-12-23`) was started on 2026-12-23T05:32:18Z. That is the completed long run.
- Evidence preserved here: raw `run.log`, `events.jsonl`, `console-resume.log`, per-cycle reports under `reports/`, `status.raw-running.json` (snapshot before relabelling) and `status.json` (relabelled `interrupted`). The `.omega/night-shift/cycles/overnight-2026-12-22/cycle-003/` checkpoint remains local state (gitignored).
