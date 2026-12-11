/**
 * AN ARCHIVED MACHINE IS NOT OFFERED WORK (F9).
 *
 * `archive_environment` (20260928100000) takes a machine off every list the
 * Setup view reads. The five doors that take a machine BY ID checked only
 * that the id belonged to this company, never that it was still listed — so
 * `hire_agent`, `employee_create`, `start_machine_mission`,
 * `start_fleet_mission` and `assign_agent_environment` all answered 200 and
 * bound an employee or a mission to a machine the user had archived.
 *
 * Each door now refuses it 409 `environment_archived`, naming the way back
 * (`restore_environment`). The control — the same call with a listed machine
 * — must still succeed, or the refusal proves nothing.
 *
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "archived-machine-probe.mjs");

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

const DOORS = ["hire_agent", "employee_create", "start_machine_mission", "start_fleet_mission", "assign_agent_environment"];

describe("a machine the user archived — the real handler, door by door", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  for (const door of DOORS) {
    it(`${door}: a listed machine is accepted (the control)`, () => {
      const p = probe();
      if (!p.denoAvailable) return;
      const r = p.results[door].listed;
      assert.equal(r.status, 200, `${door} control: ${JSON.stringify(r)}`);
      assert.equal(r.bound_to_that_machine >= 1, true, `${door} control bound nothing to the machine`);
    });

    it(`${door}: an archived machine is refused 409 environment_archived, and nothing is bound to it`, () => {
      const p = probe();
      if (!p.denoAvailable) return;
      const r = p.results[door].archived;
      assert.equal(r.status, 409, `${door} on an archived machine: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "environment_archived");
      assert.equal(r.bound_to_that_machine, 0, `${door} bound work to an archived machine`);
    });

    /* The other two outcomes of the same by-id check (register W5), which
     * five doors each wrote out by hand: a machine this company does not
     * have, and a machine read that failed — UNKNOWN, never "not found". */
    it(`${door}: a machine this company does not have is refused 404, and nothing is bound`, () => {
      const p = probe();
      if (!p.denoAvailable) return;
      const r = p.results[door].missing;
      assert.equal(r.status, 404, `${door} on another company's machine id: ${JSON.stringify(r)}`);
      assert.equal(r.error, "environment not found in this workspace", JSON.stringify(r));
      assert.equal(r.bound_to_that_machine, 0);
    });

    it(`${door}: a machine that could not be read is refused 500 environment_read_failed, not 404`, () => {
      const p = probe();
      if (!p.denoAvailable) return;
      const r = p.results[door].unread;
      assert.equal(r.status, 500, `${door} on an unreadable machine: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "environment_read_failed", JSON.stringify(r));
      assert.match(String(r.error), /^That machine could not be read, so /, "the door's own sentence, not the database's");
      assert.equal(r.bound_to_that_machine, 0);
    });

    /* Register E1: readRefusal returned the database's sentence as `detail`. */
    it(`${door}: the unreadable machine's database sentence is in the log, not the body`, () => {
      const p = probe();
      if (!p.denoAvailable) return;
      const r = p.results[door].unread;
      assert.equal(r.marker_in_body, false, `${door} handed the database's sentence to the caller: ${JSON.stringify(r)}`);
      assert.equal(r.marker_in_log, true, `${door}: the database's sentence reached no log`);
    });
  }
});
