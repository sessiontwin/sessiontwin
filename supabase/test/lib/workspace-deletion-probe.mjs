/**
 * Runs `test/harness/supabase-plane/workspace-deletion-probe.mjs` under Deno
 * — the real `workspace/index.ts` with `Deno.serve` intercepted — and hands
 * back its parsed JSON. Same shape and contract as `owner-gate-probe.mjs`.
 *
 * `denoAvailable: false` means the probe never ran. Every caller must treat
 * every assertion that depends on it as NOT_MEASURED. It is never a quiet pass.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "workspace-deletion-probe.mjs");

let cached = null;

export function workspaceDeletionProbeResults() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) {
      cached = { denoAvailable: false, results: null };
    } else {
      // A throw inside the probe is a HARNESS defect, not "the gate is missing".
      throw err;
    }
  }
  return cached;
}
