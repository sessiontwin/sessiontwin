/**
 * Runs one `test/harness/supabase-plane/<name>-probe.mjs` under Deno — the
 * real `workspace/index.ts` / `report/index.ts` handlers with `Deno.serve`
 * intercepted — and hands back its parsed JSON. Same contract as
 * `cancel-mission-probe.mjs` and `employee-binding-probe.mjs` beside it, made
 * generic because the third and fourth probes would otherwise be the third
 * and fourth copies of the same twenty lines: `denoAvailable: false` means
 * the probe never ran and every dependent assertion is NOT_MEASURED, never a
 * quiet pass; a failure INSIDE the probe is a harness defect and is thrown.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // supabase/test/lib
const REPO_ROOT = join(HERE, "..", "..", "..");

const cache = new Map();

export function planeProbeResults(name) {
  if (cache.has(name)) return cache.get(name);
  const probe = join(REPO_ROOT, "test", "harness", "supabase-plane", `${name}-probe.mjs`);
  let out;
  try {
    const stdout = execFileSync("deno", ["run", "-A", probe], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    out = { denoAvailable: true, results: JSON.parse(stdout.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) {
      out = { denoAvailable: false, results: null };
    } else {
      throw err;
    }
  }
  cache.set(name, out);
  return out;
}
