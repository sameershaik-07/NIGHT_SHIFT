import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeTempDir(prefix = "night-shift-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanup(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    // Tests are best-effort about removing their temporary directories.
  }
}
