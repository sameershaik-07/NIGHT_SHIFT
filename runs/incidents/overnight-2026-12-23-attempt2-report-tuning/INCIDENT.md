# Incident: second attempt at overnight-2026-12-23 (report quality tuning)

- Window: 2026-12-23T05:22:46Z to 05:32:01Z (1 cycle succeeded, stopped manually).
- Result: full live cycle passed (`gateBefore=OK`, `gateAfter=OK`, 104/104 tests, live Sonar/GitHub reads, report written).
- Why stopped: the first generated morning report was factual at a high level but its "Next night" section invented future tasks and mentioned completed GH-3/GH-4/GH-5 issues from memory. We tightened the Reporter prompt to forbid naming issues or inventing tasks when `issue=none`, shortened the memory fact lines to status metadata only, and verified a cleaner report offline against the same facts. A clean run was then restarted under the original run ID so the final 8h evidence uses the corrected prompts end to end.
- Preserved here: all raw logs, checkpoint, summary and report from this attempt.
