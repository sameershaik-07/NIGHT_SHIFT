# Incident: first live attempt of overnight-2026-12-23 (cycle 1 stalled)

- Window: 2026-12-23T05:07:08Z to 05:12:13Z (5.1 minutes, stopped manually after the failure).
- Cause: Omega's default 60 s model first-byte guard fired while the local Ollama model (`qwen2.5:0.5b`) was still ingesting the 7.1 KB full-history triage prompt on CPU. The stream stalled twice at 60 s (`firstByteTimeoutMs`), so cycle 1 failed before any model output.
- No code changes, no fake report, no fake success: `cyclesCompleted: 0`, `cyclesFailed: 1`, `gateBefore: OK`.
- Fix before the clean run: (1) compact verified fact sheets (`crew/src/facts.mjs`) keep agent prompts at ~0.5 KB after the deterministic tools finish; (2) switch to the more coherent `qwen2.5:1.5b`; (3) set `OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS=300000` and `OMEGA_MODEL_STREAM_IDLE_TIMEOUT_MS=300000`.
- Clean run restarted as `overnight-2026-12-23` after these fixes; this directory preserves the failed attempt's raw logs/checkpoints as evidence.
