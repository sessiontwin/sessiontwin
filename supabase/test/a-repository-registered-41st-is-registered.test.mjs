/**
 * A REPOSITORY REGISTERED 41ST IS STILL REGISTERED (F199).
 *
 * "Is this repository registered?" was answered from an unordered
 * `.limit(40)` read of `repositories` (`loadActiveRepositories`, and its copy
 * in `schedules_due`). A capped read can say what is present; it cannot say
 * what is absent. With 41 active repositories, work on the one outside the
 * window was refused "repository not registered for this workspace", and them
 * standing instruction on it was spent as `schedule_repo_unregistered` — the
 * occurrence advanced, no mission created, nothing retries.
 *
 * The probe drives the real handler through the supabase-plane fake.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "registered-repo-past-forty-probe.mjs");

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) cached = { denoAvailable: false, results: null };
    else throw err;
  }
  return cached;
}

describe("a registered repository past the fortieth — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the control: with 40 repositories the newest starts and its schedule enqueues", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    assert.equal(p.results.control_40.start_machine_mission.status, 200);
    assert.equal(p.results.control_40.schedules_due.missions_created, 1);
  });

  it("with 41 repositories, work on the 41st is started, not refused 'not registered'", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    const r = p.results.repos_41.start_machine_mission;
    assert.equal(r.status, 200, `41 repos: ${JSON.stringify(r)}`);
  });

  it("with 41 repositories, their instruction on the 41st runs instead of being spent", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    const r = p.results.repos_41.schedules_due;
    assert.equal(r.missions_created, 1, `41 repos: ${JSON.stringify(r)}`);
    assert.equal(r.results?.[0]?.status, "enqueued", `41 repos: ${JSON.stringify(r)}`);
  });
});
