/**
 * Runs `test/harness/supabase-plane/cancel-mission-probe.mjs` under Deno —
 * the real `workspace/index.ts` and `report/index.ts` handlers with
 * `Deno.serve` intercepted — and hands back its parsed JSON. Same contract
 * as `employee-binding-probe.mjs` beside it: `denoAvailable: false` means the
 * probe never ran and every dependent assertion is NOT_MEASURED, never a
 * quiet pass; a failure INSIDE the probe is a harness defect and is thrown.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // supabase/test/lib
const REPO_ROOT = join(HERE, "..", "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "cancel-mission-probe.mjs");

let cached = null;

export function cancelMissionProbeResults() {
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
