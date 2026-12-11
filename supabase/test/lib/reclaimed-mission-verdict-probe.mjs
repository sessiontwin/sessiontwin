/**
 * Runs `test/harness/supabase-plane/reclaimed-mission-verdict-probe.mjs` under
 * Deno — the real `report`, `verify` and `workspace` handlers on the
 * supabase-fake — and hands back its parsed JSON. Same contract as
 * `employee-binding-probe.mjs` beside it: `denoAvailable: false` means the
 * probe never ran, and every assertion that depends on it is NOT_MEASURED,
 * never a quiet pass. A failure inside the probe is thrown, not swallowed.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // supabase/test/lib
const REPO_ROOT = join(HERE, "..", "..", ".."); // sessiontwin
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "reclaimed-mission-verdict-probe.mjs");

let cached = null;

export function reclaimedMissionVerdictProbeResults() {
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
      throw err;
    }
  }
  return cached;
}
