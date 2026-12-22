import { spawn } from "node:child_process";

/**
 * Run a command without a shell and capture stdout/stderr. Never rejects:
 * spawn errors, non-zero exits and timeouts are returned as data.
 */
export function runProcess(command, args = [], options = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    timeoutMs = 60_000,
    input
  } = options;
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer = null;
    let forceTimer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      resolve({ ...result, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };

    let child;
    try {
      child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      finish({ code: null, signal: null, error: error.message });
      return;
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ code: null, signal: null, error: error.message });
    });
    child.on("close", (code, signal) => {
      finish({ code, signal, error: null });
    });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        forceTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
        forceTimer.unref?.();
      }, timeoutMs);
      timer.unref?.();
    }

    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}
