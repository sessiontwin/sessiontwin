/**
 * A HIRE REFUSED FOR ITS BAR WRITES NOBODY. Audit 2026-09-29, wave 2 (F2).
 *
 * `hire_agent` checked `done_when` last — after the `agents` row was inserted
 * and the template's skills granted — and then answered a bare 400 with no
 * agent in the body. The caller believed nobody was hired; on the free plan
 * the corrected retry met 402 free_agent_cap because the hidden hire held the
 * one seat, and on any other plan it made a second employee.
 * `start_machine_mission` already refuses free-form shell text "before any
 * billing reserve or Mission write"; the hire now does the same, before any
 * write at all.
 *
 * Executed through the real handler
 * (test/harness/supabase-plane/hire-bad-done-when-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/hire-bad-done-when-probe.mjs");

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

describe("hire_agent with a done_when no machine can grade", () => {
  it("is refused 400, naming the bar", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.equal(probe.first_status, 400);
    assert.equal(probe.first_has_agent, false);
    assert.match(probe.first_error, /done_when must name a verifier/);
  });

  it("the refusal left no employee, no skill, no grant and no mission behind", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.deepEqual(probe.after_refusal, { agents: 0, skills: 0, grants: 0, missions: 0 });
  });

  it("the corrected retry hires once, on the free plan's one seat", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.equal(probe.retry_status, 200, `retry refused: ${probe.retry_reason}`);
    assert.equal(probe.retry_first_work, true);
    assert.equal(probe.agents_after_retry, 1);
  });
});
