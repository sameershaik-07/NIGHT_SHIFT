# Night Shift crash-and-resume demo

- When: 2026-12-22T07:05:22.566Z → 2026-12-22T07:05:28.613Z
- Workspace: temporary git repository (offline scripted mode, fake Tirion)
- Crash: killed by SIGKILL during handoff_to_tirion (child exit code null)
- Checkpoint before crash: superstep 6, completed 7, next [handoff_to_tirion]
- Tirion calls: 1 before resume, 2 after resume
- Resume: workflow succeeded in 6→15 supersteps; changed files [app/service.js]
- Report written: /tmp/night-shift-crash-cRKCnD/workspace/reports/morning-2026-12-22.md
- Memory episode: mem_7371adff-ef52-464d-a847-e0f05b043f4b

## Assertions

- [x] crashedBySigkill
- [x] checkpointPersistedBeforeCrash
- [x] noReportBeforeResume
- [x] tirionCalledOnceBeforeCrash
- [x] tirionCalledAgainOnResume
- [x] resumedWorkflowSucceeded
- [x] resumedFromSameCycle
- [x] completedSuperstepsNotReplayed
- [x] handoffAppliedChange
- [x] changedFileIsService
- [x] serviceIsFixed
- [x] reportWrittenAfterResume
- [x] memoryEpisodeWrittenOnce
- [x] finalCheckpointFinished

Evidence files: `timeline.json`, `pre-crash.checkpoint.json`, `pre-crash.checkpoints.jsonl`, `final.checkpoint.json`, `final.checkpoints.jsonl`, `calls.jsonl`, `summary.json`, `report.md`, `resumed/run.log`.
