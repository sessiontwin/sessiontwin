/**
 * `ask_before_repo` must hold the repository advance is about to work in —
 * not the one written on the employee row.
 *
 * The measured defect (2026-09-29, F152): `advance` resolved the mission's
 * repository with `resolveMachineRepo` — the employee's binding, else the
 * workspace's only registered repository — and enqueued the machine_queue
 * mission there. But it handed `applyPolicies` `agent.repo`. For an employee
 * hired with no repository (hire leaves it optional, and the default company
 * has exactly one), that is null, the `ask_before_repo` branch requires a repo,
 * and a policy the founder set themselves was skipped without a word: work started
 * on acme/app with no card, while the identical employee bound to acme/app was
 * held. A guard that checks a different value than the one it guards.
 *
 * Driven through the REAL `workspace/index.ts` by
 * `test/harness/supabase-plane/ask-before-repo-advance-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const HARNESS = join(REPO_ROOT, "test", "harness", "supabase-plane");
const PROBE = join(HARNESS, "ask-before-repo-advance-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", "--config", join(HARNESS, "deno.json"), PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the policy holds".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing.");
    assert.ok(r, "the probe printed no result");
  });
});

describe("ask_before_repo holds the repository advance works in", () => {
  it("control: an employee bound to acme/app is held — one card, no mission", () => {
    assert.equal(r.bound.status, 200, JSON.stringify(r.bound));
    assert.deepEqual(r.bound.missions, [], JSON.stringify(r.bound));
    assert.equal(r.bound.policy_cards.length, 1, JSON.stringify(r.bound));
  });

  it("an unbound employee whose work resolves to acme/app is held the same way", () => {
    assert.equal(r.unbound.status, 200, JSON.stringify(r.unbound));
    assert.deepEqual(
      r.unbound.missions,
      [],
      `advance enqueued work on the repository the founder asked to be consulted about: ${JSON.stringify(r.unbound)}`,
    );
    assert.equal(r.unbound.policy_cards.length, 1, JSON.stringify(r.unbound));
    assert.match(r.unbound.policy_cards[0].question, /acme\/app/);
  });

  it("an employee row carrying the repo as a GitHub URL is held on the repo the mission carries", () => {
    assert.deepEqual(r.unbound_url.missions, [], JSON.stringify(r.unbound_url));
    assert.equal(r.unbound_url.policy_cards.length, 1, JSON.stringify(r.unbound_url));
  });

  it("control: a policy on a repository advance is NOT working in does not hold", () => {
    // Without this, "hold every advance" would pass the two tests above.
    assert.equal(r.unbound_other.missions.length, 1, JSON.stringify(r.unbound_other));
    assert.equal(r.unbound_other.missions[0].repo, "acme/app");
    assert.equal(r.unbound_other.policy_cards.length, 0, JSON.stringify(r.unbound_other));
  });
});
