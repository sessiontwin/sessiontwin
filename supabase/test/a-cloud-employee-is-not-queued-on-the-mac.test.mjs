/**
 * A CLOUD EMPLOYEE'S FIRST WORK IS NOT QUEUED ON THEIR MAC. Audit 2026-09-29,
 * wave 2 (F4).
 *
 * `hire_agent` asked `resolveHireFirstWork` whether to enqueue and never told
 * it the executor was not a machine tool, so `wantsMachine` was always true.
 * A Social hire (executor `social://publisher`, the department default chosen
 * so that "their Mac posts to LinkedIn" is never implied) with the Mac online
 * therefore inserted a `machine_queue` mission in their one registered code
 * repository and reserved a run. `morning` claims it (the plane lets any
 * non-cli executor through) and releases it — "social://publisher not on
 * PATH" — because a Mac runs only the cli:// tools on its PATH.
 *
 * Executed through the real handler
 * (test/harness/supabase-plane/hire-cloud-executor-first-work-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/hire-cloud-executor-first-work-probe.mjs");

let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

describe("hire_agent with the Mac online and one registered repo", () => {
  it("a Social hire queues nothing on the machine queue and reserves no run", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const s = probe.social;
    assert.equal(s.status, 200);
    assert.equal(s.executor, "social://publisher");
    assert.deepEqual(s.missions.filter((m) => m.kind === "machine_queue"), [],
      "a social://publisher mission was put where only a Mac claims work");
    assert.equal(s.runs_used, 0, "a run was reserved for work no Mac can run");
    assert.equal(s.first_work, null);
    assert.notEqual(s.first_work_decision?.action, "enqueue");
  });

  it("control: a cli:// hire still queues its first work, once", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const c = probe.cli;
    assert.equal(c.status, 200);
    assert.ok(c.first_work?.mission_id, "the cli:// hire lost its first work");
    assert.deepEqual(c.missions, [{ kind: "machine_queue", executor: "cli://claude-code", repo: "acme/billing", status: "running" }]);
    assert.equal(c.runs_used, 1);
    assert.deepEqual(c.first_work_decision, { action: "enqueue", reason: "worker_online" });
  });
});
