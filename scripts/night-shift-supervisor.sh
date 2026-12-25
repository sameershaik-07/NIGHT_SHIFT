#!/usr/bin/env bash
# Night Shift reboot/crash supervisor.
#
# Install from cron (see README / docs/RUNBOOK.md):
#   @reboot sleep 20; /bin/bash /path/to/NIGHT_SHIFT/scripts/night-shift-supervisor.sh >> runs/overnight-2026-12-23/cron.log 2>&1
#   * * * * * /bin/bash /path/to/NIGHT_SHIFT/scripts/night-shift-supervisor.sh >> runs/overnight-2026-12-23/cron.log 2>&1
#
# It:
#  1. starts a local Ollama server if it is configured/available and not running,
#  2. starts a fresh unattended run if no status.json exists yet,
#  3. resumes an interrupted run from Omega checkpoints when status says running
#     but the node process is gone (e.g. reboot/crash),
#  4. exits when the run is completed or a PAUSE marker exists.
set -u

REPO="${NIGHT_SHIFT_REPO:-/home/sameer/Music/NIGHT_SHIFT}"
RUN_ID="${NIGHT_SHIFT_RUN_ID:-overnight-2026-12-23}"
RUN_DIR="$REPO/runs/$RUN_ID"
STATE_DIR="$REPO/.omega/night-shift"
NODE_BIN="${NODE_BIN:-node}"

# Local Ollama fallback (only used when the model provider is openai-compatible).
OLLAMA_ROOT="${OLLAMA_ROOT:-$HOME/.local/share/ollama-dist/root}"
OLLAMA_BIN="${OLLAMA_BIN:-$OLLAMA_ROOT/bin/ollama}"
OLLAMA_LIBRARY_PATH="${OLLAMA_LIBRARY_PATH:-$OLLAMA_ROOT/lib/ollama}"
OLLAMA_MODELS="${OLLAMA_MODELS:-$HOME/.ollama/models}"
OLLAMA_HOST="${OLLAMA_HOST:-127.0.0.1:11434}"
OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE:-30m}"
MODEL_PROVIDER="${NIGHT_SHIFT_MODEL:-openai-compatible}"

export PATH="/home/sameer/.nvm/versions/node/v26.13.1/bin:/home/sameer/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

cd "$REPO" || exit 1
mkdir -p "$RUN_DIR" "$STATE_DIR" "$HOME/.ollama/logs"
exec 9>"$STATE_DIR/supervisor.lock"
flock -n 9 || exit 0
[[ -f "$RUN_DIR/PAUSE" ]] && exit 0

LOG="$RUN_DIR/supervisor.log"
say() { echo "$(date -u +%FT%TZ) supervisor: $*" >> "$LOG"; }

# 1. Keep the local OpenAI-compatible model server alive when that provider is configured.
if [[ "$MODEL_PROVIDER" = "openai-compatible" ]] || [[ "$MODEL_PROVIDER" = "local" ]]; then
  if [[ -x "$OLLAMA_BIN" ]] && ! curl -fsS --max-time 3 "http://$OLLAMA_HOST/api/version" >/dev/null 2>&1; then # NOSONAR shell:S5332 localhost-only Ollama health check
    setsid env OLLAMA_HOST="$OLLAMA_HOST" \
      OLLAMA_CONTEXT_LENGTH="${OLLAMA_CONTEXT_LENGTH:-4096}" \
      OLLAMA_MAX_LOADED_MODELS="${OLLAMA_MAX_LOADED_MODELS:-1}" \
      OLLAMA_NUM_PARALLEL="${OLLAMA_NUM_PARALLEL:-1}" \
      OLLAMA_KEEP_ALIVE="$OLLAMA_KEEP_ALIVE" \
      OLLAMA_LIBRARY_PATH="$OLLAMA_LIBRARY_PATH" \
      OLLAMA_MODELS="$OLLAMA_MODELS" \
      nohup "$OLLAMA_BIN" serve >> "$HOME/.ollama/logs/server2.log" 2>&1 < /dev/null &
    echo $! > "$HOME/.ollama/server.pid"
    sleep 1
    say "started ollama server pid $(cat "$HOME/.ollama/server.pid")"
  fi
fi

# 2. If the run already finished, do nothing.
STATUS="$RUN_DIR/status.json"
if [[ -f "$STATUS" ]] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"completed"' "$STATUS"; then
  exit 0
fi

# 3. Start or resume the overnight runner if it is not already running.
if pgrep -f "crew/src/cli.mjs overnight.*--run-id ${RUN_ID}" >/dev/null 2>&1; then
  exit 0
fi

if [[ -f "$STATUS" ]]; then
  if grep -Eq '"status"[[:space:]]*:[[:space:]]*"running"' "$STATUS"; then
    say "launching overnight --resume"
    setsid nohup "$NODE_BIN" crew/src/cli.mjs overnight --resume --run-id "$RUN_ID" >> "$RUN_DIR/console-resume.log" 2>&1 < /dev/null &
  fi
else
  say "launching fresh overnight run"
  setsid nohup "$NODE_BIN" crew/src/cli.mjs overnight --hours 8 --cycle-seconds 900 --heartbeat-seconds 300 --run-id "$RUN_ID" >> "$RUN_DIR/console.log" 2>&1 < /dev/null &
fi
