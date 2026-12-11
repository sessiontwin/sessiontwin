/**
 * Runs `test/harness/supabase-plane/employee-binding-probe.mjs` under Deno —
 * the real `report/index.ts` and `workspace/index.ts` handlers, `Deno.serve`
 * intercepted exactly as `test/harness/supabase-plane/run.js` does — and
 * hands back its parsed JSON. Node cannot import those handlers directly
 * (`Deno.serve`, `Deno.env`, the `esm.sh` client — see
 * `a-teammate-can-be-added-and-a-mac-can-be-cut.test.mjs`'s own header), so
 * this is how a `node --test` suite gets to assert on their EXECUTED
 * behaviour instead of their source text.
 *
 * `denoAvailable: false` means the probe never ran at all — every caller
 * must treat every assertion that depends on it as NOT_MEASURED, the same
 * way `a-cited-head-that-disagrees-is-not-a-verdict.test.mjs` treats a
 * missing `deno` for `headDisagreement`. It is never a quiet pass.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // supabase/test/lib
const REPO_ROOT = join(HERE, "..", "..", ".."); // sessiontwin
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "employee-binding-probe.mjs");

let cached = null;

export function employeeBindingProbeResults() {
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
      // A real failure inside the probe (a thrown error, malformed JSON) is a
      // HARNESS defect, not "the feature is missing" — surface it loudly
      // rather than swallowing it into a false NOT_MEASURED.
      throw err;
    }
  }
  return cached;
}
