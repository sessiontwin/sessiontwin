/**
 * A POLICY ON A REPOSITORY HOLDS WORK HOWEVER THE USER SPELLED THE REPOSITORY.
 *
 * PoliciesView's repo field is free text. `create_policy` stored it verbatim
 * and `applyPolicies` compared it to the employee's repo with `===`, so
 * `https://github.com/acme/billing` or `Acme/Billing` — both of which GitHub
 * resolves to the registered `acme/billing` — was accepted, described back as
 * "Ask before starting work on …", and never held anything. The safety
 * constraint the user was told is active did not fire.
 *
 * Calls the REAL handler through
 * `test/harness/supabase-plane/policy-repo-spelling-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "policy-repo-spelling-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.control, "the probe printed no results");
  });

  it("PREMISE — the exact spelling holds the work and raises one card", () => {
    assert.equal(r.control.createStatus, 200);
    assert.equal(r.control.missionsEnqueued, 0);
    assert.equal(r.control.policyCards, 1);
  });
});

describe("a spelling GitHub resolves to the same repository holds the same work", () => {
  for (const k of ["url", "capital"]) {
    it(`${k}: accepted, and the next tick holds the work and asks them`, () => {
      const s = r[k];
      assert.equal(s.createStatus, 200);
      assert.equal(s.missionsEnqueued, 0,
        `accepted policy never held for ${JSON.stringify(s.typed)}: ${s.missionsEnqueued} mission(s) started`);
      assert.equal(s.policyCards, 1);
    });
  }

  it("a URL is stored as the owner/name it names", () => {
    assert.equal(r.url.storedRepo, "acme/billing");
  });
});

describe("a name that is no repository is refused, not described back as active", () => {
  it("400, and nothing is stored", () => {
    assert.equal(r.notARepo.createStatus, 400, JSON.stringify(r.notARepo));
    assert.equal(r.notARepo.storedRepo, null);
  });
});
